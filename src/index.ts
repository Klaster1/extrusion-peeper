import { distinctUntilChanged, map, shareReplay } from "rxjs";
import { isDeepStrictEqual } from "util";
import { settings$, SETTINGS_FILE, updateSettings } from "./settings.ts";
import { tapoSensors$ } from "./tapo.ts";
import { amsSensors, printerAnnouncements, rememberPrinters } from "./bambu.ts";
import { readAccessCode } from "./slicer.ts";
import { combineSensors, sensorOptions, sensorReadings } from "./sensors.ts";
import type { SensorSetting } from "./protocol.ts";
import { cameraConfigChanges, createCameraRelay } from "./camera.ts";
import { createApp, serveOnPort } from "./app.ts";

// Shared, so the hubs and printers are only connected to once, while a page is open
const sensors$ = combineSensors(
  tapoSensors$,
  amsSensors(rememberPrinters(printerAnnouncements()), { readAccessCode })
).pipe(shareReplay({ refCount: true, bufferSize: 1 }));

const { listen } = createApp({
  settings$,
  sensorReadings$: sensorReadings(
    sensors$,
    settings$.pipe(
      map((settings) => settings.sensors),
      distinctUntilChanged<SensorSetting[]>(isDeepStrictEqual)
    )
  ),
  sensorOptions$: sensorOptions(sensors$),
  cameraRelay: createCameraRelay(cameraConfigChanges(settings$)),
  updateSettings,
});

serveOnPort(settings$, listen).subscribe((port) => {
  console.log(
    `You can now peep at extrusions over at: http://localhost:${port}`
  );
  console.log(`Your settings are in ${SETTINGS_FILE}`);
});
