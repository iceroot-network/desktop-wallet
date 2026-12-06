fn main() {
    common_controls_for_tests();
    tauri_build::build()
}

// On Windows the wallet's native confirmation dialog needs Common Controls version 6, which an
// application gets from its manifest. The app's own manifest comes from tauri_build and reaches the
// program only; a test program has none, and fails to start with 0xC0000139 once it links the dialog.
// So the test programs carry the same dependency: the linker writes a manifest of it, with no file.
#[cfg(not(unix))]
fn common_controls_for_tests() {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    }
}

#[cfg(unix)]
fn common_controls_for_tests() {}
