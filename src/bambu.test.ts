import { describe, it, mock, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "dgram";
import { createServer, type AddressInfo } from "net";
import { createServer as createTlsServer } from "tls";
import { Aedes } from "aedes";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { firstValueFrom, Observable, of, Subject } from "rxjs";
import {
  amsSensors,
  parseAnnouncement,
  printerAnnouncements,
  printerReports,
  printerTls,
  rememberPrinters,
  updateUnits,
  type AmsUnit,
  type Printer,
} from "./bambu.ts";
import { sensorReadings, type Sensor } from "./sensors.ts";
import { readAccessCode } from "./slicer.ts";
import type { SensorReading } from "./protocol.ts";
import { waitFor } from "./test-helpers.ts";

const PRINTER: Printer = { serial: "SERIAL1", name: "P1S", host: "127.0.0.1" };

const ANNOUNCEMENT = [
  "NOTIFY * HTTP/1.1",
  "HOST: 239.255.255.250:1900",
  "Server: UPnP/1.0",
  "Location: 192.168.1.50",
  "NT: urn:bambulab-com:device:3dprinter:1",
  "USN: SERIAL1",
  "DevModel.bambu.com: C12",
  "DevName.bambu.com: Bob: the printer",
  "",
  "",
].join("\r\n");

const report = (ams: object) =>
  Buffer.from(JSON.stringify({ print: { command: "push_status", ams } }));
const amsReport = (temp: string, humidity_raw: string, id = "0") =>
  report({ ams: [{ id, humidity: "2", temp, humidity_raw, tray: [] }] });

const unit = (overrides: Partial<AmsUnit> = {}): AmsUnit => ({
  id: 0,
  temperature: 21,
  humidity: 45,
  online: true,
  ...overrides,
});

// Self-signed for "SERIAL1" and only used here
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgHLr63+Kp5LB2Gao6
AYS02at38dm/Zg7EulfHcTi/zE6hRANCAAQZG6SVVktk70doNRVNWn+vlARuL/IL
lflGfgJ0uyt5P8c5WNDvb7+7bx+PiZkScnQ4otn+MaZzaWUfbcxfhcSb
-----END PRIVATE KEY-----`;
const TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBWTCCAQCgAwIBAgIUcHHdJO57K0JJcUOf29K7sQn645MwCgYIKoZIzj0EAwIw
EjEQMA4GA1UEAwwHU0VSSUFMMTAgFw0yNjEyMjkwODE1NDlaGA8yMTI2MTIwNTA4
MTU0OVowEjEQMA4GA1UEAwwHU0VSSUFMMTBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABBkbpJVWS2TvR2g1FU1af6+UBG4v8guV+UZ+AnS7K3k/xzlY0O9vv7tvH4+J
mRJydDii2f4xpnNpZR9tzF+FxJujMjAwMA8GA1UdEwEB/wQFMAMBAf8wHQYDVR0O
BBYEFMMnLOjGgrU8JqtLlG+GkjEhKKcQMAoGCCqGSM49BAMCA0cAMEQCIEORw62f
QtdZy6QXOqyhMQYlRDRViUL8oEUjyWnBVHnSAiBKiImYS9D4AHqCQJuP/aslZWW4
2qiGk8iP5nI/UOy0KQ==
-----END CERTIFICATE-----`;

/** A broker that answers "pushall" like a printer, and records what it got. */
const startPrinter = async (t: TestContext, { tls = false } = {}) => {
  const broker = await Aedes.createBroker();
  const logins: (string | undefined)[] = [];
  const requests: unknown[] = [];
  broker.authenticate = (_client, username, password, done) => {
    logins.push(`${username}:${password}`);
    done(null, password?.toString() === "12345678");
  };
  broker.on("publish", (packet, client) => {
    if (client && packet.topic === "device/SERIAL1/request") {
      requests.push(JSON.parse(packet.payload.toString()));
      send(amsReport("21.0", "45"));
    }
  });
  const send = (payload: Buffer) =>
    broker.publish(
      {
        cmd: "publish",
        topic: "device/SERIAL1/report",
        payload,
        qos: 0,
        retain: false,
        dup: false,
      },
      () => {}
    );
  const server = tls
    ? createTlsServer({ key: TEST_KEY, cert: TEST_CERTIFICATE }, broker.handle)
    : createServer(broker.handle);
  // A client that refuses the certificate drops the connection
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  t.after(() => {
    broker.close();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { broker, port, logins, requests, send };
};

describe("parseAnnouncement", () => {
  it("reads the serial number, name and address", () => {
    assert.deepEqual(parseAnnouncement(ANNOUNCEMENT), {
      serial: "SERIAL1",
      name: "Bob: the printer",
      host: "192.168.1.50",
    });
  });

  it("ignores other devices", () => {
    assert.equal(
      parseAnnouncement(ANNOUNCEMENT.replace(/NT: .*/, "NT: upnp:rootdevice")),
      undefined
    );
    assert.equal(parseAnnouncement("garbage"), undefined);
  });
});

describe("printerAnnouncements", () => {
  it("listens next to a slicer on the same port", async (t) => {
    const slicer = createSocket({ type: "udp4", reuseAddr: true });
    t.after(() => slicer.close());
    await new Promise<void>((resolve) => slicer.bind(0, resolve));

    const errors: unknown[] = [];
    const subscription = printerAnnouncements(slicer.address().port).subscribe({
      error: (error) => errors.push(error),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    subscription.unsubscribe();

    assert.deepEqual(errors, []);
  });

  it("emits announced printers and skips other messages", async (t) => {
    const probe = createSocket("udp4");
    await new Promise<void>((resolve) => probe.bind(0, resolve));
    const { port } = probe.address();
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const printers: Printer[] = [];
    const subscription = printerAnnouncements(port).subscribe((printer) =>
      printers.push(printer)
    );
    const sender = createSocket("udp4");
    const timer = setInterval(() => {
      sender.send("garbage", port, "127.0.0.1");
      sender.send(ANNOUNCEMENT, port, "127.0.0.1");
    }, 10);
    t.after(() => {
      clearInterval(timer);
      sender.close();
      subscription.unsubscribe();
    });

    await waitFor(() => printers.length > 0);
    assert.equal(printers[0].serial, "SERIAL1");
  });
});

describe("printerAnnouncements on a taken port", () => {
  it("fails instead of crashing the app", async (t) => {
    const other = createSocket("udp4");
    t.after(() => other.close());
    await new Promise<void>((resolve) => other.bind(0, resolve));

    await assert.rejects(
      firstValueFrom(printerAnnouncements(other.address().port)),
      /EADDRINUSE|EACCES/
    );
  });
});

describe("rememberPrinters", () => {
  it("replays the last address of each printer to later subscribers", () => {
    const announcements$ = new Subject<Printer>();
    const printers$ = rememberPrinters(announcements$);
    const first = printers$.subscribe();
    announcements$.next(PRINTER);
    announcements$.next({ ...PRINTER, host: "192.168.1.51" });
    first.unsubscribe();

    const seen: Printer[] = [];
    printers$.subscribe((printer) => seen.push(printer));

    assert.deepEqual(seen, [{ ...PRINTER, host: "192.168.1.51" }]);
  });
});

describe("printerReports", () => {
  it("asks for the full status once, then passes on every report", async (t) => {
    const printer = await startPrinter(t);
    const reports: string[] = [];
    const subscription = printerReports(PRINTER, "12345678", {
      protocol: "mqtt",
      port: printer.port,
    }).subscribe((payload) => reports.push(payload.toString()));
    t.after(() => subscription.unsubscribe());

    await waitFor(() => reports.length === 1);
    printer.send(amsReport("21.5", "44"));
    await waitFor(() => reports.length === 2);

    assert.deepEqual(printer.logins, ["bblp:12345678"]);
    assert.deepEqual(printer.requests, [
      { pushing: { command: "pushall", sequence_id: "1" } },
    ]);
    assert.match(reports[1], /21\.5/);
  });

  it("disconnects when unsubscribed", async (t) => {
    const { broker, port } = await startPrinter(t);
    const options = { protocol: "mqtt", port } as const;
    await firstValueFrom(printerReports(PRINTER, "12345678", options));

    await waitFor(() => broker.connectedClients === 0);
  });

  it("fails on a wrong access code", async (t) => {
    const { port } = await startPrinter(t);

    await assert.rejects(
      firstValueFrom(
        printerReports(PRINTER, "wrong", { protocol: "mqtt", port })
      ),
      /not authorized|bad username/i
    );
  });

  it("fails when the printer refuses to send reports", async (t) => {
    const { broker, port, requests } = await startPrinter(t);
    broker.authorizeSubscribe = (_client, _subscription, done) =>
      done(null, null);

    await assert.rejects(
      firstValueFrom(
        printerReports(PRINTER, "12345678", { protocol: "mqtt", port })
      )
    );
    assert.deepEqual(requests, []);
  });

  it("fails when the printer goes away", async (t) => {
    const { broker, port } = await startPrinter(t);
    const failure = new Promise<Error>((resolve) =>
      printerReports(PRINTER, "12345678", { protocol: "mqtt", port }).subscribe(
        { next: () => broker.close(), error: resolve }
      )
    );

    assert.match((await failure).message, /closed the connection/);
  });

  it("connects over TLS to the printer the certificate belongs to", async (t) => {
    const { port } = await startPrinter(t, { tls: true });
    const options = {
      ...printerTls("SERIAL1", Buffer.from(TEST_CERTIFICATE)),
      port,
    };

    await firstValueFrom(printerReports(PRINTER, "12345678", options));
  });

  it("doesn't send the access code to a different printer", async (t) => {
    const { port, logins } = await startPrinter(t, { tls: true });
    const options = {
      ...printerTls("SERIAL2", Buffer.from(TEST_CERTIFICATE)),
      port,
    };

    await assert.rejects(
      firstValueFrom(
        printerReports({ ...PRINTER, serial: "SERIAL2" }, "12345678", options)
      ),
      /doesn't belong to printer SERIAL2/
    );
    assert.deepEqual(logins, []);
  });

  it("doesn't send the access code to a certificate Bambu Lab didn't sign", async (t) => {
    const { port, logins } = await startPrinter(t, { tls: true });

    await assert.rejects(
      firstValueFrom(
        printerReports(PRINTER, "12345678", { ...printerTls("SERIAL1"), port })
      ),
      /self-signed/
    );
    assert.deepEqual(logins, []);
  });
});

describe("updateUnits", () => {
  it("reads the temperature and the humidity percentage", () => {
    assert.deepEqual(updateUnits([], amsReport("19.6", "49")), [
      unit({ temperature: 19.6, humidity: 49 }),
    ]);
  });

  it("keeps the readings through reports without them", () => {
    const units = [unit()];

    for (const payload of [
      Buffer.from(JSON.stringify({ print: { bed_temper: 60 } })),
      Buffer.from(JSON.stringify({ info: { command: "get_version" } })),
      Buffer.from("not JSON"),
      report({ tray_now: "1" }),
      report({ ams: [{ id: "0", tray: [] }] }),
    ]) {
      assert.deepEqual(updateUnits(units, payload), units);
    }
  });

  it("has no humidity when old firmware only sends the level", () => {
    assert.deepEqual(
      updateUnits(
        [],
        report({ ams: [{ id: "0", humidity: "4", temp: "22.0" }] })
      ),
      [unit({ temperature: 22, humidity: null })]
    );
  });

  it("updates one unit without touching the others", () => {
    const units = [unit(), unit({ id: 1, humidity: 20 })];

    assert.deepEqual(updateUnits(units, amsReport("23.0", "19", "1")), [
      unit(),
      unit({ id: 1, temperature: 23, humidity: 19 }),
    ]);
  });

  it("takes disconnected units offline and back", () => {
    const units = [unit(), unit({ id: 1 }), unit({ id: 128 })];

    const unplugged = updateUnits(units, report({ ams_exist_bits: "2" }));
    assert.deepEqual(
      unplugged.map(({ online }) => online),
      [false, true, true]
    );
    assert.deepEqual(
      updateUnits(unplugged, report({ ams_exist_bits: "3" })),
      units
    );
  });
});

describe("amsSensors", () => {
  const collect = (t: TestContext, sensors$: Observable<Sensor[]>) => {
    const lists: Sensor[][] = [];
    const subscription = sensors$.subscribe((list) => lists.push(list));
    t.after(() => subscription.unsubscribe());
    return lists;
  };

  const readAccessCode = async () => "12345678";

  it("lists the AMS units of every printer", async (t) => {
    const other = { serial: "SERIAL2", name: "X1C", host: "192.168.1.51" };
    const lists = collect(
      t,
      amsSensors(of(PRINTER, other), {
        readAccessCode,
        connect: ({ serial }) =>
          serial === "SERIAL1"
            ? of(amsReport("21.0", "45"))
            : of(amsReport("30.0", "10", "128")),
      })
    );
    await waitFor(() => lists.at(-1)?.length === 2);

    assert.deepEqual(lists[0], []);
    assert.deepEqual(lists.at(-1), [
      {
        id: "SERIAL1-ams-0",
        name: "P1S AMS 1",
        temperature: 21,
        humidity: 45,
        online: true,
        lowBattery: false,
      },
      {
        id: "SERIAL2-ams-128",
        name: "X1C AMS HT 1",
        temperature: 30,
        humidity: 10,
        online: true,
        lowBattery: false,
      },
    ]);
  });

  it("reconnects only when the printer's address changes", async (t) => {
    const printers$ = new Subject<Printer>();
    const connect = mock.fn(() => new Subject<Buffer>());
    collect(t, amsSensors(printers$, { readAccessCode, connect }));

    printers$.next(PRINTER);
    printers$.next({ ...PRINTER });
    await waitFor(() => connect.mock.callCount() === 1);
    printers$.next({ ...PRINTER, host: "192.168.1.51" });
    await waitFor(() => connect.mock.callCount() === 2);
  });

  it("shows the last readings offline until it reconnects with a fresh code", async (t) => {
    t.mock.method(console, "error", () => {});
    const connections: Subject<Buffer>[] = [];
    const codes = ["old", "new"];
    const used: string[] = [];
    const lists = collect(
      t,
      amsSensors(of(PRINTER), {
        readAccessCode: async () => codes.shift(),
        connect: (_printer, code) => {
          used.push(code);
          const connection = new Subject<Buffer>();
          connections.push(connection);
          return connection;
        },
        reconnectDelayMs: 50,
      })
    );

    await waitFor(() => connections.length === 1);
    connections[0].next(amsReport("21.0", "45"));
    connections[0].error(new Error("gone"));
    const [offline] = lists.at(-1)!;
    assert.equal(offline.online, false);
    assert.equal(offline.humidity, 45);

    await waitFor(() => connections.length === 2);
    connections[1].next(amsReport("22.0", "44"));
    const [online] = lists.at(-1)!;
    assert.equal(online.online, true);
    assert.equal(online.humidity, 44);
    assert.deepEqual(used, ["old", "new"]);
  });

  it("doesn't connect to a printer the slicers have no code for", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const connect = mock.fn(() => of(amsReport("21.0", "45")));
    const lists = collect(
      t,
      amsSensors(of(PRINTER), {
        readAccessCode: async () => undefined,
        connect,
      })
    );
    await waitFor(() => log.mock.callCount() === 1);

    assert.equal(connect.mock.callCount(), 0);
    assert.deepEqual(lists, [[]]);
  });

  it("leaves the other sensors working when it can't listen for printers", (t) => {
    t.mock.method(console, "error", () => {});
    const failing$ = new Observable<Printer>((subscriber) =>
      subscriber.error(new Error("EADDRINUSE"))
    );

    assert.deepEqual(collect(t, amsSensors(failing$, { readAccessCode })), [
      [],
    ]);
  });
});

describe("an AMS readout", () => {
  it("goes from an announced printer to the overlay, with the slicer's access code", async (t) => {
    t.mock.method(console, "error", () => {});
    const folder = await fs.mkdtemp(join(tmpdir(), "peeper-ams-"));
    t.after(() => fs.rm(folder, { recursive: true }));
    const config = join(folder, "OrcaSlicer.conf");
    await fs.writeFile(
      config,
      `${JSON.stringify({ access_code: { SERIAL1: "12345678" } })}\n# MD5 checksum 0\n`
    );
    const printer = await startPrinter(t);

    const readings: SensorReading[][] = [];
    const subscription = sensorReadings(
      amsSensors(of(PRINTER), {
        readAccessCode: (serial) => readAccessCode(serial, [config]),
        connect: (announced, code) =>
          printerReports(announced, code, {
            protocol: "mqtt",
            port: printer.port,
          }),
      }),
      of([
        {
          deviceId: "SERIAL1-ams-0",
          display: "humidity",
          label: "",
          icon: "ams",
        },
      ])
    ).subscribe((value) => readings.push(value));
    t.after(() => subscription.unsubscribe());

    const reading: SensorReading = {
      display: "humidity",
      label: "P1S AMS 1",
      icon: "ams",
      value: 45,
      online: true,
      lowBattery: false,
    };
    await waitFor(() => readings.at(-1)?.[0].value === 45);
    assert.deepEqual(readings.at(-1), [reading]);
    assert.deepEqual(printer.logins, ["bblp:12345678"]);

    printer.broker.close();
    await waitFor(() => readings.at(-1)?.[0].online === false);
    assert.deepEqual(readings.at(-1), [{ ...reading, online: false }]);
  });
});
