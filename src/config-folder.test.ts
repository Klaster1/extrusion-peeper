import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "path";
import { configFolder } from "./config-folder.ts";

describe("configFolder", () => {
  const home = join("home", "bob");

  it("is the usual folder of each OS", () => {
    assert.equal(
      configFolder("win32", {}, home),
      join(home, "AppData", "Roaming")
    );
    assert.equal(
      configFolder("darwin", {}, home),
      join(home, "Library", "Application Support")
    );
    assert.equal(configFolder("linux", {}, home), join(home, ".config"));
  });

  it("follows a moved folder", () => {
    assert.equal(configFolder("win32", { APPDATA: "moved" }, home), "moved");
    assert.equal(
      configFolder("linux", { XDG_CONFIG_HOME: "moved" }, home),
      "moved"
    );
  });
});
