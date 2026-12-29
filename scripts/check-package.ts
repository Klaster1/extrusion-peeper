// Unpacks the zip like a user would and starts it, with its own settings and
// without the Node.js and npm of this computer.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { createServer, type AddressInfo } from "net";
import { tmpdir } from "os";
import { join } from "path";
import { setTimeout as delay } from "timers/promises";

const START_TIMEOUT_MS = 30_000;
const SYSTEM32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const ZIP = join(
  import.meta.dirname,
  "..",
  "dist",
  "extrusion-peeper-windows.zip"
);

const freePort = async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const temp = mkdtempSync(join(tmpdir(), "peeper package "));
const folder = join(temp, "Extrusion Peeper");
const settingsFolder = join(temp, "AppData", "ExtrusionPeeper");
const port = await freePort();
mkdirSync(settingsFolder, { recursive: true });
writeFileSync(join(settingsFolder, "settings.json"), JSON.stringify({ port }));

execFileSync(join(SYSTEM32, "tar.exe"), ["-x", "-f", ZIP, "-C", temp], {
  windowsHide: true,
});

let output = "";
const app = spawn(
  join(SYSTEM32, "cmd.exe"),
  // cmd drops the outer quotes and keeps the ones around the path
  ["/d", "/s", "/c", `""${join(folder, "Extrusion Peeper.cmd")}""`],
  {
    cwd: temp,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: SYSTEM32,
      APPDATA: join(temp, "AppData"),
      USERPROFILE: temp,
      TEMP: temp,
    },
    windowsHide: true,
    windowsVerbatimArguments: true,
  }
);
app.stdout.on("data", (data) => (output += data));
app.stderr.on("data", (data) => (output += data));

try {
  const url = `http://localhost:${port}`;
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!output.includes(url)) {
    assert.ok(Date.now() < deadline, "The app didn't start.");
    assert.ok(!output.includes("has stopped"), "The app stopped.");
    await delay(100);
  }
  for (const path of ["/", "/client/page.js", "/vendor/dseg/css/dseg.css"]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200, `${path} is missing.`);
    await response.arrayBuffer();
  }
  const ffmpeg = join(folder, "app/node_modules/ffmpeg-static/ffmpeg.exe");
  assert.match(
    execFileSync(ffmpeg, ["-version"], { windowsHide: true }).toString(),
    /^ffmpeg version/
  );
  assert.ok(!existsSync(join(folder, "app", "settings.json")));
  console.log("The packaged app starts and serves the page.");
} catch (error) {
  console.error(`Output of the app:\n${output}`);
  throw error;
} finally {
  // Also ends the Node.js that cmd started
  execFileSync(
    join(SYSTEM32, "taskkill.exe"),
    ["/pid", String(app.pid), "/t", "/f"],
    { windowsHide: true, stdio: "ignore" }
  );
  rmSync(temp, { recursive: true, force: true, maxRetries: 20 });
}
