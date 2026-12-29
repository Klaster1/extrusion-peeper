import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { readAccessCode, slicerConfigs } from "./slicer.ts";

describe("slicerConfigs", () => {
  const home = join("home", "bob");

  it("looks in the config folder of each OS, in Orca Slicer first", () => {
    const appData = join(home, "AppData", "Roaming");
    assert.deepEqual(slicerConfigs("win32", {}, home), [
      join(appData, "OrcaSlicer", "OrcaSlicer.conf"),
      join(appData, "BambuStudio", "BambuStudio.conf"),
    ]);
    assert.equal(
      slicerConfigs("darwin", {}, home)[0],
      join(
        home,
        "Library",
        "Application Support",
        "OrcaSlicer",
        "OrcaSlicer.conf"
      )
    );
    assert.equal(
      slicerConfigs("linux", {}, home)[0],
      join(home, ".config", "OrcaSlicer", "OrcaSlicer.conf")
    );
  });

  it("follows a moved config folder", () => {
    assert.equal(
      slicerConfigs("win32", { APPDATA: "moved" }, home)[0],
      join("moved", "OrcaSlicer", "OrcaSlicer.conf")
    );
    assert.equal(
      slicerConfigs("linux", { XDG_CONFIG_HOME: "moved" }, home)[0],
      join("moved", "OrcaSlicer", "OrcaSlicer.conf")
    );
  });
});

describe("readAccessCode", () => {
  let folder: string;
  const config = async (name: string, content: unknown) => {
    const file = join(folder, name);
    // The checksum line follows the JSON in the slicers' own files
    await fs.writeFile(
      file,
      `${JSON.stringify(content, null, 4)}\r\n# MD5 checksum 0123456789ABCDEF\r\n`
    );
    return file;
  };

  before(async () => {
    folder = await fs.mkdtemp(join(tmpdir(), "peeper-slicer-"));
  });
  after(() => fs.rm(folder, { recursive: true }));

  it("reads the printer's code, ignoring the checksum after the JSON", async () => {
    const file = await config("plain.conf", {
      app: { language: "en" },
      access_code: { A: "11111111", B: "22222222" },
    });

    assert.equal(await readAccessCode("B", [file]), "22222222");
  });

  it("prefers the code the user typed in", async () => {
    const file = await config("typed.conf", {
      access_code: { A: "11111111" },
      user_access_code: { A: "33333333" },
    });

    assert.equal(await readAccessCode("A", [file]), "33333333");
  });

  it("falls back to the next slicer", async () => {
    const orca = await config("orca.conf", { access_code: { B: "22222222" } });
    const studio = await config("studio.conf", {
      access_code: { A: "11111111" },
    });
    const missing = join(folder, "missing.conf");

    assert.equal(
      await readAccessCode("A", [missing, orca, studio]),
      "11111111"
    );
  });

  it("skips a config it can't read, without printing its content", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const broken = join(folder, "broken.conf");
    await fs.writeFile(broken, `{ "access_code": { "A": "11111111", }`);

    assert.equal(await readAccessCode("A", [broken]), undefined);
    assert.equal(log.mock.callCount(), 1);
    assert.doesNotMatch(log.mock.calls[0].arguments.join(" "), /11111111/);
  });

  it("has no code for an unknown printer", async () => {
    const file = await config("other.conf", { access_code: { B: "22222222" } });

    assert.equal(await readAccessCode("A", [file]), undefined);
  });
});
