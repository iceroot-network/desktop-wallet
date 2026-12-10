//! The IceRoot SDK as a Tauri 2 plugin, for the desktop and mobile wallets.
//!
//! The plugin is the native implementation of the SDK's TypeScript interface: the application's
//! webview imports `@iceroot-network/sdk/tauri` instead of `@iceroot-network/sdk`, and the same
//! calls run here, in Rust, instead of in WebAssembly inside the webview. It carries the parts of
//! the SDK that need no node: the recovery phrase, the keystore, the vote library and the
//! ownership proofs of Solar addresses.
//!
//! - **Keys stay in Rust.** The Solar keys of ownership proofs are held by the plugin; the webview
//!   holds opaque numbers and receives public keys, addresses and signatures only. Keys are held
//!   for the webview that opened them, and wiped when it releases them, when it loads another page
//!   and when its window closes (the window it was in when it last opened a key).
//! - **One implementation.** Arguments are read and answers written by `iceroot-sdk-bindings`,
//!   the code the WebAssembly module uses, and every vote selection, keystore and proof comes from
//!   the SDK's crates.
//!
//! # Use
//!
//! ```no_run
//! fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
//!     // In the application: tauri::Builder::default().plugin(tauri_plugin_iceroot::init())
//!     builder.plugin(tauri_plugin_iceroot::init())
//! }
//! ```
//!
//! The application's capability grants the plugin's commands with the permission
//! `iceroot:default`:
//!
//! ```json
//! {
//!   "identifier": "main",
//!   "windows": ["main"],
//!   "permissions": ["iceroot:default"]
//! }
//! ```

use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent, Runtime, WindowEvent};

// On Windows the node's key file crate is the one in `windows/heartwood-keystore` (its sources, unchanged,
// less the Unix file module); under this name the code that writes the key files is the same on every platform.
#[cfg(windows)]
extern crate iceroot_heartwood_keystore_windows as heartwood_keystore;

mod codec;
mod commands;
mod error;
mod id;
#[cfg(test)]
mod id_commands_tests;
mod link;
mod state;
mod validator_keys;
mod wallet;

/// Where an application keeps the profiles its wallets are saved under. Registered with
/// [`init_with_source`], it makes every command that takes a profile take a profile id instead:
/// the relay, the indexer and the chain pin are what the application saved, never what the page
/// says. `data_dir` is the application's data directory.
pub trait ProfileSource: Send + Sync + 'static {
    /// The profile (JSON, as `profile_capabilities` takes it) saved under `id`, or none.
    fn profile(&self, data_dir: Option<&std::path::Path>, id: &str) -> Option<String>;

    /// Called when a webview session ends (page load, destroyed window, or native [`lock_all`]).
    /// Not called on `wallet_lock` so wallet-key-only resets keep the profile vault unlocked.
    fn on_session_end(&self) {}

    /// The folder the validator key files are written to, when the application names one (an
    /// absolute path of its own: never one the page sends). Without one it is
    /// `iceroot-validator-keys` in the home folder.
    fn validator_keys_folder(&self) -> Option<std::path::PathBuf> {
        None
    }
}

pub use crate::codec::{Secret, SecretText};
pub use crate::error::{Error, Result};
pub use crate::id::KeyInfo;
pub use crate::state::Iceroot;
pub use iceroot_sdk::keystore::Error as KeystoreError;
pub use iceroot_sdk::keystore::vault::{self as vault_crypto, VaultKey};
pub use iceroot_sdk_bindings::id::wallet::Sealed;
pub use zeroize::Zeroizing;

async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|error| Error::argument(format!("the call did not complete: {error}")))?
}

fn resolve_for_webview<R: Runtime>(
    state: &Iceroot,
    webview: &tauri::Webview<R>,
    profile_id: &str,
) -> Result<iceroot_sdk::Profile> {
    let dir = webview.path().app_data_dir().ok();
    state.resolve(dir.as_deref(), profile_id)
}

/// Validates a new password against the wallet policy (at least 12 characters, valid UTF-8,
/// within the keystore byte cap). Host-only helper, not exposed as a Tauri command.
pub fn validate_new_password(password: &Secret) -> Result<()> {
    wallet::validate_new_password(password)
}

/// Seals a held recovery phrase under a native host-provided `password` for `profile_id`,
/// spending the held phrase on success. Host-only helper, not exposed as a Tauri command.
pub async fn seal_held_phrase<R: Runtime>(
    webview: &tauri::Webview<R>,
    profile_id: &str,
    phrase: u64,
    password: Zeroizing<Vec<u8>>,
) -> Result<Sealed> {
    let state = webview.state::<Iceroot>();
    let page = state.page(webview.label(), webview.window().label());
    let profile = resolve_for_webview(&state, webview, profile_id)?;
    let mnemonic = state.copy_phrase(&page.label, phrase)?;
    let sealed =
        run_blocking(move || wallet::seal(&profile, &mnemonic, &Secret::from_zeroizing(password)))
            .await?;
    let delivered = state.deliver(&page, sealed)?;
    state.drop_phrase(&page.label, phrase);
    Ok(delivered)
}

/// Seals a holder-typed recovery phrase under a native host-provided `password` for `profile_id`.
/// Host-only helper, not exposed as a Tauri command.
pub async fn seal_typed_phrase<R: Runtime>(
    webview: &tauri::Webview<R>,
    profile_id: &str,
    phrase: Secret,
    password: Zeroizing<Vec<u8>>,
) -> Result<Sealed> {
    let state = webview.state::<Iceroot>();
    let page = state.page(webview.label(), webview.window().label());
    let profile = resolve_for_webview(&state, webview, profile_id)?;
    let sealed = run_blocking(move || {
        wallet::seal_typed(&profile, phrase, &Secret::from_zeroizing(password))
    })
    .await?;
    state.deliver(&page, sealed)
}

/// Unlocks the signing key at `index` from `keystore` under a host-provided `password`, verifies
/// it matches `address`, and holds it for `webview`. Host-only helper, not exposed as a command.
pub async fn unlock_keystore_key<R: Runtime>(
    webview: &tauri::Webview<R>,
    profile_id: &str,
    keystore: String,
    password: Zeroizing<Vec<u8>>,
    index: u32,
    address: String,
) -> Result<KeyInfo> {
    let state = webview.state::<Iceroot>();
    let page = state.page(webview.label(), webview.window().label());
    let profile = resolve_for_webview(&state, webview, profile_id)?;
    let for_key = profile.clone();
    let key = run_blocking(move || {
        wallet::derive(
            &for_key,
            &keystore,
            Secret::from_zeroizing(password),
            index,
            &address,
        )
    })
    .await?;
    wallet::hold(&state, &page, key, &profile)
}

/// Reveals the recovery phrase of `keystore` under a host-provided `password` after verifying
/// `index` and `address`, subject to session lock delivery checks. Host-only helper.
pub async fn reveal_keystore_phrase<R: Runtime>(
    webview: &tauri::Webview<R>,
    profile_id: &str,
    keystore: String,
    password: Zeroizing<Vec<u8>>,
    index: u32,
    address: String,
) -> Result<SecretText> {
    let state = webview.state::<Iceroot>();
    let page = state.page(webview.label(), webview.window().label());
    let profile = resolve_for_webview(&state, webview, profile_id)?;
    let words = run_blocking(move || {
        wallet::reveal(
            &profile,
            &keystore,
            Secret::from_zeroizing(password),
            index,
            &address,
        )
    })
    .await?;
    state.deliver(&page, words)
}

/// Re-seals `keystore` from `old_password` to `new_password` under the desktop policy (never
/// weaker) and verifies the reopened keystore yields the same address. Host-only helper.
pub async fn change_keystore_password<R: Runtime>(
    webview: &tauri::Webview<R>,
    profile_id: &str,
    keystore: String,
    old_password: Zeroizing<Vec<u8>>,
    new_password: Zeroizing<Vec<u8>>,
) -> Result<Sealed> {
    let state = webview.state::<Iceroot>();
    let profile = resolve_for_webview(&state, webview, profile_id)?;
    run_blocking(move || {
        wallet::change_password(
            &profile,
            &keystore,
            Secret::from_zeroizing(old_password),
            Secret::from_zeroizing(new_password),
        )
    })
    .await
}

/// Synchronous host helper for re-sealing a keystore given a resolved profile JSON.
pub fn change_keystore_password_for_profile(
    profile_json: &str,
    keystore: &str,
    old_password: Zeroizing<Vec<u8>>,
    new_password: Zeroizing<Vec<u8>>,
) -> Result<Sealed> {
    let profile = iceroot_sdk_bindings::profile::from_json(profile_json)?;
    wallet::change_password(
        &profile,
        keystore,
        Secret::from_zeroizing(old_password),
        Secret::from_zeroizing(new_password),
    )
}

/// Synchronous host helper for checking whether `password` opens `keystore` to `address` at
/// `index`, dropping any derived key immediately without holding it.
pub fn check_keystore_password_for_profile(
    profile_json: &str,
    keystore: &str,
    password: Zeroizing<Vec<u8>>,
    index: u32,
    address: &str,
) -> Result<bool> {
    let profile = iceroot_sdk_bindings::profile::from_json(profile_json)?;
    match wallet::derive(
        &profile,
        keystore,
        Secret::from_zeroizing(password),
        index,
        address,
    ) {
        Ok(key) => {
            drop(key);
            Ok(true)
        }
        Err(error) if error.code() == "WrongPasswordOrCorrupt" => Ok(false),
        Err(error) => Err(error),
    }
}

/// Synchronous host helper for sealing a typed recovery phrase given a resolved profile JSON.
pub fn seal_typed_for_profile(
    profile_json: &str,
    phrase: Secret,
    password: Zeroizing<Vec<u8>>,
) -> Result<Sealed> {
    let profile = iceroot_sdk_bindings::profile::from_json(profile_json)?;
    wallet::seal_typed(&profile, phrase, &Secret::from_zeroizing(password))
}

/// Locks wallet keys, drafts, signed transactions, and held phrases for `webview` without ending
/// the profile vault session. Returns the new lock generation.
pub fn lock_webview<R: Runtime>(webview: &tauri::Webview<R>) -> u64 {
    webview
        .try_state::<Iceroot>()
        .map_or(0, |state| state.lock_wallets(webview.label()))
}

/// Locks every wallet of the application from native code: each key, draft, signed transaction and
/// held phrase of every webview is wiped before this returns, and the lock generation of each
/// moves on, so a send or a reveal still working is refused after it. It is the same lock the
/// `wallet_lock` command runs, for the platform's own lifecycle code (a phone going to the
/// background) that cannot count on the webview to run script. A call before the plugin is set up
/// does nothing. It is not a command: no page can call it.
pub fn lock_all<R: Runtime, M: Manager<R>>(app: &M) {
    if let Some(state) = app.try_state::<Iceroot>() {
        state.lock_all();
    }
}

/// The plugin's commands.
macro_rules! handler {
    ($($seam:path),* $(,)?) => {
        tauri::generate_handler![
            commands::version,
            commands::profile_capabilities,
            commands::phrase_generate,
            commands::phrase_check,
            commands::vote_call,
            commands::keystore_encrypt,
            commands::keystore_decrypt,
            commands::keystore_inspect,
            commands::keystore_change_password,
            commands::keystore_reencrypt,
            commands::keystore_armor,
            commands::keystore_dearmor,
            commands::keystore_check_params,
            commands::keystore_is_weaker,
            commands::id_key_from_phrase,
            commands::id_key_unlock,
            commands::id_key_info,
            commands::id_key_release,
            commands::id_account_signer,
            commands::wallet_lock,
            commands::wallet_phrase_new,
            commands::wallet_phrase_words,
            commands::wallet_phrase_discard,
            commands::wallet_seal_new,
            commands::wallet_seal_typed,
            commands::wallet_unlock,
            commands::wallet_reveal,
            commands::wallet_export,
            commands::wallet_restore,
            commands::id_link_open,
            commands::id_link_close,
            commands::id_pending_nonce,
            commands::id_draft_transfer,
            commands::id_draft_asset_transfer,
            commands::id_draft_asset_create,
            commands::id_draft_asset_metadata_update,
            commands::id_draft_authority_propose,
            commands::id_draft_authority_accept,
            commands::id_draft_authority_cancel,
            commands::id_draft_authority_renounce,
            commands::id_draft_burn_asset,
            commands::id_draft_asset_exit,
            commands::id_draft_time_lock_transfer,
            commands::id_draft_time_lock_claim,
            commands::id_draft_htlc_lock,
            commands::id_draft_htlc_claim,
            commands::id_draft_htlc_refund,
            commands::id_draft_swap,
            commands::id_draft_second_key_register,
            commands::id_draft_key_rotate,
            commands::id_draft_multisig_register,
            commands::id_draft_offer,
            commands::id_offer_sign,
            commands::id_offer_read,
            commands::id_check_time_lock_minimum,
            commands::id_check_htlc_expiry,
            commands::id_check_offer_expiry,
            commands::id_check_burn_minimum,
            commands::id_htlc_secret_new,
            commands::id_htlc_hash_lock,
            commands::id_draft_burn,
            commands::id_draft_vote,
            commands::id_draft_name_register,
            commands::id_draft_name_claim,
            commands::id_draft_name_authorization,
            commands::id_validator_keys_new,
            commands::id_validator_keys_save,
            commands::id_validator_keys_release,
            commands::id_name_authorization_sign,
            commands::id_draft_sign,
            commands::id_draft_release,
            commands::id_signed_submit,
            commands::id_signed_release,
            commands::id_amount_parse,
            commands::id_amount_format,
            #[cfg(desktop)]
            commands::id_draft_validator_resign,
            #[cfg(desktop)]
            commands::id_draft_share_declare,
            #[cfg(desktop)]
            commands::id_draft_validator_register,
            #[cfg(desktop)]
            commands::id_draft_validator_update,
            #[cfg(desktop)]
            commands::id_draft_validator_register_files,
            $($seam,)*
        ]
    };
}

/// The plugin, named `iceroot`: register it with `tauri::Builder::plugin`. Commands that take a
/// profile take its JSON.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    plugin(None)
}

/// The plugin with a [`ProfileSource`]: commands that take a profile take a profile id the source
/// resolves.
pub fn init_with_source<R: Runtime>(source: impl ProfileSource) -> TauriPlugin<R> {
    plugin(Some(Box::new(source)))
}

fn plugin<R: Runtime>(source: Option<Box<dyn ProfileSource>>) -> TauriPlugin<R> {
    let builder = Builder::new("iceroot");
    let builder = builder.invoke_handler(handler!());
    builder
        .setup(move |app, _api| {
            app.manage(Iceroot::new(source));
            Ok(())
        })
        // A page that starts loading in a webview drops everything the previous page held there.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started
                && let Some(state) = webview.try_state::<Iceroot>()
            {
                state.clear(webview.label());
            }
        })
        // A destroyed window drops everything its webviews held: the webview with its label and
        // any other webview recorded in it (a multi-webview window).
        .on_event(|app, event| {
            if let RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } = event
                && let Some(state) = app.try_state::<Iceroot>()
            {
                state.clear_window(label);
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    /// The default permission set lets a page seal a phrase in a keystore, never read the
    /// recovery phrase out of one: an application that shows the phrase grants `keystore_decrypt`
    /// itself.
    #[test]
    fn the_default_permission_set_never_hands_the_page_a_phrase_from_a_keystore() {
        let default = include_str!("../permissions/default.toml");
        assert!(default.contains("\"allow-keystore-encrypt\""));
        assert!(!default.contains("\"allow-keystore-decrypt\""));
        let reference = include_str!("../permissions/autogenerated/reference.md");
        assert!(reference.contains("`iceroot:allow-keystore-decrypt`"));
    }
}
