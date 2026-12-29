// Builds dist/extrusion-peeper-windows.zip: the app with Node.js, FFmpeg and
// its other dependencies, so there's nothing to install.
import { execFileSync } from "child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const FOLDER = join(DIST, "Extrusion Peeper");
const APP = join(FOLDER, "app");
const LAUNCHER = "Extrusion Peeper.cmd";
const ZIP = join(DIST, "extrusion-peeper-windows.zip");

// The zip has the Node.js that runs this script
const wanted = readFileSync(join(ROOT, ".node-version"), "utf-8").trim();
if (process.platform !== "win32" || process.versions.node !== wanted) {
  throw new Error(`Run this on Windows with Node.js ${wanted}.`);
}

rmSync(DIST, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });

for (const file of ["package.json", "package-lock.json", ".npmrc"]) {
  copyFileSync(join(ROOT, file), join(APP, file));
}
// npm is a script on Windows, which only a shell can start
execFileSync("npm ci --omit=dev --no-audit --no-fund", {
  cwd: APP,
  shell: true,
  stdio: "inherit",
  windowsHide: true,
});
cpSync(join(ROOT, "src"), join(APP, "src"), {
  recursive: true,
  filter: (file) => !/\.test\.[jt]s$|fakes\.js$|test-helpers\.ts$/.test(file),
});

copyFileSync(process.execPath, join(FOLDER, "node.exe"));
copyFileSync(
  join(dirname(process.execPath), "LICENSE"),
  join(FOLDER, "node.exe.LICENSE")
);
copyFileSync(join(ROOT, "LICENSE"), join(FOLDER, "LICENSE"));
// cmd needs Windows line endings, whatever Git checked out
writeFileSync(
  join(FOLDER, LAUNCHER),
  readFileSync(join(import.meta.dirname, LAUNCHER), "utf-8").replace(
    /\r?\n/g,
    "\r\n"
  )
);

// The tar in Windows writes zips, unlike the one in Git's shell
execFileSync(
  join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"),
  ["-a", "-c", "-f", ZIP, "-C", DIST, "Extrusion Peeper"],
  { stdio: "inherit", windowsHide: true }
);
console.log(`${ZIP}: ${Math.round(statSync(ZIP).size / 1e6)} MB`);
