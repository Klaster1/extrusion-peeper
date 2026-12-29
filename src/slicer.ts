import { promises as fs } from "fs";
import { homedir } from "os";
import { join } from "path";
import * as z from "zod/v4";

const configFolder = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
) => {
  switch (platform) {
    case "win32":
      return env.APPDATA ?? join(home, "AppData", "Roaming");
    case "darwin":
      return join(home, "Library", "Application Support");
    default:
      return env.XDG_CONFIG_HOME ?? join(home, ".config");
  }
};

/** The config files of the slicers, whether they are installed or not. */
export const slicerConfigs = (
  platform = process.platform,
  env = process.env,
  home = homedir()
) =>
  ["OrcaSlicer", "BambuStudio"].map((slicer) =>
    join(configFolder(platform, env, home), slicer, `${slicer}.conf`)
  );

const CodesSchema = z.record(z.string(), z.string()).default({});
const SlicerConfigSchema = z.object({
  // Typed in by the user, which the slicers prefer over the one they were sent
  user_access_code: CodesSchema,
  access_code: CodesSchema,
});

const readConfig = async (file: string) => {
  try {
    const text = await fs.readFile(file, "utf-8");
    // The slicers append a checksum comment after the JSON
    const json = text.slice(0, text.lastIndexOf("}") + 1);
    return SlicerConfigSchema.parse(JSON.parse(json));
  } catch (error: any) {
    if (error.code !== "ENOENT") {
      console.error(`Can't read access codes from ${file}:`, error.message);
    }
  }
};

/** The LAN access code of a printer that was set up in Orca Slicer or Bambu Studio. */
export const readAccessCode = async (
  serial: string,
  files = slicerConfigs()
): Promise<string | undefined> => {
  for (const file of files) {
    const config = await readConfig(file);
    const code =
      config?.user_access_code[serial] || config?.access_code[serial];
    if (code) {
      return code;
    }
  }
};
