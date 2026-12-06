import { version } from "../package.json";

/**
 * The version of this wallet, from package.json at build time. A test keeps it equal to the one in
 * src-tauri/tauri.conf.json and src-tauri/Cargo.toml, which name the installed app.
 */
export const APP_VERSION: string = version;
