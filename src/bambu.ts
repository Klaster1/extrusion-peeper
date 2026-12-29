import { createSocket } from "dgram";
import { readFileSync } from "fs";
import { join } from "path";
import mqtt, { type IClientOptions } from "mqtt";
import {
  catchError,
  concat,
  defer,
  distinctUntilChanged,
  EMPTY,
  groupBy,
  map,
  mergeMap,
  Observable,
  of,
  scan,
  startWith,
  switchMap,
  tap,
  timer,
} from "rxjs";
import type { ConnectionOptions } from "tls";
import { isDeepStrictEqual } from "util";
import * as z from "zod/v4";
import type { Sensor } from "./sensors.ts";

const ANNOUNCEMENT_PORT = 2021;
const RECONNECT_DELAY_MS = 30_000;

export type Printer = { serial: string; name: string; host: string };

/** Reads the SSDP message that Bambu printers broadcast every few seconds. */
export const parseAnnouncement = (message: string): Printer | undefined => {
  const headers = new Map(
    message.split(/\r?\n/).map((line) => {
      const [name, ...value] = line.split(":");
      return [name.trim().toLowerCase(), value.join(":").trim()];
    })
  );
  const serial = headers.get("usn");
  const host = headers.get("location");
  if (
    !headers.get("nt")?.startsWith("urn:bambulab-com:device:3dprinter") ||
    !serial ||
    !host
  ) {
    return;
  }
  return {
    serial,
    host,
    name: headers.get("devname.bambu.com") || "Printer",
  };
};

/** Emits a printer each time one on the network announces itself. */
export const printerAnnouncements = (port = ANNOUNCEMENT_PORT) =>
  new Observable<Printer>((subscriber) => {
    // The slicer listens on the same port
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    socket.on("error", (error) => subscriber.error(error));
    socket.on("message", (message) => {
      const printer = parseAnnouncement(message.toString());
      if (printer) {
        subscriber.next(printer);
      }
    });
    socket.bind(port);
    return () => socket.close();
  });

/**
 * Starts with the printers seen by earlier subscribers, so a reloaded page
 * doesn't wait for the next announcement.
 */
export const rememberPrinters = (printers$: Observable<Printer>) => {
  const seen = new Map<string, Printer>();
  return defer(() =>
    concat(
      of(...seen.values()),
      printers$.pipe(tap((printer) => seen.set(printer.serial, printer)))
    )
  );
};

type ReportOptions = IClientOptions &
  Pick<ConnectionOptions, "checkServerIdentity">;

/**
 * Makes sure that the access code only goes to the printer it's for. Its
 * certificate is issued to its serial number, not to its address.
 */
export const printerTls = (
  serial: string,
  ca = readFileSync(join(import.meta.dirname, "bambu-ca.pem"))
): ReportOptions => ({
  protocol: "mqtts",
  port: 8883,
  ca,
  checkServerIdentity: (_host, { subject }) =>
    subject.CN === serial
      ? undefined
      : new Error(`The certificate doesn't belong to printer ${serial}.`),
});

/**
 * Emits the printer's status reports: all of it first, then what changes. Only
 * ever asks for the status. Fails when the connection closes.
 */
export const printerReports = (
  { serial, host }: Printer,
  accessCode: string,
  options: ReportOptions = printerTls(serial)
) =>
  new Observable<Buffer>((subscriber) => {
    const client = mqtt.connect({
      host,
      username: "bblp",
      password: accessCode,
      connectTimeout: 10_000,
      keepalive: 30,
      reconnectPeriod: 0,
      ...options,
    });
    client.on("connect", () => {
      client.subscribe(`device/${serial}/report`, (error) => {
        if (error) {
          subscriber.error(error);
          return;
        }
        client.publish(
          `device/${serial}/request`,
          JSON.stringify({ pushing: { command: "pushall", sequence_id: "1" } })
        );
      });
    });
    client.on("message", (_topic, payload) => subscriber.next(payload));
    client.on("error", (error) => subscriber.error(error));
    client.on("close", () =>
      subscriber.error(new Error("The printer closed the connection."))
    );
    return () => {
      client.end(true);
    };
  });

export type AmsUnit = {
  id: number;
  temperature: number | null;
  humidity: number | null;
  online: boolean;
};

const numeric = z.string().pipe(z.coerce.number());

const ReportSchema = z.object({
  print: z.object({
    ams: z.object({
      // A hexadecimal mask of the connected units
      ams_exist_bits: z.string().optional(),
      ams: z
        .array(
          z.object({
            id: numeric,
            temp: numeric.optional(),
            // "humidity" is a 1 to 5 level, this is the percentage behind it
            humidity_raw: numeric.optional(),
          })
        )
        .optional(),
    }),
  }),
});

const parseReport = (payload: Buffer) => {
  try {
    return ReportSchema.safeParse(JSON.parse(payload.toString())).data?.print
      .ams;
  } catch {
    return;
  }
};

/** Applies a status report to the AMS units known so far. Most reports have no AMS in them. */
export const updateUnits = (units: AmsUnit[], payload: Buffer): AmsUnit[] => {
  const report = parseReport(payload);
  if (!report) {
    return units;
  }
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  for (const { id, temp, humidity_raw } of report.ams ?? []) {
    const known = byId.get(id);
    byId.set(id, {
      id,
      temperature: temp ?? known?.temperature ?? null,
      humidity: humidity_raw ?? known?.humidity ?? null,
      online: true,
    });
  }
  const connected = parseInt(report.ams_exist_bits ?? "", 16);
  return [...byId.values()].map((unit) =>
    // AMS HT units have IDs from 128 on, and other bits
    Number.isNaN(connected) || unit.id > 3
      ? unit
      : { ...unit, online: Boolean(connected & (1 << unit.id)) }
  );
};

const toSensor = (printer: Printer, unit: AmsUnit): Sensor => ({
  id: `${printer.serial}-ams-${unit.id}`,
  name:
    unit.id < 128
      ? `${printer.name} AMS ${unit.id + 1}`
      : `${printer.name} AMS HT ${unit.id - 127}`,
  temperature: unit.temperature,
  humidity: unit.humidity,
  online: unit.online,
  lowBattery: false,
});

export type AmsDependencies = {
  readAccessCode: (serial: string) => Promise<string | undefined>;
  connect?: (printer: Printer, accessCode: string) => Observable<Buffer>;
  reconnectDelayMs?: number;
};

/** The AMS units of one printer. They stay in the list, offline, while it's unreachable. */
const printerSensors = (
  printer: Printer,
  {
    readAccessCode,
    connect = printerReports,
    reconnectDelayMs = RECONNECT_DELAY_MS,
  }: AmsDependencies
): Observable<Sensor[]> =>
  // Reads the code on every attempt, as it may have been changed since
  defer(() => readAccessCode(printer.serial)).pipe(
    switchMap((accessCode) => {
      if (!accessCode) {
        console.error(
          `No AMS readings from ${printer.name}: Orca Slicer and Bambu Studio have no access code for it.`
        );
        return EMPTY;
      }
      return connect(printer, accessCode);
    }),
    map((report) => (units: AmsUnit[]) => updateUnits(units, report)),
    catchError((error, retried) => {
      console.error(`No AMS readings from ${printer.name}:`, error.message);
      return concat(
        of((units: AmsUnit[]) =>
          units.map((unit) => ({ ...unit, online: false }))
        ),
        timer(reconnectDelayMs).pipe(switchMap(() => retried))
      );
    }),
    scan((units, update) => update(units), [] as AmsUnit[]),
    map((units) => units.map((unit) => toSensor(printer, unit)))
  );

/** The temperature and humidity sensors in the AMS units of every announced printer. */
export const amsSensors = (
  printers$: Observable<Printer>,
  dependencies: AmsDependencies
): Observable<Sensor[]> =>
  printers$.pipe(
    groupBy((printer) => printer.serial),
    mergeMap((announcements$) =>
      announcements$.pipe(
        distinctUntilChanged<Printer>(isDeepStrictEqual),
        switchMap((printer) => printerSensors(printer, dependencies)),
        map((sensors) => ({ serial: announcements$.key, sensors }))
      )
    ),
    scan(
      (printers, { serial, sensors }) => new Map(printers).set(serial, sensors),
      new Map<string, Sensor[]>()
    ),
    map((printers) => [...printers.values()].flat()),
    catchError((error) => {
      console.error("Can't look for printers on the network:", error.message);
      return EMPTY;
    }),
    startWith([])
  );
