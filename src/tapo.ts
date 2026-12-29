import {
  firstValueFrom,
  of,
  retry,
  skip,
  startWith,
  switchMap,
  take,
  throwError,
} from "rxjs";
import {
  refreshTapoToken,
  tapoFullCredentials$,
  tapoToken$,
} from "./credentials.ts";
import { listDevices, loginDevice, TapoTokenExpiredError } from "./tapo-api.ts";
import type { TapoCredentials } from "./credentials.ts";
import { createSensorReader, pollSensors, toSensors } from "./sensors.ts";

const listDevices$ = tapoToken$.pipe(
  take(1),
  switchMap((token) => listDevices(token)),
  retry({
    count: 1,
    delay: (e) => {
      if (!(e instanceof TapoTokenExpiredError)) {
        return throwError(() => e);
      }
      refreshTapoToken();
      // The first value is the replayed stale token
      return tapoToken$.pipe(skip(1), take(1));
    },
  })
);

const connectHubs = async (credentials: TapoCredentials) => {
  const devices = await firstValueFrom(listDevices$);
  const hubs = devices.filter(
    (device) => device.deviceType === "SMART.TAPOHUB"
  );
  return Promise.all(
    hubs.map((hub) => loginDevice(credentials.login, credentials.password, hub))
  );
};

export const tapoSensors$ = toSensors(
  tapoFullCredentials$.pipe(
    switchMap((credentials) =>
      credentials
        ? pollSensors(createSensorReader(() => connectHubs(credentials)))
        : of([])
    ),
    // Shows the readouts with dashes until the first read
    startWith([])
  )
);
