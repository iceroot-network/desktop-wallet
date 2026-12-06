import { version } from "../package.json";

/**
 * The version of this wallet, from package.json at build time. A test keeps it equal to the one in
 * src-tauri/tauri.conf.json and src-tauri/Cargo.toml, which name the installed app.
 *
 * Decision: this version is for the holder to read. A signed updater (the app checking for and
 * installing a newer build itself) is deferred; a new version is a new download for now.
 */
export const APP_VERSION: string = version;
