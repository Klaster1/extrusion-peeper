import { constants, copyFileSync, mkdirSync, promises as fs, watch } from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import {
  catchError,
  debounceTime,
  defer,
  distinctUntilChanged,
  EMPTY,
  from,
  Observable,
  shareReplay,
  startWith,
  switchMap,
} from "rxjs";
import * as z from "zod/v4";
import { configFolder } from "./config-folder.ts";
import {
  CAMERA_FITS,
  SensorSettingSchema,
  type SensorSetting,
} from "./protocol.ts";

const SCHEMA_URL =
  "https://raw.githubusercontent.com/Klaster1/extrusion-peeper/main/settings.schema.json";

const SettingsSchema = z.object({
  $schema: z.string().default(SCHEMA_URL),
  login: z.string().nullable(),
  password: z.string().nullable(),
  cameraHost: z.string().nullable(),
  cameraLogin: z.string().nullable(),
  cameraPassword: z.string().nullable(),
  cameraFit: z.enum(CAMERA_FITS),
  sensors: z.array(SensorSettingSchema),
  port: z.number().nullable(),
});

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  $schema: SCHEMA_URL,
  login: null,
  password: null,
  cameraHost: null,
  cameraLogin: null,
  cameraPassword: null,
  cameraFit: "fit",
  sensors: [],
  port: 2024,
};

/**
 * Settings from before there could be several sensors had one chamber temperature sensor. The
 * ones from the app's own folder pointed to the schema next to them.
 */
const migrate = ({
  temperatureSensorDeviceId,
  ...settings
}: Record<string, unknown>) => {
  if (settings.$schema === "./settings.schema.json") {
    settings.$schema = SCHEMA_URL;
  }
  if (settings.sensors || typeof temperatureSensorDeviceId !== "string") {
    return settings;
  }
  const chamber: SensorSetting = {
    deviceId: temperatureSensorDeviceId,
    display: "temperature",
    label: "Chamber",
    icon: "thermometer",
  };
  return { ...settings, sensors: [chamber] };
};

// Outside of the app's folder, so replacing it with a new version keeps the settings
export const SETTINGS_FILE = path.join(
  configFolder(),
  "ExtrusionPeeper",
  "settings.json"
);
const OLD_SETTINGS_FILE = path.join(import.meta.dirname, "..", "settings.json");

/** Copies the settings from where they used to be, unless there are newer ones. */
const adoptOldSettings = (oldFile: string, file: string) => {
  try {
    copyFileSync(oldFile, file, constants.COPYFILE_EXCL);
    console.log(`Copied the settings from ${oldFile} to ${file}.`);
  } catch (error: any) {
    if (error.code !== "ENOENT" && error.code !== "EEXIST") {
      throw error;
    }
  }
};

/** Reads the settings, creating the file with defaults if it's missing. Throws if the file is invalid. */
export async function loadSettings(file = SETTINGS_FILE): Promise<Settings> {
  try {
    await fs.writeFile(file, JSON.stringify(DEFAULT_SETTINGS, null, 2), {
      encoding: "utf-8",
      flag: "wx", // Only if the file doesn't exist
    });
    console.log("Settings file created with default values.");
  } catch (error: any) {
    if (error.code !== "EEXIST") {
      throw error;
    }
  }
  const parsed = JSON.parse(await fs.readFile(file, "utf-8"));
  return SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...migrate(parsed) });
}

export async function updateSettings(
  updates: Partial<Settings>,
  file = SETTINGS_FILE
): Promise<Settings> {
  const newSettings = SettingsSchema.parse({
    ...(await loadSettings(file)),
    ...updates,
  });
  await fs.writeFile(file, JSON.stringify(newSettings, null, 2), "utf-8");
  return newSettings;
}

/** Emits when something happens to the file. Its folder has to exist. */
const fileEvents = (file: string) =>
  new Observable<void>((subscriber) => {
    // Watch the folder, as editors often replace the file instead of writing to it
    const watcher = watch(path.dirname(file), (_event, filename) => {
      if (filename === path.basename(file)) {
        subscriber.next();
      }
    });
    watcher.on("error", (error) => subscriber.error(error));
    return () => watcher.close();
  });

/**
 * Emits the settings now and whenever the file changes. Skips invalid or
 * half-written files and saves that don't change anything. Starts with a copy of
 * the old file if there is one.
 */
export const watchSettings = (
  file: string,
  oldFile?: string
): Observable<Settings> =>
  defer(() => {
    mkdirSync(path.dirname(file), { recursive: true });
    if (oldFile) {
      adoptOldSettings(oldFile, file);
    }
    return fileEvents(file).pipe(
      // A single save fires several events
      debounceTime(100),
      startWith(undefined),
      switchMap(() =>
        from(loadSettings(file)).pipe(
          catchError((error) => {
            console.error(`Ignoring invalid settings in ${file}:`, error);
            return EMPTY;
          })
        )
      ),
      distinctUntilChanged<Settings>(isDeepStrictEqual)
    );
  });

export const settings$: Observable<Settings> = watchSettings(
  SETTINGS_FILE,
  OLD_SETTINGS_FILE
).pipe(
  shareReplay({
    refCount: true,
    bufferSize: 1,
  })
);
