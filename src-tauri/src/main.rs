#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> Result<(), &'static str> {
    let _instance = iceroot_wallet_lib::lock_instance()?;
    iceroot_wallet_lib::run();
    Ok(())
}
