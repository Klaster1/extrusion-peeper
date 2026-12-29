import { homedir } from "os";
import { join } from "path";

/** The folder where the OS keeps the settings of the user's apps. */
export const configFolder = (
  platform = process.platform,
  env = process.env,
  home = homedir()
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
