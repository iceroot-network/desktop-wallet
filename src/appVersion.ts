import { version } from "../package.json";

/**
 * The version of this wallet, from package.json at build time. A test keeps it equal to the one in
 * src-tauri/tauri.conf.json and src-tauri/Cargo.toml, which name the installed app.
 *
 * Decision: the desktop app performs a read-only check for newer stable release tags and opens the
 * official downloads page in the system browser for manual download and verification. Automatic
 * downloading and self-updating remain intentionally disabled.
 */
export const APP_VERSION: string = version;
