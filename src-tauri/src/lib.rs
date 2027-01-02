//! The desktop wallet's native side: the profile metadata file, the keystores and the node requests.
//!
//! Desktop only. `app-state.json` in the app data directory holds profiles, wallet references
//! (addresses, public keys, address indices and, on a phrase wallet above index 0, the first
//! address of its phrase), contacts, preferences and each profile's network setting, validated
//! field by field in both directions, so a stray field such as a phrase is refused. A wallet with
//! a password has its SDK keystore (the `irks:` text of the SDK's `armor`: the phrase encrypted by
//! the SDK under that password) in a file of its own under `keystores/` in the app's local data
//! directory. `save_keystore` checks both ids and the text form and never replaces a file. No
//! phrase, password or key is written by these commands.
//!
//! `node_request` sends node requests from Rust, so the webview's `connect-src` needs no node
//! origin. The page names the node's API address, the method, the target below it, two headers and
//! the body; the address must be an endpoint of a saved profile, or the target must be one of the
//! read-only probes the network picker uses before a profile exists. The client takes no proxy and
//! follows no redirect.
//!
//! `open_public_page` opens fixed HTTPS pages in the system browser. The webview sends only a
//! page name. Rust resolves it to a fixed address and passes that address to the opener crate.
//! No opener plugin is registered or granted to the page.
//!
//! Elsewhere: the browser wallet keeps the same kind of metadata in its extension storage and its
//! identity metadata next to the encrypted vault; the mobile wallet in its preferences, with the
//! hosted endpoint's token. Neither needs this file or these commands.

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use heartwood_primitives::hash::sha256;
use serde::{Deserialize, Serialize};
use tauri::Manager;

const STATE_FILE_NAME: &str = "app-state.json";
const UPGRADE_INDEX_BACKUP: &str = "pre-0.2.0.json";
const UPGRADE_VAULT_BACKUP: &str = "irvault.pre-0.2.0";
const VAULT_DIR_NAME: &str = "vaults";
const MAX_STATE_BYTES: u64 = 1_048_576;
const MAX_VAULT_BYTES: u64 = 2 * 1024 * 1024;
const VAULT_PAYLOAD_VERSION: u8 = 1;
const BACKOFF_THRESHOLD: u32 = 5;
const BACKOFF_CAP_SECS: u64 = 15;
const PRESET_DEVNET_ENDPOINT: &str = "https://api-devnet.iceroot.com/api";
/// The largest address index of a derivation path: 2^31 - 1.
const MAX_ADDRESS_INDEX: u32 = 2_147_483_647;
/// A kept vote selection is about 3 KB for 53 picks (`src/voteModes.ts`).
const MAX_SELECTION_BYTES: usize = 16_384;
/// A public key in lowercase hex: 66 digits on today's devnet, larger for later key schemes.
const MAX_PUBLIC_KEY_CHARS: usize = 4_096;
const KEYSTORE_DIR_NAME: &str = "keystores";
/// The SDK keystore's text form: `irks:` and unpadded base64url.
const KEYSTORE_PREFIX: &str = "irks:";
/// The longest keystore text accepted, as `MAX_KEYSTORE_CHARS` in `src/keystores.ts` (a test checks
/// the two agree). The SDK's keystore format allows up to 1,366 characters after the prefix; this
/// wallet writes only its own keystores, and `src/keys.test.ts` checks that a 24-word one fits.
const MAX_KEYSTORE_CHARS: usize = 1_024;

const APP_IDENTIFIER: &str = "network.iceroot.wallet";

fn lock_directory(dir: &Path) -> std::io::Result<File> {
    create_private_dir(dir)?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("instance.lock"))?;
    file.try_lock()?;
    Ok(file)
}

/// Keep the open handle in main for the lifetime of the desktop app.
pub fn lock_instance() -> Result<File, &'static str> {
    let result = dirs::data_dir()
        .ok_or_else(|| std::io::Error::other("Missing data directory"))
        .and_then(|dir| lock_directory(&dir.join(APP_IDENTIFIER)));
    result.map_err(|error| {
        let message = match error.kind() {
            std::io::ErrorKind::WouldBlock => "IceRoot Wallet is already open.",
            _ => "IceRoot Wallet could not lock its data folder.",
        };
        rfd::MessageDialog::new()
            .set_title("IceRoot Wallet")
            .set_description(message)
            .show();
        message
    })
}

struct PersistenceLock(Arc<Mutex<()>>);

fn shared_persistence_lock() -> Arc<Mutex<()>> {
    static LOCK: OnceLock<Arc<Mutex<()>>> = OnceLock::new();
    Arc::clone(LOCK.get_or_init(|| Arc::new(Mutex::new(()))))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
enum Currency {
    #[serde(rename = "USD")]
    Usd,
    #[serde(rename = "EUR")]
    Eur,
}

/// The network a profile connects to (`NetworkSetting` in `src/network.ts`): a testnet or custom network, its relay
/// and, after the first contact, its pinned identity (public, not a secret). Read as this struct
/// with `deny_unknown_fields`, so a string or an unknown field fails to deserialize;
/// `validate_network` then checks the kind, the relay and the network hash.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
struct NetworkSetting {
    kind: String,
    relay: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    indexer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    nethash: Option<String>,
    #[serde(default, rename = "chainId", skip_serializing_if = "Option::is_none")]
    chain_id: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Light,
    Dark,
}

/// `Phrase`: a signing wallet whose key comes from its recovery phrase: from its keystore and
/// password when it has one (`save_keystore`), otherwise from the phrase entered each session.
/// `Watch`: an address only.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum WalletKind {
    Phrase,
    Watch,
}

/// Which transfers of a wallet raise an alert (`AlertRule` in `src/storage.ts`).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum AlertDirection {
    Incoming,
    Outgoing,
    Both,
}

/// A wallet's alert rule (`AlertRule` in `src/storage.ts`): transfers in `direction` whose amount in
/// base units, as decimal text, is within the inclusive bounds. At least one bound is set.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AlertRule {
    direction: AlertDirection,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    min_units: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    max_units: Option<String>,
}

/// A field that, when present, holds a value: `null` is refused, as `src/storage.ts` refuses it.
fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WalletReference {
    id: String,
    name: String,
    kind: WalletKind,
    /// A preset or two-character mark for a signing or tracked wallet. Omit for initials.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    icon: Option<String>,
    address: String,
    created_at: String,
    /// `Phrase` wallets: the address index within the phrase, at account 0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    index: Option<u32>,
    /// `Phrase` wallets: the public key as lowercase hex, public like the address. Drafts are built
    /// from it with no key open (`senderOf` in `src/session.ts`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    public_key: Option<String>,
    /// `Phrase` wallets above index 0: the address at index 0 of the same phrase, at account 0.
    /// Wallets with the same first address come from one phrase; a wallet at index 0 is its own
    /// first address and keeps none. Public, like the address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_address: Option<String>,
    /// `Phrase` wallets: the last vote selection signed, as `src/voteModes.ts` keeps it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    selection: Option<String>,
    /// `Phrase` and `Watch` wallets: the rule of the transfers that raise an alert.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    alerts: Option<AlertRule>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contact {
    id: String,
    name: String,
    /// Bundled avatar, icon preset or two-character mark. Omit for initials.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    icon: Option<String>,
    address: String,
    note: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UserProfile {
    id: String,
    name: String,
    /// Preserve badges saved by earlier previews. The greeting now uses avatar_id.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    badge: Option<String>,
    #[serde(default)]
    avatar_id: Option<String>,
    #[serde(default = "default_background")]
    background_id: Option<String>,
    #[serde(default)]
    background_motion: bool,
    created_at: String,
    network: NetworkSetting,
    currency: Currency,
    hide_balances: bool,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    hide_name: Option<bool>,
    selected_wallet_id: Option<String>,
    wallets: Vec<WalletReference>,
    contacts: Vec<Contact>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppState {
    version: u8,
    theme: Theme,
    user_profiles: Vec<UserProfile>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            version: 2,
            theme: Theme::Dark,
            user_profiles: Vec::new(),
        }
    }
}

#[derive(Deserialize)]
struct VersionMarker {
    version: u8,
}

fn validate_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Wallets, contacts and legacy profile badges share these presets and short ASCII marks.
const BADGE_PRESETS: [&str; 24] = [
    "mountain",
    "snowflake",
    "tree-pine",
    "waves",
    "flame",
    "sun",
    "moon",
    "star",
    "orbit",
    "rocket",
    "gem",
    "crown",
    "shield",
    "key",
    "lock",
    "vault",
    "wallet",
    "coins",
    "piggy-bank",
    "landmark",
    "briefcase",
    "house",
    "heart",
    "zap",
];

fn validate_badge(value: &str) -> bool {
    if value.len() == 2 {
        return value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit());
    }
    BADGE_PRESETS.contains(&value)
}

fn validate_avatar_id(id: &str) -> bool {
    let Some(number) = id.strip_prefix("avatar-") else {
        return false;
    };
    number.len() == 2
        && number.bytes().all(|byte| byte.is_ascii_digit())
        && number
            .parse::<u8>()
            .is_ok_and(|value| (1..=24).contains(&value))
}

fn default_background() -> Option<String> {
    Some("roots".into())
}

fn validate_background_id(id: &str) -> bool {
    matches!(
        id,
        "roots"
            | "alpine"
            | "daybreak"
            | "borealis"
            | "cedar"
            | "fjord"
            | "ember"
            | "tide"
            | "larch"
            | "glacier"
            | "contours"
            | "stars"
            | "crystal"
            | "plain"
            | "aurora"
            | "icefall"
            | "frost"
            | "tides"
            | "orbit"
            | "halo"
    )
}

fn validate_text(value: &str, max_chars: usize, allow_empty: bool, multiline: bool) -> bool {
    let length = value.chars().count();
    if length > max_chars || (!allow_empty && value.trim().is_empty()) {
        return false;
    }
    value
        .chars()
        .all(|c| !c.is_control() || (multiline && (c == '\n' || c == '\t')))
}

fn validate_public_key(key: &str) -> bool {
    !key.is_empty()
        && key.len().is_multiple_of(2)
        && key.len() <= MAX_PUBLIC_KEY_CHARS
        && key
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn validate_address(address: &str) -> bool {
    !address.is_empty()
        && address.len() <= 256
        && !address.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Base units as decimal text with no sign and no leading zero, up to 2^128 - 1.
fn parse_units(text: &str) -> Option<u128> {
    let canonical = !text.is_empty()
        && text.bytes().all(|byte| byte.is_ascii_digit())
        && (text == "0" || !text.starts_with('0'));
    if canonical {
        text.parse().ok()
    } else {
        None
    }
}

fn validate_alert_rule(rule: &AlertRule) -> bool {
    let min = rule.min_units.as_deref().map(parse_units);
    let max = rule.max_units.as_deref().map(parse_units);
    match (min, max) {
        (None, None) | (Some(None), _) | (_, Some(None)) => false,
        (Some(Some(low)), Some(Some(high))) => low <= high,
        _ => true,
    }
}

/// The path of an indexer behind an HTTPS front door, which strips `/indexer` and passes `/api/...` on.
const INDEXER_PATH: &str = "/indexer/api";

/// An address's authority split into its host and its port text, when it has a port: after the last
/// `:`, unless that colon is inside a bracketed IPv6 address.
fn split_authority(authority: &str) -> (&str, Option<&str>) {
    if authority.starts_with('[') {
        return match authority.rfind("]:") {
            Some(split) => (&authority[..=split], Some(&authority[split + 2..])),
            None => (authority, None),
        };
    }
    match authority.rfind(':') {
        Some(split) => (&authority[..split], Some(&authority[split + 1..])),
        None => (authority, None),
    }
}

/// Whether `base` is a node API address as the picker writes it: `http://` or `https://`, a host
/// (a name, an IPv4 address or a bracketed IPv6 address), a port from 1 to 65535 and the path `/api`
/// or `/indexer/api`, in lower case, with no credentials, query or fragment. An https address on
/// the default port 443 has no port (`https://node.example.org/api`); every other address needs
/// its port, and `:443` after https is not the stored form. `src/networks.ts` (`checkEndpoint`)
/// makes the same address from what the holder types.
fn validate_node_base(base: &str) -> bool {
    let (secure, rest) = if let Some(rest) = base.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = base.strip_prefix("http://") {
        (false, rest)
    } else {
        return false;
    };
    let Some(authority) = rest
        .strip_suffix(INDEXER_PATH)
        .or_else(|| rest.strip_suffix("/api"))
    else {
        return false;
    };
    let (host, port) = split_authority(authority);
    let port_ok = match port {
        None => secure,
        Some(port) => {
            !port.is_empty()
                && port.len() <= 5
                && port.bytes().all(|byte| byte.is_ascii_digit())
                && !port.starts_with('0')
                && !(secure && port == "443")
                && port
                    .parse::<u32>()
                    .is_ok_and(|number| (1..=65_535).contains(&number))
        }
    };
    let host_ok = if let Some(inner) = host
        .strip_prefix('[')
        .and_then(|text| text.strip_suffix(']'))
    {
        (2..=45).contains(&inner.len())
            && inner
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b':')
    } else {
        host.len() <= 253
            && !host.is_empty()
            && host.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.bytes().all(|byte| {
                        byte.is_ascii_digit() || byte.is_ascii_lowercase() || byte == b'-'
                    })
            })
            && !host
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'.')
            || is_ipv4(host)
    };
    port_ok && host_ok
}

fn is_ipv4(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.len() <= 3
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && (*part == "0" || !part.starts_with('0'))
                && part.parse::<u32>().is_ok_and(|number| number <= 255)
        })
}

/// A network setting: a testnet or custom network with a relay and an optional indexer address. When pinned, the genesis hash is lowercase 64 digits and
/// the chain id is decimal text for a number from 1 to 2^64 - 1.
///
/// Desktop only: `node_request` sends only to an address a saved profile names, or (probes) to the
/// picker's read-only routes. A mobile wallet checks against its hosted
/// HTTPS endpoint instead.
fn validate_network(setting: &NetworkSetting) -> bool {
    let kind_ok = match setting.kind.as_str() {
        "testnet" | "custom" => {
            validate_node_base(&setting.relay)
                && setting.indexer.as_deref().is_none_or(validate_node_base)
        }
        _ => false,
    };
    kind_ok
        && setting.nethash.as_ref().is_none_or(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        && setting.chain_id.as_ref().is_none_or(|id| {
            !id.is_empty()
                && id.len() <= 20
                && id.bytes().all(|byte| byte.is_ascii_digit())
                && !id.starts_with('0')
                && id.parse::<u64>().is_ok()
        })
}

fn validate_references(
    wallets: &[WalletReference],
    contacts: &[Contact],
    selected_wallet_id: Option<&str>,
) -> Result<(), String> {
    if wallets.len() > 100 || contacts.len() > 1_000 {
        return Err("Too many wallets or contacts in a user profile.".into());
    }

    let mut wallet_ids = HashSet::new();
    for wallet in wallets {
        if !validate_id(&wallet.id) || !wallet_ids.insert(wallet.id.as_str()) {
            return Err("A wallet reference has an invalid or duplicate ID.".into());
        }
        if !validate_text(&wallet.name, 80, false, false)
            || !validate_text(&wallet.created_at, 64, false, false)
            || wallet
                .icon
                .as_deref()
                .is_some_and(|icon| !validate_badge(icon))
            || wallet
                .alerts
                .as_ref()
                .is_some_and(|rule| !validate_alert_rule(rule))
        {
            return Err("A wallet reference has invalid metadata.".into());
        }
        let signing_fields = wallet.index.is_some()
            || wallet.public_key.is_some()
            || wallet.first_address.is_some()
            || wallet.selection.is_some();
        match wallet.kind {
            WalletKind::Phrase => {
                if !validate_address(&wallet.address)
                    || wallet.index.is_some_and(|index| index > MAX_ADDRESS_INDEX)
                    || wallet
                        .public_key
                        .as_ref()
                        .is_some_and(|key| !validate_public_key(key))
                    // A first address belongs to a wallet above index 0 and is never its own.
                    || wallet.first_address.as_ref().is_some_and(|first| {
                        !wallet.index.is_some_and(|index| index > 0)
                            || !validate_address(first)
                            || *first == wallet.address
                    })
                    || wallet
                        .selection
                        .as_ref()
                        .is_some_and(|selection| selection.len() > MAX_SELECTION_BYTES)
                {
                    return Err("A signing wallet has an invalid address or index.".into());
                }
            }
            WalletKind::Watch => {
                if !validate_address(&wallet.address) || signing_fields {
                    return Err("A watch-only reference has an invalid address.".into());
                }
            }
        }
    }
    if let Some(id) = selected_wallet_id {
        if !wallet_ids.contains(id) {
            return Err("The selected wallet is missing from its user profile.".into());
        }
    }

    let mut contact_ids = HashSet::new();
    for contact in contacts {
        if !validate_id(&contact.id) || !contact_ids.insert(contact.id.as_str()) {
            return Err("A contact has an invalid or duplicate ID.".into());
        }
        if !validate_text(&contact.name, 80, false, false)
            || contact
                .icon
                .as_deref()
                .is_some_and(|icon| !validate_avatar_id(icon) && !validate_badge(icon))
            || !validate_address(&contact.address)
            || !validate_text(&contact.note, 1_000, true, true)
        {
            return Err("A contact has invalid metadata.".into());
        }
    }
    Ok(())
}

fn validate_user_profile(profile: &UserProfile) -> Result<(), String> {
    if !validate_network(&profile.network) {
        return Err("A user profile has invalid network settings.".into());
    }
    if !validate_id(&profile.id) {
        return Err("A user profile has an invalid or duplicate ID.".into());
    }
    if !validate_text(&profile.name, 80, false, false)
        || !validate_text(&profile.created_at, 64, false, false)
        || profile
            .badge
            .as_deref()
            .is_some_and(|badge| !validate_badge(badge))
        || profile
            .avatar_id
            .as_deref()
            .is_some_and(|id| !validate_avatar_id(id))
        || profile
            .background_id
            .as_deref()
            .is_some_and(|id| !validate_background_id(id))
    {
        return Err("A user profile has invalid metadata.".into());
    }
    validate_references(
        &profile.wallets,
        &profile.contacts,
        profile.selected_wallet_id.as_deref(),
    )
}

fn validate_state(state: &AppState) -> Result<(), String> {
    if state.version != 2 {
        return Err("Unsupported wallet metadata version.".into());
    }
    if state.user_profiles.len() > 100 {
        return Err("Too many user profiles.".into());
    }
    let mut profile_ids = HashSet::new();
    for profile in &state.user_profiles {
        validate_user_profile(profile)?;
        if !profile_ids.insert(profile.id.as_str()) {
            return Err("A user profile has an invalid or duplicate ID.".into());
        }
    }
    Ok(())
}

fn decode_state(data: &[u8]) -> Result<AppState, String> {
    let marker: VersionMarker = serde_json::from_slice(data)
        .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
    if marker.version != 2 {
        return Err("Unsupported wallet metadata version.".into());
    }
    let state: AppState = serde_json::from_slice(data)
        .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
    validate_state(&state)?;
    Ok(state)
}

fn state_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(STATE_FILE_NAME))
        .map_err(|error| format!("Could not find local app data: {error}"))
}

fn read_state(path: &Path) -> Result<AppState, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppState::default())
        }
        Err(error) => return Err(format!("Could not open wallet metadata: {error}")),
    };
    let mut data = Vec::new();
    file.take(MAX_STATE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|error| format!("Could not read wallet metadata: {error}"))?;
    if data.len() as u64 > MAX_STATE_BYTES {
        return Err("Wallet metadata is too large.".into());
    }
    decode_state(&data)
}

#[tauri::command]
fn load_app_state(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
) -> Result<AppState, String> {
    let _guard = lock
        .0
        .lock()
        .map_err(|_| "Wallet metadata is busy.".to_string())?;
    read_state(&state_path(&app)?)
}

// ---- The confirmation before a saved network pin changes ----
// The confirmation before a saved network pin changes.
//
// Where the pin lives: each profile's `network` setting in `app-state.json` holds the chain id and
// the genesis hash the wallet pinned on first contact with that network. The page writes them
// through `save_app_state`; this crate owns the file. The SDK plugin only reads the saved pin when
// it resolves a profile.
//
// Who may change it: only the person at the keyboard. A save that would replace a pin the file
// already holds, or clear it, is shown to the person in a native dialog that the page cannot
// reach or answer, and the whole save is refused unless they choose to pin the new identity. The
// first pin of a profile that had none, a new profile, a deleted profile and a save that leaves
// every pin as it is need no question.
//
// What the dialog says: the profile's name and relay, the pinned chain id and genesis hash now
// (the first and last 8 digits of the hash) and the new ones, then "Only continue if you reset
// this network yourself. If you did not, choose Keep." The first, default button keeps the old
// pin; closing the dialog or pressing Escape keeps it too. Only the second button pins.
//
// A deliberate switch to another network. The page asks "Switch to <network>?" first and then saves
// the profile with the new relay (and indexer) and without the old chain's identity. This crate
// cannot tell that question from a page that was made to say it, so the save still waits for the
// person, but the dialog no longer speaks of a reset: when every changed profile also names another
// relay or indexer, the dialog is "Switch to another network?", it shows the node now and the node
// the profile would use, and its buttons are "Keep the current network" and "Switch network". The
// same refusal rules apply: the first button, a closed window and Escape keep the old network, and
// nothing is saved. A profile whose relay and indexer stay the same keeps the reset wording, also
// when it is listed with a switch.

/// What the dialog says: its title, its closing warning and its two buttons.
struct Words {
    title: &'static str,
    warning: &'static str,
    /// The first button, the default: leave the saved pin as it is.
    keep: &'static str,
    /// The second button: save the new identity.
    accept: &'static str,
}

/// The same relay and indexer, another identity: the network was reset or replaced under the profile.
const RESET_WORDS: Words = Words {
    title: "Change the pinned network?",
    warning: "Only continue if you reset this network yourself. If you did not, choose Keep.",
    keep: "Keep the old one",
    accept: "Pin the new identity",
};
/// Another relay or indexer: the profile is moved to another network on purpose.
const SWITCH_WORDS: Words = Words {
    title: "Switch to another network?",
    warning: "Only continue if you chose to switch this profile to another network yourself. If you did not, choose Keep the current network.",
    keep: "Keep the current network",
    accept: "Switch network",
};

/// A network identity as saved: either part may be absent before the first contact.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Pin {
    chain_id: Option<String>,
    nethash: Option<String>,
}

/// The node a profile connects to: its relay and its indexer.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Node {
    relay: String,
    indexer: Option<String>,
}

fn node_of(profile: &UserProfile) -> Node {
    Node {
        relay: profile.network.relay.clone(),
        indexer: profile.network.indexer.clone(),
    }
}

/// One profile whose saved pin the incoming state would replace or clear.
#[derive(Clone, Debug, PartialEq, Eq)]
struct PinChange {
    profile_id: String,
    profile_name: String,
    old_node: Node,
    new_node: Node,
    old: Pin,
    new: Pin,
}

impl PinChange {
    /// The profile would also connect to another relay or indexer: a switch to another network, not
    /// the same node answering with another identity.
    fn is_switch(&self) -> bool {
        self.old_node != self.new_node
    }
}

/// Asks the person whether to pin the new identities. `true` only for an explicit yes.
trait PinConfirm {
    fn confirm(&self, changes: &[PinChange]) -> bool;
}

fn pin_profile_label(profile: &UserProfile) -> String {
    if profile.hide_name == Some(true) {
        "Hidden profile".into()
    } else {
        profile.name.clone()
    }
}

fn pin_of(profile: &UserProfile) -> Pin {
    Pin {
        chain_id: profile.network.chain_id.clone(),
        nethash: profile.network.nethash.clone(),
    }
}

/// A part that was pinned and now differs or is gone. A part with no saved value is a first
/// contact and never counts.
fn part_changed(old: &Option<String>, new: &Option<String>) -> bool {
    old.is_some() && old != new
}

/// The profiles of `incoming` that exist in `stored` and whose saved pin would change: a pinned
/// chain id or genesis hash that is replaced or cleared. Each part counts on its own.
fn pin_changes(stored: &AppState, incoming: &AppState) -> Vec<PinChange> {
    let mut changes = Vec::new();
    for profile in &incoming.user_profiles {
        let Some(before) = stored
            .user_profiles
            .iter()
            .find(|candidate| candidate.id == profile.id)
        else {
            continue;
        };
        let old = pin_of(before);
        let new = pin_of(profile);
        if part_changed(&old.chain_id, &new.chain_id) || part_changed(&old.nethash, &new.nethash) {
            changes.push(PinChange {
                profile_id: profile.id.clone(),
                profile_name: pin_profile_label(profile),
                old_node: node_of(before),
                new_node: node_of(profile),
                old,
                new,
            });
        }
    }
    changes
}

/// The relay's host and port, without the scheme and path.
fn relay_host(relay: &str) -> &str {
    let rest = relay.split_once("://").map_or(relay, |(_, rest)| rest);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

/// The first and last 8 digits of a genesis hash.
fn short_hash(hash: &str) -> String {
    if hash.len() <= 20 || !hash.is_ascii() {
        return hash.to_string();
    }
    format!(
        "{}...{}",
        hash.get(..8).unwrap_or(hash),
        hash.get(hash.len() - 8..).unwrap_or(hash)
    )
}

fn describe(pin: &Pin) -> String {
    let chain = pin
        .chain_id
        .as_deref()
        .map_or("none".to_string(), str::to_string);
    let hash = pin
        .nethash
        .as_deref()
        .map_or("none".to_string(), short_hash);
    format!("chain id {chain}, genesis hash {hash}")
}

/// The words of the dialog for these changes: the switch wording only when there is a change and
/// every change of it moves its profile to another relay or indexer.
fn words_for(changes: &[PinChange]) -> &'static Words {
    if !changes.is_empty() && changes.iter().all(PinChange::is_switch) {
        &SWITCH_WORDS
    } else {
        &RESET_WORDS
    }
}

/// The dialog's body. The same changes give the same text.
fn dialog_text(changes: &[PinChange]) -> String {
    let mut text = String::new();
    for change in changes {
        if change.is_switch() {
            text.push_str(&format!(
                "{}\nNow: {}\nSwitch to: {}\n",
                change.profile_name,
                relay_host(&change.old_node.relay),
                relay_host(&change.new_node.relay),
            ));
        } else {
            text.push_str(&format!(
                "{} ({})\n",
                change.profile_name,
                relay_host(&change.new_node.relay),
            ));
        }
        text.push_str(&format!(
            "Pinned now: {}\nNew: {}\n\n",
            describe(&change.old),
            describe(&change.new),
        ));
    }
    text.push_str(words_for(changes).warning);
    text
}

/// The production confirmation: a native message box, modal to the wallet's window, shown from a
/// background thread so the event loop keeps running.
struct DialogConfirm {
    window: tauri::Window,
}

impl PinConfirm for DialogConfirm {
    fn confirm(&self, changes: &[PinChange]) -> bool {
        let words = words_for(changes);
        // The GTK backend supplies its own fixed format and takes the text as a value.
        let description = dialog_text(changes);
        let answer = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(words.title)
            .set_description(description)
            .set_buttons(rfd::MessageButtons::OkCancelCustom(
                words.keep.to_string(),
                words.accept.to_string(),
            ))
            .set_parent(&self.window)
            .show();
        // Anything but the second button's own label keeps the old pin: the first button, a
        // closed window, Escape, and a platform that cannot show the custom labels.
        matches!(answer, rfd::MessageDialogResult::Custom(label) if label == words.accept)
    }
}

/// What the page is told when the person keeps the old network pin in the dialog. The page matches
/// this text (`PIN_NOT_CHANGED` in `src/storage.ts`); a test keeps the two equal.
const PIN_NOT_CHANGED: &str = "The pinned network was not changed.";
const PIN_CHANGED_MEANWHILE: &str =
    "The saved network changed while the question was open. Nothing was saved; try again.";
const PIN_UNREADABLE: &str =
    "The saved wallet metadata could not be read, so a network pin cannot be checked. Nothing was saved.";

/// The state on disk as far as the pin check needs it: readable, or present but not.
enum Stored {
    Readable(AppState),
    Unreadable,
}

fn stored_state(path: &Path) -> Stored {
    match read_state(path) {
        Ok(state) => Stored::Readable(state),
        Err(_) => Stored::Unreadable,
    }
}

fn has_pin(state: &AppState) -> bool {
    state
        .user_profiles
        .iter()
        .any(|profile| profile.network.nethash.is_some() || profile.network.chain_id.is_some())
}

/// The pin changes the save would make, or the reason it cannot tell. A file that exists but cannot
/// be read gives no stored pins to compare with, so a save that carries any pin is refused (it
/// could replace one) while a save with none goes on as before.
fn pending_pin_changes(path: &Path, incoming: &AppState) -> Result<Vec<PinChange>, String> {
    match stored_state(path) {
        Stored::Readable(stored) => Ok(pin_changes(&stored, incoming)),
        Stored::Unreadable if has_pin(incoming) => Err(PIN_UNREADABLE.into()),
        Stored::Unreadable => Ok(Vec::new()),
    }
}

/// Save the original bytes before replacing a file. A fresh install has no source to copy.
fn copy_before_upgrade_write(source: &Path, backup: &Path) -> std::io::Result<()> {
    use std::io::ErrorKind;

    match fs::symlink_metadata(backup) {
        Ok(metadata) if metadata.is_file() => return Ok(()),
        Ok(_) => {
            return Err(std::io::Error::other(
                "The backup path is not a regular file.",
            ))
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    let mut original = match File::open(source) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let dir = backup
        .parent()
        .ok_or_else(|| std::io::Error::other("Missing backup directory."))?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    std::io::copy(&mut original, &mut temp)?;
    temp.as_file().sync_all()?;
    match temp.persist_noclobber(backup) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.error),
    }
}

fn backup_wallet_index(path: &Path) -> Result<(), String> {
    copy_before_upgrade_write(path, &path.with_extension(UPGRADE_INDEX_BACKUP))
        .map_err(|error| format!("Could not back up wallet metadata: {}", io_reason(&error)))
}

fn write_state_file(path: &Path, serialized: &[u8]) -> Result<(), String> {
    backup_wallet_index(path)?;
    replace_state_file(path, serialized)
}

/// Atomic replacement without creating another upgrade copy during an explicit reset.
fn replace_state_file(path: &Path, serialized: &[u8]) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or("Could not find local app data directory.")?;
    fs::create_dir_all(dir)
        .map_err(|error| format!("Could not create local app data directory: {error}"))?;

    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|error| format!("Could not stage wallet metadata: {error}"))?;
    temp.write_all(serialized)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("Could not write wallet metadata: {error}"))?;
    temp.persist(path)
        .map_err(|error| format!("Could not save wallet metadata: {}", error.error))?;
    Ok(())
}

/// Saves the page's state. A save that would replace or clear a pin the file already holds is shown
/// to the person first (`confirm`), and is refused as a whole, writing nothing, unless they pin the
/// new identity. The lock is not held while the question is open, so the file is read again and
/// compared once it is answered: the answer counts only for the very change that was shown.
fn save_state_at(
    path: &Path,
    lock: &PersistenceLock,
    state: AppState,
    confirm: &dyn PinConfirm,
) -> Result<AppState, String> {
    validate_state(&state)?;
    let serialized = serde_json::to_vec_pretty(&state)
        .map_err(|error| format!("Could not encode wallet metadata: {error}"))?;
    if serialized.len() as u64 > MAX_STATE_BYTES {
        return Err("Wallet metadata is too large.".into());
    }

    let busy = || "Wallet metadata is busy.".to_string();
    let shown = {
        let guard = lock.0.lock().map_err(|_| busy())?;
        if is_v3_index_file(path) {
            return Err("Wallet metadata uses encrypted profile vaults.".into());
        }
        let changes = pending_pin_changes(path, &state)?;
        if changes.is_empty() {
            write_state_file(path, &serialized)?;
            return Ok(state);
        }
        drop(guard);
        changes
    };

    if !confirm.confirm(&shown) {
        return Err(PIN_NOT_CHANGED.into());
    }

    let _guard = lock.0.lock().map_err(|_| busy())?;
    if is_v3_index_file(path) {
        return Err("Wallet metadata uses encrypted profile vaults.".into());
    }
    if pending_pin_changes(path, &state)? != shown {
        return Err(PIN_CHANGED_MEANWHILE.into());
    }
    write_state_file(path, &serialized)?;
    Ok(state)
}

/// Async so the blocking question runs on a worker thread, never on the event loop.
#[tauri::command]
async fn save_app_state(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: AppState,
) -> Result<AppState, String> {
    let path = state_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        save_state_at(&path, &lock, state, &DialogConfirm { window })
    })
    .await
    .map_err(|_| "Saving was interrupted.".to_string())?
}

fn validate_keystore_text(text: &str) -> bool {
    text.len() <= MAX_KEYSTORE_CHARS
        && text.strip_prefix(KEYSTORE_PREFIX).is_some_and(|body| {
            !body.is_empty()
                && body
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        })
}

/// An id as lowercase hex: a file name that no case-insensitive file system can fold onto
/// another id's, and that is never a reserved Windows name such as `CON`.
fn hex_name(id: &str) -> String {
    id.bytes().map(|byte| format!("{byte:02x}")).collect()
}

/// The operating system's reason alone. tempfile adds the file's path to its errors, and a keystore
/// error is shown to the holder as it is, so no path goes with it.
fn io_reason(error: &std::io::Error) -> std::io::Error {
    error.raw_os_error().map_or_else(
        || std::io::Error::from(error.kind()),
        std::io::Error::from_raw_os_error,
    )
}

/// `keystores/p-<profile>/w-<wallet>.irks`, both ids in hex. Both ids pass `validate_id` first, so
/// every path stays inside the keystore directory.
fn keystore_path(root: &Path, profile_id: &str, wallet_id: &str) -> Result<PathBuf, String> {
    if !validate_id(profile_id) || !validate_id(wallet_id) {
        return Err("A keystore reference has an invalid ID.".into());
    }
    Ok(profile_keystore_dir(root, profile_id)?.join(format!("w-{}.irks", hex_name(wallet_id))))
}

fn profile_keystore_dir(root: &Path, profile_id: &str) -> Result<PathBuf, String> {
    if !validate_id(profile_id) {
        return Err("A keystore reference has an invalid ID.".into());
    }
    Ok(root
        .join(KEYSTORE_DIR_NAME)
        .join(format!("p-{}", hex_name(profile_id))))
}

/// Creates `dir` and any missing parent. On Unix they are readable by their owner only: with the
/// default mode, other local users could list which profiles keep keystores, and how many.
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
    }
}

fn write_keystore(
    root: &Path,
    profile_id: &str,
    wallet_id: &str,
    text: &str,
) -> Result<(), String> {
    if !validate_keystore_text(text) {
        return Err("This is not a wallet keystore.".into());
    }
    let path = keystore_path(root, profile_id, wallet_id)?;
    let dir = path
        .parent()
        .ok_or("Could not find the keystore directory.")?;
    create_private_dir(dir)
        .map_err(|error| format!("Could not create the keystore directory: {error}"))?;
    // A temporary file in the same directory; tempfile creates it readable by its owner only on Unix.
    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|error| format!("Could not stage the keystore: {}", io_reason(&error)))?;
    temp.write_all(text.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("Could not write the keystore: {}", io_reason(&error)))?;
    // A wallet id has one keystore for its life: an existing file is never replaced. One that
    // already holds exactly this text is the same keystore, saved by an earlier try whose wallet
    // metadata could not be saved; the staged copy is dropped.
    if let Err(error) = temp.persist_noclobber(&path) {
        let same = error.error.kind() == std::io::ErrorKind::AlreadyExists
            && fs::read(&path).is_ok_and(|existing| existing == text.as_bytes());
        if !same {
            return Err(format!(
                "Could not save the keystore: {}",
                io_reason(&error.error)
            ));
        }
    }
    Ok(())
}

fn write_keystore_replace(
    root: &Path,
    profile_id: &str,
    wallet_id: &str,
    text: &str,
) -> Result<(), String> {
    if !validate_keystore_text(text) {
        return Err("This is not a wallet keystore.".into());
    }
    let path = keystore_path(root, profile_id, wallet_id)?;
    let dir = path
        .parent()
        .ok_or("Could not find the keystore directory.")?;
    create_private_dir(dir).map_err(|error| {
        format!(
            "Could not create the keystore directory: {}",
            io_reason(&error)
        )
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|error| format!("Could not stage the keystore: {}", io_reason(&error)))?;
    temp.write_all(text.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("Could not write the keystore: {}", io_reason(&error)))?;
    temp.persist(&path)
        .map_err(|error| format!("Could not save the keystore: {}", io_reason(&error.error)))?;
    Ok(())
}

fn read_keystore(root: &Path, profile_id: &str, wallet_id: &str) -> Result<Option<String>, String> {
    let path = keystore_path(root, profile_id, wallet_id)?;
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not open the keystore: {error}")),
    };
    let mut data = Vec::new();
    file.take(MAX_KEYSTORE_CHARS as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|error| format!("Could not read the keystore: {error}"))?;
    let text = String::from_utf8(data)
        .map_err(|_| "The stored keystore could not be read.".to_string())?;
    if !validate_keystore_text(&text) {
        return Err("The stored keystore could not be read.".into());
    }
    Ok(Some(text))
}

/// A file or folder that is already gone is not an error.
fn removed(result: std::io::Result<()>) -> Result<(), String> {
    match result {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("Could not remove the keystore: {error}"))
        }
        _ => Ok(()),
    }
}

fn delete_keystore(root: &Path, profile_id: &str, wallet_id: &str) -> Result<(), String> {
    removed(fs::remove_file(keystore_path(root, profile_id, wallet_id)?))
}

fn delete_profile_keystores(root: &Path, profile_id: &str) -> Result<(), String> {
    removed(fs::remove_dir_all(profile_keystore_dir(root, profile_id)?))
}

fn delete_all_keystores(root: &Path) -> Result<(), String> {
    removed(fs::remove_dir_all(root.join(KEYSTORE_DIR_NAME)))
}

/// The local, non-roaming app data directory: a keystore never travels with a roaming profile.
fn keystore_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not find local app data: {error}"))
}

fn keystore_guard(lock: &PersistenceLock) -> Result<std::sync::MutexGuard<'_, ()>, String> {
    lock.0
        .lock()
        .map_err(|_| "Wallet metadata is busy.".to_string())
}

fn check_active_keystore(app: &tauri::AppHandle, id: Option<&str>) -> Result<(), String> {
    let vault = app.state::<ProfileVault>();
    let session = lock_vault_session(&vault.0);
    if let Some(active) = session
        .unlocked
        .as_ref()
        .filter(|u| id.is_none_or(|id| id == u.profile_id))
    {
        active
            .check_keystore_write(
                &app_data_dir_of(app).map_err(|e| e.message)?,
                active.password_epoch,
            )
            .map_err(|e| e.message)?;
    }
    Ok(())
}

#[tauri::command]
fn save_keystore(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
    wallet_id: String,
    keystore: String,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
    check_active_keystore(&app, Some(&profile_id))?;
    write_keystore(&keystore_root(&app)?, &profile_id, &wallet_id, &keystore)
}

#[tauri::command]
fn load_keystore(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
    wallet_id: String,
) -> Result<Option<String>, String> {
    let _guard = keystore_guard(&lock)?;
    read_keystore(&keystore_root(&app)?, &profile_id, &wallet_id)
}

#[tauri::command]
fn remove_keystore(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
    wallet_id: String,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
    check_active_keystore(&app, Some(&profile_id))?;
    delete_keystore(&keystore_root(&app)?, &profile_id, &wallet_id)
}

#[tauri::command]
fn remove_profile_keystores(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
    check_active_keystore(&app, Some(&profile_id))?;
    delete_profile_keystores(&keystore_root(&app)?, &profile_id)
}

#[tauri::command]
fn remove_all_keystores(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
    check_active_keystore(&app, None)?;
    delete_all_keystores(&keystore_root(&app)?)
}

// Recovery from a refused `app-state.json`: setting the file aside without deleting it, and listing
// the keystores that no account points to, so a holder can still show their phrase. Nothing here
// reads, writes or removes a keystore: the rename touches the state file alone, and the listing
// only reads directory names.

/// A keystore on disk, named by the profile and wallet ids its path spells in hex.
#[derive(Serialize, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
struct OrphanKeystore {
    profile_id: String,
    wallet_id: String,
}

/// `YYYYMMDDTHHMMSSZ` for a time in seconds since the Unix epoch (UTC).
fn utc_stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    // Civil date from a day count (proleptic Gregorian, days since 1970-01-01).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}{month:02}{day:02}T{:02}{:02}{:02}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

/// Renames `app-state.json` in `dir` to `app-state.rejected-<stamp>.json` (then `-2`, `-3` and so
/// on when that name is taken) and returns the new name. The file is never deleted and no existing
/// file is replaced: the new name is created as a second link to the same file, which fails when
/// the name exists, and only then is the old name dropped. A symlink or anything that is not a
/// regular file is refused. Files in `keystores/` are not touched.
fn set_state_file_aside(dir: &Path, stamp: &str) -> Result<PathBuf, String> {
    let source = dir.join(STATE_FILE_NAME);
    match fs::symlink_metadata(&source) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => {
            return Err(
                "The wallet data file is not a regular file, so it was left as it is.".into(),
            )
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err("There is no wallet data file to set aside.".into())
        }
        Err(error) => return Err(format!("Could not check the wallet data file: {error}")),
    }
    let base = STATE_FILE_NAME.trim_end_matches(".json");
    for attempt in 1..=1000u32 {
        let name = if attempt == 1 {
            format!("{base}.rejected-{stamp}.json")
        } else {
            format!("{base}.rejected-{stamp}-{attempt}.json")
        };
        let target = dir.join(name);
        match fs::hard_link(&source, &target) {
            Ok(()) => {
                return match fs::remove_file(&source) {
                    Ok(()) => Ok(target),
                    Err(error) => {
                        // Both names now hold the data: drop the second, so nothing is half done.
                        let _ = fs::remove_file(&target);
                        Err(format!("Could not set the wallet data file aside: {error}"))
                    }
                };
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Could not set the wallet data file aside: {error}")),
        }
    }
    Err("Could not find a free name to set the wallet data file aside under.".into())
}

/// The inverse of `hex_name`: an id that passes `validate_id`, or None.
fn id_from_hex(text: &str) -> Option<String> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect();
    let id = String::from_utf8(bytes?).ok()?;
    (validate_id(&id) && hex_name(&id) == text).then_some(id)
}

/// The keystores under `root/keystores/` that `referenced` (profile id, wallet id) does not name,
/// excluding any profile directory listed in `skip_profiles`, sorted. Symlinks, and names that are
/// not the app's own, are skipped. A missing directory is none.
fn find_orphan_keystores_excluding(
    root: &Path,
    referenced: &HashSet<(String, String)>,
    skip_profiles: &HashSet<String>,
) -> Result<Vec<OrphanKeystore>, String> {
    let base = root.join(KEYSTORE_DIR_NAME);
    let mut found = Vec::new();
    for profile_dir in entries(&base)? {
        let Some(profile_id) = profile_dir
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("p-"))
            .and_then(id_from_hex)
        else {
            continue;
        };
        if skip_profiles.contains(&profile_id) {
            continue;
        }
        if !fs::symlink_metadata(&profile_dir).is_ok_and(|meta| meta.is_dir()) {
            continue;
        }
        for file in entries(&profile_dir)? {
            let Some(wallet_id) = file
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix("w-"))
                .and_then(|name| name.strip_suffix(".irks"))
                .and_then(id_from_hex)
            else {
                continue;
            };
            if !fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file()) {
                continue;
            }
            if !referenced.contains(&(profile_id.clone(), wallet_id.clone())) {
                found.push(OrphanKeystore {
                    profile_id: profile_id.clone(),
                    wallet_id,
                });
            }
        }
    }
    found.sort();
    Ok(found)
}

#[cfg(test)]
fn find_orphan_keystores(
    root: &Path,
    referenced: &HashSet<(String, String)>,
) -> Result<Vec<OrphanKeystore>, String> {
    find_orphan_keystores_excluding(root, referenced, &HashSet::new())
}

fn entries(dir: &Path) -> Result<Vec<PathBuf>, String> {
    match fs::read_dir(dir) {
        Ok(read) => read
            .map(|entry| entry.map(|e| e.path()))
            .collect::<Result<_, _>>()
            .map_err(|error| format!("Could not list the keystores: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("Could not list the keystores: {error}")),
    }
}

/// "Start over" after a refused `app-state.json`: the file is set aside under a new name, never
/// deleted; `keystores/` is not touched. Returns the new file name.
#[tauri::command]
fn start_over(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
) -> Result<String, String> {
    let _guard = keystore_guard(&lock)?;
    let path = state_path(&app)?;
    let dir = path
        .parent()
        .ok_or("Could not find local app data directory.")?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "The system clock is before 1970.".to_string())?
        .as_secs();
    start_over_in(dir, &path, &utc_stamp(secs))
}

/// The body of `start_over`: wallet data that opens is never set aside.
fn start_over_in(dir: &Path, state_file: &Path, stamp: &str) -> Result<String, String> {
    // A read error cannot distinguish damaged metadata from a pending reset.
    let Some(bytes) = read_index_prefix(state_file)? else {
        return Err("There is no wallet data file to set aside.".to_string());
    };
    if bytes.len() as u64 <= MAX_STATE_BYTES {
        if PendingReset::from_bytes(&bytes).is_some() {
            return Err(VaultError::reset_cleanup_pending().message);
        }
        if decode_index(&bytes).is_ok() {
            return Err("The wallet data opens, so nothing was set aside.".to_string());
        }
    }
    let moved = set_state_file_aside(dir, stamp)?;
    Ok(moved
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default())
}

/// The keystores no account of the current `app-state.json` points to. Locked v3 profiles keep
/// their wallet lists encrypted, so their keystore folders are skipped while they remain in the
/// index. Set a refused file aside before listing unused keystores.
#[tauri::command]
fn list_orphan_keystores(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    vault: tauri::State<'_, ProfileVault>,
) -> Result<Vec<OrphanKeystore>, String> {
    let _guard = keystore_guard(&lock)?;
    let index = read_index(&state_path(&app)?)?;
    let session = lock_vault_session(&vault.0);
    unused_keystores(&keystore_root(&app)?, &index, session.unlocked.as_ref())
}

fn unused_keystores(
    root: &Path,
    index: &AppIndexV3,
    active: Option<&UnlockedVault>,
) -> Result<Vec<OrphanKeystore>, String> {
    let mut referenced: HashSet<(String, String)> = index
        .legacy_profiles
        .iter()
        .flat_map(|profile| {
            profile
                .wallets
                .iter()
                .map(|wallet| (profile.id.clone(), wallet.id.clone()))
        })
        .collect();
    let mut skip: HashSet<String> = index.profiles.iter().map(|p| p.id.clone()).collect();
    if let Some(unlocked) = active {
        if skip.remove(&unlocked.profile_id) {
            for wallet_id in &unlocked.wallet_ids {
                referenced.insert((unlocked.profile_id.clone(), wallet_id.clone()));
            }
        }
    }
    find_orphan_keystores_excluding(root, &referenced, &skip)
}

/// The request headers a node request may carry, in lower case: the ones the SDK sends to a relay.
const NODE_HEADERS: [&str; 2] = ["accept", "content-type"];
/// The largest body a node request sends or reads: the SDK's own limit for an answer, 8 MiB.
const MAX_NODE_BODY_BYTES: usize = 8 * 1024 * 1024;
/// How long one node request may take, connecting and reading the answer included: less than the
/// SDK's wait for it (`NODE_TIMEOUT_MS` in `src/network.ts`, which `src/nodeTimeout.test.ts`
/// compares), so a request has ended, sent or not, before the SDK reports it failed.
const NODE_REQUEST_SECONDS: u64 = 12;

/// A node request as `nodeTransport` in `src/network.ts` and `nodePost` in `src/heartwood.ts` send
/// it: the node's API address, the method, the target below it (a path and query), the request
/// headers and the body. Read with `deny_unknown_fields`, so any other field, such as a proxy,
/// fails to deserialize.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeRequest {
    base: String,
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    #[serde(default)]
    body: Option<String>,
}

/// A node's answer: its status, each header whose value is text, and its body.
#[derive(Debug, PartialEq, Eq, Serialize)]
struct NodeAnswer {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

/// Whether `byte` may appear in a node request's target: a letter, a digit, one of the unreserved
/// `-._~`, the path and query separators `/?&=`, or `%`, which starts a percent-encoded byte.
fn node_target_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"-._~/?&=%".contains(&byte)
}

/// The address of a node request: `relay` followed by `target`. The target starts with `/`, holds
/// only the bytes `node_target_byte` allows and no `%2F` or `%5C` in either letter case (an encoded
/// `/` or `\`, which the URL parser keeps as segment text), and the address reads the same once
/// parsed, so no `.` or `..` segment, plain or percent-encoded, leaves the relay's path.
fn node_address(relay: &str, target: &str) -> Result<reqwest::Url, String> {
    let refused = || format!("The node request's target {target:?} is not a path below the relay.");
    let lower = target.to_ascii_lowercase();
    if !target.starts_with('/')
        || !target.bytes().all(node_target_byte)
        || lower.contains("%2f")
        || lower.contains("%5c")
    {
        return Err(refused());
    }
    let base = reqwest::Url::parse(relay).map_err(|_| refused())?;
    let text = format!("{relay}{target}");
    let address = reqwest::Url::parse(&text).map_err(|_| refused())?;
    if address.scheme() != base.scheme()
        || address.host() != base.host()
        || address.port_or_known_default() != base.port_or_known_default()
        || !address.username().is_empty()
        || address.password().is_some()
        || address.fragment().is_some()
    {
        return Err(refused());
    }
    let Some(relative_path) = address.path().strip_prefix(base.path()) else {
        return Err(refused());
    };
    let canonical = match address.query() {
        Some(query) => format!("{relative_path}?{query}"),
        None => relative_path.to_string(),
    };
    if canonical == target {
        Ok(address)
    } else {
        Err(refused())
    }
}

/// The request headers of a node request: each one of `NODE_HEADERS`, named in any letter case, at
/// most once, with a value HTTP allows.
fn node_headers(headers: &[(String, String)]) -> Result<reqwest::header::HeaderMap, String> {
    let mut map = reqwest::header::HeaderMap::new();
    for (name, value) in headers {
        let lower = name.to_ascii_lowercase();
        let Some(known) = NODE_HEADERS.into_iter().find(|known| *known == lower) else {
            return Err(format!(
                "The node request may not carry the header {name:?}."
            ));
        };
        if map.contains_key(known) {
            return Err(format!(
                "The node request carries the header {known} twice."
            ));
        }
        let value = reqwest::header::HeaderValue::from_str(value).map_err(|_| {
            format!("The node request's header {known} has a value HTTP does not allow.")
        })?;
        map.insert(known, value);
    }
    Ok(map)
}

/// Sends one node request to `relay` and reads the answer. The page names only the method (GET
/// without a body, or POST), the target below the relay, the headers of `NODE_HEADERS` and the body.
/// The client is built here for this request alone: it takes no proxy, from the caller, the
/// environment or the system settings (`no_proxy`), follows no redirect, and gives up after
/// `NODE_REQUEST_SECONDS`. A body over `MAX_NODE_BODY_BYTES`, in either direction, and an answer
/// whose status is outside 200 to 599, are refused.
async fn send_node_request(relay: &str, request: NodeRequest) -> Result<NodeAnswer, String> {
    let method = match (request.method.as_str(), &request.body) {
        ("GET", None) => reqwest::Method::GET,
        ("POST", _) => reqwest::Method::POST,
        _ => {
            return Err("The node request's method is neither GET without a body nor POST.".into())
        }
    };
    if request
        .body
        .as_ref()
        .is_some_and(|body| body.len() > MAX_NODE_BODY_BYTES)
    {
        return Err("The node request's body is larger than 8 MiB.".into());
    }
    let address = node_address(relay, &request.target)?;
    let headers = node_headers(&request.headers)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(NODE_REQUEST_SECONDS))
        .build()
        .map_err(|error| format!("Could not set up the node request: {error}"))?;
    let mut sending = client.request(method, address).headers(headers);
    if let Some(body) = request.body {
        sending = sending.body(body);
    }
    let mut response = sending
        .send()
        .await
        .map_err(|error| format!("The node request failed: {error}"))?;
    let status = response.status().as_u16();
    if !(200..=599).contains(&status) {
        return Err(format!("The node answered with the status {status}."));
    }
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            Some((name.as_str().to_string(), value.to_str().ok()?.to_string()))
        })
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Could not read the node's answer: {error}"))?
    {
        if body.len() + chunk.len() > MAX_NODE_BODY_BYTES {
            return Err("The node's answer is larger than 8 MiB.".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(NodeAnswer {
        status,
        headers,
        body,
    })
}

/// The public pages the wallet may open in the system browser, by name. The page sends the name
/// and nothing else; an unknown name does not deserialize.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum PublicPage {
    Terms,
    Privacy,
    TestRoot,
    Downloads,
    ValidatorGuide,
    ValidatorSetup,
    ValidatorFirstBlock,
}

/// Where a holder reads how to get test ROOT. Held: the way to obtain it is not decided, so the
/// page has no address yet. Set it here and in `TEST_ROOT_URL` (`src/testRoot.ts`) in one change;
/// a test keeps the two equal.
const TEST_ROOT_ADDRESS: Option<&str> = None;

impl PublicPage {
    /// The exact https address of the page, or none while it is held.
    fn address(self) -> Option<&'static str> {
        match self {
            PublicPage::Terms => Some("https://iceroot.com/terms"),
            PublicPage::Privacy => Some("https://iceroot.com/privacy"),
            PublicPage::TestRoot => TEST_ROOT_ADDRESS,
            PublicPage::Downloads => Some("https://iceroot.com/downloads"),
            PublicPage::ValidatorGuide => {
                Some("https://docs.iceroot.com/network/validators/#register-and-run-a-validator")
            }
            PublicPage::ValidatorSetup => {
                Some("https://docs.iceroot.com/network/validators/#go-online")
            }
            PublicPage::ValidatorFirstBlock => {
                Some("https://docs.iceroot.com/validators/start/#6-start-one-forger")
            }
        }
    }
}

/// Opens `page` with `open`, which gets the page's fixed address and nothing else. A held page is
/// refused without calling `open`.
fn open_page_with(
    page: PublicPage,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    let address = page
        .address()
        .ok_or_else(|| "This page is not available yet.".to_string())?;
    open(address)
}

#[tauri::command]
fn open_public_page(page: PublicPage) -> Result<(), String> {
    open_page_with(page, |address| {
        opener::open_browser(address)
            .map_err(|_| "The page could not be opened in your browser.".to_string())
    })
}

const LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/iceroot-network/desktop-wallet/releases/latest";
const RELEASE_API_ASSET_PREFIX: &str =
    "https://api.github.com/repos/iceroot-network/desktop-wallet/releases/assets/";
const RELEASE_TAG_URL_PREFIX: &str =
    "https://github.com/iceroot-network/desktop-wallet/releases/tag/";
const RELEASE_DOWNLOAD_URL_PREFIX: &str =
    "https://github.com/iceroot-network/desktop-wallet/releases/download/";
const LATEST_RELEASE_USER_AGENT: &str = "iceroot-desktop-wallet";
const LATEST_RELEASE_TIMEOUT_SECONDS: u64 = 10;
const MAX_RELEASE_BODY_BYTES: usize = 262_144;
const RELEASE_MANIFEST_NAME: &str = "release-manifest.json";
const REQUIRED_VERIFICATION_FILES: [&str; 3] = ["SHA256SUMS", "SHA256SUMS.asc", "signing-key.asc"];
const OPTIONAL_PQ_VERIFICATION_FILES: [&str; 2] =
    ["SHA256SUMS.mldsa65.sig", "signing-key.mldsa65.pub"];

#[derive(Default)]
struct VerifiedReleaseState(Mutex<Option<VerifiedRelease>>);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseAssetLink {
    name: String,
    url: String,
    bytes: u64,
    sha256: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedRelease {
    tag: String,
    version: String,
    commit: String,
    platform: String,
    release_url: String,
    manifest_sha256: String,
    signing_identity: Option<String>,
    gpg_fingerprint: Option<String>,
    installers: Vec<ReleaseAssetLink>,
    manifest: ReleaseAssetLink,
    verification: Vec<ReleaseAssetLink>,
}

#[derive(Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    size: u64,
    #[serde(default)]
    digest: Option<String>,
    #[serde(default)]
    url: String,
    #[serde(default)]
    browser_download_url: String,
}

#[derive(Deserialize)]
struct LatestRelease {
    tag_name: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseManifestPlatform {
    platform: String,
    #[serde(default)]
    signing_identity: Option<String>,
    #[serde(default)]
    gpg_fingerprint: Option<String>,
}

#[derive(Deserialize)]
struct ReleaseManifestFile {
    name: String,
    bytes: u64,
    sha256: String,
    platform: String,
}

#[derive(Deserialize)]
struct ReleaseManifest {
    format: u32,
    product: String,
    version: String,
    commit: String,
    platforms: Vec<ReleaseManifestPlatform>,
    files: Vec<ReleaseManifestFile>,
}

fn is_valid_release_tag(tag: &str) -> bool {
    let core = tag.strip_prefix('v').unwrap_or(tag);
    let mut parts = core.split('.');
    let valid_part = |part: Option<&str>| {
        part.is_some_and(|segment| {
            !segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit())
        })
    };
    valid_part(parts.next())
        && valid_part(parts.next())
        && valid_part(parts.next())
        && parts.next().is_none()
}

fn is_hex_len(text: &str, len: usize, allow_upper: bool) -> bool {
    text.len() == len
        && text.bytes().all(|byte| {
            byte.is_ascii_digit()
                || (b'a'..=b'f').contains(&byte)
                || (allow_upper && (b'A'..=b'F').contains(&byte))
        })
}

fn is_safe_release_asset_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains("..")
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn current_release_platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    }
}

fn parse_github_sha256_digest(digest: &str) -> Option<&str> {
    let hex = digest.strip_prefix("sha256:")?;
    is_hex_len(hex, 64, false).then_some(hex)
}

fn valid_release_asset_api_url(url: &str) -> bool {
    url.strip_prefix(RELEASE_API_ASSET_PREFIX)
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_digit()))
}

fn allowed_release_redirect_url(location: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(location)
        .map_err(|_| "Could not verify the release manifest download location.".to_string())?;
    let host = parsed.host_str().unwrap_or("");
    let allowed_host = matches!(
        host,
        "release-assets.githubusercontent.com"
            | "objects.githubusercontent.com"
            | "github.com"
            | "api.github.com"
    );
    if parsed.scheme() != "https"
        || !allowed_host
        || parsed.port().is_some_and(|port| port != 443)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Could not verify the release manifest download location.".to_string());
    }
    Ok(parsed.into())
}

/// The stable release tag in a GitHub `releases/latest` answer. An answer that does not parse, a
/// draft or prerelease, or a tag that is not major.minor.patch is an error, never "no update".
#[cfg(test)]
fn parse_latest_release_tag(body: &[u8]) -> Result<String, String> {
    let release: LatestRelease = serde_json::from_slice(body)
        .map_err(|_| "Could not read the release answer.".to_string())?;
    if release.draft || release.prerelease {
        return Err("Could not read the release answer.".to_string());
    }
    release
        .tag_name
        .filter(|tag| is_valid_release_tag(tag))
        .ok_or_else(|| "Could not read the release answer.".to_string())
}

fn parse_latest_release_manifest_url(body: &[u8]) -> Result<(String, String), String> {
    let release: LatestRelease = serde_json::from_slice(body)
        .map_err(|_| "Could not read the release answer.".to_string())?;
    if release.draft || release.prerelease {
        return Err("Could not read the release answer.".to_string());
    }
    let tag = release
        .tag_name
        .filter(|value| is_valid_release_tag(value))
        .ok_or_else(|| "Could not read the release answer.".to_string())?;
    let expected_download = format!("{RELEASE_DOWNLOAD_URL_PREFIX}{tag}/{RELEASE_MANIFEST_NAME}");
    let mut found = release
        .assets
        .iter()
        .filter(|asset| asset.name == RELEASE_MANIFEST_NAME);
    let asset = found
        .next()
        .ok_or_else(|| "The latest release is missing release-manifest.json.".to_string())?;
    if found.next().is_some()
        || asset.size == 0
        || asset.size > MAX_RELEASE_BODY_BYTES as u64
        || asset.browser_download_url != expected_download
        || !valid_release_asset_api_url(&asset.url)
    {
        return Err("The latest release manifest metadata is invalid.".to_string());
    }
    Ok((tag, asset.url.clone()))
}

/// Verifies a combined GitHub release answer and its `release-manifest.json` together, failing
/// closed on stale version transitions, missing platform installers, missing verification files,
/// or digest/size/URL mismatches.
fn verify_release_record(
    release_body: &[u8],
    manifest_body: &[u8],
    platform: &str,
) -> Result<VerifiedRelease, String> {
    if !matches!(platform, "linux" | "macos" | "windows") {
        return Err("Unsupported desktop platform.".to_string());
    }
    let release: LatestRelease = serde_json::from_slice(release_body)
        .map_err(|_| "Could not read the release answer.".to_string())?;
    if release.draft || release.prerelease {
        return Err("Could not read the release answer.".to_string());
    }
    let tag = release
        .tag_name
        .filter(|value| is_valid_release_tag(value))
        .ok_or_else(|| "Could not read the release answer.".to_string())?;
    let version = tag.strip_prefix('v').unwrap_or(&tag).to_string();
    let expected_download_prefix = format!("{RELEASE_DOWNLOAD_URL_PREFIX}{tag}/");

    let mut by_name: HashMap<&str, &GitHubReleaseAsset> = HashMap::new();
    for asset in &release.assets {
        if !is_safe_release_asset_name(&asset.name) {
            return Err("The release contains an unexpected asset name.".to_string());
        }
        if by_name.insert(asset.name.as_str(), asset).is_some() {
            return Err("The release lists a duplicate asset name.".to_string());
        }
    }

    let manifest_asset = by_name
        .get(RELEASE_MANIFEST_NAME)
        .copied()
        .ok_or_else(|| "The latest release is missing release-manifest.json.".to_string())?;
    let expected_manifest_url = format!("{expected_download_prefix}{RELEASE_MANIFEST_NAME}");
    if manifest_asset.browser_download_url != expected_manifest_url
        || manifest_asset.size != manifest_body.len() as u64
    {
        return Err("The release manifest asset does not match the release tag.".to_string());
    }
    let manifest_sha256 =
        heartwood_primitives::hex::encode(&heartwood_primitives::hash::sha256(manifest_body));
    if let Some(raw_digest) = manifest_asset.digest.as_deref() {
        let Some(hex_digest) = parse_github_sha256_digest(raw_digest) else {
            return Err("The release manifest digest is malformed.".to_string());
        };
        if hex_digest != manifest_sha256 {
            return Err("The release manifest digest does not match.".to_string());
        }
    }

    let manifest: ReleaseManifest = serde_json::from_slice(manifest_body)
        .map_err(|_| "Could not parse release-manifest.json.".to_string())?;
    if manifest.format != 1
        || manifest.product != "IceRoot Wallet"
        || manifest.version != version
        || !is_hex_len(&manifest.commit, 40, false)
    {
        return Err("The release manifest does not match the latest release tag.".to_string());
    }

    let mut seen_platforms: HashSet<&str> = HashSet::new();
    let mut active_identity: Option<String> = None;
    let mut active_gpg: Option<String> = None;
    for entry in &manifest.platforms {
        if !matches!(entry.platform.as_str(), "linux" | "macos" | "windows")
            || !seen_platforms.insert(entry.platform.as_str())
        {
            return Err("The release manifest platform list is invalid.".to_string());
        }
        if entry.platform == "linux" {
            let Some(fpr) = entry.gpg_fingerprint.as_deref() else {
                return Err(
                    "The release manifest is missing the Linux signing fingerprint.".into(),
                );
            };
            if !is_hex_len(fpr, 40, true) {
                return Err("The Linux signing fingerprint in the manifest is invalid.".into());
            }
        } else if entry
            .signing_identity
            .as_deref()
            .is_none_or(|identity| identity.trim().is_empty())
        {
            return Err("The release manifest is missing a platform signing identity.".into());
        }
        if entry.platform == platform {
            active_identity = entry.signing_identity.clone();
            active_gpg = entry.gpg_fingerprint.clone();
        }
    }
    if seen_platforms.len() != 3 {
        return Err("The release manifest does not list all three platforms.".to_string());
    }

    let mut seen_files: HashSet<&str> = HashSet::new();
    let mut installers = Vec::new();
    for file in &manifest.files {
        if !is_safe_release_asset_name(&file.name)
            || !seen_files.insert(file.name.as_str())
            || file.bytes == 0
            || !is_hex_len(&file.sha256, 64, false)
            || !seen_platforms.contains(file.platform.as_str())
        {
            return Err("A release installer entry in the manifest is invalid.".to_string());
        }
        let asset = by_name
            .get(file.name.as_str())
            .copied()
            .ok_or_else(|| "A release installer listed in the manifest is missing.".to_string())?;
        let expected_url = format!("{expected_download_prefix}{}", file.name);
        if asset.size != file.bytes || asset.browser_download_url != expected_url {
            return Err("A release installer does not match the release manifest.".to_string());
        }
        if let Some(raw_digest) = asset.digest.as_deref() {
            let Some(hex_digest) = parse_github_sha256_digest(raw_digest) else {
                return Err("A release installer digest is malformed.".to_string());
            };
            if hex_digest != file.sha256 {
                return Err("A release installer digest does not match the manifest.".to_string());
            }
        }
        if file.platform == platform {
            installers.push(ReleaseAssetLink {
                name: file.name.clone(),
                url: expected_url,
                bytes: file.bytes,
                sha256: Some(file.sha256.clone()),
            });
        }
    }
    if installers.is_empty() {
        return Err("The release has no installer for this platform.".to_string());
    }

    let build_verification_link = |name: &str| -> Result<ReleaseAssetLink, String> {
        let asset = by_name
            .get(name)
            .copied()
            .ok_or_else(|| format!("The release is missing verification file {name}."))?;
        let expected_url = format!("{expected_download_prefix}{name}");
        if asset.size == 0 || asset.browser_download_url != expected_url {
            return Err(format!(
                "Verification file {name} does not match the release."
            ));
        }
        let sha256 = match asset.digest.as_deref() {
            Some(raw) => Some(
                parse_github_sha256_digest(raw)
                    .ok_or_else(|| format!("Verification file {name} has a malformed digest."))?
                    .to_string(),
            ),
            None => None,
        };
        Ok(ReleaseAssetLink {
            name: name.to_string(),
            url: expected_url,
            bytes: asset.size,
            sha256,
        })
    };

    let mut verification = Vec::new();
    for name in REQUIRED_VERIFICATION_FILES {
        verification.push(build_verification_link(name)?);
    }
    let has_pq_sig = by_name.contains_key(OPTIONAL_PQ_VERIFICATION_FILES[0]);
    let has_pq_pub = by_name.contains_key(OPTIONAL_PQ_VERIFICATION_FILES[1]);
    if has_pq_sig != has_pq_pub {
        return Err("The release ML-DSA-65 verification files are incomplete.".to_string());
    }
    if has_pq_sig && has_pq_pub {
        for name in OPTIONAL_PQ_VERIFICATION_FILES {
            verification.push(build_verification_link(name)?);
        }
    }

    Ok(VerifiedRelease {
        tag: tag.clone(),
        version,
        commit: manifest.commit,
        platform: platform.to_string(),
        release_url: format!("{RELEASE_TAG_URL_PREFIX}{tag}"),
        manifest_sha256: manifest_sha256.clone(),
        signing_identity: active_identity,
        gpg_fingerprint: active_gpg,
        installers,
        manifest: ReleaseAssetLink {
            name: RELEASE_MANIFEST_NAME.to_string(),
            url: expected_manifest_url,
            bytes: manifest_asset.size,
            sha256: Some(manifest_sha256),
        },
        verification,
    })
}

fn release_asset_url(verified: Option<&VerifiedRelease>, name: &str) -> Result<String, String> {
    let release = verified
        .ok_or_else(|| "Check for updates before opening a release download.".to_string())?;
    if name == "release" {
        return Ok(release.release_url.clone());
    }
    if release.manifest.name == name {
        return Ok(release.manifest.url.clone());
    }
    for asset in release.installers.iter().chain(release.verification.iter()) {
        if asset.name == name {
            return Ok(asset.url.clone());
        }
    }
    Err("That file is not part of the verified release.".to_string())
}

#[tauri::command]
fn open_release_asset(
    state: tauri::State<'_, VerifiedReleaseState>,
    name: String,
) -> Result<(), String> {
    let url = {
        let guard = state
            .0
            .lock()
            .map_err(|_| "The release check state could not be read.".to_string())?;
        release_asset_url(guard.as_ref(), &name)?
    };
    opener::open_browser(&url)
        .map_err(|_| "The release link could not be opened in your browser.".to_string())
}

/// Adds `chunk` to `body`, keeping at most `MAX_RELEASE_BODY_BYTES + 1` bytes so an answer over the
/// cap is seen as over it, never cut short and parsed. An answer over the cap is an error.
fn push_release_chunk(body: &mut Vec<u8>, chunk: &[u8]) -> Result<(), String> {
    let room = (MAX_RELEASE_BODY_BYTES + 1).saturating_sub(body.len());
    body.extend_from_slice(&chunk[..chunk.len().min(room)]);
    if body.len() > MAX_RELEASE_BODY_BYTES {
        return Err("Could not read the release answer.".to_string());
    }
    Ok(())
}

/// The release tag of a whole `releases/latest` answer: any status other than 200 (a rate limit,
/// a missing release, a server error) is an error, and so is a body the parse refuses.
#[cfg(test)]
fn release_tag_from_answer(status: u16, body: &[u8]) -> Result<String, String> {
    if status != 200 {
        return Err(format!("Could not check for updates: status {status}"));
    }
    parse_latest_release_tag(body)
}

fn proxy_unavailable() -> String {
    "Could not resolve the release check proxy.".to_string()
}

// Use only the preferred route, even when the system also suggests a direct fallback.
#[cfg(target_os = "linux")]
fn system_release_proxy_for(target_url: &str) -> Result<Option<String>, String> {
    use gio::prelude::ProxyResolverExt;
    let routes = gio::ProxyResolver::default()
        .lookup(target_url, gio::Cancellable::NONE)
        .map_err(|_| proxy_unavailable())?;
    let first = routes.first().ok_or_else(proxy_unavailable)?.as_str();
    Ok((first != "direct://").then(|| first.to_owned()))
}

#[cfg(target_os = "windows")]
fn system_release_proxy_for(target_url: &str) -> Result<Option<String>, String> {
    use windows::Foundation::Uri;
    use windows::Networking::Connectivity::NetworkInformation;
    let unavailable = |_| proxy_unavailable();
    let uri = Uri::CreateUri(&windows::core::HSTRING::from(target_url)).map_err(unavailable)?;
    let config = NetworkInformation::GetProxyConfigurationAsync(&uri)
        .and_then(|pending| pending.join())
        .map_err(unavailable)?;
    let routes = config.ProxyUris().map_err(unavailable)?;
    if routes.Size().map_err(unavailable)? > 0 {
        let first = routes
            .GetAt(0)
            .and_then(|route| route.AbsoluteUri())
            .map_err(unavailable)?;
        return Ok(Some(first.to_string()));
    }
    if config.CanConnectDirectly().map_err(unavailable)? {
        Ok(None)
    } else {
        Err(proxy_unavailable())
    }
}

#[cfg(target_os = "macos")]
fn system_release_proxy_for(_target_url: &str) -> Result<Option<String>, String> {
    use system_configuration::core_foundation::number::CFNumber;
    use system_configuration::core_foundation::string::CFString;
    use system_configuration::dynamic_store::SCDynamicStoreBuilder;

    let settings = SCDynamicStoreBuilder::new("IceRoot Wallet")
        .build()
        .and_then(|store| store.get_proxies())
        .ok_or_else(proxy_unavailable)?;
    let number = |key: &str| {
        settings
            .find(&CFString::new(key))
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i32())
    };
    // A proxy script or automatic discovery can require a proxy even with no manual entry.
    // Do not guess a direct route when these settings cannot be evaluated.
    if number("ProxyAutoConfigEnable") == Some(1) || number("ProxyAutoDiscoveryEnable") == Some(1) {
        return Err(proxy_unavailable());
    }
    for (kind, prefix) in [
        ("HTTPS", "http://"),
        ("SOCKS", "socks5h://"),
        ("HTTP", "http://"),
    ] {
        if number(&format!("{kind}Enable")) != Some(1) {
            continue;
        }
        let host = settings
            .find(&CFString::new(&format!("{kind}Proxy")))
            .and_then(|value| value.downcast::<CFString>())
            .ok_or_else(proxy_unavailable)?;
        let port = number(&format!("{kind}Port")).ok_or_else(proxy_unavailable)?;
        return Ok(Some(format!("{prefix}{host}:{port}")));
    }
    Ok(None)
}

/// Prefer an explicit HTTPS or general proxy, then an HTTP proxy that can tunnel HTTPS.
fn release_proxy_for(target_url: &str) -> Result<Option<String>, String> {
    let proxy = [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ]
    .into_iter()
    .filter_map(std::env::var_os)
    .find(|value| !value.is_empty())
    .map(|value| value.into_string())
    .transpose()
    .map_err(|_| "Could not read the release check proxy.".to_string())?;

    match proxy {
        Some(value) => Ok(Some(value)),
        None => system_release_proxy_for(target_url),
    }
}

/// Reject invalid overrides here. Automatic discovery can silently ignore them and go direct.
fn release_client_builder(
    proxy: Option<&str>,
    bypass: Option<reqwest::NoProxy>,
) -> Result<reqwest::ClientBuilder, String> {
    let mut builder = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none());
    if let Some(value) = proxy {
        let invalid = || "Could not configure the release check proxy.".to_string();
        let url = if value.contains("://") {
            reqwest::Url::parse(value)
        } else {
            reqwest::Url::parse(&format!("http://{value}"))
        }
        .map_err(|_| invalid())?;
        // Validate the same URI form the proxy matcher uses before handing it the URL.
        use tauri::http::uri::Scheme;
        let uri = url
            .as_str()
            .parse::<tauri::http::Uri>()
            .map_err(|_| invalid())?;
        let scheme = uri.scheme().ok_or_else(invalid)?;
        if uri.host().is_none()
            || (scheme != &Scheme::HTTP
                && scheme != &Scheme::HTTPS
                && !matches!(scheme.as_str(), "socks4" | "socks4a" | "socks5" | "socks5h"))
        {
            return Err(invalid());
        }
        let proxy = reqwest::Proxy::https(url).map_err(|_| invalid())?;
        builder = builder.proxy(proxy.no_proxy(bypass));
    }
    Ok(builder)
}

async fn read_capped_release_body(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Could not read the release answer: {error}"))?
    {
        push_release_chunk(&mut body, &chunk)?;
    }
    Ok(body)
}

/// Read-only check at startup and in Settings. Verifies the release metadata against
/// `release-manifest.json` from the same release. A failed proxy connection ends the check.
#[tauri::command]
async fn check_latest_release(
    state: tauri::State<'_, VerifiedReleaseState>,
) -> Result<VerifiedRelease, String> {
    let outcome =
        tokio::time::timeout(Duration::from_secs(LATEST_RELEASE_TIMEOUT_SECONDS), async {
            let proxy =
                tauri::async_runtime::spawn_blocking(|| release_proxy_for(LATEST_RELEASE_URL))
                    .await
                    .map_err(|_| proxy_unavailable())??;
            let builder = release_client_builder(proxy.as_deref(), reqwest::NoProxy::from_env())?;
            fetch_latest_release(builder).await
        })
        .await
        .map_err(|_| "The release check timed out.".to_string())?;
    if let Ok(mut guard) = state.0.lock() {
        *guard = outcome.as_ref().ok().cloned();
    }
    outcome
}

async fn fetch_latest_release(builder: reqwest::ClientBuilder) -> Result<VerifiedRelease, String> {
    let client = builder
        .build()
        .map_err(|error| format!("Could not set up the release check: {error}"))?;
    let response = client
        .get(LATEST_RELEASE_URL)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", LATEST_RELEASE_USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("Could not check for updates: {error}"))?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(format!("Could not check for updates: status {status}"));
    }
    let release_body = read_capped_release_body(response).await?;
    let (_tag, manifest_api_url) = parse_latest_release_manifest_url(&release_body)?;

    let manifest_response = client
        .get(&manifest_api_url)
        .header("Accept", "application/octet-stream")
        .header("User-Agent", LATEST_RELEASE_USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("Could not fetch the release manifest: {error}"))?;
    let manifest_status = manifest_response.status().as_u16();
    let manifest_body = if manifest_status == 200 {
        read_capped_release_body(manifest_response).await?
    } else if matches!(manifest_status, 301 | 302 | 303 | 307 | 308) {
        let location = manifest_response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| {
                "Could not verify the release manifest download location.".to_string()
            })?;
        let redirect_url = allowed_release_redirect_url(location)?;
        let redirect_lookup = redirect_url.clone();
        let redirect_proxy =
            tauri::async_runtime::spawn_blocking(move || release_proxy_for(&redirect_lookup))
                .await
                .map_err(|_| proxy_unavailable())??;
        let redirect_client =
            release_client_builder(redirect_proxy.as_deref(), reqwest::NoProxy::from_env())?
                .build()
                .map_err(|error| format!("Could not set up the release check: {error}"))?;
        let redirected = redirect_client
            .get(&redirect_url)
            .header("User-Agent", LATEST_RELEASE_USER_AGENT)
            .send()
            .await
            .map_err(|error| format!("Could not download the release manifest: {error}"))?;
        let redirected_status = redirected.status().as_u16();
        if redirected_status != 200 {
            return Err(format!(
                "Could not download the release manifest: status {redirected_status}"
            ));
        }
        read_capped_release_body(redirected).await?
    } else {
        return Err(format!(
            "Could not fetch the release manifest: status {manifest_status}"
        ));
    };

    verify_release_record(&release_body, &manifest_body, current_release_platform())
}

/// The routes the picker may read from an address that is not saved yet, to show the holder the
/// chain before they confirm it. All are read-only POSTs of the node API.
const PROBE_TARGETS: [&str; 5] = [
    "/network/list",
    "/network/configuration",
    "/network/status",
    "/indexer/status",
    "/account/balance",
];

/// Whether `request` may go to `base`: `base` is a node API address of the right shape, and it is
/// an address of `saved` (a profile's relay or indexer), or the request is one of the `PROBE_TARGETS`
/// as a POST.
fn node_request_allowed(request: &NodeRequest, saved: &HashSet<String>) -> Result<(), String> {
    if !validate_node_base(&request.base) {
        return Err("The node request's address is not a node API address.".into());
    }
    let probe = request.method == "POST" && PROBE_TARGETS.contains(&request.target.as_str());
    if saved.contains(&request.base) || probe {
        Ok(())
    } else {
        Err("The node request's address is not one a saved network names.".into())
    }
}

/// The node addresses of one network setting.
fn network_node_bases(network: &NetworkSetting) -> Vec<String> {
    let mut bases = vec![network.relay.clone()];
    if let Some(indexer) = &network.indexer {
        bases.push(indexer.clone());
    } else if let Some(derived) = derived_indexer(&network.relay) {
        bases.push(derived);
    }
    bases
}

/// The node addresses the saved profiles name.
#[cfg(test)]
fn saved_node_bases(state: &AppState) -> HashSet<String> {
    state
        .user_profiles
        .iter()
        .flat_map(|profile| network_node_bases(&profile.network))
        .collect()
}

/// The node addresses currently permitted for `node_request`: the active unlocked profile's saved
/// network plus any unmigrated legacy v2 profiles. Locked v3 profiles contribute none.
fn active_node_bases(state_file: &Path, vault: &Arc<Mutex<VaultSession>>) -> HashSet<String> {
    let mut bases = HashSet::new();
    let session = lock_vault_session(vault);
    if let Some(unlocked) = &session.unlocked {
        for base in network_node_bases(&unlocked.saved_network) {
            bases.insert(base);
        }
    }
    drop(session);
    if let Ok(index) = read_index(state_file) {
        for profile in &index.legacy_profiles {
            for base in network_node_bases(&profile.network) {
                bases.insert(base);
            }
        }
    }
    bases
}

/// The indexer address of a relay: the same host and the next port, or, behind an HTTPS front door
/// (an https address without a port), `/indexer/api` on the same host (`indexerFor` in
/// `src/networks.ts`).
fn derived_indexer(relay: &str) -> Option<String> {
    let (scheme, rest) = relay.split_once("://")?;
    let authority = rest.strip_suffix("/api")?;
    if authority.contains('/') {
        return None;
    }
    let (host, port) = split_authority(authority);
    let Some(port) = port else {
        return (scheme == "https").then(|| format!("https://{host}{INDEXER_PATH}"));
    };
    let next = port
        .parse::<u32>()
        .ok()?
        .checked_add(1)
        .filter(|port| *port <= 65_535)?;
    Some(format!("{scheme}://{host}:{next}/api"))
}

/// Sends a node request (`nodeTransport` in `src/network.ts`, `nodePost` in `src/heartwood.ts`) to
/// the address it names and returns the node's answer: `send_node_request`, after
/// `node_request_allowed`.
#[tauri::command]
async fn node_request(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    vault: tauri::State<'_, ProfileVault>,
    request: NodeRequest,
) -> Result<NodeAnswer, String> {
    let saved = {
        let _guard = keystore_guard(&lock)?;
        active_node_bases(&state_path(&app)?, &vault.0)
    };
    node_request_allowed(&request, &saved)?;
    let base = request.base.clone();
    send_node_request(&base, request).await
}

// Swap links are pasted locally. Only the one-use bearer and (on return) an
// encrypted packet go to the relay. No URL or headers are supplied by a page.
const SWAP_GENESIS: &str = "355df584875be7a1f2d5c581afc3e6cb161e70fc9ea114922336139c16a9f454";
const SWAP_ERROR: &str = "The Swap request is invalid, unavailable or closed.";

fn swap_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn swap_post(
    step: &str,
    token: &str,
    packet: Option<&str>,
) -> Result<(&'static str, String), &'static str> {
    if !swap_hash(token) {
        return Err(SWAP_ERROR);
    }
    match (step, packet) {
        ("request", None) => Ok(("https://swap.iceroot.com/v1/wallet/request", "{}".into())),
        ("claim", None) => Ok(("https://swap.iceroot.com/v1/wallet/claim", "{}".into())),
        ("response", Some(data))
            if (39..=43728).contains(&data.len())
                && data.len() % 4 != 1
                && data
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') =>
        {
            Ok((
                "https://swap.iceroot.com/v1/wallet/response",
                serde_json::json!({"packet": data}).to_string(),
            ))
        }
        _ => Err(SWAP_ERROR),
    }
}

/// The SDK parses the exact portal text and binds it to the held account and saved
/// Testnet identity before asking. Only the native dialog can approve this request.
#[tauri::command]
async fn sign_validator_portal(
    webview: tauri::Webview,
    profile_id: String,
    key: u64,
    message: String,
) -> Result<String, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        tauri_plugin_iceroot::portal_sign_in(&webview, &profile_id, key, &message, |review| {
            let response = rfd::MessageDialog::new()
                .set_title("Sign in to the IceRoot Validator Portal?")
                .set_description(review)
                .set_parent(&webview.window())
                .set_buttons(rfd::MessageButtons::OkCancelCustom(
                    "Sign message".into(),
                    "Cancel".into(),
                ))
                .show();
            matches!(response, rfd::MessageDialogResult::Custom(label) if label == "Sign message")
        })
        .map_err(|error| match error.code() {
            "Declined" => "Declined",
            _ => "InvalidSignIn",
        })
    })
    .await
    .map_err(|_| "InvalidSignIn")?
}

#[tauri::command]
async fn swap_relay(
    vault: tauri::State<'_, ProfileVault>,
    step: String,
    token: String,
    packet: Option<String>,
) -> Result<String, &'static str> {
    let (url, body) = swap_post(&step, &token, packet.as_deref())?;
    let generation = {
        let session = lock_vault_session(&vault.0);
        let network = &session.unlocked.as_ref().ok_or(SWAP_ERROR)?.saved_network;
        if network.chain_id.as_deref() != Some("17668")
            || network.nethash.as_deref() != Some(SWAP_GENESIS)
        {
            return Err(SWAP_ERROR);
        }
        session.generation
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .referer(false)
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| SWAP_ERROR)?;
    let mut response = client
        .post(url)
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .header("Cache-Control", "no-store")
        .body(body)
        .send()
        .await
        .map_err(|_| SWAP_ERROR)?;
    if response.status().as_u16() != 200 {
        return Err(SWAP_ERROR);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| SWAP_ERROR)? {
        if bytes.len() + chunk.len() > 44_000 {
            return Err(SWAP_ERROR);
        }
        bytes.extend_from_slice(&chunk);
    }
    if generation != lock_vault_session(&vault.0).generation {
        return Err(SWAP_ERROR);
    }
    String::from_utf8(bytes).map_err(|_| SWAP_ERROR)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SwapSide {
    asset_id: String,
    amount: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SwapFile {
    version: u8,
    maker: String,
    maker_nonce: u64,
    expiry_height: u32,
    give: SwapSide,
    want: SwapSide,
    offer_id: String,
    witness: String,
}

fn decode_swap(text: &str) -> Option<heartwood_crypto::assets::Swap> {
    use heartwood_crypto::assets::{Swap, SwapOffer};
    use heartwood_primitives::{address::Hrp, hex, Address, AssetId};
    if text.len() > 16_384 || !text.is_ascii() {
        return None;
    }
    // Typed deserialization rejects duplicate and unknown fields at every level,
    // without passing the offer's integer nonce through a floating-point value.
    let file: SwapFile = serde_json::from_str(text).ok()?;
    let maker = Address::parse(&file.maker, Hrp::Tice).ok()?;
    let offer = SwapOffer::new(
        maker,
        AssetId::parse_hex(&file.give.asset_id).ok()?,
        file.give.amount.parse().ok()?,
        AssetId::parse_hex(&file.want.asset_id).ok()?,
        file.want.amount.parse().ok()?,
        file.expiry_height,
        file.maker_nonce,
    )
    .ok()?;
    if file.version != 1
        || file.maker_nonce == u64::MAX
        || file.maker != maker.to_text(Hrp::Tice)
        || !swap_hash(&file.give.asset_id)
        || !swap_hash(&file.want.asset_id)
        || offer.give_amount().to_string() != file.give.amount
        || offer.want_amount().to_string() != file.want.amount
        || hex::encode(offer.id().as_bytes()) != file.offer_id
    {
        return None;
    }
    let mut body = offer.unsigned_bytes();
    let witness = hex::decode(&file.witness).ok()?;
    if hex::encode(&witness) != file.witness {
        return None;
    }
    body.extend(witness);
    let swap = Swap::from_bytes(&body, 1).ok()?;
    (swap.witness().len() == 1 && swap.witness()[0].member == 0 && swap.to_bytes() == body)
        .then_some(swap)
}

fn wallet_public_key(raw: &str) -> Option<heartwood_primitives::AnyPublicKey> {
    use heartwood_primitives::{hex, mldsa::PUBLIC_KEY_LEN, AnyPublicKey, SchemeId};
    if raw.len() != 2 * PUBLIC_KEY_LEN {
        return None;
    }
    AnyPublicKey::from_bytes(SchemeId::MlDsa65, &hex::decode(raw).ok()?).ok()
}

#[tauri::command]
fn account_key_id(public_key: String) -> Result<String, &'static str> {
    let key = wallet_public_key(&public_key).ok_or("This wallet's key could not be checked.")?;
    Ok(heartwood_primitives::hex::encode(&key.key_id().0))
}

// The SDK file reader checks framing and ID, but verification also needs the
// maker's live authentication record. Only first use may carry a key.
fn verified_swap(
    text: &str,
    key: Option<&str>,
    key_id: Option<&str>,
    taker_nonce: u64,
) -> Option<String> {
    use heartwood_crypto::transactions::{
        builders::Builder, verify_offer_witness, Authentication, Transaction, TxRules, Witness,
    };
    use heartwood_primitives::{
        address::Hrp,
        hex,
        mldsa::{
            self_test_has_passed, selftest, AfterAccept, CrossCheckPolicy, Sampling, SIGNATURE_LEN,
        },
        signing::{ChainIdentity, SigningContext, SigningScope},
        Address, Amount, AnySignature, SchemeId,
    };
    if !self_test_has_passed() {
        selftest::run().ok()?;
    }
    let swap = decode_swap(text)?;
    let maker = swap.offer().maker();
    let public = match (key, key_id, swap.carried_key(), swap.offer().maker_nonce()) {
        (None, None, Some(carried), 0) if Address::from_public_key(carried) == *maker => {
            carried.clone()
        }
        (Some(raw), Some(id), None, 1..) => {
            let key = wallet_public_key(raw)?;
            if hex::encode(&key.key_id().0) != id {
                return None;
            }
            key
        }
        _ => return None,
    };
    let scope = SigningScope {
        chain: ChainIdentity {
            chain_id: 17668,
            genesis_hash: hex::decode_array(SWAP_GENESIS).ok()?,
            hrp: Hrp::Tice,
        },
        context: SigningContext::Chain,
    };
    let policy = CrossCheckPolicy {
        transactions: Sampling { every: 0 },
        consensus_objects: AfterAccept,
    };
    verify_offer_witness(&swap, &Authentication::Key(public.clone()), &scope, &policy).ok()?;

    // Measure a full single-key SWAP before approval. No real signature is
    // produced. There is no memo and ML-DSA-65 uses fixed-width entries.
    if taker_nonce == 0 {
        return None;
    }
    let mut rules = TxRules::default();
    rules.seedbed.assets = true;
    rules.seedbed.swaps = true;
    let sender = Address::from_public_key(&public);
    let unsigned = Builder::new(sender, taker_nonce, Amount::ZERO, &scope, &rules)
        .swap(*swap.offer(), swap.witness().to_vec())
        .ok()?;
    let shape = Witness {
        scheme: SchemeId::MlDsa65,
        member: 0,
        public_key: (taker_nonce == 1).then_some(public),
        signature: AnySignature::from_bytes(SchemeId::MlDsa65, &[0; SIGNATURE_LEN]).ok()?,
    };
    let transaction = Transaction::from_parts(&unsigned, &[shape], &rules).ok()?;
    (transaction.len() <= 32_768).then(|| hex::encode(swap.offer().id().as_bytes()))
}

#[tauri::command]
fn verify_swap_offer(
    offer_file: String,
    key: Option<String>,
    key_id: Option<String>,
    taker_nonce: String,
) -> Result<String, &'static str> {
    let nonce = taker_nonce.parse().map_err(|_| SWAP_ERROR)?;
    verified_swap(&offer_file, key.as_deref(), key_id.as_deref(), nonce).ok_or(SWAP_ERROR)
}

// Keep only the latest connected take for each wallet, inside the encrypted
// profile. No link, signature, token or site session is persisted.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SwapReceipt {
    taker: String,
    offer_id: String,
    transaction_id: String,
    expiry_height: u32,
    chain_id: u32,
    genesis_hash: String,
}

impl SwapReceipt {
    fn valid(&self, profile: &UserProfile) -> bool {
        self.chain_id == 17668
            && self.genesis_hash == SWAP_GENESIS
            && swap_hash(&self.offer_id)
            && swap_hash(&self.transaction_id)
            && self.expiry_height >= 2
            && profile.wallets.iter().any(|wallet| {
                matches!(wallet.kind, WalletKind::Phrase) && wallet.address == self.taker
            })
    }
}

#[tauri::command]
fn swap_receipt(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
    taker: String,
    receipt: Option<SwapReceipt>,
    previous: Option<String>,
    clear: Option<bool>,
) -> Result<Option<SwapReceipt>, VaultError> {
    let vault = app.state::<ProfileVault>();
    let _guard = persistence_guard(&lock)?;
    let mut session = lock_vault_session(&vault.0);
    let active = session
        .unlocked
        .as_mut()
        .filter(|u| u.profile_id == profile_id)
        .ok_or_else(VaultError::vault_locked)?;
    update_swap_receipt(
        &app_data_dir_of(&app)?,
        active,
        &taker,
        receipt,
        previous.as_deref(),
        clear.unwrap_or(false),
    )
}

fn update_swap_receipt(
    data_dir: &Path,
    active: &mut UnlockedVault,
    taker: &str,
    receipt: Option<SwapReceipt>,
    previous: Option<&str>,
    clear: bool,
) -> Result<Option<SwapReceipt>, VaultError> {
    let current = active.swap_receipts.iter().find(|item| item.taker == taker);
    if receipt.is_none() && !clear {
        return Ok(current.cloned());
    }
    if current.map(|item| item.transaction_id.as_str()) != previous
        || (clear && (previous.is_none() || receipt.is_some()))
        || receipt.as_ref().is_some_and(|item| item.taker != taker)
        || active.saved_network.chain_id.as_deref() != Some("17668")
        || active.saved_network.nethash.as_deref() != Some(SWAP_GENESIS)
    {
        return Err(VaultError::invalid_argument(
            "Review the latest Swap receipt first.",
        ));
    }
    let id = &active.profile_id;
    let envelope = read_current_vault(data_dir, id, active.fingerprint)?;
    let plaintext = tauri_plugin_iceroot::vault_crypto::open_vault_with_key(
        &active.vault_key,
        id.as_bytes(),
        &envelope,
    )
    .map_err(VaultError::from_keystore_error)?;
    let mut payload = decode_vault_payload(&plaintext, id)?;
    if receipt
        .as_ref()
        .is_some_and(|item| !item.valid(&payload.profile))
    {
        return Err(VaultError::invalid_argument("Invalid Swap receipt."));
    }
    payload.swap_receipts.retain(|item| item.taker != taker);
    payload.swap_receipts.extend(receipt.iter().cloned());
    let bytes = encode_vault_payload(&payload)?;
    let envelope =
        tauri_plugin_iceroot::vault_crypto::reseal_vault(&active.vault_key, id.as_bytes(), &bytes)
            .map_err(VaultError::from_keystore_error)?;
    active.fingerprint = write_vault_file(data_dir, id, Some(active.fingerprint), &envelope)?;
    active.swap_receipts = payload.swap_receipts;
    Ok(receipt)
}

// Session and revision are memory-only. Reopening the same profile invalidates
// outstanding work. A retry advances the revision even if the ID is on disk.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReminderScope {
    wallet_id: String,
    sender: String,
    chain_id: String,
    genesis_hash: String,
}

impl ReminderScope {
    fn includes(&self, item: &TransactionReminder) -> bool {
        item.sender == self.sender
            && item.chain_id == self.chain_id
            && item.genesis_hash == self.genesis_hash
    }

    fn active(&self, profile: &UserProfile) -> bool {
        profile.network.chain_id.as_ref() == Some(&self.chain_id)
            && profile.network.nethash.as_ref() == Some(&self.genesis_hash)
            && profile.wallets.iter().any(|wallet| {
                wallet.id == self.wallet_id
                    && matches!(wallet.kind, WalletKind::Phrase)
                    && wallet.address == self.sender
            })
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ReminderRequest {
    Affected {
        wallet_ids: Vec<String>,
    },
    List {
        scope: ReminderScope,
    },
    Record {
        scope: ReminderScope,
        revision: String,
        transaction_id: String,
    },
    Resolve {
        scope: ReminderScope,
        revision: String,
        transaction_id: String,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum ReminderResult {
    Affected {
        affected: bool,
    },
    Listed {
        scope: ReminderScope,
        revision: String,
        ids: Vec<String>,
    },
    Recorded {
        scope: ReminderScope,
        revision: String,
        transaction_id: String,
        existed: bool,
    },
    Resolved {
        scope: ReminderScope,
        revision: String,
        transaction_id: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReminderReply {
    profile_id: String,
    session: String,
    result: ReminderResult,
}

#[tauri::command]
fn transaction_reminders(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
    session: String,
    request: ReminderRequest,
) -> Result<ReminderReply, VaultError> {
    let vault = app.state::<ProfileVault>();
    transaction_reminders_in(
        &app_data_dir_of(&app)?,
        &lock,
        &vault.0,
        profile_id,
        session,
        request,
    )
}

fn transaction_reminders_in(
    data: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: String,
    session: String,
    request: ReminderRequest,
) -> Result<ReminderReply, VaultError> {
    let _guard = persistence_guard(lock)?;
    let mut state = lock_vault_session(vault);
    if state.generation.to_string() != session {
        return Err(VaultError::vault_locked());
    }
    let active = state
        .unlocked
        .as_mut()
        .filter(|u| u.profile_id == profile_id)
        .ok_or_else(VaultError::vault_locked)?;
    let result = update_reminders(data, active, request)?;
    Ok(ReminderReply {
        profile_id,
        session,
        result,
    })
}

fn update_reminders(
    data: &Path,
    active: &mut UnlockedVault,
    request: ReminderRequest,
) -> Result<ReminderResult, VaultError> {
    let id = &active.profile_id;
    // Check the on-disk version even for a read or an already stored retry.
    let envelope = read_current_vault(data, id, active.fingerprint)?;
    let plaintext = tauri_plugin_iceroot::vault_crypto::open_vault_with_key(
        &active.vault_key,
        id.as_bytes(),
        &envelope,
    )
    .map_err(VaultError::from_keystore_error)?;
    let mut payload = decode_vault_payload(&plaintext, id)?;
    drop(plaintext);
    let (scope, change) = match request {
        ReminderRequest::Affected { wallet_ids } => {
            if wallet_ids.is_empty()
                || wallet_ids.len() > 100
                || wallet_ids.iter().any(|id| !active.wallet_ids.contains(id))
            {
                return Err(VaultError::vault_changed());
            }
            let affected = payload.profile.wallets.iter().any(|wallet| {
                matches!(wallet.kind, WalletKind::Phrase)
                    && wallet_ids.contains(&wallet.id)
                    && payload
                        .transaction_reminders
                        .iter()
                        .any(|item| item.sender == wallet.address)
            });
            return Ok(ReminderResult::Affected { affected });
        }
        ReminderRequest::List { scope } => (scope, None),
        ReminderRequest::Record {
            scope,
            revision,
            transaction_id,
        } => (scope, Some((true, revision, transaction_id))),
        ReminderRequest::Resolve {
            scope,
            revision,
            transaction_id,
        } => (scope, Some((false, revision, transaction_id))),
    };
    if !scope.active(&payload.profile) {
        return Err(VaultError::vault_changed());
    }
    let account = (
        scope.sender.clone(),
        scope.chain_id.clone(),
        scope.genesis_hash.clone(),
    );
    let version = active.reminder_versions.get(&account).copied().unwrap_or(0);
    let Some((recording, revision, transaction_id)) = change else {
        let ids = payload
            .transaction_reminders
            .iter()
            .filter(|item| scope.includes(item))
            .map(|item| item.transaction_id.clone())
            .collect();
        return Ok(ReminderResult::Listed {
            scope,
            revision: version.to_string(),
            ids,
        });
    };
    if revision != version.to_string() || !is_hex_len(&transaction_id, 64, false) {
        return Err(VaultError::vault_changed());
    }
    let next = version
        .checked_add(1)
        .ok_or_else(VaultError::vault_changed)?;
    let item = TransactionReminder {
        chain_id: scope.chain_id.clone(),
        genesis_hash: scope.genesis_hash.clone(),
        sender: scope.sender.clone(),
        transaction_id: transaction_id.clone(),
    };
    let existed = payload.transaction_reminders.contains(&item);
    if !recording && !existed {
        return Err(VaultError::vault_changed());
    }
    if !recording || !existed {
        if recording {
            payload.transaction_reminders.push(item);
        } else {
            payload.transaction_reminders.retain(|entry| *entry != item);
        }
        let bytes = encode_vault_payload(&payload)?;
        let sealed = tauri_plugin_iceroot::vault_crypto::reseal_vault(
            &active.vault_key,
            id.as_bytes(),
            &bytes,
        )
        .map_err(VaultError::from_keystore_error)?;
        active.fingerprint = write_vault_file(data, id, Some(active.fingerprint), &sealed)?;
        active.transaction_reminders = payload.transaction_reminders;
    }
    active.reminder_versions.insert(account, next);
    read_current_vault(data, id, active.fingerprint)?;
    let revision = next.to_string();
    Ok(if recording {
        ReminderResult::Recorded {
            scope,
            revision,
            transaction_id,
            existed,
        }
    } else {
        ReminderResult::Resolved {
            scope,
            revision,
            transaction_id,
        }
    })
}

// ---- Unified profile index v3 and encrypted profile vaults ----

/// Non-sensitive chooser entry stored in v3 `app-state.json`. Never holds wallets, addresses,
/// contacts, or private custom node URLs.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileIndexEntry {
    id: String,
    name: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    hide_name: Option<bool>,
    #[serde(default)]
    avatar_id: Option<String>,
    #[serde(default = "default_background")]
    background_id: Option<String>,
    #[serde(default)]
    background_motion: bool,
    created_at: String,
    network_label: String,
    vault_version: u8,
}

/// On-disk index format (version 3). Legacy v2 profiles stay readable until migrated.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppIndexV3 {
    version: u8,
    theme: Theme,
    profiles: Vec<ProfileIndexEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    legacy_profiles: Vec<UserProfile>,
}

impl Default for AppIndexV3 {
    fn default() -> Self {
        Self {
            version: 3,
            theme: Theme::Dark,
            profiles: Vec::new(),
            legacy_profiles: Vec::new(),
        }
    }
}

/// Public profile summary returned to the profile chooser.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileSummary {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    hide_name: Option<bool>,
    avatar_id: Option<String>,
    background_id: Option<String>,
    background_motion: bool,
    created_at: String,
    network_label: String,
    requires_migration: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileIndexResponse {
    version: u8,
    theme: Theme,
    profiles: Vec<ProfileSummary>,
}

/// A lookup reference only. A removed signing wallet may be imported again.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TransactionReminder {
    chain_id: String,
    genesis_hash: String,
    sender: String,
    transaction_id: String,
}

impl TransactionReminder {
    fn valid(&self) -> bool {
        use heartwood_primitives::{address::Hrp, Address};
        self.chain_id
            .parse::<u64>()
            .is_ok_and(|id| id > 0 && id.to_string() == self.chain_id)
            && is_hex_len(&self.genesis_hash, 64, false)
            && is_hex_len(&self.transaction_id, 64, false)
            && validate_address(&self.sender)
            && [Hrp::Tice, Hrp::Ice].into_iter().any(|hrp| {
                Address::parse(&self.sender, hrp)
                    .is_ok_and(|address| address.to_text(hrp) == self.sender)
            })
    }
}

/// Plaintext payload stored inside `vaults/p-<hex(profile_id)>.irvault`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileVaultPayload {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    transaction_reminders: Vec<TransactionReminder>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    swap_receipts: Vec<SwapReceipt>,
    vault_version: u8,
    password_epoch: u64,
    profile: UserProfile,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    legacy_password_wallet_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UnlockedProfileResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    reminder_session: Option<String>,
    profile: UserProfile,
    legacy_password_wallet_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultSealedWallet {
    address: String,
    public_key: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct LegacyWalletInfo {
    id: String,
    name: String,
    address: String,
    index: u32,
    has_keystore: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct LegacyProfileInfo {
    id: String,
    name: String,
    avatar_id: Option<String>,
    background_id: Option<String>,
    background_motion: bool,
    network_label: String,
    wallets: Vec<LegacyWalletInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MigrateBeginResult {
    reminder_session: String,
    profile: UserProfile,
    auto_matched_wallet_ids: Vec<String>,
    remaining_legacy_wallet_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct MigrateWalletResult {
    remaining_legacy_wallet_ids: Vec<String>,
}

/// Structured command error returned by vault commands. Never contains secrets or OS paths.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct VaultError {
    code: &'static str,
    message: String,
}

impl VaultError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn vault_changed() -> Self {
        Self::new(
            "VaultChanged",
            "The wallet data changed in another window. Lock and open this profile again.",
        )
    }

    fn new_wallet_not_saved(cause: Self) -> Self {
        let guidance = "The wallet could not be saved. Keep your written recovery phrase. Leave setup and use Import wallet to try again.";
        let message = match cause.code {
            "VaultChanged" => format!("{} {guidance}", Self::vault_changed().message),
            "VaultLocked" => format!("{} {guidance}", Self::vault_locked().message),
            _ => guidance.to_owned(),
        };
        Self::new("NewWalletNotSaved", message)
    }

    fn reset_failed() -> Self {
        Self::new(
            "ResetFailed",
            "Could not clear wallet data. Your files were kept. Please try again.",
        )
    }

    fn reset_restore_pending() -> Self {
        Self::new("ResetRestorePending", Self::reset_failed().message)
    }

    fn reset_cleanup_pending() -> Self {
        Self::new("ResetCleanupPending", "Some wallet files could not be removed. Close any app using them and reopen IceRoot Wallet to finish clearing data.")
    }

    fn upgrade_conflict() -> Self {
        Self::new(
            "UpgradeConflict",
            "The saved vault does not match this profile. Both copies were kept.",
        )
    }

    fn vault_locked() -> Self {
        Self::new(
            "VaultLocked",
            "This profile is locked. Unlock it to continue.",
        )
    }

    fn wrong_password() -> Self {
        Self::new(
            "WrongPassword",
            "That password did not unlock this profile.",
        )
    }

    fn too_many_attempts(wait_secs: u64) -> Self {
        let unit = if wait_secs == 1 { "second" } else { "seconds" };
        Self::new(
            "TooManyAttempts",
            format!("Too many wrong password attempts. Try again in {wait_secs} {unit}."),
        )
    }

    fn profile_not_found() -> Self {
        Self::new("ProfileNotFound", "That profile was not found.")
    }

    fn profile_exists() -> Self {
        Self::new("ProfileExists", "A profile with this ID already exists.")
    }

    fn legacy_profile() -> Self {
        Self::new(
            "LegacyProfile",
            "This profile needs a profile password before it can be unlocked.",
        )
    }

    fn vault_corrupt(message: impl Into<String>) -> Self {
        Self::new("VaultCorrupt", message)
    }

    fn pin_not_changed() -> Self {
        Self::new("PinNotChanged", PIN_NOT_CHANGED)
    }

    fn pin_changed_meanwhile() -> Self {
        Self::new("PinChangedMeanwhile", PIN_CHANGED_MEANWHILE)
    }

    fn keystore_missing() -> Self {
        Self::new(
            "KeystoreMissing",
            "The saved keystore file for this wallet could not be found.",
        )
    }

    fn legacy_wallet_password_required() -> Self {
        Self::new(
            "LegacyWalletPasswordRequired",
            "This wallet still uses its previous wallet password. Enter it once to update it to your profile password.",
        )
    }

    fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new("InvalidArgument", message)
    }

    fn io_error(message: impl Into<String>) -> Self {
        Self::new("IoError", message)
    }

    fn from_plugin(error: tauri_plugin_iceroot::Error) -> Self {
        match error.code() {
            "WrongPasswordOrCorrupt" => {
                Self::new("WrongPassword", "That password did not open this wallet.")
            }
            "InvalidPassword" => Self::new("InvalidPassword", error.message()),
            "WrongWallet" => Self::new("WrongWallet", error.message()),
            "KeyReleased" => Self::new("KeyReleased", error.message()),
            "OutOfMemory" => Self::new("OutOfMemory", error.message()),
            "ParamsOutOfRange" => Self::new(
                "ParamsOutOfRange",
                "This keystore was not written with this wallet's settings, so it was not opened.",
            ),
            "Malformed" | "UnsupportedVersion" | "UnsupportedKdf" | "UnsupportedPayload" => {
                Self::new(
                    "KeystoreUnreadable",
                    "The stored keystore could not be read.",
                )
            }
            code => Self::new(code, error.message()),
        }
    }

    fn from_keystore_error(error: impl std::fmt::Display + VaultErrorCode) -> Self {
        match error.vault_code() {
            "WrongPasswordOrCorrupt" => Self::wrong_password(),
            "InvalidPassword" => Self::wrong_password(),
            "OutOfMemory" => Self::new("OutOfMemory", error.to_string()),
            _ => Self::vault_corrupt("The encrypted profile vault could not be read."),
        }
    }
}

trait VaultErrorCode {
    fn vault_code(&self) -> &'static str;
}

impl VaultErrorCode for tauri_plugin_iceroot::KeystoreError {
    fn vault_code(&self) -> &'static str {
        self.code()
    }
}

/// Active unlocked profile session kept in native memory only.
struct UnlockedVault {
    fingerprint: [u8; 32],
    reminder_versions: HashMap<(String, String, String), u64>,
    transaction_reminders: Vec<TransactionReminder>,
    swap_receipts: Vec<SwapReceipt>,
    profile_id: String,
    password: tauri_plugin_iceroot::Zeroizing<Vec<u8>>,
    vault_key: tauri_plugin_iceroot::VaultKey,
    password_epoch: u64,
    saved_network: NetworkSetting,
    wallet_ids: HashSet<String>,
    legacy_password_wallet_ids: Vec<String>,
}

impl UnlockedVault {
    fn check_keystore_write(&self, data_dir: &Path, epoch: u64) -> Result<(), VaultError> {
        if self.password_epoch != epoch {
            return Err(VaultError::vault_changed());
        }
        read_current_vault(data_dir, &self.profile_id, self.fingerprint)?;
        Ok(())
    }
}

impl std::fmt::Debug for UnlockedVault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UnlockedVault")
            .field("profile_id", &self.profile_id)
            .field("password_epoch", &self.password_epoch)
            .field("wallet_count", &self.wallet_ids.len())
            .field(
                "legacy_wallet_count",
                &self.legacy_password_wallet_ids.len(),
            )
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, Default)]
struct FailedAttempt {
    consecutive_failures: u32,
    locked_until: Option<Instant>,
}

#[derive(Default)]
struct VaultSession {
    unlocked: Option<UnlockedVault>,
    generation: u64,
    attempts: HashMap<String, FailedAttempt>,
}

impl Drop for VaultSession {
    fn drop(&mut self) {
        self.unlocked = None;
    }
}

impl VaultSession {
    fn lock_now(&mut self) -> u64 {
        self.unlocked = None;
        self.generation = self.generation.saturating_add(1);
        self.generation
    }

    fn check_backoff(&self, profile_id: &str, now: Instant) -> Result<(), VaultError> {
        if let Some(attempt) = self.attempts.get(profile_id) {
            if let Some(until) = attempt.locked_until {
                if now < until {
                    let remaining = until.saturating_duration_since(now);
                    let secs = remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0);
                    return Err(VaultError::too_many_attempts(secs.max(1)));
                }
            }
        }
        Ok(())
    }

    fn record_failure(&mut self, profile_id: &str, now: Instant) -> Option<u64> {
        let entry = self.attempts.entry(profile_id.to_owned()).or_default();
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        if entry.consecutive_failures >= BACKOFF_THRESHOLD {
            let shift = (entry.consecutive_failures - BACKOFF_THRESHOLD).min(3);
            let secs = (2u64 << shift).min(BACKOFF_CAP_SECS);
            entry.locked_until = Some(now + Duration::from_secs(secs));
            Some(secs)
        } else {
            None
        }
    }

    fn clear_failures(&mut self, profile_id: &str) {
        self.attempts.remove(profile_id);
    }
}

struct ProfileVault(Arc<Mutex<VaultSession>>);

fn shared_vault_session() -> Arc<Mutex<VaultSession>> {
    static SESSION: OnceLock<Arc<Mutex<VaultSession>>> = OnceLock::new();
    Arc::clone(SESSION.get_or_init(|| Arc::new(Mutex::new(VaultSession::default()))))
}

fn lock_vault_session(vault: &Arc<Mutex<VaultSession>>) -> std::sync::MutexGuard<'_, VaultSession> {
    vault
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn derive_network_label(network: &NetworkSetting) -> String {
    if network.kind == "testnet" {
        "Testnet".to_string()
    } else if network.relay == PRESET_DEVNET_ENDPOINT {
        "Devnet".to_string()
    } else {
        "Custom network".to_string()
    }
}

fn index_entry_from_profile(profile: &UserProfile) -> ProfileIndexEntry {
    ProfileIndexEntry {
        id: profile.id.clone(),
        name: profile.name.clone(),
        hide_name: profile.hide_name,
        avatar_id: profile.avatar_id.clone(),
        background_id: profile.background_id.clone(),
        background_motion: profile.background_motion,
        created_at: profile.created_at.clone(),
        network_label: derive_network_label(&profile.network),
        vault_version: VAULT_PAYLOAD_VERSION,
    }
}

fn validate_index_entry(entry: &ProfileIndexEntry) -> Result<(), String> {
    if !validate_id(&entry.id) {
        return Err("A profile entry has an invalid ID.".into());
    }
    if entry.vault_version != VAULT_PAYLOAD_VERSION {
        return Err("Unsupported profile vault version.".into());
    }
    if !validate_text(&entry.name, 80, false, false)
        || !validate_text(&entry.created_at, 64, false, false)
        || !validate_text(&entry.network_label, 40, false, false)
        || entry
            .avatar_id
            .as_deref()
            .is_some_and(|id| !validate_avatar_id(id))
        || entry
            .background_id
            .as_deref()
            .is_some_and(|id| !validate_background_id(id))
    {
        return Err("A profile entry has invalid metadata.".into());
    }
    Ok(())
}

fn validate_index(index: &AppIndexV3) -> Result<(), String> {
    if index.version != 3 {
        return Err("Unsupported wallet metadata version.".into());
    }
    if index.profiles.len() + index.legacy_profiles.len() > 100 {
        return Err("Too many user profiles.".into());
    }
    let mut ids = HashSet::new();
    for entry in &index.profiles {
        validate_index_entry(entry)?;
        if !ids.insert(entry.id.as_str()) {
            return Err("A user profile has an invalid or duplicate ID.".into());
        }
    }
    for legacy in &index.legacy_profiles {
        validate_user_profile(legacy)?;
        if !ids.insert(legacy.id.as_str()) {
            return Err("A user profile has an invalid or duplicate ID.".into());
        }
    }
    Ok(())
}

fn decode_index(data: &[u8]) -> Result<AppIndexV3, String> {
    let marker: VersionMarker = serde_json::from_slice(data)
        .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
    match marker.version {
        3 => {
            let index: AppIndexV3 = serde_json::from_slice(data)
                .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
            validate_index(&index)?;
            Ok(index)
        }
        2 => {
            let legacy: AppState = serde_json::from_slice(data)
                .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
            validate_state(&legacy)?;
            Ok(AppIndexV3 {
                version: 3,
                theme: legacy.theme,
                profiles: Vec::new(),
                legacy_profiles: legacy.user_profiles,
            })
        }
        _ => Err("Unsupported wallet metadata version.".into()),
    }
}

fn is_v3_index_file(path: &Path) -> bool {
    let Ok(file) = File::open(path) else {
        return false;
    };
    let mut data = Vec::new();
    if file
        .take(MAX_STATE_BYTES + 1)
        .read_to_end(&mut data)
        .is_err()
    {
        return false;
    }
    serde_json::from_slice::<VersionMarker>(&data).is_ok_and(|marker| marker.version == 3)
}

/// Read at most one byte over the limit so Start over can distinguish an
/// oversized but readable file from a temporary failure to read the index.
fn read_index_prefix(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not open wallet metadata: {error}")),
    };
    let mut data = Vec::new();
    file.take(MAX_STATE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|error| format!("Could not read wallet metadata: {error}"))?;
    Ok(Some(data))
}

fn read_index_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let data = read_index_prefix(path)?;
    if data
        .as_ref()
        .is_some_and(|bytes| bytes.len() as u64 > MAX_STATE_BYTES)
    {
        return Err("Wallet metadata is too large.".into());
    }
    Ok(data)
}

fn read_index(path: &Path) -> Result<AppIndexV3, String> {
    match read_index_bytes(path)? {
        Some(bytes) => decode_index(&bytes),
        None => Ok(AppIndexV3::default()),
    }
}

/// Bind work done outside the persistence lock to the exact saved profile list.
fn saved_index(path: &Path) -> Result<(AppIndexV3, [u8; 32]), VaultError> {
    let bytes = read_index_bytes(path)
        .map_err(VaultError::io_error)?
        .ok_or_else(VaultError::profile_not_found)?;
    let index = decode_index(&bytes).map_err(VaultError::io_error)?;
    Ok((index, sha256(&bytes)))
}

fn write_index_file(path: &Path, index: &AppIndexV3) -> Result<(), VaultError> {
    validate_index(index).map_err(VaultError::invalid_argument)?;
    let serialized = if index.profiles.is_empty() && !index.legacy_profiles.is_empty() {
        let legacy_state = AppState {
            version: 2,
            theme: index.theme,
            user_profiles: index.legacy_profiles.clone(),
        };
        serde_json::to_vec_pretty(&legacy_state)
            .map_err(|_| VaultError::io_error("Could not encode wallet metadata."))?
    } else {
        serde_json::to_vec_pretty(index)
            .map_err(|_| VaultError::io_error("Could not encode wallet metadata."))?
    };
    if serialized.len() as u64 > MAX_STATE_BYTES {
        return Err(VaultError::invalid_argument(
            "Wallet metadata is too large.",
        ));
    }
    write_state_file(path, &serialized)
        .map_err(|_| VaultError::io_error("Could not save wallet metadata."))
}

fn index_response(index: &AppIndexV3) -> ProfileIndexResponse {
    let mut profiles: Vec<ProfileSummary> = index
        .profiles
        .iter()
        .map(|entry| ProfileSummary {
            id: entry.id.clone(),
            name: entry.name.clone(),
            hide_name: entry.hide_name,
            avatar_id: entry.avatar_id.clone(),
            background_id: entry.background_id.clone(),
            background_motion: entry.background_motion,
            created_at: entry.created_at.clone(),
            network_label: entry.network_label.clone(),
            requires_migration: false,
        })
        .collect();
    for legacy in &index.legacy_profiles {
        profiles.push(ProfileSummary {
            id: legacy.id.clone(),
            name: legacy.name.clone(),
            hide_name: legacy.hide_name,
            avatar_id: legacy.avatar_id.clone(),
            background_id: legacy.background_id.clone(),
            background_motion: legacy.background_motion,
            created_at: legacy.created_at.clone(),
            network_label: derive_network_label(&legacy.network),
            requires_migration: true,
        });
    }
    ProfileIndexResponse {
        version: 3,
        theme: index.theme,
        profiles,
    }
}

fn vault_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(VAULT_DIR_NAME)
}

fn vault_file_path(data_dir: &Path, profile_id: &str) -> Result<PathBuf, VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    Ok(vault_dir(data_dir).join(format!("p-{}.irvault", hex_name(profile_id))))
}

/// Compare the exact file read by this operation while holding the persistence lock.
fn read_current_vault(
    data_dir: &Path,
    profile_id: &str,
    expected: [u8; 32],
) -> Result<Vec<u8>, VaultError> {
    let envelope = read_vault_file(data_dir, profile_id).map_err(|error| {
        if error.code == "VaultCorrupt" {
            VaultError::vault_changed()
        } else {
            error
        }
    })?;
    if sha256(&envelope) != expected {
        return Err(VaultError::vault_changed());
    }
    Ok(envelope)
}

fn write_vault_file(
    data_dir: &Path,
    profile_id: &str,
    expected: Option<[u8; 32]>,
    envelope: &[u8],
) -> Result<[u8; 32], VaultError> {
    if envelope.len() as u64 > MAX_VAULT_BYTES {
        return Err(VaultError::invalid_argument("Profile vault is too large."));
    }
    let path = vault_file_path(data_dir, profile_id)?;
    // Snapshot the index even when this save changes only data inside an existing vault.
    backup_wallet_index(&data_dir.join(STATE_FILE_NAME)).map_err(VaultError::io_error)?;
    copy_before_upgrade_write(&path, &path.with_extension(UPGRADE_VAULT_BACKUP)).map_err(
        |error| {
            VaultError::io_error(format!(
                "Could not back up the profile vault: {}",
                io_reason(&error)
            ))
        },
    )?;
    let dir = path
        .parent()
        .ok_or_else(|| VaultError::io_error("Could not find the vault directory."))?;
    create_private_dir(dir).map_err(|error| {
        VaultError::io_error(format!(
            "Could not create the vault directory: {}",
            io_reason(&error)
        ))
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|error| {
        VaultError::io_error(format!(
            "Could not stage the profile vault: {}",
            io_reason(&error)
        ))
    })?;
    temp.write_all(envelope)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| {
            VaultError::io_error(format!(
                "Could not write the profile vault: {}",
                io_reason(&error)
            ))
        })?;
    if let Some(previous) = expected {
        read_current_vault(data_dir, profile_id, previous)?;
        temp.persist(&path)
    } else {
        temp.persist_noclobber(&path)
    }
    .map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            return VaultError::vault_changed();
        }
        VaultError::io_error(format!(
            "Could not save the profile vault: {}",
            io_reason(&error.error)
        ))
    })?;
    Ok(sha256(envelope))
}

fn read_vault_file(data_dir: &Path, profile_id: &str) -> Result<Vec<u8>, VaultError> {
    let path = vault_file_path(data_dir, profile_id)?;
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(VaultError::vault_corrupt(
                "The encrypted profile vault file is missing.",
            ));
        }
        Err(error) => {
            return Err(VaultError::io_error(format!(
                "Could not open the profile vault: {}",
                io_reason(&error)
            )));
        }
    };
    let mut data = Vec::new();
    file.take(MAX_VAULT_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|error| {
            VaultError::io_error(format!(
                "Could not read the profile vault: {}",
                io_reason(&error)
            ))
        })?;
    if data.len() as u64 > MAX_VAULT_BYTES {
        return Err(VaultError::vault_corrupt("The profile vault is too large."));
    }
    Ok(data)
}

fn delete_vault_file(data_dir: &Path, profile_id: &str) -> Result<(), VaultError> {
    let path = vault_file_path(data_dir, profile_id)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(VaultError::io_error(format!(
            "Could not remove the profile vault: {}",
            io_reason(&error)
        ))),
    }
}

fn encode_vault_payload(
    payload: &ProfileVaultPayload,
) -> Result<tauri_plugin_iceroot::Zeroizing<Vec<u8>>, VaultError> {
    validate_vault_payload(payload, &payload.profile.id)?;
    let bytes = serde_json::to_vec(payload)
        .map_err(|_| VaultError::io_error("Could not encode the profile vault."))?;
    Ok(tauri_plugin_iceroot::Zeroizing::new(bytes))
}

fn decode_vault_payload(
    plaintext: &[u8],
    expected_profile_id: &str,
) -> Result<ProfileVaultPayload, VaultError> {
    let payload: ProfileVaultPayload = serde_json::from_slice(plaintext)
        .map_err(|_| VaultError::vault_corrupt("The decrypted profile vault could not be read."))?;
    validate_vault_payload(&payload, expected_profile_id)?;
    Ok(payload)
}

fn validate_vault_payload(
    payload: &ProfileVaultPayload,
    expected_profile_id: &str,
) -> Result<(), VaultError> {
    if payload.vault_version != VAULT_PAYLOAD_VERSION || payload.password_epoch == 0 {
        return Err(VaultError::vault_corrupt(
            "Unsupported profile vault payload version.",
        ));
    }
    if payload.profile.id != expected_profile_id {
        return Err(VaultError::vault_corrupt(
            "The profile vault does not match this profile.",
        ));
    }
    validate_user_profile(&payload.profile).map_err(VaultError::vault_corrupt)?;
    let mut reminders = HashSet::new();
    for item in &payload.transaction_reminders {
        if !item.valid() || !reminders.insert(item) {
            return Err(VaultError::vault_corrupt("Invalid transaction reminder."));
        }
    }
    let mut takers = HashSet::new();
    for item in &payload.swap_receipts {
        if !item.valid(&payload.profile) || !takers.insert(&item.taker) {
            return Err(VaultError::vault_corrupt("Invalid Swap receipt."));
        }
    }
    for id in &payload.legacy_password_wallet_ids {
        if !validate_id(id) {
            return Err(VaultError::vault_corrupt(
                "The profile vault contains an invalid wallet reference.",
            ));
        }
    }
    Ok(())
}

fn write_named_text_atomic(path: &Path, text: &str) -> Result<(), VaultError> {
    let dir = path
        .parent()
        .ok_or_else(|| VaultError::io_error("Could not find the keystore directory."))?;
    create_private_dir(dir).map_err(|error| {
        VaultError::io_error(format!(
            "Could not create the keystore directory: {}",
            io_reason(&error)
        ))
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|error| {
        VaultError::io_error(format!(
            "Could not stage the keystore: {}",
            io_reason(&error)
        ))
    })?;
    temp.write_all(text.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| {
            VaultError::io_error(format!(
                "Could not write the keystore: {}",
                io_reason(&error)
            ))
        })?;
    temp.persist(path).map_err(|error| {
        VaultError::io_error(format!(
            "Could not save the keystore: {}",
            io_reason(&error.error)
        ))
    })?;
    Ok(())
}

fn keystore_backup_path(
    ks_root: &Path,
    profile_id: &str,
    wallet_id: &str,
    epoch: u64,
) -> Result<PathBuf, VaultError> {
    if !validate_id(profile_id) || !validate_id(wallet_id) {
        return Err(VaultError::invalid_argument(
            "A keystore reference has an invalid ID.",
        ));
    }
    let dir = profile_keystore_dir(ks_root, profile_id).map_err(VaultError::invalid_argument)?;
    Ok(dir.join(format!("w-{}.irks.bak-{epoch}", hex_name(wallet_id))))
}

fn keystore_staged_path(
    ks_root: &Path,
    profile_id: &str,
    wallet_id: &str,
    epoch: u64,
) -> Result<PathBuf, VaultError> {
    if !validate_id(profile_id) || !validate_id(wallet_id) {
        return Err(VaultError::invalid_argument(
            "A keystore reference has an invalid ID.",
        ));
    }
    let dir = profile_keystore_dir(ks_root, profile_id).map_err(VaultError::invalid_argument)?;
    Ok(dir.join(format!("w-{}.irks.new-{epoch}", hex_name(wallet_id))))
}

/// Restores or cleans up any backup/staged keystore files left behind by an interrupted password
/// change. If a `.irks.bak-<E>` matches `vault_epoch`, the crash occurred before the new `.irvault`
/// committed, so the backup is atomically restored onto `.irks`. If `E < vault_epoch`, the new
/// `.irvault` committed after all `.irks` files were swapped, so the stale backup is removed.
fn recover_profile_keystores(
    ks_root: &Path,
    profile_id: &str,
    vault_epoch: u64,
) -> Result<(), VaultError> {
    let dir = profile_keystore_dir(ks_root, profile_id).map_err(VaultError::invalid_argument)?;
    let files = match fs::read_dir(&dir) {
        Ok(read) => read
            .map(|entry| entry.map(|e| e.path()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| {
                VaultError::io_error(format!(
                    "Could not inspect profile keystores: {}",
                    io_reason(&error)
                ))
            })?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(VaultError::io_error(format!(
                "Could not inspect profile keystores: {}",
                io_reason(&error)
            )));
        }
    };

    for path in &files {
        if !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(rest) = name.strip_prefix("w-") {
            if let Some((wid_hex, epoch_str)) = rest.split_once(".irks.bak-") {
                let (Some(wallet_id), Ok(bak_epoch)) =
                    (id_from_hex(wid_hex), epoch_str.parse::<u64>())
                else {
                    continue;
                };
                if bak_epoch == vault_epoch {
                    let target = keystore_path(ks_root, profile_id, &wallet_id)
                        .map_err(VaultError::invalid_argument)?;
                    let raw = fs::read_to_string(path).map_err(|error| {
                        VaultError::io_error(format!(
                            "Could not read keystore backup: {}",
                            io_reason(&error)
                        ))
                    })?;
                    if !validate_keystore_text(&raw) {
                        return Err(VaultError::vault_corrupt(
                            "A keystore backup from an interrupted password change is damaged.",
                        ));
                    }
                    fs::rename(path, &target).map_err(|error| {
                        VaultError::io_error(format!(
                            "Could not restore keystore backup: {}",
                            io_reason(&error)
                        ))
                    })?;
                } else if bak_epoch < vault_epoch {
                    let _ = fs::remove_file(path);
                }
            } else if let Some((wid_hex, epoch_str)) = rest.split_once(".irks.new-") {
                if id_from_hex(wid_hex).is_some() && epoch_str.parse::<u64>().is_ok() {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
    Ok(())
}

fn app_data_dir_of(app: &tauri::AppHandle) -> Result<PathBuf, VaultError> {
    app.path()
        .app_data_dir()
        .map_err(|_| VaultError::io_error("Could not find local app data directory."))
}

fn app_keystore_root_of(app: &tauri::AppHandle) -> Result<PathBuf, VaultError> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| VaultError::io_error("Could not find local app data directory."))
}

fn persistence_guard(lock: &PersistenceLock) -> Result<std::sync::MutexGuard<'_, ()>, VaultError> {
    lock.0
        .lock()
        .map_err(|_| VaultError::new("Internal", "Wallet metadata is busy."))
}

fn password_str(bytes: &[u8]) -> Result<&str, VaultError> {
    std::str::from_utf8(bytes)
        .map_err(|_| VaultError::invalid_argument("The password is not valid UTF-8 text."))
}

fn wallet_id_set(profile: &UserProfile) -> HashSet<String> {
    profile.wallets.iter().map(|w| w.id.clone()).collect()
}

/// Core of `profile_create`, testable without a Tauri window.
fn profile_create_in(
    data_dir: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile: UserProfile,
    password: tauri_plugin_iceroot::Secret,
) -> Result<UnlockedProfileResponse, VaultError> {
    validate_user_profile(&profile).map_err(VaultError::invalid_argument)?;
    tauri_plugin_iceroot::validate_new_password(&password).map_err(VaultError::from_plugin)?;

    let generation = lock_vault_session(vault).generation;
    let state_file = data_dir.join(STATE_FILE_NAME);
    {
        let _guard = persistence_guard(lock)?;
        let index = read_index(&state_file).map_err(VaultError::io_error)?;
        if index.profiles.len() + index.legacy_profiles.len() >= 100 {
            return Err(VaultError::invalid_argument("Too many user profiles."));
        }
        if index.profiles.iter().any(|p| p.id == profile.id)
            || index.legacy_profiles.iter().any(|p| p.id == profile.id)
        {
            return Err(VaultError::profile_exists());
        }
    }

    let payload = ProfileVaultPayload {
        transaction_reminders: Vec::new(),
        swap_receipts: Vec::new(),
        vault_version: VAULT_PAYLOAD_VERSION,
        password_epoch: 1,
        profile: profile.clone(),
        legacy_password_wallet_ids: Vec::new(),
    };
    let plaintext = encode_vault_payload(&payload)?;
    let pw_bytes = password.copy_bytes();
    let pw_text = password_str(&pw_bytes)?;
    let (envelope, vault_key) =
        tauri_plugin_iceroot::vault_crypto::seal_vault(pw_text, profile.id.as_bytes(), &plaintext)
            .map_err(VaultError::from_keystore_error)?;
    drop(plaintext);

    let _guard = persistence_guard(lock)?;
    let mut index = read_index(&state_file).map_err(VaultError::io_error)?;
    if index.profiles.len() + index.legacy_profiles.len() >= 100 {
        return Err(VaultError::invalid_argument("Too many user profiles."));
    }
    if index.profiles.iter().any(|p| p.id == profile.id)
        || index.legacy_profiles.iter().any(|p| p.id == profile.id)
    {
        return Err(VaultError::profile_exists());
    }

    let mut session = lock_vault_session(vault);
    if session.generation != generation {
        return Err(VaultError::vault_locked());
    }
    let fingerprint = write_vault_file(data_dir, &profile.id, None, &envelope)?;
    index.profiles.push(index_entry_from_profile(&profile));
    if let Err(error) = write_index_file(&state_file, &index) {
        let _ = delete_vault_file(data_dir, &profile.id);
        return Err(error);
    }

    session.generation = session.generation.saturating_add(1);
    session.clear_failures(&profile.id);
    session.unlocked = Some(UnlockedVault {
        fingerprint,
        reminder_versions: HashMap::new(),
        transaction_reminders: Vec::new(),
        swap_receipts: Vec::new(),
        profile_id: profile.id.clone(),
        password: pw_bytes,
        vault_key,
        password_epoch: 1,
        saved_network: profile.network.clone(),
        wallet_ids: wallet_id_set(&profile),
        legacy_password_wallet_ids: Vec::new(),
    });
    let reminder_session = Some(session.generation.to_string());
    drop(session);

    Ok(UnlockedProfileResponse {
        reminder_session,
        profile,
        legacy_password_wallet_ids: Vec::new(),
    })
}

/// Core of `profile_unlock`, testable without a Tauri window.
fn profile_unlock_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    password: tauri_plugin_iceroot::Secret,
    now: Instant,
) -> Result<UnlockedProfileResponse, VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    let generation = {
        let session = lock_vault_session(vault);
        session.check_backoff(profile_id, now)?;
        session.generation
    };

    let state_file = data_dir.join(STATE_FILE_NAME);
    let envelope = {
        let _guard = persistence_guard(lock)?;
        let index = read_index(&state_file).map_err(VaultError::io_error)?;
        if index.legacy_profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::legacy_profile());
        }
        if !index.profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::profile_not_found());
        }
        read_vault_file(data_dir, profile_id)?
    };

    let pw_bytes = password.copy_bytes();
    let pw_text = match password_str(&pw_bytes) {
        Ok(text) => text,
        Err(_) => {
            let mut session = lock_vault_session(vault);
            session.record_failure(profile_id, now);
            return Err(VaultError::wrong_password());
        }
    };

    let (plaintext, vault_key) = match tauri_plugin_iceroot::vault_crypto::open_vault(
        pw_text,
        profile_id.as_bytes(),
        &envelope,
    ) {
        Ok(opened) => opened,
        Err(error) => {
            if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") {
                let mut session = lock_vault_session(vault);
                session.record_failure(profile_id, now);
                return Err(VaultError::wrong_password());
            }
            return Err(VaultError::from_keystore_error(error));
        }
    };

    let payload = decode_vault_payload(&plaintext, profile_id)?;
    drop(plaintext);

    let _guard = persistence_guard(lock)?;
    let index = read_index(&state_file).map_err(VaultError::io_error)?;
    if !index.profiles.iter().any(|p| p.id == profile_id) {
        return Err(VaultError::profile_not_found());
    }
    let fingerprint = sha256(&envelope);
    read_current_vault(data_dir, profile_id, fingerprint)?;
    recover_profile_keystores(ks_root, profile_id, payload.password_epoch)?;

    let mut session = lock_vault_session(vault);
    // A lock during password derivation wins over a late unlock.
    if session.generation != generation {
        return Err(VaultError::vault_locked());
    }
    session.clear_failures(profile_id);
    session.generation = session.generation.saturating_add(1);
    session.unlocked = Some(UnlockedVault {
        fingerprint,
        reminder_versions: HashMap::new(),
        transaction_reminders: payload.transaction_reminders,
        swap_receipts: payload.swap_receipts,
        profile_id: payload.profile.id.clone(),
        password: pw_bytes,
        vault_key,
        password_epoch: payload.password_epoch,
        saved_network: payload.profile.network.clone(),
        wallet_ids: wallet_id_set(&payload.profile),
        legacy_password_wallet_ids: payload.legacy_password_wallet_ids.clone(),
    });
    let reminder_session = Some(session.generation.to_string());
    drop(session);

    Ok(UnlockedProfileResponse {
        reminder_session,
        profile: payload.profile,
        legacy_password_wallet_ids: payload.legacy_password_wallet_ids,
    })
}

/// Core of `profile_save` with injectable `PinConfirm` for unit tests and TOCTOU verification.
fn profile_save_in(
    data_dir: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile: UserProfile,
    confirm: &dyn PinConfirm,
) -> Result<UnlockedProfileResponse, VaultError> {
    validate_user_profile(&profile).map_err(VaultError::invalid_argument)?;
    let state_file = data_dir.join(STATE_FILE_NAME);

    let (gen_before, old_network, shown) = {
        let _guard = persistence_guard(lock)?;
        let session = lock_vault_session(vault);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile.id {
            return Err(VaultError::vault_locked());
        }
        let old = Pin {
            chain_id: unlocked.saved_network.chain_id.clone(),
            nethash: unlocked.saved_network.nethash.clone(),
        };
        let new = Pin {
            chain_id: profile.network.chain_id.clone(),
            nethash: profile.network.nethash.clone(),
        };
        let mut changes = Vec::new();
        if part_changed(&old.chain_id, &new.chain_id) || part_changed(&old.nethash, &new.nethash) {
            changes.push(PinChange {
                profile_id: profile.id.clone(),
                profile_name: pin_profile_label(&profile),
                old_node: Node {
                    relay: unlocked.saved_network.relay.clone(),
                    indexer: unlocked.saved_network.indexer.clone(),
                },
                new_node: Node {
                    relay: profile.network.relay.clone(),
                    indexer: profile.network.indexer.clone(),
                },
                old,
                new,
            });
        }
        (session.generation, unlocked.saved_network.clone(), changes)
    };

    if !shown.is_empty() && !confirm.confirm(&shown) {
        return Err(VaultError::pin_not_changed());
    }

    let _guard = persistence_guard(lock)?;
    let mut index = read_index(&state_file).map_err(VaultError::io_error)?;
    let Some(entry_pos) = index.profiles.iter().position(|e| e.id == profile.id) else {
        return Err(VaultError::profile_not_found());
    };

    let (expected, vault_key, password_epoch, pruned_legacy, swap_receipts, reminders) = {
        let session = lock_vault_session(vault);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile.id || session.generation != gen_before {
            return Err(if shown.is_empty() {
                VaultError::vault_locked()
            } else {
                VaultError::pin_changed_meanwhile()
            });
        }
        if !shown.is_empty() && unlocked.saved_network != old_network {
            return Err(VaultError::pin_changed_meanwhile());
        }
        let ids = wallet_id_set(&profile);
        let pruned: Vec<String> = unlocked
            .legacy_password_wallet_ids
            .iter()
            .filter(|id| ids.contains(*id))
            .cloned()
            .collect();
        let receipts: Vec<_> = unlocked
            .swap_receipts
            .iter()
            .filter(|item| item.valid(&profile))
            .cloned()
            .collect();
        (
            unlocked.fingerprint,
            unlocked.vault_key.clone(),
            unlocked.password_epoch,
            pruned,
            receipts,
            unlocked.transaction_reminders.clone(),
        )
    };

    let payload = ProfileVaultPayload {
        transaction_reminders: reminders,
        swap_receipts: swap_receipts.clone(),
        vault_version: VAULT_PAYLOAD_VERSION,
        password_epoch,
        profile: profile.clone(),
        legacy_password_wallet_ids: pruned_legacy.clone(),
    };
    let plaintext = encode_vault_payload(&payload)?;
    let envelope = tauri_plugin_iceroot::vault_crypto::reseal_vault(
        &vault_key,
        profile.id.as_bytes(),
        &plaintext,
    )
    .map_err(VaultError::from_keystore_error)?;
    drop(plaintext);

    let fingerprint = write_vault_file(data_dir, &profile.id, Some(expected), &envelope)?;

    let mut session = lock_vault_session(vault);
    if session.generation == gen_before {
        if let Some(unlocked) = &mut session.unlocked {
            if unlocked.profile_id == profile.id {
                unlocked.fingerprint = fingerprint;
                unlocked.saved_network = profile.network.clone();
                unlocked.wallet_ids = wallet_id_set(&profile);
                unlocked.legacy_password_wallet_ids = pruned_legacy.clone();
                unlocked.swap_receipts = swap_receipts;
            }
        }
    }
    drop(session);

    let updated_entry = index_entry_from_profile(&profile);
    if index.profiles[entry_pos] != updated_entry {
        index.profiles[entry_pos] = updated_entry;
        write_index_file(&state_file, &index)?;
    }
    Ok(UnlockedProfileResponse {
        reminder_session: None,
        profile,
        legacy_password_wallet_ids: pruned_legacy,
    })
}

/// Core of `profile_verify_password`, testable without a Tauri window.
fn profile_verify_password_in(
    data_dir: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    password: tauri_plugin_iceroot::Secret,
    now: Instant,
) -> Result<[u8; 32], VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    {
        let session = lock_vault_session(vault);
        session.check_backoff(profile_id, now)?;
    }
    let state_file = data_dir.join(STATE_FILE_NAME);
    let envelope = {
        let _guard = persistence_guard(lock)?;
        let index = read_index(&state_file).map_err(VaultError::io_error)?;
        if index.legacy_profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::legacy_profile());
        }
        if !index.profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::profile_not_found());
        }
        read_vault_file(data_dir, profile_id)?
    };
    let pw_bytes = password.copy_bytes();
    let pw_text = match password_str(&pw_bytes) {
        Ok(text) => text,
        Err(_) => {
            let mut session = lock_vault_session(vault);
            session.record_failure(profile_id, now);
            return Err(VaultError::wrong_password());
        }
    };
    match tauri_plugin_iceroot::vault_crypto::open_vault(pw_text, profile_id.as_bytes(), &envelope)
    {
        Ok((plaintext, _)) => {
            drop(plaintext);
            let mut session = lock_vault_session(vault);
            session.clear_failures(profile_id);
            Ok(sha256(&envelope))
        }
        Err(error) => {
            if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") {
                let mut session = lock_vault_session(vault);
                session.record_failure(profile_id, now);
                return Err(VaultError::wrong_password());
            }
            Err(VaultError::from_keystore_error(error))
        }
    }
}

/// Core of `profile_change_password`: ACID multi-file rotation with `.irks.bak-<old_epoch>` undo
/// logs and crash recovery on next unlock. `fail_before_vault_commit` is a test-only seam (always
/// false in production) so unit tests can simulate a crash right after swapping `.irks` files.
#[allow(clippy::too_many_arguments)]
fn profile_change_password_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    old_password: tauri_plugin_iceroot::Secret,
    new_password: tauri_plugin_iceroot::Secret,
    now: Instant,
    simulate_crash_before_vault_commit: bool,
) -> Result<(), VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    tauri_plugin_iceroot::validate_new_password(&new_password).map_err(VaultError::from_plugin)?;

    let (gen_before, expected) = {
        let session = lock_vault_session(vault);
        session.check_backoff(profile_id, now)?;
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        (session.generation, unlocked.fingerprint)
    };

    let state_file = data_dir.join(STATE_FILE_NAME);
    let envelope = {
        let _guard = persistence_guard(lock)?;
        let index = read_index(&state_file).map_err(VaultError::io_error)?;
        if !index.profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::profile_not_found());
        }
        read_current_vault(data_dir, profile_id, expected)?
    };

    let old_pw_bytes = old_password.copy_bytes();
    let old_pw_text = match password_str(&old_pw_bytes) {
        Ok(text) => text,
        Err(_) => {
            let mut session = lock_vault_session(vault);
            session.record_failure(profile_id, now);
            return Err(VaultError::wrong_password());
        }
    };
    let (plaintext, _) = match tauri_plugin_iceroot::vault_crypto::open_vault(
        old_pw_text,
        profile_id.as_bytes(),
        &envelope,
    ) {
        Ok(opened) => opened,
        Err(error) => {
            if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") {
                let mut session = lock_vault_session(vault);
                session.record_failure(profile_id, now);
                return Err(VaultError::wrong_password());
            }
            return Err(VaultError::from_keystore_error(error));
        }
    };
    {
        let mut session = lock_vault_session(vault);
        session.clear_failures(profile_id);
    }

    let payload = decode_vault_payload(&plaintext, profile_id)?;
    drop(plaintext);
    let old_epoch = payload.password_epoch;
    let new_epoch = old_epoch
        .checked_add(1)
        .ok_or_else(|| VaultError::vault_corrupt("Vault password epoch overflow."))?;
    let profile_json = pq_profile_json(&payload.profile.network)
        .ok_or_else(|| VaultError::vault_corrupt("The profile has invalid network settings."))?;

    let legacy_set: HashSet<&str> = payload
        .legacy_password_wallet_ids
        .iter()
        .map(String::as_str)
        .collect();
    let mut wallet_keystores: Vec<(String, String)> = Vec::new();
    {
        let _guard = persistence_guard(lock)?;
        let session = lock_vault_session(vault);
        if session
            .unlocked
            .as_ref()
            .is_none_or(|u| u.profile_id != profile_id)
            || session.generation != gen_before
        {
            return Err(VaultError::vault_locked());
        }
        drop(session);
        for wallet in &payload.profile.wallets {
            if !matches!(wallet.kind, WalletKind::Phrase) || legacy_set.contains(wallet.id.as_str())
            {
                continue;
            }
            if let Some(irks) =
                read_keystore(ks_root, profile_id, &wallet.id).map_err(VaultError::io_error)?
            {
                wallet_keystores.push((wallet.id.clone(), irks));
            }
        }
    }

    let new_pw_bytes = new_password.copy_bytes();
    let mut rotated: Vec<(String, String, String)> = Vec::with_capacity(wallet_keystores.len());
    for (wallet_id, old_irks) in wallet_keystores {
        let sealed = tauri_plugin_iceroot::change_keystore_password_for_profile(
            &profile_json,
            &old_irks,
            old_pw_bytes.clone(),
            new_pw_bytes.clone(),
        )
        .map_err(VaultError::from_plugin)?;
        rotated.push((wallet_id, old_irks, sealed.keystore));
    }

    let new_payload = ProfileVaultPayload {
        transaction_reminders: payload.transaction_reminders,
        swap_receipts: payload.swap_receipts,
        vault_version: VAULT_PAYLOAD_VERSION,
        password_epoch: new_epoch,
        profile: payload.profile,
        legacy_password_wallet_ids: payload.legacy_password_wallet_ids,
    };
    let new_plaintext = encode_vault_payload(&new_payload)?;
    let new_pw_text = password_str(&new_pw_bytes)?;
    let (new_vault_envelope, new_vault_key) = tauri_plugin_iceroot::vault_crypto::seal_vault(
        new_pw_text,
        profile_id.as_bytes(),
        &new_plaintext,
    )
    .map_err(VaultError::from_keystore_error)?;
    drop(new_plaintext);

    // Commit phase under PersistenceLock.
    let _guard = persistence_guard(lock)?;
    {
        let session = lock_vault_session(vault);
        if session
            .unlocked
            .as_ref()
            .is_none_or(|u| u.profile_id != profile_id)
            || session.generation != gen_before
        {
            return Err(VaultError::vault_locked());
        }
    }

    read_current_vault(data_dir, profile_id, expected)?;
    let mut staged_paths: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::with_capacity(rotated.len());
    for (wallet_id, old_irks, new_irks) in &rotated {
        let live =
            keystore_path(ks_root, profile_id, wallet_id).map_err(VaultError::invalid_argument)?;
        let bak = keystore_backup_path(ks_root, profile_id, wallet_id, old_epoch)?;
        let staged = keystore_staged_path(ks_root, profile_id, wallet_id, new_epoch)?;
        if let Err(error) = write_named_text_atomic(&bak, old_irks)
            .and_then(|()| write_named_text_atomic(&staged, new_irks))
        {
            let _ = fs::remove_file(&bak);
            let _ = fs::remove_file(&staged);
            for (_, prev_bak, prev_staged) in &staged_paths {
                let _ = fs::remove_file(prev_bak);
                let _ = fs::remove_file(prev_staged);
            }
            return Err(error);
        }
        staged_paths.push((live, bak, staged));
    }

    let rollback = |swapped: &[(PathBuf, PathBuf, PathBuf)]| {
        for (live, bak, staged) in swapped {
            let _ = fs::remove_file(staged);
            if bak.is_file() {
                let _ = fs::rename(bak, live);
            }
        }
    };

    for (index, (live, _, staged)) in staged_paths.iter().enumerate() {
        if let Err(error) = fs::rename(staged, live) {
            rollback(&staged_paths);
            let _ = index;
            return Err(VaultError::io_error(format!(
                "Could not update wallet keystore: {}",
                io_reason(&error)
            )));
        }
    }

    if simulate_crash_before_vault_commit {
        return Err(VaultError::io_error(
            "Simulated interruption before vault commit.",
        ));
    }

    let fingerprint = write_vault_file(data_dir, profile_id, Some(expected), &new_vault_envelope)
        .inspect_err(|_| rollback(&staged_paths))?;

    for (_, bak, _) in &staged_paths {
        let _ = fs::remove_file(bak);
    }

    let mut session = lock_vault_session(vault);
    if session.generation == gen_before {
        if let Some(unlocked) = &mut session.unlocked {
            if unlocked.profile_id == profile_id {
                unlocked.fingerprint = fingerprint;
                unlocked.password = new_pw_bytes;
                unlocked.vault_key = new_vault_key;
                unlocked.password_epoch = new_epoch;
            }
        }
    }
    drop(session);

    Ok(())
}

/// Core of `profile_rename_locked`, testable without a Tauri window.
fn profile_rename_locked_in(
    data_dir: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    new_name: &str,
    password: tauri_plugin_iceroot::Secret,
    now: Instant,
) -> Result<ProfileIndexResponse, VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    let trimmed = new_name.trim();
    if !validate_text(trimmed, 80, false, false) {
        return Err(VaultError::invalid_argument(
            "Enter a valid profile name (1 to 80 characters).",
        ));
    }
    {
        let session = lock_vault_session(vault);
        session.check_backoff(profile_id, now)?;
    }

    let state_file = data_dir.join(STATE_FILE_NAME);
    let envelope = {
        let _guard = persistence_guard(lock)?;
        let index = read_index(&state_file).map_err(VaultError::io_error)?;
        if index.legacy_profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::legacy_profile());
        }
        if !index.profiles.iter().any(|p| p.id == profile_id) {
            return Err(VaultError::profile_not_found());
        }
        read_vault_file(data_dir, profile_id)?
    };

    let pw_bytes = password.copy_bytes();
    let pw_text = match password_str(&pw_bytes) {
        Ok(text) => text,
        Err(_) => {
            let mut session = lock_vault_session(vault);
            session.record_failure(profile_id, now);
            return Err(VaultError::wrong_password());
        }
    };
    let (plaintext, vault_key) = match tauri_plugin_iceroot::vault_crypto::open_vault(
        pw_text,
        profile_id.as_bytes(),
        &envelope,
    ) {
        Ok(opened) => opened,
        Err(error) => {
            if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") {
                let mut session = lock_vault_session(vault);
                session.record_failure(profile_id, now);
                return Err(VaultError::wrong_password());
            }
            return Err(VaultError::from_keystore_error(error));
        }
    };
    {
        let mut session = lock_vault_session(vault);
        session.clear_failures(profile_id);
    }

    let mut payload = decode_vault_payload(&plaintext, profile_id)?;
    drop(plaintext);
    payload.profile.name = trimmed.to_string();
    let updated_plaintext = encode_vault_payload(&payload)?;
    let updated_envelope = tauri_plugin_iceroot::vault_crypto::reseal_vault(
        &vault_key,
        profile_id.as_bytes(),
        &updated_plaintext,
    )
    .map_err(VaultError::from_keystore_error)?;
    drop(updated_plaintext);

    let _guard = persistence_guard(lock)?;
    let mut index = read_index(&state_file).map_err(VaultError::io_error)?;
    let Some(entry) = index.profiles.iter_mut().find(|e| e.id == profile_id) else {
        return Err(VaultError::profile_not_found());
    };
    write_vault_file(
        data_dir,
        profile_id,
        Some(sha256(&envelope)),
        &updated_envelope,
    )?;
    entry.name = trimmed.to_string();
    write_index_file(&state_file, &index)?;
    Ok(index_response(&index))
}

/// Core of `profile_remove`, testable without a Tauri window.
#[allow(clippy::too_many_arguments)]
fn profile_remove_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    password: Option<tauri_plugin_iceroot::Secret>,
    force_confirm_name: Option<&str>,
    now: Instant,
) -> Result<(ProfileIndexResponse, bool), VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    let state_file = data_dir.join(STATE_FILE_NAME);
    enum RemoveTarget {
        V3 { name: String, envelope: Vec<u8> },
        Legacy { name: String },
    }
    let target = {
        let _guard = persistence_guard(lock)?;
        let index = read_index(&state_file).map_err(VaultError::io_error)?;
        if let Some(entry) = index.profiles.iter().find(|e| e.id == profile_id) {
            let envelope = read_vault_file(data_dir, profile_id).unwrap_or_default();
            RemoveTarget::V3 {
                name: entry.name.clone(),
                envelope,
            }
        } else if let Some(legacy) = index.legacy_profiles.iter().find(|p| p.id == profile_id) {
            RemoveTarget::Legacy {
                name: legacy.name.clone(),
            }
        } else {
            return Err(VaultError::profile_not_found());
        }
    };

    match &target {
        RemoveTarget::V3 { name, envelope } => {
            let forced = force_confirm_name.is_some_and(|typed| typed == name);
            if !forced {
                let Some(pw) = password else {
                    return Err(VaultError::invalid_argument(
                        "Enter the profile password or confirm the exact profile name to remove it.",
                    ));
                };
                {
                    let session = lock_vault_session(vault);
                    session.check_backoff(profile_id, now)?;
                }
                let pw_bytes = pw.copy_bytes();
                let pw_text = match password_str(&pw_bytes) {
                    Ok(text) => text,
                    Err(_) => {
                        let mut session = lock_vault_session(vault);
                        session.record_failure(profile_id, now);
                        return Err(VaultError::wrong_password());
                    }
                };
                match tauri_plugin_iceroot::vault_crypto::open_vault(
                    pw_text,
                    profile_id.as_bytes(),
                    envelope,
                ) {
                    Ok((plaintext, _)) => {
                        drop(plaintext);
                        let mut session = lock_vault_session(vault);
                        session.clear_failures(profile_id);
                    }
                    Err(error) => {
                        if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") {
                            let mut session = lock_vault_session(vault);
                            session.record_failure(profile_id, now);
                            return Err(VaultError::wrong_password());
                        }
                        return Err(VaultError::from_keystore_error(error));
                    }
                }
            }
        }
        RemoveTarget::Legacy { name } => {
            if force_confirm_name != Some(name.as_str()) {
                return Err(VaultError::invalid_argument(
                    "Type the exact profile name to remove this profile.",
                ));
            }
        }
    }

    let _guard = persistence_guard(lock)?;
    let mut index = read_index(&state_file).map_err(VaultError::io_error)?;
    let removed_v3 = index.profiles.iter().position(|e| e.id == profile_id);
    let removed_legacy = index
        .legacy_profiles
        .iter()
        .position(|p| p.id == profile_id);
    if let (Some(pos), RemoveTarget::V3 { envelope, .. }) = (removed_v3, &target) {
        let current = read_vault_file(data_dir, profile_id).unwrap_or_default();
        if current != *envelope
            || lock_vault_session(vault)
                .unlocked
                .as_ref()
                .is_some_and(|u| u.profile_id == profile_id && u.fingerprint != sha256(&current))
        {
            return Err(VaultError::vault_changed());
        }
        index.profiles.remove(pos);
    } else if let (Some(pos), RemoveTarget::Legacy { .. }) = (removed_legacy, &target) {
        index.legacy_profiles.remove(pos);
    } else {
        return Err(VaultError::profile_not_found());
    }
    write_index_file(&state_file, &index)?;
    let _ = delete_vault_file(data_dir, profile_id);
    if let Ok(path) = vault_file_path(data_dir, profile_id) {
        let _ = fs::remove_file(path.with_extension(UPGRADE_VAULT_BACKUP));
    }
    let _ = delete_profile_keystores(ks_root, profile_id);

    let mut session = lock_vault_session(vault);
    session.clear_failures(profile_id);
    let was_active = session
        .unlocked
        .as_ref()
        .is_some_and(|u| u.profile_id == profile_id);
    if was_active {
        session.lock_now();
    }
    drop(session);

    Ok((index_response(&index), was_active))
}

// During a reset, move each managed item within its own directory first. The
// original index still means "restore". Only replacing it with this exact
// record commits the reset. No filenames or profile data come from the record.
#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PendingReset {
    version: u8,
    clearing_index: [u8; 32],
}

struct ResetItem {
    live: PathBuf,
    staged: PathBuf,
    directory: bool,
}

impl ResetItem {
    fn present(&self, path: &Path) -> std::io::Result<bool> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e),
        };
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::fs::MetadataExt;
            // A junction can look like a directory.
            if meta.file_attributes() & 0x400 != 0 {
                return Err(std::io::Error::other("Unexpected reparse point."));
            }
        }
        if (self.directory && meta.is_dir()) || (!self.directory && meta.is_file()) {
            return Ok(true);
        }
        Err(std::io::Error::other("Unexpected wallet file type."))
    }

    fn move_if_present(&self, from: &Path, to: &Path) -> std::io::Result<()> {
        if self.present(from)? {
            if self.present(to)? {
                return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists));
            }
            fs::rename(from, to)?;
        }
        Ok(())
    }
}

fn sync_reset_directory(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

impl PendingReset {
    fn from_bytes(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice::<Self>(bytes)
            .ok()
            .filter(|r| r.version == 3)
    }

    fn items(&self, data: &Path, local: &Path) -> [ResetItem; 3] {
        let id: String = self
            .clearing_index
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        [
            ResetItem {
                live: data
                    .join(STATE_FILE_NAME)
                    .with_extension(UPGRADE_INDEX_BACKUP),
                staged: data.join(format!(".reset-{id}-backup")),
                directory: false,
            },
            ResetItem {
                live: local.join(KEYSTORE_DIR_NAME),
                staged: local.join(format!(".reset-{id}-keystores")),
                directory: true,
            },
            ResetItem {
                live: vault_dir(data),
                staged: data.join(format!(".reset-{id}-vaults")),
                directory: true,
            },
        ]
    }

    fn restore(&self, data: &Path, local: &Path) -> Result<(), VaultError> {
        for item in self.items(data, local).iter().rev() {
            item.move_if_present(&item.staged, &item.live)
                .map_err(|_| VaultError::reset_restore_pending())?;
        }
        Ok(())
    }

    // Hold both the persistence and session locks. No removal until persist succeeds.
    fn commit(&self, data: &Path, local: &Path) -> Result<(), VaultError> {
        let items = self.items(data, local);
        for item in &items {
            if item
                .present(&item.staged)
                .map_err(|_| VaultError::reset_restore_pending())?
            {
                return Err(VaultError::reset_restore_pending());
            }
        }
        let state = data.join(STATE_FILE_NAME);
        let stage = || -> Result<(), VaultError> {
            let bytes = serde_json::to_vec(self).map_err(|_| VaultError::reset_failed())?;
            for item in &items {
                item.move_if_present(&item.live, &item.staged)
                    .map_err(|_| VaultError::reset_failed())?;
            }
            sync_reset_directory(data).map_err(|_| VaultError::reset_failed())?;
            if local != data && local.try_exists().map_err(|_| VaultError::reset_failed())? {
                sync_reset_directory(local).map_err(|_| VaultError::reset_failed())?;
            }
            if saved_index(&state)?.1 != self.clearing_index {
                return Err(VaultError::vault_changed());
            }
            replace_state_file(&state, &bytes).map_err(|_| VaultError::reset_failed())
        };
        if let Err(error) = stage() {
            self.restore(data, local)?;
            return Err(error);
        }
        Ok(())
    }

    // Startup can only finish deleting detached items. It never moves live
    // files into the reset or uses a missing index as proof of confirmation.
    fn finish(&self, data: &Path, local: &Path) -> Result<AppIndexV3, VaultError> {
        let state = data.join(STATE_FILE_NAME);
        let committed = || {
            let bytes =
                read_index_bytes(&state).map_err(|_| VaultError::reset_cleanup_pending())?;
            if bytes.as_deref().and_then(Self::from_bytes).as_ref() != Some(self) {
                return Err(VaultError::reset_cleanup_pending());
            }
            Ok(())
        };
        committed()?;
        sync_reset_directory(data).map_err(|_| VaultError::reset_cleanup_pending())?;
        let items = self.items(data, local);
        for item in &items {
            if item
                .present(&item.live)
                .map_err(|_| VaultError::reset_cleanup_pending())?
            {
                return Err(VaultError::reset_cleanup_pending());
            }
        }
        for item in &items {
            if item
                .present(&item.staged)
                .map_err(|_| VaultError::reset_cleanup_pending())?
            {
                if item.directory {
                    fs::remove_dir_all(&item.staged)
                } else {
                    fs::remove_file(&item.staged)
                }
                .map_err(|_| VaultError::reset_cleanup_pending())?;
                if let Some(parent) = item.staged.parent() {
                    sync_reset_directory(parent)
                        .map_err(|_| VaultError::reset_cleanup_pending())?;
                }
            }
        }
        committed()?;
        for item in &items {
            if item
                .present(&item.live)
                .map_err(|_| VaultError::reset_cleanup_pending())?
                || item
                    .present(&item.staged)
                    .map_err(|_| VaultError::reset_cleanup_pending())?
            {
                return Err(VaultError::reset_cleanup_pending());
            }
        }
        let empty = AppIndexV3::default();
        let bytes =
            serde_json::to_vec_pretty(&empty).map_err(|_| VaultError::reset_cleanup_pending())?;
        replace_state_file(&state, &bytes).map_err(|_| VaultError::reset_cleanup_pending())?;
        Ok(empty)
    }
}

/// Called with the persistence lock before exposing the chooser.
fn load_or_recover_index(data: &Path, local: &Path) -> Result<AppIndexV3, VaultError> {
    let Some(bytes) =
        read_index_bytes(&data.join(STATE_FILE_NAME)).map_err(VaultError::io_error)?
    else {
        return Ok(AppIndexV3::default());
    };
    if let Some(pending) = PendingReset::from_bytes(&bytes) {
        return pending.finish(data, local);
    }
    let index = decode_index(&bytes).map_err(VaultError::io_error)?;
    if !index.profiles.is_empty() {
        let before = PendingReset {
            version: 3,
            clearing_index: sha256(&bytes),
        };
        before.restore(data, local)?;
    }
    Ok(index)
}

/// Core of `profile_reset_all`, testable without a Tauri window.
#[allow(clippy::too_many_arguments)]
fn profile_reset_all_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: Option<&str>,
    password: Option<tauri_plugin_iceroot::Secret>,
    confirm_reset: bool,
    now: Instant,
) -> Result<ProfileIndexResponse, VaultError> {
    if !confirm_reset {
        return Err(VaultError::invalid_argument(
            "Reset confirmation is required.",
        ));
    }
    let (Some(pid), Some(password)) = (profile_id, password) else {
        return Err(VaultError::invalid_argument(
            "Enter the profile password to clear all wallet data.",
        ));
    };
    let state = data_dir.join(STATE_FILE_NAME);
    let (before, generation) = {
        let _guard = persistence_guard(lock)?;
        let (index, before) = saved_index(&state)?;
        if !index.profiles.iter().any(|p| p.id == pid) {
            return Err(VaultError::profile_not_found());
        }
        (before, lock_vault_session(vault).generation)
    };
    let verified = profile_verify_password_in(data_dir, lock, vault, pid, password, now)?;
    let _guard = persistence_guard(lock)?;
    let mut session = lock_vault_session(vault);
    if session.generation != generation {
        return Err(VaultError::vault_locked());
    }
    if saved_index(&state)?.1 != before
        || session
            .unlocked
            .as_ref()
            .is_some_and(|active| active.profile_id != pid || active.fingerprint != verified)
    {
        return Err(VaultError::vault_changed());
    }
    read_current_vault(data_dir, pid, verified)?;
    let reset = PendingReset {
        version: 3,
        clearing_index: before,
    };
    if let Err(error) = reset.commit(data_dir, ks_root) {
        if error.code == "ResetRestorePending" {
            session.lock_now();
        }
        return Err(error);
    }
    session.lock_now();
    session.attempts.clear();
    drop(session);
    reset
        .finish(data_dir, ks_root)
        .map(|index| index_response(&index))
}

/// Core of `profile_legacy_info`, testable without a Tauri window.
fn profile_legacy_info_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    profile_id: &str,
) -> Result<LegacyProfileInfo, VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    let _guard = persistence_guard(lock)?;
    let index = read_index(&data_dir.join(STATE_FILE_NAME)).map_err(VaultError::io_error)?;
    let Some(legacy) = index.legacy_profiles.iter().find(|p| p.id == profile_id) else {
        return Err(VaultError::profile_not_found());
    };
    let wallets = legacy
        .wallets
        .iter()
        .filter(|w| matches!(w.kind, WalletKind::Phrase))
        .map(|w| {
            let has_keystore = keystore_path(ks_root, profile_id, &w.id)
                .is_ok_and(|path| fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()));
            LegacyWalletInfo {
                id: w.id.clone(),
                name: w.name.clone(),
                address: w.address.clone(),
                index: w.index.unwrap_or(0),
                has_keystore,
            }
        })
        .collect();
    Ok(LegacyProfileInfo {
        id: legacy.id.clone(),
        name: legacy.name.clone(),
        avatar_id: legacy.avatar_id.clone(),
        background_id: legacy.background_id.clone(),
        background_motion: legacy.background_motion,
        network_label: derive_network_label(&legacy.network),
        wallets,
    })
}

fn upgrade_keystores(
    root: &Path,
    profile: &UserProfile,
) -> Result<Vec<Option<String>>, VaultError> {
    profile
        .wallets
        .iter()
        .map(|wallet| {
            if matches!(wallet.kind, WalletKind::Phrase) {
                read_keystore(root, &profile.id, &wallet.id).map_err(VaultError::io_error)
            } else {
                Ok(None)
            }
        })
        .collect()
}

/// Core of `profile_migrate_begin` with smart auto-match optimization.
fn profile_migrate_begin_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    new_password: tauri_plugin_iceroot::Secret,
) -> Result<MigrateBeginResult, VaultError> {
    if !validate_id(profile_id) {
        return Err(VaultError::invalid_argument(
            "A profile reference has an invalid ID.",
        ));
    }
    tauri_plugin_iceroot::validate_new_password(&new_password).map_err(VaultError::from_plugin)?;

    let generation = {
        let session = lock_vault_session(vault);
        session.check_backoff(profile_id, Instant::now())?;
        session.generation
    };
    let state_file = data_dir.join(STATE_FILE_NAME);
    let (legacy, index_before, keystores, previous) = {
        let _guard = persistence_guard(lock)?;
        let (index, index_before) = saved_index(&state_file)?;
        let Some(legacy) = index
            .legacy_profiles
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
        else {
            return Err(VaultError::profile_not_found());
        };
        let keystores = upgrade_keystores(ks_root, &legacy)?;
        let previous = match fs::symlink_metadata(vault_file_path(data_dir, profile_id)?) {
            Ok(meta) if meta.is_file() => Some(read_vault_file(data_dir, profile_id)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            _ => return Err(VaultError::upgrade_conflict()),
        };
        (legacy, index_before, keystores, previous)
    };

    let profile_json = pq_profile_json(&legacy.network).ok_or_else(|| {
        VaultError::vault_corrupt("The legacy profile has invalid network settings.")
    })?;
    let new_pw_bytes = new_password.copy_bytes();
    let pw_text = password_str(&new_pw_bytes)?;
    let resumed = if let Some(envelope) = previous {
        let (contents, key) = tauri_plugin_iceroot::vault_crypto::open_vault(
            pw_text,
            profile_id.as_bytes(),
            &envelope,
        )
        .map_err(|error| {
            if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") {
                lock_vault_session(vault).record_failure(profile_id, Instant::now());
                VaultError::new(
                    "UpgradeAuthenticationFailed",
                    "Enter the password you used when you first tried to upgrade this profile.",
                )
            } else {
                VaultError::upgrade_conflict()
            }
        })?;
        Some((envelope, contents, key))
    } else {
        None
    };

    let mut auto_matched_wallet_ids = Vec::new();
    let mut remaining_legacy_wallet_ids = Vec::new();
    for (wallet, stored) in legacy.wallets.iter().zip(&keystores) {
        let Some(irks) = stored else { continue };
        match tauri_plugin_iceroot::check_keystore_password_for_profile(
            &profile_json,
            irks,
            new_pw_bytes.clone(),
            wallet.index.unwrap_or(0),
            &wallet.address,
        ) {
            Ok(true) => auto_matched_wallet_ids.push(wallet.id.clone()),
            Ok(false) | Err(_) => remaining_legacy_wallet_ids.push(wallet.id.clone()),
        }
    }

    let payload = ProfileVaultPayload {
        transaction_reminders: Vec::new(),
        swap_receipts: Vec::new(),
        vault_version: VAULT_PAYLOAD_VERSION,
        password_epoch: 1,
        profile: legacy.clone(),
        legacy_password_wallet_ids: remaining_legacy_wallet_ids.clone(),
    };
    let plaintext = encode_vault_payload(&payload)?;
    // An old index may have been restored over a newer vault. Only reuse an
    // authenticated, byte-for-byte match for the full initial upgrade payload.
    let resuming = resumed.is_some();
    let (envelope, vault_key) = if let Some((envelope, contents, key)) = resumed {
        if contents.as_slice() != plaintext.as_slice() {
            return Err(VaultError::upgrade_conflict());
        }
        (envelope, key)
    } else {
        tauri_plugin_iceroot::vault_crypto::seal_vault(pw_text, profile_id.as_bytes(), &plaintext)
            .map_err(VaultError::from_keystore_error)?
    };
    drop(plaintext);

    let _guard = persistence_guard(lock)?;
    let (mut index, index_now) = saved_index(&state_file)?;
    if index_now != index_before || upgrade_keystores(ks_root, &legacy)? != keystores {
        return Err(VaultError::vault_changed());
    }
    let Some(pos) = index
        .legacy_profiles
        .iter()
        .position(|p| p.id == profile_id)
    else {
        return Err(VaultError::profile_not_found());
    };
    let mut session = lock_vault_session(vault);
    if session.generation != generation {
        return Err(VaultError::vault_locked());
    }
    let fingerprint = if resuming {
        let fingerprint = sha256(&envelope);
        read_current_vault(data_dir, profile_id, fingerprint)?;
        fingerprint
    } else {
        write_vault_file(data_dir, profile_id, None, &envelope)?
    };
    index.legacy_profiles.remove(pos);
    index.profiles.push(index_entry_from_profile(&legacy));
    if let Err(error) = write_index_file(&state_file, &index) {
        if !resuming {
            read_current_vault(data_dir, profile_id, fingerprint)?;
            delete_vault_file(data_dir, profile_id)?;
        }
        return Err(error);
    }

    session.clear_failures(profile_id);
    session.generation = session.generation.saturating_add(1);
    session.unlocked = Some(UnlockedVault {
        fingerprint,
        reminder_versions: HashMap::new(),
        transaction_reminders: Vec::new(),
        swap_receipts: Vec::new(),
        profile_id: legacy.id.clone(),
        password: new_pw_bytes,
        vault_key,
        password_epoch: 1,
        saved_network: legacy.network.clone(),
        wallet_ids: wallet_id_set(&legacy),
        legacy_password_wallet_ids: remaining_legacy_wallet_ids.clone(),
    });
    let reminder_session = session.generation.to_string();
    drop(session);

    Ok(MigrateBeginResult {
        reminder_session,
        profile: legacy,
        auto_matched_wallet_ids,
        remaining_legacy_wallet_ids,
    })
}

/// Removes `wallet_id` from `legacy_password_wallet_ids` inside the active unlocked vault and
/// persists the re-sealed `.irvault` with a fresh nonce.
fn clear_legacy_wallet_flag_in(
    data_dir: &Path,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    wallet_id: &str,
    expected_gen: u64,
) -> Result<Vec<String>, VaultError> {
    let (vault_key, mut fingerprint) = {
        let session = lock_vault_session(vault);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id || session.generation != expected_gen {
            return Err(VaultError::vault_locked());
        }
        (unlocked.vault_key.clone(), unlocked.fingerprint)
    };
    let envelope = read_current_vault(data_dir, profile_id, fingerprint)?;
    let plaintext = tauri_plugin_iceroot::vault_crypto::open_vault_with_key(
        &vault_key,
        profile_id.as_bytes(),
        &envelope,
    )
    .map_err(VaultError::from_keystore_error)?;
    let mut payload = decode_vault_payload(&plaintext, profile_id)?;
    drop(plaintext);
    let before = payload.legacy_password_wallet_ids.len();
    payload
        .legacy_password_wallet_ids
        .retain(|id| id != wallet_id);
    let remaining = payload.legacy_password_wallet_ids.clone();
    if remaining.len() != before {
        let updated_plaintext = encode_vault_payload(&payload)?;
        let updated_envelope = tauri_plugin_iceroot::vault_crypto::reseal_vault(
            &vault_key,
            profile_id.as_bytes(),
            &updated_plaintext,
        )
        .map_err(VaultError::from_keystore_error)?;
        drop(updated_plaintext);
        fingerprint = write_vault_file(data_dir, profile_id, Some(fingerprint), &updated_envelope)?;
    }
    let mut session = lock_vault_session(vault);
    if session.generation == expected_gen {
        if let Some(unlocked) = &mut session.unlocked {
            if unlocked.profile_id == profile_id {
                unlocked.fingerprint = fingerprint;
                unlocked.legacy_password_wallet_ids = remaining.clone();
            }
        }
    }
    Ok(remaining)
}

/// Core of `profile_migrate_wallet`: re-seals one legacy wallet keystore from `old_password` to
/// the unlocked profile's password and removes it from `legacy_password_wallet_ids`.
fn profile_migrate_wallet_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    profile_id: &str,
    wallet_id: &str,
    old_password: tauri_plugin_iceroot::Secret,
) -> Result<MigrateWalletResult, VaultError> {
    if !validate_id(profile_id) || !validate_id(wallet_id) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID.",
        ));
    }
    let (gen_before, epoch, profile_password, profile_json, keystore) = {
        let _guard = persistence_guard(lock)?;
        let session = lock_vault_session(vault);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        let profile_json = pq_profile_json(&unlocked.saved_network).ok_or_else(|| {
            VaultError::vault_corrupt("The profile has invalid network settings.")
        })?;
        let gen_before = session.generation;
        let epoch = unlocked.password_epoch;
        let profile_password = unlocked.password.clone();
        drop(session);
        let keystore = read_keystore(ks_root, profile_id, wallet_id)
            .map_err(VaultError::io_error)?
            .ok_or_else(VaultError::keystore_missing)?;
        (gen_before, epoch, profile_password, profile_json, keystore)
    };

    let sealed = tauri_plugin_iceroot::change_keystore_password_for_profile(
        &profile_json,
        &keystore,
        old_password.copy_bytes(),
        profile_password.clone(),
    )
    .or_else(|error| {
        // An earlier try may have written the keystore and then failed to save the vault.
        tauri_plugin_iceroot::change_keystore_password_for_profile(
            &profile_json,
            &keystore,
            profile_password.clone(),
            profile_password,
        )
        .map_err(|_| error)
    })
    .map_err(VaultError::from_plugin)?;

    let _guard = persistence_guard(lock)?;
    {
        let session = lock_vault_session(vault);
        let active = session
            .unlocked
            .as_ref()
            .filter(|u| u.profile_id == profile_id && session.generation == gen_before)
            .ok_or_else(VaultError::vault_locked)?;
        active.check_keystore_write(data_dir, epoch)?;
    }
    write_keystore_replace(ks_root, profile_id, wallet_id, &sealed.keystore)
        .map_err(VaultError::io_error)?;
    let remaining_legacy_wallet_ids =
        clear_legacy_wallet_flag_in(data_dir, vault, profile_id, wallet_id, gen_before)?;
    Ok(MigrateWalletResult {
        remaining_legacy_wallet_ids,
    })
}

#[tauri::command]
fn load_profile_index(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
) -> Result<ProfileIndexResponse, VaultError> {
    let _guard = persistence_guard(&lock)?;
    let index = load_or_recover_index(&app_data_dir_of(&app)?, &app_keystore_root_of(&app)?)?;
    Ok(index_response(&index))
}

#[tauri::command]
fn save_app_theme(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    theme: Theme,
) -> Result<Theme, VaultError> {
    let _guard = persistence_guard(&lock)?;
    let path = state_path(&app).map_err(VaultError::io_error)?;
    let mut index = read_index(&path).map_err(VaultError::io_error)?;
    index.theme = theme;
    write_index_file(&path, &index)?;
    Ok(theme)
}

#[tauri::command]
async fn profile_create(
    webview: tauri::Webview,
    profile: UserProfile,
    password: tauri_plugin_iceroot::Secret,
) -> Result<UnlockedProfileResponse, VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let created = tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_create_in(&data_dir, &lock, &vault.0, profile, password)
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Creating the profile was interrupted."))??;
    tauri_plugin_iceroot::lock_webview(&webview);
    Ok(created)
}

#[tauri::command]
async fn profile_unlock(
    webview: tauri::Webview,
    profile_id: String,
    password: tauri_plugin_iceroot::Secret,
) -> Result<UnlockedProfileResponse, VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let unlocked = tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_unlock_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault.0,
            &profile_id,
            password,
            Instant::now(),
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Unlocking the profile was interrupted."))??;
    tauri_plugin_iceroot::lock_webview(&webview);
    Ok(unlocked)
}

#[tauri::command]
fn profile_lock(
    webview: tauri::Webview,
    vault: tauri::State<'_, ProfileVault>,
) -> Result<u64, VaultError> {
    tauri_plugin_iceroot::lock_webview(&webview);
    let mut session = lock_vault_session(&vault.0);
    Ok(session.lock_now())
}

#[tauri::command]
async fn profile_save(
    app: tauri::AppHandle,
    window: tauri::Window,
    profile: UserProfile,
) -> Result<UnlockedProfileResponse, VaultError> {
    let data_dir = app_data_dir_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_save_in(
            &data_dir,
            &lock,
            &vault.0,
            profile,
            &DialogConfirm { window },
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Saving the profile was interrupted."))?
}

#[tauri::command]
async fn profile_verify_password(
    app: tauri::AppHandle,
    profile_id: String,
    password: tauri_plugin_iceroot::Secret,
) -> Result<(), VaultError> {
    let data_dir = app_data_dir_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_verify_password_in(
            &data_dir,
            &lock,
            &vault.0,
            &profile_id,
            password,
            Instant::now(),
        )
        .map(|_| ())
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Password verification was interrupted."))?
}

#[tauri::command]
async fn profile_change_password(
    webview: tauri::Webview,
    profile_id: String,
    old_password: tauri_plugin_iceroot::Secret,
    new_password: tauri_plugin_iceroot::Secret,
) -> Result<(), VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_change_password_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault.0,
            &profile_id,
            old_password,
            new_password,
            Instant::now(),
            false,
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Changing the password was interrupted."))??;
    tauri_plugin_iceroot::lock_webview(&webview);
    Ok(())
}

#[tauri::command]
async fn profile_rename_locked(
    app: tauri::AppHandle,
    profile_id: String,
    new_name: String,
    password: tauri_plugin_iceroot::Secret,
) -> Result<ProfileIndexResponse, VaultError> {
    let data_dir = app_data_dir_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_rename_locked_in(
            &data_dir,
            &lock,
            &vault.0,
            &profile_id,
            &new_name,
            password,
            Instant::now(),
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Renaming the profile was interrupted."))?
}

#[tauri::command]
async fn profile_remove(
    webview: tauri::Webview,
    profile_id: String,
    password: Option<tauri_plugin_iceroot::Secret>,
    force_confirm_name: Option<String>,
) -> Result<ProfileIndexResponse, VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let (index, was_active) = tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_remove_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault.0,
            &profile_id,
            password,
            force_confirm_name.as_deref(),
            Instant::now(),
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Removing the profile was interrupted."))??;
    if was_active {
        tauri_plugin_iceroot::lock_webview(&webview);
    }
    Ok(index)
}

#[tauri::command]
async fn profile_reset_all(
    webview: tauri::Webview,
    profile_id: Option<String>,
    password: Option<tauri_plugin_iceroot::Secret>,
    confirm_reset: bool,
) -> Result<ProfileIndexResponse, VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let index = tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_reset_all_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault.0,
            profile_id.as_deref(),
            password,
            confirm_reset,
            Instant::now(),
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Clearing wallet data was interrupted."))?;
    if index.is_ok()
        || matches!(&index, Err(e) if matches!(e.code, "ResetCleanupPending" | "ResetRestorePending"))
    {
        tauri_plugin_iceroot::lock_webview(&webview);
    }
    index
}

#[tauri::command]
async fn vault_seal_new_wallet(
    webview: tauri::Webview,
    profile_id: String,
    wallet_id: String,
    phrase: u64,
) -> Result<VaultSealedWallet, VaultError> {
    if !validate_id(&profile_id) || !validate_id(&wallet_id) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID.",
        ));
    }
    let app = webview.app_handle().clone();
    let ks_root = app_keystore_root_of(&app)?;
    let (gen_before, epoch, password) = {
        let vault = app.state::<ProfileVault>();
        let session = lock_vault_session(&vault.0);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        (
            session.generation,
            unlocked.password_epoch,
            unlocked.password.clone(),
        )
    };
    let sealed = tauri_plugin_iceroot::seal_held_phrase(&webview, &profile_id, phrase, password)
        .await
        .map_err(VaultError::from_plugin)?;
    // A successful seal consumes the held phrase. None of the following failures
    // can be retried with the same handle.
    (|| {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        let _guard = persistence_guard(&lock)?;
        let mut session = lock_vault_session(&vault.0);
        if session.generation != gen_before {
            return Err(VaultError::vault_locked());
        }
        let Some(unlocked) = &mut session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        unlocked.check_keystore_write(&app_data_dir_of(&app)?, epoch)?;
        write_keystore(&ks_root, &profile_id, &wallet_id, &sealed.keystore)
            .map_err(VaultError::io_error)?;
        unlocked.wallet_ids.insert(wallet_id);
        drop(session);
        Ok(VaultSealedWallet {
            address: sealed.address,
            public_key: sealed.public_key,
        })
    })()
    .map_err(VaultError::new_wallet_not_saved)
}

#[tauri::command]
async fn vault_seal_typed_wallet(
    webview: tauri::Webview,
    profile_id: String,
    wallet_id: String,
    phrase: tauri_plugin_iceroot::Secret,
) -> Result<VaultSealedWallet, VaultError> {
    if !validate_id(&profile_id) || !validate_id(&wallet_id) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID.",
        ));
    }
    let app = webview.app_handle().clone();
    let ks_root = app_keystore_root_of(&app)?;
    let (gen_before, epoch, password) = {
        let vault = app.state::<ProfileVault>();
        let session = lock_vault_session(&vault.0);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        (
            session.generation,
            unlocked.password_epoch,
            unlocked.password.clone(),
        )
    };
    let sealed = tauri_plugin_iceroot::seal_typed_phrase(&webview, &profile_id, phrase, password)
        .await
        .map_err(VaultError::from_plugin)?;
    let lock = app.state::<PersistenceLock>();
    let vault = app.state::<ProfileVault>();
    let _guard = persistence_guard(&lock)?;
    let mut session = lock_vault_session(&vault.0);
    if session.generation != gen_before {
        return Err(VaultError::vault_locked());
    }
    let Some(unlocked) = &mut session.unlocked else {
        return Err(VaultError::vault_locked());
    };
    if unlocked.profile_id != profile_id {
        return Err(VaultError::vault_locked());
    }
    unlocked.check_keystore_write(&app_data_dir_of(&app)?, epoch)?;
    write_keystore(&ks_root, &profile_id, &wallet_id, &sealed.keystore)
        .map_err(VaultError::io_error)?;
    unlocked.wallet_ids.insert(wallet_id);
    drop(session);
    Ok(VaultSealedWallet {
        address: sealed.address,
        public_key: sealed.public_key,
    })
}

#[tauri::command]
async fn vault_unlock_wallet(
    webview: tauri::Webview,
    profile_id: String,
    wallet_id: String,
    index: u32,
    address: String,
) -> Result<tauri_plugin_iceroot::KeyInfo, VaultError> {
    if !validate_id(&profile_id) || !validate_id(&wallet_id) || !validate_address(&address) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID or address.",
        ));
    }
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let (gen_before, password, is_legacy, keystore) = {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        let _guard = persistence_guard(&lock)?;
        let session = lock_vault_session(&vault.0);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        let gen_before = session.generation;
        let password = unlocked.password.clone();
        let is_legacy = unlocked.legacy_password_wallet_ids.contains(&wallet_id);
        drop(session);
        let keystore = read_keystore(&ks_root, &profile_id, &wallet_id)
            .map_err(VaultError::io_error)?
            .ok_or_else(VaultError::keystore_missing)?;
        (gen_before, password, is_legacy, keystore)
    };

    let info = match tauri_plugin_iceroot::unlock_keystore_key(
        &webview,
        &profile_id,
        keystore,
        password,
        index,
        address,
    )
    .await
    {
        Ok(info) => info,
        Err(error) if error.code() == "WrongPasswordOrCorrupt" && is_legacy => {
            return Err(VaultError::legacy_wallet_password_required());
        }
        Err(error) => return Err(VaultError::from_plugin(error)),
    };

    let lock = app.state::<PersistenceLock>();
    let vault = app.state::<ProfileVault>();
    let _guard = persistence_guard(&lock)?;
    let current = {
        let session = lock_vault_session(&vault.0);
        session
            .unlocked
            .as_ref()
            .is_some_and(|u| u.profile_id == profile_id)
            && session.generation == gen_before
    };
    if !current {
        tauri_plugin_iceroot::lock_webview(&webview);
        return Err(VaultError::vault_locked());
    }
    if is_legacy {
        let _ =
            clear_legacy_wallet_flag_in(&data_dir, &vault.0, &profile_id, &wallet_id, gen_before);
    }
    Ok(info)
}

#[tauri::command]
async fn vault_unlock_legacy_wallet(
    webview: tauri::Webview,
    profile_id: String,
    wallet_id: String,
    old_password: tauri_plugin_iceroot::Secret,
    index: u32,
    address: String,
) -> Result<tauri_plugin_iceroot::KeyInfo, VaultError> {
    if !validate_id(&profile_id) || !validate_id(&wallet_id) || !validate_address(&address) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID or address.",
        ));
    }
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let (gen_before, epoch, profile_password, keystore) = {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        let _guard = persistence_guard(&lock)?;
        let session = lock_vault_session(&vault.0);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        let gen_before = session.generation;
        let epoch = unlocked.password_epoch;
        let profile_password = unlocked.password.clone();
        drop(session);
        let keystore = read_keystore(&ks_root, &profile_id, &wallet_id)
            .map_err(VaultError::io_error)?
            .ok_or_else(VaultError::keystore_missing)?;
        (gen_before, epoch, profile_password, keystore)
    };

    let sealed = tauri_plugin_iceroot::change_keystore_password(
        &webview,
        &profile_id,
        keystore,
        old_password.copy_bytes(),
        profile_password.clone(),
    )
    .await
    .map_err(VaultError::from_plugin)?;

    let info = tauri_plugin_iceroot::unlock_keystore_key(
        &webview,
        &profile_id,
        sealed.keystore.clone(),
        profile_password,
        index,
        address,
    )
    .await
    .map_err(VaultError::from_plugin)?;

    let lock = app.state::<PersistenceLock>();
    let vault = app.state::<ProfileVault>();
    let _guard = persistence_guard(&lock)?;
    let current = {
        let session = lock_vault_session(&vault.0);
        session
            .unlocked
            .as_ref()
            .filter(|u| u.profile_id == profile_id && session.generation == gen_before)
            .ok_or_else(VaultError::vault_locked)
            .and_then(|active| active.check_keystore_write(&data_dir, epoch))
    };
    if let Err(error) = current {
        tauri_plugin_iceroot::lock_webview(&webview);
        return Err(error);
    }
    write_keystore_replace(&ks_root, &profile_id, &wallet_id, &sealed.keystore)
        .map_err(VaultError::io_error)?;
    clear_legacy_wallet_flag_in(&data_dir, &vault.0, &profile_id, &wallet_id, gen_before)?;
    Ok(info)
}

/// Use the same UTF-8 byte array as the saved-wallet phrase screen.
struct OrphanWords(tauri_plugin_iceroot::Zeroizing<Vec<u8>>);

impl Serialize for OrphanWords {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter())
    }
}

fn open_unused_keystore(
    text: &str,
    password: tauri_plugin_iceroot::Secret,
) -> iceroot_sdk_bindings::Result<OrphanWords> {
    use iceroot_sdk_bindings::{id::wallet, keystore::keystore_decrypt};
    let policy = wallet::Policy::DESKTOP;
    let (bytes, _) = wallet::checked(policy, text)?;
    let mnemonic = keystore_decrypt(
        &bytes,
        &mut password.copy_bytes(),
        Some(policy.ceiling_kib()),
    )?;
    Ok(OrphanWords(tauri_plugin_iceroot::Zeroizing::new(
        mnemonic.phrase().as_bytes().to_vec(),
    )))
}

fn reveal_orphan_in(
    data_dir: &Path,
    ks_root: &Path,
    lock: &PersistenceLock,
    vault: &Arc<Mutex<VaultSession>>,
    generation: u64,
    item: OrphanKeystore,
    password: tauri_plugin_iceroot::Secret,
) -> Result<OrphanWords, VaultError> {
    if !validate_id(&item.profile_id) || !validate_id(&item.wallet_id) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID.",
        ));
    }
    // Serialize attempts for this screen. A lock can still cancel a pending reveal.
    let _guard = persistence_guard(lock)?;
    let key = format!("orphan/{}/{}", item.profile_id, item.wallet_id);
    {
        let session = lock_vault_session(vault);
        if session.generation != generation || session.unlocked.is_some() {
            return Err(VaultError::vault_locked());
        }
        session.check_backoff(&key, Instant::now())?;
    }
    let index = read_index(&data_dir.join(STATE_FILE_NAME)).map_err(|_| {
        VaultError::io_error("Set the old wallet data aside before opening an unused keystore.")
    })?;
    if !unused_keystores(ks_root, &index, None)
        .map_err(VaultError::io_error)?
        .contains(&item)
    {
        return Err(VaultError::keystore_missing());
    }
    let text = read_keystore(ks_root, &item.profile_id, &item.wallet_id)
        .map_err(VaultError::io_error)?
        .ok_or_else(VaultError::keystore_missing)?;
    let result = open_unused_keystore(&text, password);
    let mut session = lock_vault_session(vault);
    if session.generation != generation || session.unlocked.is_some() {
        return Err(VaultError::vault_locked());
    }
    match result {
        Ok(words) => {
            session.clear_failures(&key);
            Ok(words)
        }
        Err(error) if matches!(error.code(), "WrongPasswordOrCorrupt" | "InvalidPassword") => {
            session.record_failure(&key, Instant::now());
            Err(VaultError::new(
                "WrongPasswordOrCorrupt",
                "The password is wrong, or this keystore is damaged.",
            ))
        }
        Err(error) => Err(VaultError::from_plugin(error.into())),
    }
}

#[tauri::command]
async fn reveal_orphan_keystore_phrase(
    app: tauri::AppHandle,
    profile_id: String,
    wallet_id: String,
    password: tauri_plugin_iceroot::Secret,
) -> Result<OrphanWords, VaultError> {
    let data = app_data_dir_of(&app)?;
    let root = app_keystore_root_of(&app)?;
    let vault = Arc::clone(&app.state::<ProfileVault>().0);
    let generation = lock_vault_session(&vault).generation;
    let item = OrphanKeystore {
        profile_id,
        wallet_id,
    };
    let delivery = Arc::clone(&vault);
    let words = tauri::async_runtime::spawn_blocking(move || {
        reveal_orphan_in(
            &data,
            &root,
            &app.state::<PersistenceLock>(),
            &vault,
            generation,
            item,
            password,
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Opening the unused keystore was interrupted."))??;
    if lock_vault_session(&delivery).generation != generation {
        return Err(VaultError::vault_locked());
    }
    Ok(words)
}

#[tauri::command]
async fn vault_reveal_phrase(
    webview: tauri::Webview,
    profile_id: String,
    wallet_id: String,
    password: tauri_plugin_iceroot::Secret,
    legacy_wallet_password: Option<tauri_plugin_iceroot::Secret>,
    index: u32,
    address: String,
) -> Result<tauri_plugin_iceroot::SecretText, VaultError> {
    if !validate_id(&profile_id) || !validate_id(&wallet_id) || !validate_address(&address) {
        return Err(VaultError::invalid_argument(
            "A wallet reference has an invalid ID or address.",
        ));
    }
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let (gen_before, is_legacy, keystore) = {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        let _guard = persistence_guard(&lock)?;
        let session = lock_vault_session(&vault.0);
        let Some(unlocked) = &session.unlocked else {
            return Err(VaultError::vault_locked());
        };
        if unlocked.profile_id != profile_id {
            return Err(VaultError::vault_locked());
        }
        let gen_before = session.generation;
        let is_legacy = unlocked.legacy_password_wallet_ids.contains(&wallet_id);
        drop(session);
        let keystore = read_keystore(&ks_root, &profile_id, &wallet_id)
            .map_err(VaultError::io_error)?
            .ok_or_else(VaultError::keystore_missing)?;
        (gen_before, is_legacy, keystore)
    };

    let verify_app = app.clone();
    let verify_data_dir = data_dir.clone();
    let verify_profile_id = profile_id.clone();
    let verify_password = tauri_plugin_iceroot::Secret::from_zeroizing(password.copy_bytes());
    tauri::async_runtime::spawn_blocking(move || {
        let lock = verify_app.state::<PersistenceLock>();
        let vault = verify_app.state::<ProfileVault>();
        profile_verify_password_in(
            &verify_data_dir,
            &lock,
            &vault.0,
            &verify_profile_id,
            verify_password,
            Instant::now(),
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Password verification was interrupted."))??;

    let had_legacy_override = legacy_wallet_password.is_some();
    let keystore_password = match legacy_wallet_password {
        Some(legacy_pw) => legacy_pw.copy_bytes(),
        None => password.copy_bytes(),
    };
    let words = match tauri_plugin_iceroot::reveal_keystore_phrase(
        &webview,
        &profile_id,
        keystore,
        keystore_password,
        index,
        address,
    )
    .await
    {
        Ok(words) => words,
        Err(error)
            if error.code() == "WrongPasswordOrCorrupt" && is_legacy && !had_legacy_override =>
        {
            return Err(VaultError::legacy_wallet_password_required());
        }
        Err(error) => return Err(VaultError::from_plugin(error)),
    };

    let vault = app.state::<ProfileVault>();
    let session = lock_vault_session(&vault.0);
    if session
        .unlocked
        .as_ref()
        .is_none_or(|u| u.profile_id != profile_id)
        || session.generation != gen_before
    {
        drop(words);
        return Err(VaultError::vault_locked());
    }
    Ok(words)
}

#[tauri::command]
fn profile_legacy_info(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
) -> Result<LegacyProfileInfo, VaultError> {
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    profile_legacy_info_in(&data_dir, &ks_root, &lock, &profile_id)
}

#[tauri::command]
async fn profile_migrate_begin(
    webview: tauri::Webview,
    profile_id: String,
    new_password: tauri_plugin_iceroot::Secret,
) -> Result<MigrateBeginResult, VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    let migrated = tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_migrate_begin_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault.0,
            &profile_id,
            new_password,
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Migrating the profile was interrupted."))??;
    tauri_plugin_iceroot::lock_webview(&webview);
    Ok(migrated)
}

#[tauri::command]
async fn profile_migrate_wallet(
    webview: tauri::Webview,
    profile_id: String,
    wallet_id: String,
    old_password: tauri_plugin_iceroot::Secret,
) -> Result<MigrateWalletResult, VaultError> {
    let app = webview.app_handle().clone();
    let data_dir = app_data_dir_of(&app)?;
    let ks_root = app_keystore_root_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lock = app.state::<PersistenceLock>();
        let vault = app.state::<ProfileVault>();
        profile_migrate_wallet_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault.0,
            &profile_id,
            &wallet_id,
            old_password,
        )
    })
    .await
    .map_err(|_| VaultError::new("Internal", "Updating the wallet was interrupted."))?
}

/// The profile (JSON) the SDK plugin builds keys and relay links under, from a saved network
/// setting: its relay, its indexer and its pin (chain id and genesis hash), none of which the page
/// can change after they were saved.
fn pq_profile_json(network: &NetworkSetting) -> Option<String> {
    if !validate_network(network) {
        return None;
    }
    let mut api = serde_json::json!({ "relays": [network.relay] });
    if let Some(indexer) = &network.indexer {
        api["indexer"] = serde_json::json!(indexer);
    }
    let mut chain = serde_json::Map::new();
    if let Some(id) = &network.chain_id {
        chain.insert("chainId".into(), serde_json::json!(id));
    }
    if let Some(hash) = &network.nethash {
        chain.insert("genesisHash".into(), serde_json::json!(hash));
    }
    Some(
        serde_json::json!({
            "id": "wallet",
            "backend": "iceroot",
            "api": api,
            "chain": chain,
            "keyScheme": "slip10-mldsa65",
        })
        .to_string(),
    )
}

/// The saved profiles of the wallet, as the SDK plugin resolves them: the page names a profile by
/// its id, and the relay, the indexer and the chain pin come from the unlocked profile vault (or
/// an unmigrated legacy v2 profile). Locked v3 profiles never resolve.
pub struct SavedProfiles {
    dir: Option<std::path::PathBuf>,
    lock: Arc<Mutex<()>>,
    vault: Arc<Mutex<VaultSession>>,
}

impl SavedProfiles {
    /// The profiles in the app's own data directory, sharing the persistence lock and vault state.
    pub fn new() -> SavedProfiles {
        SavedProfiles {
            dir: None,
            lock: shared_persistence_lock(),
            vault: shared_vault_session(),
        }
    }

    /// The profiles in `dir`, for a test that has no app data directory.
    pub fn in_dir(dir: std::path::PathBuf) -> SavedProfiles {
        SavedProfiles {
            dir: Some(dir),
            lock: Arc::new(Mutex::new(())),
            vault: Arc::new(Mutex::new(VaultSession::default())),
        }
    }
}

impl Default for SavedProfiles {
    fn default() -> Self {
        SavedProfiles::new()
    }
}

impl tauri_plugin_iceroot::ProfileSource for SavedProfiles {
    fn profile(&self, data_dir: Option<&Path>, id: &str) -> Option<String> {
        {
            let session = lock_vault_session(&self.vault);
            if let Some(unlocked) = &session.unlocked {
                if unlocked.profile_id == id {
                    return pq_profile_json(&unlocked.saved_network);
                }
            }
        }
        let _guard = self.lock.lock().ok()?;
        let dir = self.dir.as_deref().or(data_dir)?;
        let index = read_index(&dir.join(STATE_FILE_NAME)).ok()?;
        let profile = index
            .legacy_profiles
            .iter()
            .find(|profile| profile.id == id)?;
        pq_profile_json(&profile.network)
    }

    fn on_session_end(&self) {
        let mut session = lock_vault_session(&self.vault);
        session.lock_now();
    }
}

// The webview owns the device preference. The host defaults to locking until it
// hears otherwise. No callback or unlock state is persisted across app launches.
#[derive(Default)]
struct SystemLock {
    disabled: bool,
    notify: Option<tauri::ipc::Channel<()>>,
    #[cfg(target_os = "linux")]
    subscriptions: Vec<gio::SignalSubscription>,
}

#[tauri::command]
fn configure_system_lock(
    state: tauri::State<'_, Mutex<SystemLock>>,
    enabled: bool,
    notify: tauri::ipc::Channel<()>,
) {
    let mut settings = state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    settings.disabled = !enabled;
    settings.notify = Some(notify);
}

// A suspended webview may run no JavaScript until after wake. Drop native
// secrets first, including any outstanding drafts, then close the UI session.
fn system_lock(app: &tauri::AppHandle) {
    let notify = {
        let state = app.state::<Mutex<SystemLock>>();
        let settings = state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if settings.disabled {
            return;
        }
        settings.notify.clone()
    };
    lock_vault_session(&app.state::<ProfileVault>().0).lock_now();
    tauri_plugin_iceroot::lock_all(app);
    if let Some(channel) = notify {
        let _ = channel.send(());
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn watch_system_lock(app: &tauri::AppHandle) {
    use rightkit_power::{Event, Power};
    let handle = app.clone();
    let power = Power::spawn(move || {
        if let Some(reader) = handle.try_state::<Power>() {
            for event in reader.events() {
                match event {
                    Event::Locked => system_lock(&handle),
                    Event::Suspending(ack) | Event::EndingSession(ack) => {
                        system_lock(&handle);
                        ack.done();
                    }
                    Event::Resumed | Event::Unlocked => {}
                }
            }
        }
    });
    app.manage(power);
}

#[cfg(target_os = "linux")]
fn watch_system_lock(app: &tauri::AppHandle) {
    use gio::glib::{
        variant::{ObjectPath, ToVariant},
        Variant,
    };
    use gio::{BusType, Cancellable, DBusCallFlags, DBusSignalFlags};
    const LOGIN: &str = "org.freedesktop.login1";
    const LOGIN_PATH: &str = "/org/freedesktop/login1";
    const MANAGER_IFACE: &str = "org.freedesktop.login1.Manager";
    const SESSION: &str = "org.freedesktop.login1.Session";
    const FLAGS: DBusSignalFlags = DBusSignalFlags::NONE;
    for bus in [BusType::System, BusType::Session] {
        let handle = app.clone();
        gio::bus_get(bus, None::<&Cancellable>, move |result| {
            let Ok(conn) = result else { return };
            // GIO unsubscribes when the returned handle is dropped. Keep it for the app lifetime.
            let owner = handle.clone();
            let keep = move |subscription| {
                owner
                    .state::<Mutex<SystemLock>>()
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .subscriptions
                    .push(subscription);
            };
            if bus == BusType::Session {
                for name in [
                    "org.freedesktop.ScreenSaver",
                    "org.gnome.ScreenSaver",
                    "org.cinnamon.ScreenSaver",
                ] {
                    let app = handle.clone();
                    keep(conn.subscribe_to_signal(
                        Some(name),
                        Some(name),
                        Some("ActiveChanged"),
                        None,
                        None,
                        FLAGS,
                        move |signal| {
                            if signal.parameters.get::<(bool,)>() == Some((true,)) {
                                system_lock(&app);
                            }
                        },
                    ));
                }
                return;
            }
            let app = handle.clone();
            keep(conn.subscribe_to_signal(
                Some(LOGIN),
                Some(MANAGER_IFACE),
                Some("PrepareForSleep"),
                Some(LOGIN_PATH),
                None,
                FLAGS,
                move |signal| {
                    if signal.parameters.get::<(bool,)>() == Some((true,)) {
                        system_lock(&app);
                    }
                },
            ));

            // Resolve our own session, so another user locking theirs has no effect.
            let session = conn.clone();
            conn.call(
                Some(LOGIN),
                LOGIN_PATH,
                MANAGER_IFACE,
                "GetSession",
                Some(&("auto",).to_variant()),
                None,
                DBusCallFlags::NONE,
                5000,
                None::<&Cancellable>,
                move |reply| {
                    let Some((path,)) = reply.ok().and_then(|args| args.get::<(ObjectPath,)>())
                    else {
                        return;
                    };
                    let app = handle.clone();
                    keep(session.subscribe_to_signal(
                        Some(LOGIN),
                        Some(SESSION),
                        Some("Lock"),
                        Some(&path),
                        None,
                        FLAGS,
                        move |_| system_lock(&app),
                    ));
                    keep(session.subscribe_to_signal(
                        Some(LOGIN),
                        Some("org.freedesktop.DBus.Properties"),
                        Some("PropertiesChanged"),
                        Some(&path),
                        Some(SESSION),
                        FLAGS,
                        move |signal| {
                            if let Some((_, changed, _)) =
                                signal
                                    .parameters
                                    .get::<(String, HashMap<String, Variant>, Vec<String>)>()
                            {
                                if changed.get("LockedHint").and_then(Variant::get) == Some(true) {
                                    system_lock(&handle);
                                }
                            }
                        },
                    ));
                },
            );
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Tauri asks each plugin, in order, about every navigation of a registered webview and
        // cancels it at the first `false`. This plugin answers true only for the app's pages:
        // the dev server's address while `tauri::is_dev()` holds, otherwise the bundled pages
        // (tauri://localhost, or http://tauri.localhost on Windows); and for blob: addresses,
        // which the file downloads use.
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("app-pages")
                .on_navigation(|_, url| {
                    let origin = url.origin().ascii_serialization();
                    let own = if tauri::is_dev() {
                        origin == "http://127.0.0.1:5173"
                    } else if std::env::consts::OS == "windows" {
                        origin == "http://tauri.localhost"
                    } else {
                        url.scheme() == "tauri"
                            && matches!(url.host_str(), Some("localhost"))
                            && url.port().is_none()
                    };
                    own || url.scheme() == "blob"
                })
                .build(),
        )
        // The SDK's plugin: post-quantum keys, keystores and recovery phrases in native memory.
        // The capability grants only the commands of src-tauri/capabilities/main.json.
        .plugin(tauri_plugin_iceroot::init_with_source(SavedProfiles::new()))
        // Answers Deny to every permission request the webview passes to the app-level
        // handler; which kinds reach it depends on the platform backend. A choice the
        // webview already stored applies without a request reaching this handler.
        .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny)
        .manage(PersistenceLock(shared_persistence_lock()))
        .manage(ProfileVault(shared_vault_session()))
        .manage(Mutex::new(SystemLock::default()))
        .manage(VerifiedReleaseState::default())
        .setup(|app| {
            watch_system_lock(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            configure_system_lock,
            load_app_state,
            save_app_state,
            save_keystore,
            load_keystore,
            remove_keystore,
            remove_profile_keystores,
            remove_all_keystores,
            start_over,
            list_orphan_keystores,
            reveal_orphan_keystore_phrase,
            node_request,
            sign_validator_portal,
            swap_relay,
            account_key_id,
            verify_swap_offer,
            swap_receipt,
            transaction_reminders,
            open_public_page,
            open_release_asset,
            check_latest_release,
            load_profile_index,
            save_app_theme,
            profile_create,
            profile_unlock,
            profile_lock,
            profile_save,
            profile_verify_password,
            profile_change_password,
            profile_rename_locked,
            profile_remove,
            profile_reset_all,
            vault_seal_new_wallet,
            vault_seal_typed_wallet,
            vault_unlock_wallet,
            vault_unlock_legacy_wallet,
            vault_reveal_phrase,
            profile_legacy_info,
            profile_migrate_begin,
            profile_migrate_wallet
        ])
        .run(tauri::generate_context!())
        .expect("error while running IceRoot Wallet");
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn stored_keystore_messages_preserve_the_affected_component() {
        let from_plugin = |code| {
            let error = iceroot_sdk_bindings::BindingError::new(code, "Private detail");
            VaultError::from_plugin(error.into())
        };
        for code in [
            "Malformed",
            "UnsupportedVersion",
            "UnsupportedKdf",
            "UnsupportedPayload",
        ] {
            let error = from_plugin(code);
            assert_eq!(error.code, "KeystoreUnreadable");
            assert_eq!(error.message, "The stored keystore could not be read.");
        }
        let settings = from_plugin("ParamsOutOfRange");
        assert_eq!(settings.code, "ParamsOutOfRange");
        assert!(!settings.message.contains("Private detail"));
        assert_eq!(from_plugin("WrongPasswordOrCorrupt").code, "WrongPassword");
        let profile = tauri_plugin_iceroot::KeystoreError::UnsupportedVersion { version: 99 };
        assert_eq!(
            VaultError::from_keystore_error(profile).code,
            "VaultCorrupt"
        );
    }

    #[test]
    fn a_save_failure_after_sealing_calls_for_import_without_storage_details() {
        let failure = VaultError::new_wallet_not_saved(VaultError::io_error("private detail"));
        assert_eq!(failure.code, "NewWalletNotSaved");
        assert_eq!(
            failure.message,
            "The wallet could not be saved. Keep your written recovery phrase. Leave setup and use Import wallet to try again."
        );
        for cause in [VaultError::vault_locked(), VaultError::vault_changed()] {
            let result = VaultError::new_wallet_not_saved(cause.clone());
            assert_eq!(result.code, failure.code);
            assert!(result.message.starts_with(&cause.message));
            assert!(result.message.ends_with(&failure.message));
        }
        assert_ne!(VaultError::vault_locked().code, failure.code);
    }

    /// The relay of the networks these tests save.
    const RELAY: &str = "http://127.0.0.1:27669/api";

    #[test]
    fn a_saved_network_gives_the_plugin_its_relay_indexer_and_pin_and_a_removed_kind_gives_none() {
        let custom = NetworkSetting {
            kind: "custom".into(),
            relay: "http://127.0.0.11:27669/api".into(),
            indexer: Some("http://127.0.0.1:28670/api".into()),
            nethash: Some("ab".repeat(32)),
            chain_id: Some("27668".into()),
        };
        let json: serde_json::Value =
            serde_json::from_str(&pq_profile_json(&custom).expect("a profile")).expect("json");
        assert_eq!(json["api"]["relays"][0], "http://127.0.0.11:27669/api");
        assert_eq!(json["api"]["indexer"], "http://127.0.0.1:28670/api");
        assert_eq!(json["chain"]["chainId"], "27668");
        assert_eq!(json["chain"]["genesisHash"], "ab".repeat(32));
        assert_eq!(json["keyScheme"], "slip10-mldsa65");
        // The legacy devnet kind no longer exists: its record gives no profile and is no network.
        let removed = NetworkSetting {
            kind: "devnet".into(),
            relay: "http://127.0.0.1:6003/api".into(),
            indexer: None,
            nethash: None,
            chain_id: None,
        };
        assert!(pq_profile_json(&removed).is_none());
        assert!(!validate_network(&removed));
        let mut invalid = custom.clone();
        invalid.relay = "ftp://example.org".into();
        assert!(pq_profile_json(&invalid).is_none());
        let mut unpinned = custom;
        (unpinned.nethash, unpinned.chain_id) = (None, None);
        let json: serde_json::Value =
            serde_json::from_str(&pq_profile_json(&unpinned).expect("a profile")).expect("json");
        assert!(json["chain"].as_object().expect("chain").is_empty());
    }

    fn phrase_wallet(id: &str) -> WalletReference {
        WalletReference {
            id: id.into(),
            name: "Signing".into(),
            kind: WalletKind::Phrase,
            address: "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn".into(),
            created_at: "2026-09-25T00:00:00.000Z".into(),
            index: Some(1),
            public_key: Some(format!("02{}", "ab".repeat(32))),
            first_address: None,
            selection: Some(r#"{"mode":"diversity","height":"80","entries":[]}"#.into()),
            icon: None,
            alerts: None,
        }
    }

    fn user_profile(id: &str) -> UserProfile {
        UserProfile {
            id: id.into(),
            name: "Operator".into(),
            badge: None,
            avatar_id: None,
            background_id: default_background(),
            background_motion: false,
            created_at: "2026-09-25T00:00:00.000Z".into(),
            network: node_network(None),
            currency: Currency::Usd,
            hide_balances: false,
            hide_name: None,
            selected_wallet_id: None,
            wallets: Vec::new(),
            contacts: Vec::new(),
        }
    }

    fn node_network(nethash: Option<&str>) -> NetworkSetting {
        NetworkSetting {
            kind: "custom".into(),
            relay: RELAY.into(),
            indexer: None,
            nethash: nethash.map(String::from),
            chain_id: None,
        }
    }

    #[test]
    fn network_settings_and_signing_references_round_trip() {
        let mut profile = user_profile("p1");
        profile.network = node_network(Some(&"ab".repeat(32)));
        profile.wallets.push(WalletReference {
            first_address: Some("dFirstAddress".into()),
            ..phrase_wallet("w1")
        });
        let state = AppState {
            user_profiles: vec![profile],
            ..AppState::default()
        };
        let loaded = decode_state(&serde_json::to_vec(&state).unwrap()).unwrap();
        let wallet = &loaded.user_profiles[0].wallets[0];
        assert_eq!(wallet.first_address.as_deref(), Some("dFirstAddress"));
        assert_eq!(
            loaded.user_profiles[0].network,
            state.user_profiles[0].network
        );
        assert!(matches!(wallet.kind, WalletKind::Phrase));
        assert_eq!(wallet.index, Some(1));
        assert_eq!(wallet.address, "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn");
        assert_eq!(
            wallet.public_key,
            state.user_profiles[0].wallets[0].public_key
        );
        assert_eq!(
            wallet.selection,
            state.user_profiles[0].wallets[0].selection
        );
    }

    #[test]
    fn invalid_network_settings_and_unknown_network_fields_are_refused() {
        let other_relay = NetworkSetting {
            relay: "ftp://example.org/api".into(),
            ..node_network(None)
        };
        let short_hash = node_network(Some("ab"));
        let uppercase_hash = node_network(Some(&"AB".repeat(32)));
        for network in [other_relay, short_hash, uppercase_hash] {
            let mut profile = user_profile("p1");
            profile.network = network;
            let state = AppState {
                user_profiles: vec![profile],
                ..AppState::default()
            };
            assert!(validate_state(&state).is_err());
        }
        let state = AppState {
            user_profiles: vec![user_profile("p1")],
            ..AppState::default()
        };
        let mut raw = serde_json::to_value(&state).unwrap();
        raw["userProfiles"][0]["network"]["phrase"] = serde_json::json!("never save");
        assert!(decode_state(&serde_json::to_vec(&raw).unwrap()).is_err());
    }

    #[test]
    fn a_network_stored_as_a_word_is_refused_and_its_file_left_as_it_is() {
        let state = AppState {
            user_profiles: vec![user_profile("p1")],
            ..AppState::default()
        };
        let mut raw = serde_json::to_value(&state).unwrap();
        // The control: with a network record the same file loads, so the network is the cause.
        assert!(decode_state(&serde_json::to_vec(&raw).unwrap()).is_ok());
        for (network, cause) in [
            (
                serde_json::json!("mainnet"),
                "expected struct NetworkSetting",
            ),
            (
                serde_json::json!("testnet"),
                "expected struct NetworkSetting",
            ),
            (
                serde_json::json!("devnet"),
                "expected struct NetworkSetting",
            ),
            (
                serde_json::json!({"mainnet": null}),
                "unknown field `mainnet`",
            ),
            (
                serde_json::json!({"testnet": null}),
                "unknown field `testnet`",
            ),
        ] {
            raw["userProfiles"][0]["network"] = network;
            let text = serde_json::to_vec(&raw).unwrap();
            let mut file = tempfile::NamedTempFile::new().expect("temporary file");
            file.write_all(&text).expect("write fixture");
            let error =
                read_state(file.path()).expect_err("a network that is not a network record loaded");
            assert!(error.contains(cause), "{error}");
            assert_eq!(fs::read(file.path()).unwrap(), text);
        }
    }

    #[test]
    fn each_wallet_kind_keeps_only_its_own_fields() {
        let cases = [
            // A signing wallet needs an address.
            WalletReference {
                address: String::new(),
                ..phrase_wallet("w1")
            },
            // Past the largest hardened index.
            WalletReference {
                index: Some(MAX_ADDRESS_INDEX + 1),
                ..phrase_wallet("w1")
            },
            // A public key is lowercase hex.
            WalletReference {
                public_key: Some(format!("02{}", "AB".repeat(32))),
                ..phrase_wallet("w1")
            },
            // A kept selection is small; a whole serialized selection is not kept.
            WalletReference {
                selection: Some("x".repeat(MAX_SELECTION_BYTES + 1)),
                ..phrase_wallet("w1")
            },
            // A watch-only address has no index.
            WalletReference {
                kind: WalletKind::Watch,
                public_key: None,
                selection: None,
                ..phrase_wallet("w1")
            },
            // Nor a public key.
            WalletReference {
                kind: WalletKind::Watch,
                index: None,
                selection: None,
                ..phrase_wallet("w1")
            },
            // A first address belongs to a wallet above index 0: index 0 is its own.
            WalletReference {
                index: Some(0),
                first_address: Some("dFirstAddress".into()),
                ..phrase_wallet("w1")
            },
            // A wallet saved without an index counts as index 0.
            WalletReference {
                index: None,
                first_address: Some("dFirstAddress".into()),
                ..phrase_wallet("w1")
            },
            // It is never the wallet's own address.
            WalletReference {
                first_address: Some("dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn".into()),
                ..phrase_wallet("w1")
            },
            // It is an address.
            WalletReference {
                first_address: Some("d First".into()),
                ..phrase_wallet("w1")
            },
            // A tracked address has none.
            WalletReference {
                kind: WalletKind::Watch,
                index: None,
                public_key: None,
                selection: None,
                first_address: Some("dFirstAddress".into()),
                ..phrase_wallet("w1")
            },
        ];
        for wallet in cases {
            let mut profile = user_profile("p1");
            profile.wallets.push(wallet);
            let state = AppState {
                user_profiles: vec![profile],
                ..AppState::default()
            };
            assert!(validate_state(&state).is_err());
        }
    }

    /// The alert-rule cases that src/alertRules.test.ts also checks, read from
    /// src/test/alert-rules.json when the test runs. Cargo runs each unit test in the package
    /// root, so the path is relative to src-tauri.
    fn alert_rule_cases() -> serde_json::Value {
        let text = fs::read_to_string("../src/test/alert-rules.json")
            .expect("the shared alert-rule cases");
        serde_json::from_str(&text).expect("the shared alert-rule cases as JSON")
    }

    /// A profile file holding one wallet, a phrase wallet or a tracked address, with `rule` as its
    /// `alerts`.
    fn state_with_rule(rule: &serde_json::Value, tracked: bool) -> Vec<u8> {
        let mut wallet = serde_json::to_value(phrase_wallet("w1")).unwrap();
        if tracked {
            wallet = serde_json::json!({"id": "w1", "name": "Tracked", "kind": "watch",
                "address": "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn", "createdAt": "2026-09-25T00:00:00.000Z"});
        }
        wallet["alerts"] = rule.clone();
        let mut state = serde_json::to_value(AppState {
            user_profiles: vec![user_profile("p1")],
            ..AppState::default()
        })
        .unwrap();
        state["userProfiles"][0]["wallets"] = serde_json::json!([wallet]);
        serde_json::to_vec(&state).unwrap()
    }

    #[test]
    fn alert_rules_follow_the_shared_cases() {
        let cases = alert_rule_cases();
        for (list, accepted) in [("accepted", true), ("refused", false)] {
            let rules = cases[list].as_array().expect("a list of rules");
            assert!(!rules.is_empty(), "no {list} cases");
            for rule in rules {
                for tracked in [false, true] {
                    let decoded = decode_state(&state_with_rule(rule, tracked));
                    assert_eq!(decoded.is_ok(), accepted, "tracked {tracked}: {rule}");
                    if let Ok(loaded) = decoded {
                        let kept = serde_json::to_value(&loaded.user_profiles[0].wallets[0].alerts);
                        assert_eq!(kept.unwrap(), *rule);
                    }
                }
            }
        }
    }

    /// Closedness in this file's own cases, whatever the shared file holds: a rule with a key of its
    /// own, or with a `null` bound, is refused on a phrase and a tracked wallet, while the same
    /// wallet with a plain rule loads.
    #[test]
    fn an_alert_rule_with_an_unknown_key_or_a_null_bound_is_refused() {
        let plain = serde_json::json!({"direction": "both", "minUnits": "1"});
        let unknown_key =
            serde_json::json!({"direction": "both", "minUnits": "1", "note": "never saved"});
        let null_bound =
            serde_json::json!({"direction": "both", "minUnits": null, "maxUnits": "5"});
        for (rule, accepted) in [(plain, true), (unknown_key, false), (null_bound, false)] {
            for tracked in [false, true] {
                let decoded = decode_state(&state_with_rule(&rule, tracked));
                assert_eq!(decoded.is_ok(), accepted, "tracked {tracked}: {rule}");
            }
        }
    }

    #[test]
    fn a_wallet_of_an_unknown_kind_is_refused_and_its_file_left_as_it_is() {
        let state = AppState {
            user_profiles: vec![user_profile("p1")],
            ..AppState::default()
        };
        let mut raw = serde_json::to_value(&state).unwrap();
        let tracked = "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn";
        // The control: the same entry as a tracked address loads, so the kind is the only cause.
        raw["userProfiles"][0]["wallets"] = serde_json::json!([{"id": "w1", "name": "Entry", "kind": "watch", "address": tracked, "createdAt": "2026-09-25T00:00:00.000Z"}]);
        assert!(decode_state(&serde_json::to_vec(&raw).unwrap()).is_ok());
        for (kind, address) in [
            (serde_json::json!("workspace"), tracked),
            (serde_json::json!("workspace"), ""),
            (serde_json::json!({"workspace": null}), tracked),
        ] {
            raw["userProfiles"][0]["wallets"][0]["kind"] = kind;
            raw["userProfiles"][0]["wallets"][0]["address"] = serde_json::json!(address);
            let text = serde_json::to_vec(&raw).unwrap();
            let mut file = tempfile::NamedTempFile::new().expect("temporary file");
            file.write_all(&text).expect("write fixture");
            let error = read_state(file.path()).expect_err("an entry of an unknown kind loaded");
            assert!(error.contains("unknown variant `workspace`"), "{error}");
            assert_eq!(fs::read(file.path()).unwrap(), text);
        }
    }

    #[test]
    fn defaults_are_empty_metadata_only() {
        let state = AppState::default();
        assert_eq!(state.version, 2);
        assert_eq!(state.theme, Theme::Dark);
        assert!(state.user_profiles.is_empty());
        assert!(validate_state(&state).is_ok());
    }

    #[test]
    fn rejects_unknown_fields_that_might_contain_secrets() {
        assert!(serde_json::from_str::<AppState>(
            r#"{"version":2,"theme":"light","userProfiles":[]}"#
        )
        .is_ok());
        let root = r#"{"version":2,"theme":"light","userProfiles":[],"mnemonic":"never persist"}"#;
        assert!(serde_json::from_str::<AppState>(root).is_err());
        let valid = r#"{"version":2,"theme":"light","userProfiles":[{"id":"p1","name":"Operator","createdAt":"2026-09-25T00:00:00.000Z","network":{"kind":"custom","relay":"http://127.0.0.1:27669/api"},"currency":"USD","hideBalances":false,"selectedWalletId":null,"wallets":[],"contacts":[]}]}"#;
        // Without the unknown field the same profile parses, so the field is the only cause.
        assert!(serde_json::from_str::<AppState>(valid).is_ok());
        let nested = valid.replace(
            r#""contacts":[]}"#,
            r#""contacts":[],"privateKey":"never persist"}"#,
        );
        assert!(serde_json::from_str::<AppState>(&nested).is_err());
    }

    #[test]
    fn rejects_malformed_wallet_reference() {
        let mut profile = user_profile("p1");
        let mut wallet = phrase_wallet("w1");
        wallet.address = "not an address".into();
        profile.wallets.push(wallet);
        let state = AppState {
            user_profiles: vec![profile],
            ..AppState::default()
        };
        assert!(validate_state(&state).is_err());
    }

    #[test]
    fn a_version_1_file_is_refused_and_left_as_it_is() {
        // The control: a version 2 file loads.
        assert!(decode_state(br#"{"version":2,"theme":"dark","userProfiles":[]}"#).is_ok());
        for legacy in [
            r#"{"version":1,"profileName":"IceRoot Operator","network":"testnet","theme":"dark","currency":"EUR","hideBalances":true,"selectedWalletId":"w1","profiles":[{"id":"w1","name":"Watch","kind":"watch","address":"tice1abc123","createdAt":"2026-09-20T00:00:00.000Z"}],"contacts":[{"id":"c1","name":"Contact","address":"tice1friend","note":"colleague"}]}"#,
            r#"{"version":1,"currency":"USD","hideBalances":false,"selectedWalletId":null,"profiles":[],"contacts":[{"id":"c1","name":"Contact","address":"ice1friend","note":""}]}"#,
            r#"{"version":1,"currency":"USD","hideBalances":false,"selectedWalletId":null,"profiles":[],"contacts":[]}"#,
        ] {
            let mut file = tempfile::NamedTempFile::new().expect("temporary file");
            file.write_all(legacy.as_bytes()).expect("write v1 fixture");
            assert_eq!(
                read_state(file.path()).err().as_deref(),
                Some("Unsupported wallet metadata version.")
            );
            assert_eq!(fs::read_to_string(file.path()).unwrap(), legacy);
        }
    }

    #[test]
    fn wallet_selection_cannot_cross_user_profiles() {
        let mut first = user_profile("p1");
        first.wallets.push(phrase_wallet("w1"));
        first.selected_wallet_id = Some("w1".into());
        let mut second = user_profile("p2");
        second.selected_wallet_id = Some("w1".into());
        let mut state = AppState {
            user_profiles: vec![first, second],
            ..AppState::default()
        };
        assert!(validate_state(&state).is_err());
        state.user_profiles[1].wallets.push(phrase_wallet("w1"));
        assert!(validate_state(&state).is_ok());
        assert_eq!(state.user_profiles[0].wallets.len(), 1);
        assert_eq!(state.user_profiles[1].wallets.len(), 1);
    }

    #[test]
    fn saved_light_theme_round_trips_and_unknown_theme_is_rejected() {
        let state = AppState {
            theme: Theme::Light,
            ..AppState::default()
        };
        let encoded = serde_json::to_string(&state).expect("state should serialize");
        let decoded = decode_state(encoded.as_bytes()).expect("state should deserialize");
        assert_eq!(decoded.theme, Theme::Light);
        let mut invalid = serde_json::to_value(&state).expect("state should serialize");
        invalid["theme"] = serde_json::json!("system");
        assert!(serde_json::from_value::<AppState>(invalid).is_err());
    }

    #[test]
    fn old_v2_profiles_gain_default_appearance_without_changing_the_file() {
        let old = r#"{"version":2,"theme":"dark","userProfiles":[{"id":"p1","name":"Operator","createdAt":"2026-09-25T00:00:00.000Z","network":{"kind":"custom","relay":"http://127.0.0.1:27669/api"},"currency":"EUR","hideBalances":true,"selectedWalletId":"w1","wallets":[{"id":"w1","name":"Watch","kind":"watch","address":"tice1reference","createdAt":"2026-09-20T00:00:00.000Z"}],"contacts":[{"id":"c1","name":"Contact","address":"tice1friend","note":"Keep me"}]}]}"#;
        let mut file = tempfile::NamedTempFile::new().expect("temporary file");
        file.write_all(old.as_bytes())
            .expect("write old v2 fixture");
        let state = read_state(file.path()).expect("old v2 should load");
        let profile = &state.user_profiles[0];
        assert_eq!(profile.avatar_id, None);
        assert_eq!(profile.background_id.as_deref(), Some("roots"));
        assert!(!profile.background_motion);
        assert_eq!(profile.network, node_network(None));
        assert_eq!(profile.currency, Currency::Eur);
        assert!(profile.hide_balances);
        assert_eq!(profile.selected_wallet_id.as_deref(), Some("w1"));
        assert_eq!(profile.wallets[0].address, "tice1reference");
        assert_eq!(profile.contacts[0].note, "Keep me");
        assert_eq!(profile.contacts[0].icon, None);
        assert_eq!(fs::read_to_string(file.path()).unwrap(), old);
        let canonical = serde_json::to_value(state).expect("encode canonical state");
        assert!(canonical["userProfiles"][0].get("badge").is_none());
        assert!(canonical["userProfiles"][0].get("hideName").is_none());
        assert!(canonical["userProfiles"][0]["wallets"][0]
            .get("icon")
            .is_none());
        assert!(canonical["userProfiles"][0]["contacts"][0]
            .get("icon")
            .is_none());
        assert!(canonical["userProfiles"][0]["avatarId"].is_null());
        assert_eq!(canonical["userProfiles"][0]["backgroundId"], "roots");
        assert_eq!(canonical["userProfiles"][0]["backgroundMotion"], false);
    }

    fn profile_with_wallets(id: &str) -> UserProfile {
        let mut profile = user_profile(id);
        profile.wallets.push(phrase_wallet("w1"));
        profile.wallets.push(WalletReference {
            name: "Tracked".into(),
            kind: WalletKind::Watch,
            address: "tice1tracked".into(),
            index: None,
            public_key: None,
            selection: None,
            ..phrase_wallet("w2")
        });
        profile
    }

    #[test]
    fn profile_badges_and_wallet_icons_round_trip_for_both_wallet_kinds() {
        for mark in BADGE_PRESETS.into_iter().chain(["AZ", "00", "A9", "8B"]) {
            let mut profile = profile_with_wallets("p1");
            profile.badge = Some(mark.into());
            for wallet in &mut profile.wallets {
                wallet.icon = Some(mark.into());
            }
            let state = AppState {
                user_profiles: vec![profile],
                ..AppState::default()
            };
            let loaded = decode_state(&serde_json::to_vec(&state).unwrap()).unwrap();
            let profile = &loaded.user_profiles[0];
            assert_eq!(profile.badge.as_deref(), Some(mark));
            for wallet in &profile.wallets {
                assert_eq!(wallet.icon.as_deref(), Some(mark));
            }
        }
    }

    fn private_contact(icon: &str) -> Contact {
        Contact {
            id: "c1".into(),
            name: "Private Contact".into(),
            icon: Some(icon.into()),
            address: "tice1privatecontactaddress".into(),
            note: "secret note".into(),
        }
    }

    #[test]
    fn contact_icons_round_trip_for_avatars_presets_and_marks() {
        let mut profile = user_profile("p1");
        profile.contacts.push(private_contact("avatar-01"));
        let mut state = AppState {
            user_profiles: vec![profile],
            ..AppState::default()
        };
        for icon in (1..=24).map(|n| format!("avatar-{n:02}")).chain(
            BADGE_PRESETS
                .into_iter()
                .chain(["AZ", "00", "A9", "8B"])
                .map(String::from),
        ) {
            state.user_profiles[0].contacts[0].icon = Some(icon.clone());
            let loaded = decode_state(&serde_json::to_vec(&state).unwrap()).unwrap();
            assert_eq!(loaded.user_profiles[0].contacts[0].icon, Some(icon));
        }
    }

    #[test]
    fn invalid_marks_are_refused_on_profiles_contacts_and_both_wallet_kinds() {
        let mut profile = profile_with_wallets("p1");
        profile.contacts.push(private_contact("avatar-24"));
        let state = AppState {
            user_profiles: vec![profile],
            ..AppState::default()
        };
        let json = serde_json::to_value(&state).unwrap();
        let invalid = serde_json::json!([
            null,
            12,
            false,
            {},
            [],
            "",
            "A",
            "ABC",
            "ab",
            "aB",
            "X!",
            "A ",
            "A\n",
            "é",
            "Ａ1",
            "SUN",
            "Sun",
            "piggy_bank",
            "avatar-00",
            "avatar-25",
            "avatar-1",
            "avatar-01.png",
            "../avatar-01",
            "unknown",
            "../sun"
        ]);
        for mark in invalid.as_array().unwrap() {
            for (json_path, field) in [
                ("/userProfiles/0", "badge"),
                ("/userProfiles/0/contacts/0", "icon"),
                ("/userProfiles/0/wallets/0", "icon"),
                ("/userProfiles/0/wallets/1", "icon"),
            ] {
                let mut bad = json.clone();
                bad.pointer_mut(json_path).unwrap()[field] = mark.clone();
                assert!(
                    decode_state(&serde_json::to_vec(&bad).unwrap()).is_err(),
                    "{json_path}/{field}: {mark}"
                );
            }
        }
    }

    #[test]
    fn hide_name_round_trips_independently_of_balances_in_profiles_and_chooser() {
        for hidden in [None, Some(false), Some(true)] {
            let mut profile = user_profile("p1");
            profile.hide_name = hidden;
            profile.hide_balances = hidden != Some(true);
            let legacy = AppState {
                user_profiles: vec![profile.clone()],
                ..AppState::default()
            };
            let index = AppIndexV3 {
                profiles: vec![index_entry_from_profile(&profile)],
                ..AppIndexV3::default()
            };
            for (state, key) in [
                (serde_json::to_value(legacy).unwrap(), "userProfiles"),
                (serde_json::to_value(index).unwrap(), "profiles"),
            ] {
                let loaded = decode_index(&serde_json::to_vec(&state).unwrap()).unwrap();
                if key == "userProfiles" {
                    assert_eq!(
                        loaded.legacy_profiles[0].hide_balances,
                        profile.hide_balances
                    );
                }
                let summary = serde_json::to_value(index_response(&loaded)).unwrap();
                assert_eq!(summary["profiles"][0]["name"], profile.name);
                for value in [&state[key][0], &summary["profiles"][0]] {
                    assert_eq!(
                        value.get("hideName").cloned(),
                        hidden.map(serde_json::Value::Bool)
                    );
                }
                for invalid in [
                    serde_json::json!(null),
                    serde_json::json!(1),
                    serde_json::json!("true"),
                ] {
                    let mut bad = state.clone();
                    bad[key][0]["hideName"] = invalid;
                    assert!(decode_index(&serde_json::to_vec(&bad).unwrap()).is_err());
                }
            }
        }
    }

    #[test]
    fn background_motion_round_trips_per_profile_and_rejects_non_booleans() {
        let still = user_profile("p1");
        let mut animated = user_profile("p2");
        animated.background_motion = true;
        let state = AppState {
            user_profiles: vec![still, animated],
            ..AppState::default()
        };
        let encoded = serde_json::to_vec(&state).expect("encode background motion");
        let decoded = decode_state(&encoded).expect("background motion should load");
        assert!(!decoded.user_profiles[0].background_motion);
        assert!(decoded.user_profiles[1].background_motion);

        for value in [
            serde_json::json!(null),
            serde_json::json!(0),
            serde_json::json!(1),
            serde_json::json!("true"),
            serde_json::json!("false"),
            serde_json::json!([]),
            serde_json::json!({}),
        ] {
            let mut invalid = serde_json::to_value(&state).expect("encode profile");
            invalid["userProfiles"][0]["backgroundMotion"] = value.clone();
            assert!(
                decode_state(&serde_json::to_vec(&invalid).unwrap()).is_err(),
                "accepted {value}"
            );
        }
    }

    #[test]
    fn every_avatar_and_background_round_trips() {
        for index in 1..=24 {
            for background in [
                "roots", "glacier", "contours", "stars", "crystal", "plain", "aurora", "icefall",
                "frost", "tides", "orbit", "halo", "alpine", "daybreak", "borealis", "cedar",
                "fjord", "ember", "tide", "larch",
            ] {
                let mut profile = user_profile("p1");
                profile.avatar_id = Some(format!("avatar-{index:02}"));
                profile.background_id = Some(background.into());
                let state = AppState {
                    user_profiles: vec![profile],
                    ..AppState::default()
                };
                let encoded = serde_json::to_vec(&state).expect("encode appearance");
                let decoded = decode_state(&encoded).expect("valid appearance should load");
                assert_eq!(
                    decoded.user_profiles[0].avatar_id,
                    Some(format!("avatar-{index:02}"))
                );
                assert_eq!(
                    decoded.user_profiles[0].background_id.as_deref(),
                    Some(background)
                );
            }
        }
    }

    #[test]
    fn appearance_rejects_invalid_ids_and_accepts_explicit_nulls() {
        for avatar in [
            "avatar-00",
            "avatar-25",
            "avatar-1",
            "avatar-+1",
            "../avatar-01",
            "https://example.com/photo.png",
            "",
            "avatar-01.png",
        ] {
            let mut profile = user_profile("p1");
            profile.avatar_id = Some(avatar.into());
            assert!(
                validate_state(&AppState {
                    user_profiles: vec![profile],
                    ..AppState::default()
                })
                .is_err(),
                "accepted {avatar}"
            );
        }
        let mut profile = user_profile("p1");
        profile.background_id = Some("unknown".into());
        assert!(validate_state(&AppState {
            user_profiles: vec![profile.clone()],
            ..AppState::default()
        })
        .is_err());
        profile.background_id = None;
        profile.avatar_id = None;
        let state = AppState {
            user_profiles: vec![profile],
            ..AppState::default()
        };
        let decoded =
            decode_state(&serde_json::to_vec(&state).unwrap()).expect("nullable appearance");
        assert!(decoded.user_profiles[0].avatar_id.is_none());
        assert!(decoded.user_profiles[0].background_id.is_none());
    }

    /// The text form's shape only; the SDK's own round trip is tested in `src/keys.test.ts`.
    fn keystore_text(fill: &str) -> String {
        format!("irks:{}", fill.repeat(20))
    }

    #[test]
    fn a_keystore_round_trips_and_is_never_overwritten() {
        let root = tempfile::tempdir().expect("temporary directory");
        let first = keystore_text("Ab-_09");
        write_keystore(root.path(), "p1", "w1", &first).expect("first write");
        assert_eq!(
            read_keystore(root.path(), "p1", "w1").expect("read"),
            Some(first.clone())
        );
        assert!(write_keystore(root.path(), "p1", "w1", &keystore_text("Zz")).is_err());
        assert_eq!(
            read_keystore(root.path(), "p1", "w1").expect("read again"),
            Some(first)
        );
        assert_eq!(
            read_keystore(root.path(), "p1", "w2").expect("missing"),
            None
        );
    }

    #[test]
    fn saving_the_text_a_keystore_already_holds_succeeds() {
        // Another try after a failed wallet save may find the keystore its first try left.
        let root = tempfile::tempdir().expect("temporary directory");
        let text = keystore_text("Ab-_09");
        write_keystore(root.path(), "p1", "w1", &text).expect("first write");
        write_keystore(root.path(), "p1", "w1", &text).expect("the same text again");
        assert_eq!(
            read_keystore(root.path(), "p1", "w1").expect("read"),
            Some(text)
        );
        let dir = keystore_path(root.path(), "p1", "w1")
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        assert_eq!(
            fs::read_dir(dir).unwrap().count(),
            1,
            "a staged file was left behind"
        );
    }

    #[cfg(unix)]
    #[test]
    fn keystore_directories_are_readable_by_their_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().expect("temporary directory");
        write_keystore(root.path(), "p1", "w1", &keystore_text("Aa")).expect("write");
        let path = keystore_path(root.path(), "p1", "w1").unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&path), 0o600, "keystore file");
        assert_eq!(
            mode(path.parent().unwrap()),
            0o700,
            "profile keystore directory"
        );
        assert_eq!(
            mode(&root.path().join(KEYSTORE_DIR_NAME)),
            0o700,
            "keystore directory"
        );
    }

    #[test]
    fn keystore_text_must_be_the_sdk_text_form() {
        let root = tempfile::tempdir().expect("temporary directory");
        let long = format!("irks:{}", "a".repeat(MAX_KEYSTORE_CHARS));
        for text in [
            "",
            "irks:",
            "IRKS:abc",
            "irks:abc=",
            "irks:a b",
            "irks:é",
            "abandon ability able",
            long.as_str(),
        ] {
            assert!(
                write_keystore(root.path(), "p1", "w1", text).is_err(),
                "accepted {text:?}"
            );
        }
        assert!(
            !root.path().join(KEYSTORE_DIR_NAME).exists(),
            "a refused keystore created files"
        );
    }

    #[test]
    fn keystore_ids_never_leave_the_keystore_directory() {
        let root = Path::new("root");
        let too_long = "a".repeat(81);
        for id in ["../p", "a/b", "a\\b", "", "a.b", too_long.as_str()] {
            assert!(
                keystore_path(root, id, "w1").is_err(),
                "accepted profile {id:?}"
            );
            assert!(
                keystore_path(root, "p1", id).is_err(),
                "accepted wallet {id:?}"
            );
        }
        let path = keystore_path(root, "CON", "w1").expect("valid ids");
        assert_eq!(
            path,
            root.join(KEYSTORE_DIR_NAME)
                .join("p-434f4e")
                .join("w-7731.irks")
        );
    }

    #[test]
    fn ids_that_differ_only_in_case_keep_separate_keystores() {
        let root = tempfile::tempdir().expect("temporary directory");
        write_keystore(root.path(), "p1", "Wallet", &keystore_text("Aa")).expect("upper");
        write_keystore(root.path(), "p1", "wallet", &keystore_text("Bb")).expect("lower");
        assert_eq!(
            read_keystore(root.path(), "p1", "Wallet").unwrap(),
            Some(keystore_text("Aa"))
        );
        assert_eq!(
            read_keystore(root.path(), "p1", "wallet").unwrap(),
            Some(keystore_text("Bb"))
        );
    }

    #[test]
    fn a_planted_oversized_or_foreign_file_is_refused_on_read() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = keystore_path(root.path(), "p1", "w1").unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, format!("irks:{}", "a".repeat(2_048))).unwrap();
        assert!(read_keystore(root.path(), "p1", "w1").is_err());
        fs::write(&path, r#"{"phrase":"abandon ability able"}"#).unwrap();
        assert!(read_keystore(root.path(), "p1", "w1").is_err());
    }

    #[test]
    fn a_keystore_error_keeps_the_reason_and_drops_the_path() {
        let root = tempfile::tempdir().expect("temporary directory");
        let missing = root.path().join("no-such-directory");
        let error =
            tempfile::NamedTempFile::new_in(&missing).expect_err("no directory to stage in");
        // tempfile names the path; the reason alone does not.
        assert!(error.to_string().contains("no-such-directory"));
        let reason = io_reason(&error).to_string();
        assert!(!reason.contains("no-such-directory"));
        assert_eq!(io_reason(&error).kind(), error.kind());
        assert!(!reason.is_empty());
    }

    #[test]
    fn removing_a_profile_removes_only_its_keystores() {
        let root = tempfile::tempdir().expect("temporary directory");
        write_keystore(root.path(), "p1", "w1", &keystore_text("Aa")).unwrap();
        write_keystore(root.path(), "p2", "w1", &keystore_text("Bb")).unwrap();
        delete_profile_keystores(root.path(), "p1").expect("remove p1");
        assert_eq!(read_keystore(root.path(), "p1", "w1").unwrap(), None);
        assert_eq!(
            read_keystore(root.path(), "p2", "w1").unwrap(),
            Some(keystore_text("Bb"))
        );
        delete_profile_keystores(root.path(), "p1").expect("removing again is fine");
        delete_keystore(root.path(), "p2", "w1").expect("remove one");
        assert_eq!(read_keystore(root.path(), "p2", "w1").unwrap(), None);
        delete_keystore(root.path(), "p2", "w1").expect("removing a missing keystore is fine");
        delete_all_keystores(root.path()).expect("remove all");
        assert!(!root.path().join(KEYSTORE_DIR_NAME).exists());
        delete_all_keystores(root.path()).expect("removing all again is fine");
    }

    /// The Permissions-Policy header of the bundled pages, built as Tauri builds it. Tauri's
    /// build reads tauri.conf.json with `read_from` and deserializes it into `Config`
    /// (tauri-codegen-2.7.3 src/lib.rs:82-95); the tauri protocol starts every page response
    /// with `add_configured_headers` (tauri-2.12.4 src/protocol/tauri.rs:166-169), which joins a
    /// list's members with ", " (tauri-utils-2.10.2 src/config.rs:2758-2793, :2835-2838). Each
    /// listed feature is denied to every origin; clipboard-write is not listed, as the copy
    /// buttons use it.
    #[test]
    fn the_bundled_pages_get_exactly_the_permissions_policy_header() {
        let (raw, _) = tauri::utils::config::parse::read_from(
            tauri::utils::platform::Target::current(),
            Path::new("."),
        )
        .expect("the Tauri configuration");
        let config: tauri::utils::config::Config =
            serde_json::from_value(raw).expect("the Tauri configuration as Tauri reads it");
        let response = tauri::utils::config::HeaderAddition::add_configured_headers(
            tauri::http::Response::builder(),
            config.app.security.headers.as_ref(),
        )
        .body(())
        .expect("a response with the configured headers");
        let denied = [
            "accelerometer",
            "all-screens-capture",
            "ambient-light-sensor",
            "autoplay",
            "bluetooth",
            "browsing-topics",
            "camera",
            "captured-surface-control",
            "clipboard-read",
            "compute-pressure",
            "controlled-frame",
            "cross-origin-isolated",
            "deferred-fetch",
            "deferred-fetch-minimal",
            "digital-credentials-create",
            "digital-credentials-get",
            "direct-sockets",
            "direct-sockets-multicast",
            "display-capture",
            "encrypted-media",
            "fullscreen",
            "gamepad",
            "geolocation",
            "gyroscope",
            "hid",
            "identity-credentials-get",
            "idle-detection",
            "keyboard-map",
            "language-detector",
            "language-model",
            "local-fonts",
            "magnetometer",
            "microphone",
            "midi",
            "on-device-speech-recognition",
            "otp-credentials",
            "payment",
            "picture-in-picture",
            "private-state-token-issuance",
            "private-state-token-redemption",
            "publickey-credentials-create",
            "publickey-credentials-get",
            "rewriter",
            "screen-wake-lock",
            "serial",
            "shared-storage",
            "shared-storage-select-url",
            "smart-card",
            "speaker-selection",
            "storage-access",
            "sub-apps",
            "summarizer",
            "sync-xhr",
            "translator",
            "unload",
            "usb",
            "usb-unrestricted",
            "web-app-installation",
            "web-printing",
            "web-share",
            "webnn",
            "window-management",
            "writer",
            "xr-spatial-tracking",
        ];
        let expected = denied.map(|feature| format!("{feature}=()")).join(", ");
        let headers: Vec<_> = response
            .headers()
            .iter()
            .map(|(name, value)| (name.as_str(), value.to_str().ok()))
            .collect();
        assert_eq!(headers, [("permissions-policy", Some(expected.as_str()))]);
    }

    /// A node request as the SDK sends one: `method` to `target`, accepting JSON.
    fn node_request_to(method: &str, target: &str, body: Option<&str>) -> NodeRequest {
        NodeRequest {
            base: RELAY.into(),
            method: method.into(),
            target: target.into(),
            headers: vec![("Accept".into(), "application/json".into())],
            body: body.map(Into::into),
        }
    }

    /// A relay on a free local address that answers one request with `answer`, and a handle that gives
    /// the request it received, as text, once it has answered.
    fn relay_answering(answer: Vec<u8>) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a free local address");
        let relay = format!("http://{}/api", listener.local_addr().expect("the address"));
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("the node request");
            let mut received = Vec::new();
            let mut buffer = [0; 4_096];
            let mut wanted = None;
            while wanted.is_none_or(|length| received.len() < length) {
                let read = stream.read(&mut buffer).expect("the request");
                assert!(read > 0, "the request ended early");
                received.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&received).to_ascii_lowercase();
                if let Some(head) = text.find("\r\n\r\n") {
                    let length = text[..head]
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length: "))
                        .map_or(0, |value| value.trim().parse::<usize>().expect("a length"));
                    wanted = Some(head + 4 + length);
                }
            }
            // A client that stops reading early closes the connection; the request is kept either way.
            let _ = stream.write_all(&answer);
            String::from_utf8_lossy(&received).into_owned()
        });
        (relay, served)
    }

    #[test]
    fn a_node_request_takes_only_targets_below_the_relay() {
        for target in [
            "/node/configuration/crypto",
            "/node/status",
            "/delegates?page=1&limit=100",
            "/wallets/dYjwUwXfF71ueVynCw9wBeYDvhm9mYZFXW/transactions?page=1&limit=25&orderBy=timestamp%3Adesc&transform=true",
            "/transactions",
        ] {
            assert_eq!(
                node_address(RELAY, target).map(String::from),
                Ok(format!("{RELAY}{target}")),
                "{target}"
            );
        }
        for target in [
            "",
            "node/status",
            "/../x",
            "/a/../../x",
            "/%2e%2e/x",
            "/%2E%2E/x",
            "/a%2Fb",
            "/a%2fb",
            "/a%5Cb",
            "/a%5cb",
            "/./x",
            "/a#b",
            "/a b",
            "/a\\b",
            "/a@b",
            "/a:b",
            "//127.0.0.2:6003/x",
            "/a\r\nHost: x",
            "/\u{0130}",
        ] {
            assert!(node_address(RELAY, target).is_err(), "{target:?}");
        }
    }

    #[test]
    fn a_node_request_carries_only_the_sdk_headers() {
        let headers = node_headers(&[
            ("Accept".into(), "application/json".into()),
            ("content-type".into(), "application/json".into()),
        ])
        .expect("the SDK's headers");
        assert_eq!(headers.len(), 2);
        assert_eq!(headers["accept"], "application/json");
        assert_eq!(headers["content-type"], "application/json");
        let refused: [Vec<(String, String)>; 6] = [
            vec![("Host".into(), "example.com".into())],
            vec![("Proxy-Authorization".into(), "Basic eDp5".into())],
            vec![("Cookie".into(), "a=b".into())],
            vec![("Authorization".into(), "Bearer x".into())],
            vec![("accept".into(), "a".into()), ("Accept".into(), "b".into())],
            vec![("accept".into(), "a\r\nHost: x".into())],
        ];
        for headers in refused {
            assert!(node_headers(&headers).is_err(), "{headers:?}");
        }
    }

    #[test]
    fn a_node_request_with_another_field_is_refused() {
        let base = serde_json::json!({
            "base": RELAY,
            "method": "GET",
            "target": "/node/status",
            "headers": [["accept", "application/json"]]
        });
        assert!(serde_json::from_value::<NodeRequest>(base.clone()).is_ok());
        for (field, value) in [
            ("proxy", serde_json::json!({ "all": "http://127.0.0.1:9" })),
            ("url", serde_json::json!("http://127.0.0.1:9/")),
            ("maxRedirections", serde_json::json!(3)),
            ("connectTimeout", serde_json::json!(1)),
        ] {
            let mut request = base.clone();
            request[field] = value;
            assert!(
                serde_json::from_value::<NodeRequest>(request).is_err(),
                "{field}"
            );
        }
    }

    #[test]
    fn a_node_request_is_refused_before_any_connection() {
        // Each case is refused before the client connects: the message names what is refused, and
        // is never the failed send's.
        let relay = "http://127.0.0.1:9/api";
        let cases = [
            (
                node_request_to("PUT", "/transactions", Some("{}")),
                "method",
            ),
            (node_request_to("get", "/node/status", None), "method"),
            (node_request_to("GET", "/node/status", Some("{}")), "method"),
            (node_request_to("GET", "/../x", None), "target"),
            (
                NodeRequest {
                    headers: vec![("Host".into(), "example.com".into())],
                    ..node_request_to("GET", "/node/status", None)
                },
                "header",
            ),
            (
                node_request_to(
                    "POST",
                    "/transactions",
                    Some(&"x".repeat(MAX_NODE_BODY_BYTES + 1)),
                ),
                "body",
            ),
        ];
        for (request, what) in cases {
            let refused =
                tauri::async_runtime::block_on(send_node_request(relay, request)).expect_err(what);
            assert!(refused.contains(what), "{what}: {refused}");
            assert!(
                !refused.starts_with("The node request failed"),
                "{what}: {refused}"
            );
        }
    }

    #[test]
    fn a_node_request_reaches_the_relay_and_its_answer_comes_back() {
        let (relay, served) = relay_answering(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Block-Height: 7\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"data\":{}}".to_vec(),
        );
        let request = NodeRequest {
            headers: vec![("Content-Type".into(), "application/json".into())],
            ..node_request_to("POST", "/transactions", Some("{\"transactions\":[]}"))
        };
        let answer =
            tauri::async_runtime::block_on(send_node_request(&relay, request)).expect("the answer");
        assert_eq!(answer.status, 200);
        assert!(answer
            .headers
            .contains(&("x-block-height".to_string(), "7".to_string())));
        assert_eq!(answer.body, b"{\"data\":{}}");
        let received = served.join().expect("the relay");
        // The request line in origin form, as a client that uses no proxy writes it.
        assert!(
            received.starts_with("POST /api/transactions HTTP/1.1\r\n"),
            "{received}"
        );
        assert!(
            received
                .to_ascii_lowercase()
                .contains("\r\ncontent-type: application/json\r\n"),
            "{received}"
        );
        assert!(
            received.ends_with("\r\n\r\n{\"transactions\":[]}"),
            "{received}"
        );
    }

    #[test]
    fn a_redirect_comes_back_as_the_answer_and_is_not_followed() {
        // Following the redirect would mean a connection to 127.0.0.1:9.
        let (relay, served) = relay_answering(
            b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
        );
        let answer = tauri::async_runtime::block_on(send_node_request(
            &relay,
            node_request_to("GET", "/node/status", None),
        ))
        .expect("the redirect itself");
        assert_eq!(answer.status, 302);
        assert!(answer.headers.contains(&(
            "location".to_string(),
            "http://127.0.0.1:9/elsewhere".to_string()
        )));
        served.join().expect("the relay");
    }

    #[test]
    fn an_answer_larger_than_the_limit_is_refused() {
        let mut answer = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            MAX_NODE_BODY_BYTES + 1
        )
        .into_bytes();
        answer.resize(answer.len() + MAX_NODE_BODY_BYTES + 1, b'0');
        let (relay, served) = relay_answering(answer);
        let refused = tauri::async_runtime::block_on(send_node_request(
            &relay,
            node_request_to("GET", "/node/status", None),
        ))
        .expect_err("an answer over the limit");
        assert_eq!(refused, "The node's answer is larger than 8 MiB.");
        served.join().expect("the relay");
    }

    fn put_keystore(root: &Path, profile: &str, wallet: &str, text: &str) {
        let dir = root
            .join(KEYSTORE_DIR_NAME)
            .join(format!("p-{}", hex_name(profile)));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("w-{}.irks", hex_name(wallet))), text).unwrap();
    }

    #[test]
    fn the_stamp_is_utc_and_sortable() {
        assert_eq!(utc_stamp(0), "19700101T000000Z");
        assert_eq!(utc_stamp(1_795_776_600), "20261127T105000Z");
        // A leap day.
        assert_eq!(utc_stamp(1_709_164_800), "20240229T000000Z");
    }

    #[test]
    fn setting_the_state_file_aside_renames_it_and_keeps_the_keystores() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(STATE_FILE_NAME), b"old state").unwrap();
        put_keystore(root.path(), "p1", "w1", "irks:Ab");
        let moved = set_state_file_aside(root.path(), "20261127T105000Z").unwrap();
        assert_eq!(
            moved.file_name().unwrap(),
            "app-state.rejected-20261127T105000Z.json"
        );
        assert_eq!(fs::read(&moved).unwrap(), b"old state");
        assert!(!root.path().join(STATE_FILE_NAME).exists());
        let kept = root
            .path()
            .join(KEYSTORE_DIR_NAME)
            .join(format!("p-{}", hex_name("p1")))
            .join(format!("w-{}.irks", hex_name("w1")));
        assert_eq!(fs::read(kept).unwrap(), b"irks:Ab");
    }

    #[test]
    fn setting_the_state_file_aside_never_replaces_an_earlier_one() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("app-state.rejected-20261127T105000Z.json");
        fs::write(&first, b"earlier").unwrap();
        fs::write(root.path().join(STATE_FILE_NAME), b"later").unwrap();
        let moved = set_state_file_aside(root.path(), "20261127T105000Z").unwrap();
        assert_eq!(
            moved.file_name().unwrap(),
            "app-state.rejected-20261127T105000Z-2.json"
        );
        assert_eq!(fs::read(&first).unwrap(), b"earlier");
        assert_eq!(fs::read(&moved).unwrap(), b"later");
    }

    #[test]
    fn a_missing_state_file_is_an_error_and_creates_nothing() {
        let root = tempfile::tempdir().unwrap();
        assert!(set_state_file_aside(root.path(), "20261127T105000Z").is_err());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
    }

    #[test]
    fn start_over_leaves_wallet_data_that_opens_in_place() {
        let root = tempfile::tempdir().unwrap();
        let state_file = root.path().join(STATE_FILE_NAME);
        let valid = serde_json::to_vec(&AppState::default()).unwrap();
        fs::write(&state_file, &valid).unwrap();
        assert!(start_over_in(root.path(), &state_file, "20261127T105000Z").is_err());
        assert_eq!(fs::read(&state_file).unwrap(), valid);
        let names: Vec<_> = fs::read_dir(root.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![STATE_FILE_NAME.to_string()]);
    }

    #[test]
    fn start_over_sets_a_refused_state_file_aside() {
        let root = tempfile::tempdir().unwrap();
        let state_file = root.path().join(STATE_FILE_NAME);
        fs::write(&state_file, b"not a wallet file").unwrap();
        let name = start_over_in(root.path(), &state_file, "20261127T105000Z").unwrap();
        assert_eq!(name, "app-state.rejected-20261127T105000Z.json");
        assert!(!state_file.exists());
    }

    #[test]
    fn a_directory_named_as_the_state_file_is_refused_and_left_as_it_is() {
        let root = tempfile::tempdir().unwrap();
        let state_file = root.path().join(STATE_FILE_NAME);
        fs::create_dir(&state_file).unwrap();
        assert!(set_state_file_aside(root.path(), "20261127T105000Z").is_err());
        assert!(fs::symlink_metadata(&state_file).unwrap().is_dir());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_state_file_is_refused_and_left_as_it_is() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = root.path().join("elsewhere");
        fs::write(&elsewhere, b"x").unwrap();
        std::os::unix::fs::symlink(&elsewhere, root.path().join(STATE_FILE_NAME)).unwrap();
        assert!(set_state_file_aside(root.path(), "20261127T105000Z").is_err());
        assert!(fs::symlink_metadata(root.path().join(STATE_FILE_NAME))
            .unwrap()
            .is_symlink());
        assert_eq!(fs::read(&elsewhere).unwrap(), b"x");
    }

    #[test]
    fn orphans_are_the_keystores_no_account_names() {
        let root = tempfile::tempdir().unwrap();
        put_keystore(root.path(), "p1", "w1", "irks:Ab");
        put_keystore(root.path(), "p1", "w2", "irks:Cd");
        put_keystore(root.path(), "p-2", "w_3", "irks:Ef");
        // Not the app's own names: skipped.
        let base = root.path().join(KEYSTORE_DIR_NAME);
        fs::write(base.join("notes.txt"), b"x").unwrap();
        fs::write(
            base.join(format!("p-{}", hex_name("p1"))).join("w-zz.irks"),
            b"x",
        )
        .unwrap();
        let referenced: HashSet<_> = [("p1".to_string(), "w1".to_string())].into();
        let orphans = find_orphan_keystores(root.path(), &referenced).unwrap();
        let ids: Vec<_> = orphans
            .iter()
            .map(|o| (o.profile_id.as_str(), o.wallet_id.as_str()))
            .collect();
        assert_eq!(ids, vec![("p-2", "w_3"), ("p1", "w2")]);
        assert!(
            find_orphan_keystores(root.path(), &HashSet::new())
                .unwrap()
                .len()
                == 3
        );
    }

    #[test]
    fn no_keystore_directory_means_no_orphans() {
        let root = tempfile::tempdir().unwrap();
        assert!(find_orphan_keystores(root.path(), &HashSet::new())
            .unwrap()
            .is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_keystore_is_not_listed() {
        let root = tempfile::tempdir().unwrap();
        put_keystore(root.path(), "p1", "w1", "irks:Ab");
        let dir = root
            .path()
            .join(KEYSTORE_DIR_NAME)
            .join(format!("p-{}", hex_name("p1")));
        std::os::unix::fs::symlink(
            dir.join(format!("w-{}.irks", hex_name("w1"))),
            dir.join(format!("w-{}.irks", hex_name("w9"))),
        )
        .unwrap();
        let orphans = find_orphan_keystores(root.path(), &HashSet::new()).unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].wallet_id, "w1");
    }

    #[test]
    fn node_addresses_are_read_as_the_picker_writes_them() {
        for base in [
            "http://127.0.0.1:27669/api",
            "http://127.0.0.1:27669/api",
            "https://node.example.org:7669/api",
            "http://localhost:6003/api",
            "http://[::1]:7669/api",
            "https://api-devnet.iceroot.com/api",
            "https://api-devnet.iceroot.com/indexer/api",
            "https://node.example.org:7669/indexer/api",
            "https://[::1]/api",
        ] {
            assert!(validate_node_base(base), "{base}");
        }
        for base in [
            "",
            "127.0.0.1:27669/api",
            "ftp://127.0.0.1:27669/api",
            "http://127.0.0.1/api",
            "http://127.0.0.1:0/api",
            "http://127.0.0.1:65536/api",
            "http://127.0.0.1:027669/api",
            "http://127.0.0.1:27669",
            "http://127.0.0.1:27669/api/",
            "http://127.0.0.1:27669/api/x",
            "http://user@127.0.0.1:27669/api",
            "http://127.0.0.1:27669/api?x=1",
            "http://Host.example:27669/api",
            "http://1.2.3:27669/api",
            "http://999:27669/api",
            "http://-a.example:27669/api",
            "http://a b:27669/api",
            "http://api-devnet.iceroot.com/api",
            "http://api-devnet.iceroot.com/indexer/api",
            "https://api-devnet.iceroot.com:443/api",
            "https://api-devnet.iceroot.com:/api",
            "https://api-devnet.iceroot.com/indexer",
            "https://api-devnet.iceroot.com/indexer/api/",
            "https://api-devnet.iceroot.com/other/api",
            "https://api-devnet.iceroot.com/api/indexer/api",
        ] {
            assert!(!validate_node_base(base), "{base}");
        }
    }

    #[test]
    fn a_node_request_goes_only_where_the_wallet_may_send() {
        let saved: HashSet<String> = ["http://127.0.0.1:27669/api".to_string()].into();
        let to = |base: &str, method: &str, target: &str| NodeRequest {
            base: base.into(),
            ..node_request_to(method, target, None)
        };
        // A saved address and the picker's probes.
        assert!(node_request_allowed(
            &to("http://127.0.0.1:27669/api", "POST", "/account/balance"),
            &saved
        )
        .is_ok());
        // The removed legacy relay is allowed no more: no profile names it.
        assert!(node_request_allowed(
            &to("http://127.0.0.1:6003/api", "GET", "/node/status"),
            &saved
        )
        .is_err());
        assert!(node_request_allowed(
            &to(
                "http://node.example.org:7669/api",
                "POST",
                "/network/configuration"
            ),
            &saved
        )
        .is_ok());
        // An address no profile names takes no other route, and no GET.
        for (method, target) in [
            ("POST", "/transaction/submit"),
            ("POST", "/validator/list"),
            ("GET", "/network/status"),
        ] {
            assert!(
                node_request_allowed(
                    &to("http://node.example.org:7669/api", method, target),
                    &saved
                )
                .is_err(),
                "{method} {target}"
            );
        }
        // A badly formed address is refused whatever the route.
        assert!(node_request_allowed(
            &to("http://node.example.org/api", "POST", "/network/status"),
            &saved
        )
        .is_err());
    }

    #[test]
    fn the_https_front_door_is_addressed_below_its_base_path() {
        assert_eq!(
            node_address("https://api-devnet.iceroot.com/api", "/network/status")
                .expect("the relay's address")
                .as_str(),
            "https://api-devnet.iceroot.com/api/network/status"
        );
        assert_eq!(
            node_address(
                "https://api-devnet.iceroot.com/indexer/api",
                "/indexer/status"
            )
            .expect("the indexer's address")
            .as_str(),
            "https://api-devnet.iceroot.com/indexer/api/indexer/status"
        );
        let saved: HashSet<String> = [
            "https://api-devnet.iceroot.com/api".to_string(),
            "https://api-devnet.iceroot.com/indexer/api".to_string(),
        ]
        .into();
        for base in [
            "https://api-devnet.iceroot.com/api",
            "https://api-devnet.iceroot.com/indexer/api",
        ] {
            let request = NodeRequest {
                base: base.into(),
                ..node_request_to("POST", "/account/balance", None)
            };
            assert!(node_request_allowed(&request, &saved).is_ok(), "{base}");
        }
    }

    #[test]
    fn saved_profiles_name_a_relay_and_its_indexer() {
        let mut state = AppState::default();
        let mut profile = user_profile("p1");
        profile.network = NetworkSetting {
            kind: "custom".into(),
            relay: "http://127.0.0.1:27669/api".into(),
            indexer: Some("http://127.0.0.1:28670/api".into()),
            nethash: None,
            chain_id: Some("27668".into()),
        };
        let mut second = user_profile("p2");
        second.network = NetworkSetting {
            kind: "custom".into(),
            relay: "https://node.example.org:7669/api".into(),
            indexer: None,
            nethash: None,
            chain_id: None,
        };
        let mut third = user_profile("p3");
        third.network = NetworkSetting {
            kind: "custom".into(),
            relay: "https://api-devnet.iceroot.com/api".into(),
            indexer: None,
            nethash: None,
            chain_id: None,
        };
        state.user_profiles = vec![profile, second, third];
        let bases = saved_node_bases(&state);
        for base in [
            "http://127.0.0.1:27669/api",
            "http://127.0.0.1:28670/api",
            "https://node.example.org:7669/api",
            "https://node.example.org:7670/api",
            "https://api-devnet.iceroot.com/api",
            "https://api-devnet.iceroot.com/indexer/api",
        ] {
            assert!(bases.contains(base), "{base}");
        }
        assert_eq!(bases.len(), 6);
        // An indexer address is not a relay: nothing follows from it.
        assert_eq!(
            derived_indexer("https://api-devnet.iceroot.com/indexer/api"),
            None
        );
        assert_eq!(derived_indexer("http://api-devnet.iceroot.com/api"), None);
    }

    #[test]
    fn network_settings_of_every_kind_are_checked() {
        let custom = |relay: &str, chain_id: Option<&str>| NetworkSetting {
            kind: "custom".into(),
            relay: relay.into(),
            indexer: None,
            nethash: Some("ab".repeat(32)),
            chain_id: chain_id.map(String::from),
        };
        assert!(validate_network(&custom(
            "http://127.0.0.1:27669/api",
            Some("27668")
        )));
        assert!(validate_network(&node_network(None)));
        assert!(!validate_network(&custom(
            "http://127.0.0.1:27669/api",
            Some("0")
        )));
        assert!(!validate_network(&custom(
            "http://127.0.0.1:27669/api",
            Some("18446744073709551616")
        )));
        assert!(!validate_network(&custom(
            "http://127.0.0.1:27669/api",
            Some("27a")
        )));
        assert!(!validate_network(&custom("127.0.0.1:27669", None)));
        let mut mainnet = node_network(None);
        mainnet.kind = "mainnet".into();
        assert!(!validate_network(&mainnet));
    }

    /// Answers the pin question with a fixed answer and counts how often it was asked.
    struct FakeConfirm {
        answer: bool,
        asked: std::cell::Cell<usize>,
        shown: std::cell::RefCell<Vec<PinChange>>,
    }

    impl FakeConfirm {
        fn answering(answer: bool) -> FakeConfirm {
            FakeConfirm {
                answer,
                asked: std::cell::Cell::new(0),
                shown: std::cell::RefCell::new(Vec::new()),
            }
        }
    }

    impl PinConfirm for FakeConfirm {
        fn confirm(&self, changes: &[PinChange]) -> bool {
            self.asked.set(self.asked.get() + 1);
            *self.shown.borrow_mut() = changes.to_vec();
            self.answer
        }
    }

    fn pinned_profile(id: &str, hash: Option<&str>, chain: Option<&str>) -> UserProfile {
        let mut profile = user_profile(id);
        profile.network = node_network(hash);
        profile.network.chain_id = chain.map(str::to_string);
        profile
    }

    fn state_of(profiles: Vec<UserProfile>) -> AppState {
        AppState {
            version: 2,
            theme: Theme::Dark,
            user_profiles: profiles,
        }
    }

    fn save_with(path: &Path, state: AppState, confirm: &FakeConfirm) -> Result<AppState, String> {
        save_state_at(
            path,
            &PersistenceLock(Arc::new(Mutex::new(()))),
            state,
            confirm,
        )
    }

    #[test]
    fn a_first_pin_and_a_new_profile_save_without_a_question() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        let confirm = FakeConfirm::answering(false);
        save_with(
            &path,
            state_of(vec![pinned_profile("a", None, None)]),
            &confirm,
        )
        .expect("saved");
        let first = state_of(vec![
            pinned_profile("a", Some(&"ab".repeat(32)), Some("27668")),
            pinned_profile("b", Some(&"cd".repeat(32)), Some("1")),
        ]);
        save_with(&path, first, &confirm).expect("first pin saved");
        assert_eq!(confirm.asked.get(), 0);
        let saved = read_state(&path).expect("state");
        assert_eq!(saved.user_profiles.len(), 2);
        assert_eq!(
            saved.user_profiles[0].network.chain_id.as_deref(),
            Some("27668")
        );
    }

    #[test]
    fn a_declined_pin_change_leaves_the_file_exactly_as_it_was() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        let free = FakeConfirm::answering(false);
        let original = state_of(vec![pinned_profile(
            "a",
            Some(&"ab".repeat(32)),
            Some("27668"),
        )]);
        save_with(&path, original, &free).expect("saved");
        let before = fs::read(&path).expect("file");

        let decline = FakeConfirm::answering(false);
        let incoming = state_of(vec![pinned_profile(
            "a",
            Some(&"cd".repeat(32)),
            Some("27668"),
        )]);
        let refused = save_with(&path, incoming, &decline).expect_err("refused");
        assert_eq!(refused, PIN_NOT_CHANGED);
        assert_eq!(decline.asked.get(), 1);
        assert_eq!(decline.shown.borrow().len(), 1);
        assert_eq!(fs::read(&path).expect("file"), before);
    }

    #[test]
    fn an_accepted_pin_change_is_written() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        let free = FakeConfirm::answering(false);
        save_with(
            &path,
            state_of(vec![pinned_profile(
                "a",
                Some(&"ab".repeat(32)),
                Some("27668"),
            )]),
            &free,
        )
        .expect("saved");
        let accept = FakeConfirm::answering(true);
        let incoming = state_of(vec![pinned_profile(
            "a",
            Some(&"cd".repeat(32)),
            Some("27669"),
        )]);
        save_with(&path, incoming, &accept).expect("changed");
        assert_eq!(accept.asked.get(), 1);
        let saved = read_state(&path).expect("state");
        assert_eq!(
            saved.user_profiles[0].network.nethash,
            Some("cd".repeat(32))
        );
        assert_eq!(
            saved.user_profiles[0].network.chain_id.as_deref(),
            Some("27669")
        );
    }

    #[test]
    fn a_cleared_pin_is_asked_about_too() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        let free = FakeConfirm::answering(false);
        save_with(
            &path,
            state_of(vec![pinned_profile(
                "a",
                Some(&"ab".repeat(32)),
                Some("27668"),
            )]),
            &free,
        )
        .expect("saved");
        let decline = FakeConfirm::answering(false);
        let cleared = state_of(vec![pinned_profile("a", None, None)]);
        assert_eq!(
            save_with(&path, cleared, &decline).expect_err("refused"),
            PIN_NOT_CHANGED
        );
        assert_eq!(decline.asked.get(), 1);
    }

    #[test]
    fn a_pin_change_in_a_save_that_also_changes_the_theme_is_refused_as_a_whole() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        let free = FakeConfirm::answering(false);
        save_with(
            &path,
            state_of(vec![pinned_profile(
                "a",
                Some(&"ab".repeat(32)),
                Some("27668"),
            )]),
            &free,
        )
        .expect("saved");
        let mut incoming = state_of(vec![pinned_profile(
            "a",
            Some(&"cd".repeat(32)),
            Some("27668"),
        )]);
        incoming.theme = Theme::Light;
        let decline = FakeConfirm::answering(false);
        save_with(&path, incoming, &decline).expect_err("refused");
        let saved = read_state(&path).expect("state");
        assert!(matches!(saved.theme, Theme::Dark));
        assert_eq!(
            saved.user_profiles[0].network.nethash,
            Some("ab".repeat(32))
        );
    }

    #[test]
    fn an_unreadable_stored_file_refuses_a_save_that_carries_a_pin_and_is_left_alone() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        fs::write(&path, b"{ not json").expect("write");
        let confirm = FakeConfirm::answering(true);
        let pinned = state_of(vec![pinned_profile(
            "a",
            Some(&"ab".repeat(32)),
            Some("27668"),
        )]);
        assert_eq!(
            save_with(&path, pinned, &confirm).expect_err("refused"),
            PIN_UNREADABLE
        );
        assert_eq!(confirm.asked.get(), 0);
        assert_eq!(fs::read(&path).expect("file"), b"{ not json");
        // A save that pins nothing replaces it as it always did.
        save_with(
            &path,
            state_of(vec![pinned_profile("a", None, None)]),
            &confirm,
        )
        .expect("saved");
        assert!(read_state(&path).is_ok());
    }

    #[test]
    fn the_declined_text_is_the_one_the_page_matches() {
        let storage = fs::read_to_string("../src/storage.ts").expect("storage.ts");
        assert!(storage.contains(&format!("\"{PIN_NOT_CHANGED}\"")));
    }

    fn pin_state_with(user_profiles: Vec<UserProfile>) -> AppState {
        AppState {
            version: 2,
            theme: Theme::Dark,
            user_profiles,
        }
    }

    fn pin_profile(id: &str, name: &str, pin: (Option<String>, Option<String>)) -> UserProfile {
        UserProfile {
            id: id.into(),
            name: name.into(),
            badge: None,
            avatar_id: None,
            background_id: default_background(),
            background_motion: false,
            created_at: "2026-09-25T00:00:00.000Z".into(),
            network: NetworkSetting {
                kind: "custom".into(),
                relay: "http://127.0.0.1:27669/api".into(),
                indexer: None,
                nethash: pin.1,
                chain_id: pin.0,
            },
            currency: Currency::Usd,
            hide_balances: false,
            hide_name: None,
            selected_wallet_id: None,
            wallets: Vec::new(),
            contacts: Vec::new(),
        }
    }

    fn pin_parts(chain: Option<&str>, hash: Option<&str>) -> (Option<String>, Option<String>) {
        (chain.map(str::to_string), hash.map(str::to_string))
    }

    #[test]
    fn an_unchanged_pin_is_no_change() {
        let state = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        assert!(pin_changes(&state, &state.clone()).is_empty());
    }

    #[test]
    fn a_first_pin_is_no_change() {
        let stored = pin_state_with(vec![pin_profile("a", "Alpha", pin_parts(None, None))]);
        let incoming = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        assert!(pin_changes(&stored, &incoming).is_empty());
        // A chain id pinned first and the hash later is still first contact for the hash.
        let half = pin_state_with(vec![pin_profile("a", "Alpha", pin_parts(Some("1"), None))]);
        assert!(pin_changes(&half, &incoming).is_empty());
    }

    #[test]
    fn a_changed_hash_is_a_change() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        let incoming = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"cd".repeat(32))),
        )]);
        let changes = pin_changes(&stored, &incoming);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].profile_id, "a");
        assert_eq!(changes[0].old.nethash, Some("ab".repeat(32)));
        assert_eq!(changes[0].new.nethash, Some("cd".repeat(32)));
    }

    #[test]
    fn a_changed_chain_id_is_a_change() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        let incoming = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("2"), Some(&"ab".repeat(32))),
        )]);
        assert_eq!(pin_changes(&stored, &incoming).len(), 1);
    }

    #[test]
    fn a_cleared_pin_is_a_change() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        let incoming = pin_state_with(vec![pin_profile("a", "Alpha", pin_parts(None, None))]);
        assert_eq!(pin_changes(&stored, &incoming).len(), 1);
        let only_hash = pin_state_with(vec![pin_profile("a", "Alpha", pin_parts(Some("1"), None))]);
        assert_eq!(pin_changes(&stored, &only_hash).len(), 1);
    }

    #[test]
    fn several_profiles_with_one_change_list_only_that_one() {
        let stored = pin_state_with(vec![
            pin_profile("a", "Alpha", pin_parts(Some("1"), Some(&"ab".repeat(32)))),
            pin_profile("b", "Beta", pin_parts(Some("2"), Some(&"cd".repeat(32)))),
            pin_profile("c", "Gamma", pin_parts(None, None)),
        ]);
        let incoming = pin_state_with(vec![
            pin_profile("a", "Alpha", pin_parts(Some("1"), Some(&"ab".repeat(32)))),
            pin_profile("b", "Beta", pin_parts(Some("2"), Some(&"ef".repeat(32)))),
            pin_profile("c", "Gamma", pin_parts(Some("3"), Some(&"01".repeat(32)))),
        ]);
        let changes = pin_changes(&stored, &incoming);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].profile_name, "Beta");
    }

    #[test]
    fn a_deleted_or_new_profile_is_no_change() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        let deleted = pin_state_with(Vec::new());
        assert!(pin_changes(&stored, &deleted).is_empty());
        let added = pin_state_with(vec![
            pin_profile("a", "Alpha", pin_parts(Some("1"), Some(&"ab".repeat(32)))),
            pin_profile("n", "New", pin_parts(Some("9"), Some(&"99".repeat(32)))),
        ]);
        assert!(pin_changes(&stored, &added).is_empty());
    }

    #[test]
    fn a_reused_profile_id_with_another_relay_is_still_a_change() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("1"), Some(&"ab".repeat(32))),
        )]);
        let mut other = pin_profile("a", "Alpha", pin_parts(Some("1"), Some(&"cd".repeat(32))));
        other.network.relay = "http://127.0.0.9:27669/api".into();
        let changes = pin_changes(&stored, &pin_state_with(vec![other]));
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].old_node.relay, RELAY);
        assert_eq!(changes[0].new_node.relay, "http://127.0.0.9:27669/api");
        assert!(changes[0].is_switch());
    }

    #[test]
    fn the_text_names_the_profile_the_pins_and_the_warning_and_is_deterministic() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(
                Some("27668"),
                Some(&format!("0123456789{}fedcba9876", "ab".repeat(22))),
            ),
        )]);
        let incoming = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("27669"), None),
        )]);
        let changes = pin_changes(&stored, &incoming);
        let text = dialog_text(&changes);
        assert_eq!(text, dialog_text(&changes));
        assert!(text.starts_with("Alpha (127.0.0.1:27669)\n"));
        assert!(text.contains("Pinned now: chain id 27668, genesis hash 01234567...dcba9876\n"));
        assert!(text.contains("New: chain id 27669, genesis hash none"));
        assert!(text.ends_with(RESET_WORDS.warning));
        assert!(words_for(&changes).title == RESET_WORDS.title);
        assert!(!text.contains("http://"));
    }

    /// A profile as a deliberate switch to another network leaves it: another relay, and no pin.
    fn switched_profile(id: &str, name: &str, relay: &str, indexer: Option<&str>) -> UserProfile {
        let mut profile = pin_profile(id, name, pin_parts(None, None));
        profile.network.relay = relay.into();
        profile.network.indexer = indexer.map(str::to_string);
        profile
    }

    const OTHER_RELAY: &str = "http://127.0.0.1:27680/api";

    #[test]
    fn a_switch_to_another_relay_is_a_switch_and_speaks_of_one() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("27668"), Some(&"ab".repeat(32))),
        )]);
        let incoming = pin_state_with(vec![switched_profile("a", "Alpha", OTHER_RELAY, None)]);
        let changes = pin_changes(&stored, &incoming);
        assert_eq!(changes.len(), 1);
        assert!(changes[0].is_switch());
        assert_eq!(changes[0].old_node.relay, RELAY);
        assert_eq!(changes[0].new_node.relay, OTHER_RELAY);
        let words = words_for(&changes);
        assert!(words.title == SWITCH_WORDS.title);
        let text = dialog_text(&changes);
        assert!(text.starts_with("Alpha\nNow: 127.0.0.1:27669\nSwitch to: 127.0.0.1:27680\n"));
        assert!(text.contains("Pinned now: chain id 27668, genesis hash abababab...abababab\n"));
        assert!(text.contains("New: chain id none, genesis hash none"));
        assert!(text.ends_with(SWITCH_WORDS.warning));
        // A switch is not a reset, in the title, the text and the buttons.
        for word in [words.title, words.warning, words.keep, words.accept] {
            assert!(!word.to_lowercase().contains("reset"), "{word}");
        }
        assert!(!text.to_lowercase().contains("reset"));
        assert!(!text.contains("http://"));
        // The two buttons differ, and neither is a button of the reset dialog.
        assert_ne!(words.keep, words.accept);
        for button in [words.keep, words.accept] {
            assert_ne!(button, RESET_WORDS.keep);
            assert_ne!(button, RESET_WORDS.accept);
        }
    }

    #[test]
    fn another_indexer_alone_is_a_switch_too() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("27668"), Some(&"ab".repeat(32))),
        )]);
        let incoming = pin_state_with(vec![switched_profile(
            "a",
            "Alpha",
            RELAY,
            Some("http://127.0.0.1:27670/indexer/api"),
        )]);
        let changes = pin_changes(&stored, &incoming);
        assert_eq!(changes.len(), 1);
        assert!(changes[0].is_switch());
        assert!(words_for(&changes).title == SWITCH_WORDS.title);
    }

    #[test]
    fn the_same_node_with_another_identity_keeps_the_reset_words() {
        let stored = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("27668"), Some(&"ab".repeat(32))),
        )]);
        let reset = pin_state_with(vec![pin_profile(
            "a",
            "Alpha",
            pin_parts(Some("27668"), Some(&"cd".repeat(32))),
        )]);
        let cleared = pin_state_with(vec![pin_profile("a", "Alpha", pin_parts(None, None))]);
        for incoming in [reset, cleared] {
            let changes = pin_changes(&stored, &incoming);
            assert_eq!(changes.len(), 1);
            assert!(!changes[0].is_switch());
            assert!(words_for(&changes).title == RESET_WORDS.title);
        }
        // No change at all has no question and no switch wording.
        assert!(words_for(&[]).title == RESET_WORDS.title);
    }

    #[test]
    fn a_reset_listed_with_a_switch_gets_the_reset_words_and_both_texts() {
        let stored = pin_state_with(vec![
            pin_profile("a", "Alpha", pin_parts(Some("1"), Some(&"ab".repeat(32)))),
            pin_profile("b", "Beta", pin_parts(Some("2"), Some(&"cd".repeat(32)))),
        ]);
        let incoming = pin_state_with(vec![
            switched_profile("a", "Alpha", OTHER_RELAY, None),
            pin_profile("b", "Beta", pin_parts(Some("2"), Some(&"ef".repeat(32)))),
        ]);
        let changes = pin_changes(&stored, &incoming);
        assert_eq!(changes.len(), 2);
        assert!(words_for(&changes).title == RESET_WORDS.title);
        let text = dialog_text(&changes);
        assert!(text.contains("Alpha\nNow: 127.0.0.1:27669\nSwitch to: 127.0.0.1:27680\n"));
        assert!(text.contains("Beta (127.0.0.1:27669)\n"));
        assert!(text.ends_with(RESET_WORDS.warning));
    }

    #[test]
    fn a_switch_without_a_saved_pin_needs_no_question() {
        // The profile had not pinned its network yet: nothing is replaced, so nothing is asked.
        let stored = pin_state_with(vec![pin_profile("a", "Alpha", pin_parts(None, None))]);
        let incoming = pin_state_with(vec![switched_profile("a", "Alpha", OTHER_RELAY, None)]);
        assert!(pin_changes(&stored, &incoming).is_empty());
    }

    #[test]
    fn a_declined_switch_saves_nothing_and_an_accepted_one_replaces_the_node_and_the_pin() {
        let root = tempfile::tempdir().expect("temporary directory");
        let path = root.path().join(STATE_FILE_NAME);
        let free = FakeConfirm::answering(false);
        save_with(
            &path,
            state_of(vec![pinned_profile(
                "a",
                Some(&"ab".repeat(32)),
                Some("27668"),
            )]),
            &free,
        )
        .expect("saved");
        let before = fs::read(&path).expect("file");
        let switched = || {
            let mut profile = pinned_profile("a", None, None);
            profile.network.relay = OTHER_RELAY.into();
            state_of(vec![profile])
        };

        let decline = FakeConfirm::answering(false);
        assert_eq!(
            save_with(&path, switched(), &decline).expect_err("refused"),
            PIN_NOT_CHANGED
        );
        assert_eq!(decline.asked.get(), 1);
        assert!(decline.shown.borrow().iter().all(PinChange::is_switch));
        assert_eq!(fs::read(&path).expect("file"), before);

        let accept = FakeConfirm::answering(true);
        save_with(&path, switched(), &accept).expect("switched");
        assert_eq!(accept.asked.get(), 1);
        let saved = read_state(&path).expect("state");
        assert_eq!(saved.user_profiles[0].network.relay, OTHER_RELAY);
        assert_eq!(saved.user_profiles[0].network.nethash, None);
        assert_eq!(saved.user_profiles[0].network.chain_id, None);

        // Once saved without a pin, the first pin of the new network needs no question.
        let again = FakeConfirm::answering(false);
        let mut pinned = pinned_profile("a", Some(&"cd".repeat(32)), Some("27669"));
        pinned.network.relay = OTHER_RELAY.into();
        save_with(&path, state_of(vec![pinned]), &again).expect("first pin");
        assert_eq!(again.asked.get(), 0);
    }

    #[test]
    fn a_public_page_opens_its_fixed_address_and_nothing_else() {
        let mut opened = Vec::new();
        for (page, address) in [
            (PublicPage::Terms, "https://iceroot.com/terms"),
            (PublicPage::Privacy, "https://iceroot.com/privacy"),
            (
                PublicPage::ValidatorGuide,
                "https://docs.iceroot.com/network/validators/#register-and-run-a-validator",
            ),
            (
                PublicPage::ValidatorSetup,
                "https://docs.iceroot.com/network/validators/#go-online",
            ),
            (
                PublicPage::ValidatorFirstBlock,
                "https://docs.iceroot.com/validators/start/#6-start-one-forger",
            ),
        ] {
            open_page_with(page, |got| {
                opened.push(got.to_string());
                Ok(())
            })
            .expect("opened");
            assert_eq!(opened.last().map(String::as_str), Some(address));
        }
        assert_eq!(opened.len(), 5);
    }

    #[test]
    fn a_held_public_page_is_refused_and_opens_nothing() {
        // Only meaningful while the test ROOT page is held; once it has an address this is the
        // exact-address check below.
        if TEST_ROOT_ADDRESS.is_none() {
            let mut called = false;
            let refused = open_page_with(PublicPage::TestRoot, |_| {
                called = true;
                Ok(())
            })
            .expect_err("held");
            assert_eq!(refused, "This page is not available yet.");
            assert!(!called);
        }
    }

    #[test]
    fn an_opener_that_fails_gives_its_error_back_and_calls_it_once() {
        let mut calls = 0;
        let error = open_page_with(PublicPage::Terms, |_| {
            calls += 1;
            Err("no browser".into())
        })
        .expect_err("failed");
        assert_eq!(error, "no browser");
        assert_eq!(calls, 1);
    }

    #[test]
    fn every_public_address_is_one_exact_https_page_of_iceroot_com() {
        for page in [PublicPage::Terms, PublicPage::Privacy, PublicPage::TestRoot] {
            let Some(address) = page.address() else {
                continue;
            };
            let path = address
                .strip_prefix("https://iceroot.com/")
                .expect("an https page of iceroot.com");
            assert!(!path.is_empty());
            assert!(path
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'-' || byte == b'/'));
            assert!(!path.contains("//") && !path.contains(".."));
        }
    }

    #[test]
    fn the_page_can_name_a_page_but_never_an_address() {
        for name in [
            "terms",
            "privacy",
            "test-root",
            "downloads",
            "validator-guide",
            "validator-setup",
            "validator-first-block",
        ] {
            assert!(serde_json::from_value::<PublicPage>(serde_json::json!(name)).is_ok());
        }
        assert_eq!(
            PublicPage::Downloads.address(),
            Some("https://iceroot.com/downloads")
        );
        for other in [
            "https://iceroot.com/terms",
            "https://docs.iceroot.com/network/validators/#register-and-run-a-validator",
            "validator-guide#go-online",
            "https://example.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "Terms",
            "test_root",
            "",
        ] {
            assert!(
                serde_json::from_value::<PublicPage>(serde_json::json!(other)).is_err(),
                "{other}"
            );
        }
        assert!(serde_json::from_value::<PublicPage>(
            serde_json::json!({ "url": "https://example.com/" })
        )
        .is_err());
        assert!(serde_json::from_value::<PublicPage>(serde_json::json!(null)).is_err());
    }

    #[test]
    fn short_hashes_keep_the_first_and_last_eight_digits() {
        let hash = format!("11223344{}55667788", "0".repeat(48));
        assert_eq!(short_hash(&hash), "11223344...55667788");
        assert_eq!(short_hash("abc"), "abc");
    }

    #[test]
    fn the_relay_host_drops_the_scheme_and_path() {
        assert_eq!(
            relay_host("https://relay.example.org:8443/api?x=1"),
            "relay.example.org:8443"
        );
        assert_eq!(relay_host("relay.example.org"), "relay.example.org");
    }

    // Route the fixed GitHub name to a local listener. A direct connection queues there even
    // if the TLS handshake never completes. No test changes the environment or needs GitHub.
    fn release_attempt(builder: reqwest::ClientBuilder) -> bool {
        let direct = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        direct.set_nonblocking(true).unwrap();
        let builder = builder
            .resolve("api.github.com", direct.local_addr().unwrap())
            .timeout(Duration::from_secs(1));
        assert!(tauri::async_runtime::block_on(fetch_latest_release(builder)).is_err());
        match direct.accept() {
            Ok(_) => true,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => false,
            Err(error) => panic!("could not check the direct listener: {error}"),
        }
    }

    #[test]
    fn release_check_without_a_proxy_connects_to_the_release_host() {
        // Clear any system settings of the machine running the test.
        let builder = release_client_builder(None, None).unwrap().no_proxy();
        assert!(release_attempt(builder));
    }

    #[test]
    fn release_check_tunnels_to_github_through_the_configured_proxy() {
        use std::io::BufRead;
        let proxy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        proxy.set_nonblocking(true).unwrap();
        let address = format!("http://{}", proxy.local_addr().unwrap());
        let builder = release_client_builder(Some(&address), None).unwrap();
        assert!(!release_attempt(builder));
        let (stream, _) = proxy.accept().expect("the proxy connection");
        stream
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let mut line = String::new();
        std::io::BufReader::new(stream)
            .read_line(&mut line)
            .unwrap();
        assert_eq!(line, "CONNECT api.github.com:443 HTTP/1.1\r\n");
    }

    #[test]
    fn an_unreachable_release_proxy_never_falls_back_to_a_direct_request() {
        let proxy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = proxy.local_addr().unwrap().to_string();
        drop(proxy);
        let builder = release_client_builder(Some(&address), None).unwrap();
        assert!(!release_attempt(builder));
    }

    #[test]
    fn an_invalid_release_proxy_stops_the_check_without_revealing_credentials() {
        for proxy in ["http://user:secret@[", "ftp://user:secret@example.org"] {
            let error = release_client_builder(Some(proxy), None).unwrap_err();
            assert_eq!(error, "Could not configure the release check proxy.");
        }
    }

    #[test]
    fn latest_release_tag_parsing_accepts_stable_semver_and_refuses_drafts_or_malformed() {
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"v0.1.2","draft":false,"prerelease":false}"#),
            Ok("v0.1.2".to_string())
        );
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"0.2.0"}"#),
            Ok("0.2.0".to_string())
        );
        for tag in ["v0.1.10", "v0.1.11", "v0.1.100"] {
            let body = format!(r#"{{"tag_name":"{tag}","draft":false,"prerelease":false}}"#);
            assert_eq!(
                parse_latest_release_tag(body.as_bytes()),
                Ok(tag.to_string())
            );
        }
        for refused in [
            &br#"{"tag_name":"v0.2.0","draft":true,"prerelease":false}"#[..],
            br#"{"tag_name":"v0.2.0","draft":false,"prerelease":true}"#,
            br#"{"tag_name":"v0.2.0-rc.1"}"#,
            br#"{"tag_name":"latest"}"#,
            br#"{"draft":false}"#,
            b"not json",
            b"",
        ] {
            assert!(parse_latest_release_tag(refused).is_err());
        }
    }

    /// A release answer of `size` bytes: a valid `releases/latest` body padded with a long field.
    fn padded_release_answer(tag: &str, size: usize) -> Vec<u8> {
        let head = format!(r#"{{"tag_name":"{tag}","draft":false,"prerelease":false,"body":""#);
        let tail = "\"}";
        let mut answer = head.into_bytes();
        answer.resize(size - tail.len(), b'x');
        answer.extend_from_slice(tail.as_bytes());
        assert_eq!(answer.len(), size);
        answer
    }

    /// Reads `answer` through `push_release_chunk` in `chunk_size` pieces, as the check does.
    fn read_release_answer(answer: &[u8], chunk_size: usize) -> Result<String, String> {
        let mut body = Vec::new();
        for chunk in answer.chunks(chunk_size) {
            push_release_chunk(&mut body, chunk)?;
        }
        assert!(body.len() <= MAX_RELEASE_BODY_BYTES);
        release_tag_from_answer(200, &body)
    }

    #[test]
    fn a_release_answer_under_the_cap_is_read_and_one_over_it_is_an_error() {
        assert_eq!(MAX_RELEASE_BODY_BYTES, 262_144);
        let padded = padded_release_answer("v0.1.10", 40_000);
        assert_eq!(
            read_release_answer(&padded, 1_024),
            Ok("v0.1.10".to_string())
        );
        assert_eq!(
            read_release_answer(&padded, padded.len()),
            Ok("v0.1.10".to_string())
        );
        let at_cap = padded_release_answer("v0.1.11", MAX_RELEASE_BODY_BYTES);
        assert_eq!(
            read_release_answer(&at_cap, 4_096),
            Ok("v0.1.11".to_string())
        );
        let over = padded_release_answer("v0.1.11", MAX_RELEASE_BODY_BYTES + 1);
        assert!(read_release_answer(&over, 4_096).is_err());
        assert!(read_release_answer(&over, over.len()).is_err());
        let mut body = Vec::new();
        assert!(push_release_chunk(&mut body, &vec![b'x'; MAX_RELEASE_BODY_BYTES * 2]).is_err());
        assert_eq!(body.len(), MAX_RELEASE_BODY_BYTES + 1);
    }

    #[test]
    fn a_release_answer_other_than_200_is_an_error() {
        let valid = br#"{"tag_name":"v0.1.10","draft":false,"prerelease":false}"#;
        assert_eq!(
            release_tag_from_answer(200, valid),
            Ok("v0.1.10".to_string())
        );
        for status in [403, 404, 429, 500, 502, 503, 204, 301] {
            assert!(release_tag_from_answer(status, valid).is_err());
        }
    }

    fn simulated_release_pair(
        tag: &str,
        manifest_version: &str,
        drop_asset: Option<&str>,
        corrupt_installer_digest: bool,
    ) -> (Vec<u8>, Vec<u8>) {
        let deb_name = format!("IceRoot.Wallet_{manifest_version}_amd64.deb");
        let dmg_name = format!("IceRoot.Wallet_{manifest_version}_universal.dmg");
        let exe_name = format!("IceRoot.Wallet_{manifest_version}_x64-setup.exe");
        let deb_sha = "11".repeat(32);
        let dmg_sha = "22".repeat(32);
        let exe_sha = "33".repeat(32);
        let manifest_json = json!({
            "format": 1,
            "product": "IceRoot Wallet",
            "version": manifest_version,
            "commit": "ab".repeat(20),
            "platforms": [
                { "platform": "linux", "signingIdentity": null, "gpgFingerprint": "53D39696212AC109D478F9E1F97F54EADC7EA44B" },
                { "platform": "macos", "signingIdentity": "Developer ID Application: Test", "gpgFingerprint": null },
                { "platform": "windows", "signingIdentity": "CN=Mono Labs R&D LLC", "gpgFingerprint": null }
            ],
            "files": [
                { "name": deb_name, "bytes": 1200, "sha256": deb_sha, "platform": "linux" },
                { "name": dmg_name, "bytes": 2400, "sha256": dmg_sha, "platform": "macos" },
                { "name": exe_name, "bytes": 1800, "sha256": exe_sha, "platform": "windows" }
            ]
        });
        let manifest_body = serde_json::to_vec(&manifest_json).unwrap();
        let manifest_sha =
            heartwood_primitives::hex::encode(&heartwood_primitives::hash::sha256(&manifest_body));
        let download = |name: &str| format!("{RELEASE_DOWNLOAD_URL_PREFIX}{tag}/{name}");
        let mut assets = vec![
            json!({
                "name": deb_name,
                "size": 1200,
                "digest": format!("sha256:{}", if corrupt_installer_digest { "ff".repeat(32) } else { deb_sha }),
                "url": format!("{RELEASE_API_ASSET_PREFIX}101"),
                "browser_download_url": download(&deb_name),
            }),
            json!({
                "name": dmg_name,
                "size": 2400,
                "digest": format!("sha256:{dmg_sha}"),
                "url": format!("{RELEASE_API_ASSET_PREFIX}102"),
                "browser_download_url": download(&dmg_name),
            }),
            json!({
                "name": exe_name,
                "size": 1800,
                "digest": format!("sha256:{exe_sha}"),
                "url": format!("{RELEASE_API_ASSET_PREFIX}103"),
                "browser_download_url": download(&exe_name),
            }),
            json!({
                "name": RELEASE_MANIFEST_NAME,
                "size": manifest_body.len(),
                "digest": format!("sha256:{manifest_sha}"),
                "url": format!("{RELEASE_API_ASSET_PREFIX}104"),
                "browser_download_url": download(RELEASE_MANIFEST_NAME),
            }),
            json!({
                "name": "SHA256SUMS",
                "size": 256,
                "digest": format!("sha256:{}", "44".repeat(32)),
                "url": format!("{RELEASE_API_ASSET_PREFIX}105"),
                "browser_download_url": download("SHA256SUMS"),
            }),
            json!({
                "name": "SHA256SUMS.asc",
                "size": 228,
                "digest": format!("sha256:{}", "55".repeat(32)),
                "url": format!("{RELEASE_API_ASSET_PREFIX}106"),
                "browser_download_url": download("SHA256SUMS.asc"),
            }),
            json!({
                "name": "signing-key.asc",
                "size": 421,
                "digest": format!("sha256:{}", "66".repeat(32)),
                "url": format!("{RELEASE_API_ASSET_PREFIX}107"),
                "browser_download_url": download("signing-key.asc"),
            }),
            json!({
                "name": "SHA256SUMS.mldsa65.sig",
                "size": 3309,
                "digest": format!("sha256:{}", "77".repeat(32)),
                "url": format!("{RELEASE_API_ASSET_PREFIX}108"),
                "browser_download_url": download("SHA256SUMS.mldsa65.sig"),
            }),
            json!({
                "name": "signing-key.mldsa65.pub",
                "size": 2726,
                "digest": format!("sha256:{}", "88".repeat(32)),
                "url": format!("{RELEASE_API_ASSET_PREFIX}109"),
                "browser_download_url": download("signing-key.mldsa65.pub"),
            }),
        ];
        if let Some(omit) = drop_asset {
            assets.retain(|entry| entry["name"].as_str() != Some(omit));
        }
        let release_body = serde_json::to_vec(&json!({
            "tag_name": tag,
            "draft": false,
            "prerelease": false,
            "assets": assets,
        }))
        .unwrap();
        (release_body, manifest_body)
    }

    #[test]
    fn verified_release_transition_0_1_8_to_0_1_9_drives_installers_and_verification_from_one_manifest(
    ) {
        let (release_body, manifest_body) = simulated_release_pair("v0.1.9", "0.1.9", None, false);
        let linux = verify_release_record(&release_body, &manifest_body, "linux").unwrap();
        assert_eq!(linux.tag, "v0.1.9");
        assert_eq!(linux.version, "0.1.9");
        assert_eq!(
            linux.release_url,
            "https://github.com/iceroot-network/desktop-wallet/releases/tag/v0.1.9"
        );
        assert_eq!(linux.installers.len(), 1);
        assert_eq!(linux.installers[0].name, "IceRoot.Wallet_0.1.9_amd64.deb");
        assert_eq!(
            linux.installers[0].url,
            "https://github.com/iceroot-network/desktop-wallet/releases/download/v0.1.9/IceRoot.Wallet_0.1.9_amd64.deb"
        );
        assert_eq!(linux.verification.len(), 5);
        assert_eq!(
            release_asset_url(Some(&linux), "IceRoot.Wallet_0.1.9_amd64.deb").unwrap(),
            linux.installers[0].url
        );
        assert_eq!(
            release_asset_url(Some(&linux), "SHA256SUMS.asc").unwrap(),
            "https://github.com/iceroot-network/desktop-wallet/releases/download/v0.1.9/SHA256SUMS.asc"
        );
        assert_eq!(
            release_asset_url(Some(&linux), "release").unwrap(),
            linux.release_url
        );
        assert!(release_asset_url(Some(&linux), "https://example.com/evil").is_err());
        assert!(release_asset_url(None, "SHA256SUMS").is_err());

        let macos = verify_release_record(&release_body, &manifest_body, "macos").unwrap();
        assert_eq!(
            macos.installers[0].name,
            "IceRoot.Wallet_0.1.9_universal.dmg"
        );
        let windows = verify_release_record(&release_body, &manifest_body, "windows").unwrap();
        assert_eq!(
            windows.installers[0].name,
            "IceRoot.Wallet_0.1.9_x64-setup.exe"
        );
    }

    #[test]
    fn stale_or_incomplete_0_1_8_to_0_1_9_transitions_fail_closed() {
        // Stale 0.1.8 manifest published under v0.1.9 tag must fail.
        let (stale_rel, stale_man) = simulated_release_pair("v0.1.9", "0.1.8", None, false);
        assert!(verify_release_record(&stale_rel, &stale_man, "linux").is_err());

        // Missing manifest, missing installer, missing GPG signature, or half-published ML-DSA-65 files must fail.
        for omit in [
            "release-manifest.json",
            "IceRoot.Wallet_0.1.9_amd64.deb",
            "SHA256SUMS",
            "SHA256SUMS.asc",
            "signing-key.asc",
            "SHA256SUMS.mldsa65.sig",
        ] {
            let (rel, man) = simulated_release_pair("v0.1.9", "0.1.9", Some(omit), false);
            assert!(
                verify_release_record(&rel, &man, "linux").is_err(),
                "expected refusal when {omit} is omitted"
            );
        }

        // Installer digest mismatch against release-manifest.json must fail.
        let (bad_rel, bad_man) = simulated_release_pair("v0.1.9", "0.1.9", None, true);
        assert!(verify_release_record(&bad_rel, &bad_man, "linux").is_err());

        // Redirects are restricted to GitHub HTTPS asset hosts only.
        assert!(allowed_release_redirect_url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/2"
        )
        .is_ok());
        assert!(
            allowed_release_redirect_url("http://release-assets.githubusercontent.com/x").is_err()
        );
        assert!(allowed_release_redirect_url("https://example.org/release-manifest.json").is_err());
        assert!(allowed_release_redirect_url(
            "https://release-assets.githubusercontent.com:8443/x"
        )
        .is_err());
    }

    #[test]
    fn release_client_identifies_only_the_application() {
        assert_eq!(LATEST_RELEASE_USER_AGENT, "iceroot-desktop-wallet");
    }

    #[test]
    fn gtk_confirmation_preserves_literal_percent_characters() {
        let name = "Studio 50% %s %%";
        let state =
            |chain| pin_state_with(vec![pin_profile("a", name, pin_parts(Some(chain), None))]);
        let changes = pin_changes(&state("1"), &state("2"));
        let description = dialog_text(&changes);
        assert!(description.starts_with(&format!("{name} (")));
        assert!(description.ends_with(RESET_WORDS.warning));
    }

    #[test]
    fn node_address_accepts_port_80_http_and_still_rejects_traversal() {
        let ok = node_address("http://node.example.org:80/api", "/network/status").unwrap();
        assert_eq!(ok.as_str(), "http://node.example.org/api/network/status");
        assert!(node_address("http://node.example.org:80/api", "/../secret").is_err());
        assert!(node_address("http://node.example.org:80/api", "/%2e%2e/secret").is_err());
    }

    fn secret_of(text: &str) -> tauri_plugin_iceroot::Secret {
        tauri_plugin_iceroot::Secret::from_zeroizing(tauri_plugin_iceroot::Zeroizing::new(
            text.as_bytes().to_vec(),
        ))
    }

    struct FixedConfirm {
        allow: bool,
        on_prompt: Option<Box<dyn Fn() + Send + Sync>>,
    }

    impl PinConfirm for FixedConfirm {
        fn confirm(&self, _changes: &[PinChange]) -> bool {
            if let Some(cb) = &self.on_prompt {
                cb();
            }
            self.allow
        }
    }

    const TEST_PHRASE_A: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
    const TEST_PHRASE_B: &str = "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title";

    #[test]
    fn vault_envelope_round_trips_reseals_with_fresh_nonce_and_rejects_tampering_pre_kdf() {
        let context = b"profile-crypto-test";
        let plaintext = br#"{"vaultVersion":1,"secret":"metadata"}"#;
        let (first, key) = tauri_plugin_iceroot::vault_crypto::seal_vault(
            "a strong passphrase 2026",
            context,
            plaintext,
        )
        .unwrap();
        assert_eq!(format!("{key:?}"), "VaultKey(..)");
        assert_eq!(
            &first[..8],
            &tauri_plugin_iceroot::vault_crypto::VAULT_MAGIC
        );
        assert_eq!(
            first[8],
            tauri_plugin_iceroot::vault_crypto::VAULT_KDF_ARGON2ID
        );

        let (opened, opened_key) = tauri_plugin_iceroot::vault_crypto::open_vault(
            "a strong passphrase 2026",
            context,
            &first,
        )
        .unwrap();
        assert_eq!(opened.as_slice(), plaintext);

        let second = tauri_plugin_iceroot::vault_crypto::reseal_vault(
            &opened_key,
            context,
            br#"{"vaultVersion":1,"secret":"updated"}"#,
        )
        .unwrap();
        assert_eq!(&first[21..53], &second[21..53]);
        assert_ne!(&first[53..77], &second[53..77]);
        let fast =
            tauri_plugin_iceroot::vault_crypto::open_vault_with_key(&opened_key, context, &second)
                .unwrap();
        assert_eq!(fast.as_slice(), br#"{"vaultVersion":1,"secret":"updated"}"#);

        // Wrong password and wrong context fail authentication.
        assert_eq!(
            tauri_plugin_iceroot::vault_crypto::open_vault(
                "wrong passphrase 2026",
                context,
                &first
            )
            .unwrap_err()
            .code(),
            "WrongPasswordOrCorrupt"
        );
        assert_eq!(
            tauri_plugin_iceroot::vault_crypto::open_vault(
                "a strong passphrase 2026",
                b"other-profile",
                &first
            )
            .unwrap_err()
            .code(),
            "WrongPasswordOrCorrupt"
        );

        // Pre-KDF rejections (even with empty password, so KDF never runs).
        assert_eq!(
            tauri_plugin_iceroot::vault_crypto::open_vault("", context, &[0u8; 40])
                .unwrap_err()
                .code(),
            "Malformed"
        );
        let mut oversized = first.clone();
        oversized[9..13].copy_from_slice(&(512 * 1024u32).to_le_bytes());
        assert_eq!(
            tauri_plugin_iceroot::vault_crypto::open_vault("", context, &oversized)
                .unwrap_err()
                .code(),
            "ParamsOutOfRange"
        );
    }

    #[test]
    fn only_the_three_authenticated_swap_posts_are_constructed() {
        let bearer = "ab".repeat(32);
        for action in ["request", "claim", "response"] {
            let packet = (action == "response").then_some(bearer.as_str());
            let (url, body) = swap_post(action, &bearer, packet).unwrap();
            assert_eq!(url, format!("https://swap.iceroot.com/v1/wallet/{action}"));
            assert_eq!(
                body,
                packet
                    .map(|p| serde_json::json!({"packet":p}).to_string())
                    .unwrap_or_else(|| "{}".to_owned())
            );
            assert!(swap_post(action, "wrong", packet).is_err());
        }
        for step in [
            "start",
            "response",
            "/claim",
            "claim?x",
            "../request",
            "https://example.org",
        ] {
            assert!(swap_post(step, &bearer, None).is_err());
        }
        assert!(swap_post("request", &bearer, Some(&bearer)).is_err());
        assert!(swap_post("response", &bearer, Some(&"+".repeat(64))).is_err());
        assert!(swap_post("response", &bearer, Some(&"a".repeat(43729))).is_err());
    }

    #[test]
    fn account_key_id_matches_the_native_signing_key() {
        use heartwood_crypto::transactions::public_key_of;
        use heartwood_primitives::{
            hex,
            mldsa::{selftest, MlDsaSeed},
            AnySecretKey,
        };
        selftest::run().unwrap();
        let public = public_key_of(&AnySecretKey::MlDsa65(MlDsaSeed::generate().unwrap()));
        assert_eq!(
            account_key_id(hex::encode(public.as_bytes())).unwrap(),
            hex::encode(&public.key_id().0)
        );
        assert!(account_key_id("ab".into()).is_err());
        assert!(account_key_id("zz".repeat(1952)).is_err());
    }

    #[test]
    fn swap_verification_binds_single_key_chain_and_lossless_terms() {
        use heartwood_crypto::{
            assets::{Swap, SwapOffer},
            transactions::{builders::Builder, public_key_of, MemberKey, TxRules},
        };
        use heartwood_primitives::{
            address::Hrp,
            hex,
            mldsa::{selftest, MlDsaSeed},
            signing::{ChainIdentity, SigningContext, SigningScope},
            Address, Amount, AnySecretKey, AssetId,
        };
        selftest::run().unwrap();
        let secret = AnySecretKey::MlDsa65(MlDsaSeed::generate().unwrap());
        let public = public_key_of(&secret);
        let maker = Address::from_public_key(&public);
        let raw = hex::encode(public.as_bytes());
        let id = hex::encode(&public.key_id().0);
        let rules = TxRules::default();
        // Each transaction advances its account's confirmed sequence by one.
        let next = |confirmed: u64| confirmed.checked_add(1).unwrap();
        let file = |nonce, chain_id| {
            let scope = SigningScope {
                chain: ChainIdentity {
                    chain_id,
                    genesis_hash: hex::decode_array(SWAP_GENESIS).unwrap(),
                    hrp: Hrp::Tice,
                },
                context: SigningContext::Chain,
            };
            let offer = SwapOffer::new(
                maker,
                AssetId::from_bytes([1; 32]),
                10,
                AssetId::from_bytes([0; 32]),
                8,
                123,
                nonce,
            )
            .unwrap();
            let builder = Builder::new(maker, next(nonce), Amount::ZERO, &scope, &rules);
            let witness = builder
                .sign_offer(
                    &offer,
                    &[MemberKey {
                        member: 0,
                        secret: &secret,
                    }],
                    nonce == 0,
                )
                .unwrap();
            let swap = Swap::new(offer, witness, 1).unwrap();
            serde_json::json!({
                "version":1,"maker":maker.to_text(Hrp::Tice),"makerNonce":nonce,"expiryHeight":123,
                "give":{"assetId":"01".repeat(32),"amount":"10"},
                "want":{"assetId":"00".repeat(32),"amount":"8"},
                "offerId":hex::encode(offer.id().as_bytes()),
                "witness":hex::encode(&swap.to_bytes()[141..])
            })
            .to_string()
        };
        let first_take = next(0);
        let first = file(0, 17668);
        assert!(verified_swap(&first, None, None, first_take).is_some());
        assert!(verified_swap(&first, Some(&raw), Some(&id), first_take).is_none());
        assert!(verified_swap(&file(0, 27668), None, None, first_take).is_none());
        let later_take = next(first_take);
        let large = file(9_007_199_254_740_993, 17668);
        assert!(verified_swap(&large, Some(&raw), Some(&id), later_take).is_some());
        assert!(verified_swap(&large, None, None, later_take).is_none());
        assert!(verified_swap(&large, Some(&raw), Some(&"00".repeat(32)), later_take).is_none());
        for bad in [
            large.replacen('{', "{\"makerNonce\":0,", 1),
            large.replacen('{', "{\"extra\":false,", 1),
            large.replace("9007199254740993", "9007199254740992"),
            large.replace("\"10\"", "\"010\""),
            large.replace("\"amount\":", "\"amount\":\"10\",\"amount\":"),
            large.replace("\"witness\":\"", "\"witness\":\"00"),
            " ".repeat(16_385),
        ] {
            assert!(verified_swap(&bad, Some(&raw), Some(&id), later_take).is_none());
        }
    }

    fn reminder(number: u32) -> TransactionReminder {
        use heartwood_primitives::{address::Hrp, Address};
        TransactionReminder {
            chain_id: "17668".into(),
            genesis_hash: SWAP_GENESIS.into(),
            sender: Address::from_bytes([7; 32]).to_text(Hrp::Tice),
            transaction_id: format!("{number:064x}"),
        }
    }

    fn reminder_profile() -> UserProfile {
        let mut profile = preset_profile(
            PROFILE_ID,
            "testnet",
            TEST_PRESET_RELAY,
            TEST_PRESET_INDEXER,
            Some(("17668", SWAP_GENESIS)),
        );
        let mut wallet = phrase_wallet("before");
        wallet.address = reminder(1).sender;
        profile.wallets.push(wallet);
        profile
    }

    #[test]
    fn reminder_format_is_optional_minimal_and_strict() {
        let original = fixture("vault-payload.json");
        let mut payload = decode_vault_payload(&original, PROFILE_ID).unwrap();
        let empty = encode_vault_payload(&payload).unwrap();
        let old: Value = serde_json::from_slice(&empty).unwrap();
        assert!(old.get("transactionReminders").is_none());
        payload.transaction_reminders.push(reminder(1));
        let bytes = encode_vault_payload(&payload).unwrap();
        let mut saved: Value = serde_json::from_slice(&bytes).unwrap();
        let item = &saved["transactionReminders"][0];
        assert_eq!(item.as_object().unwrap().len(), 4);
        for key in ["sender", "chainId", "genesisHash", "transactionId"] {
            assert!(item[key].is_string());
        }
        let decode =
            |value: &Value| decode_vault_payload(&serde_json::to_vec(value).unwrap(), PROFILE_ID);
        for (key, bad) in [
            ("sender", "invalid"),
            ("genesisHash", "invalid"),
            ("chainId", "017668"),
            ("transactionId", "abc"),
            ("extra", "unexpected"),
        ] {
            let mut changed = saved.clone();
            changed["transactionReminders"][0][key] = Value::from(bad);
            assert!(decode(&changed).is_err());
        }
        payload.transaction_reminders.push(reminder(1));
        assert!(encode_vault_payload(&payload).is_err());
        payload.transaction_reminders[1].genesis_hash = "cd".repeat(32);
        assert!(encode_vault_payload(&payload).is_ok());
        saved["transactionReminders"] = Value::Array(Vec::new());
        assert!(
            encode_vault_payload(&decode(&saved).unwrap())
                .unwrap()
                .as_slice()
                == empty.as_slice()
        );
    }

    #[test]
    fn reminders_survive_swap_updates_removal_and_reimport_without_exposing_their_ids() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = reminder_profile();
        profile_create_in(data, &lock, &vault, profile.clone(), secret_of(PASSWORD)).unwrap();
        let items = vec![reminder(1), reminder(2)];
        lock_vault_session(&vault)
            .unlocked
            .as_mut()
            .unwrap()
            .transaction_reminders = items.clone();
        profile_save_in(data, &lock, &vault, profile.clone(), &recording(true)).unwrap();
        {
            let mut session = lock_vault_session(&vault);
            let active = session.unlocked.as_mut().unwrap();
            let receipt = SwapReceipt {
                taker: items[0].sender.clone(),
                offer_id: "cd".repeat(32),
                transaction_id: "ef".repeat(32),
                expiry_height: 50,
                chain_id: 17668,
                genesis_hash: SWAP_GENESIS.into(),
            };
            update_swap_receipt(data, active, &items[0].sender, Some(receipt), None, false)
                .unwrap();
            session.lock_now();
        }
        let opened = unlock(data, &lock, &vault);
        assert!(!serde_json::to_string(&opened)
            .unwrap()
            .contains(&items[0].transaction_id));
        {
            let session = lock_vault_session(&vault);
            let active = session.unlocked.as_ref().unwrap();
            assert!(active.transaction_reminders == items);
            assert_eq!(active.swap_receipts.len(), 1);
        }
        let mut wallet = profile.wallets.pop().unwrap();
        profile_save_in(data, &lock, &vault, profile, &recording(true)).unwrap();
        let saved = read_vault_file(data, PROFILE_ID).unwrap();
        let summary = fs::read_to_string(data.join(STATE_FILE_NAME)).unwrap();
        for text in [&items[0].transaction_id, &items[0].sender] {
            assert!(!summary.contains(text));
            assert!(!String::from_utf8_lossy(&saved).contains(text));
        }
        lock_vault_session(&vault).lock_now();
        let mut restored = unlock(data, &lock, &vault).profile;
        assert!(restored.wallets.is_empty());
        assert!(read_vault_file(data, PROFILE_ID).unwrap() == saved);
        wallet.id = "after".into();
        restored.wallets.push(wallet);
        profile_save_in(data, &lock, &vault, restored, &recording(true)).unwrap();
        lock_vault_session(&vault).lock_now();
        assert_eq!(unlock(data, &lock, &vault).profile.wallets[0].id, "after");
        let session = lock_vault_session(&vault);
        let active = session.unlocked.as_ref().unwrap();
        assert!(active.transaction_reminders == items);
        assert!(active.swap_receipts.is_empty());
    }

    #[test]
    fn a_full_vault_keeps_the_reminders_and_can_restore_the_same_wallet() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = reminder_profile();
        profile_create_in(data, &lock, &vault, profile.clone(), secret_of(PASSWORD)).unwrap();
        let store = |count: u32| {
            let mut session = lock_vault_session(&vault);
            let active = session.unlocked.as_mut().unwrap();
            active.transaction_reminders = (1..=count).map(reminder).collect();
            drop(session);
            profile_save_in(data, &lock, &vault, profile.clone(), &recording(true))
        };
        store(1).unwrap();
        let used = read_vault_file(data, PROFILE_ID).unwrap().len();
        store(2).unwrap();
        let per_entry = read_vault_file(data, PROFILE_ID).unwrap().len() - used;
        let count = 1 + ((MAX_VAULT_BYTES as usize - used) / per_entry) as u32;
        store(count).unwrap();
        let last_good = read_vault_file(data, PROFILE_ID).unwrap();
        assert!(store(count + 1).is_err());
        assert!(read_vault_file(data, PROFILE_ID).unwrap() == last_good);
        lock_vault_session(&vault).lock_now();
        let opened = unlock(data, &lock, &vault);
        let session = opened.reminder_session.unwrap();
        let call = |request| {
            transaction_reminders_in(
                data,
                &lock,
                &vault,
                PROFILE_ID.into(),
                session.clone(),
                request,
            )
        };
        assert!(matches!(
            call(add_reminder(1, 0)).unwrap().result,
            ReminderResult::Recorded { existed: true, .. }
        ));
        assert!(call(add_reminder(count + 1, 1)).is_err());
        assert!(read_vault_file(data, PROFILE_ID).unwrap() == last_good);
        let mut wallet = profile.wallets.pop().unwrap();
        profile_save_in(data, &lock, &vault, profile.clone(), &recording(true)).unwrap();
        wallet.id = "second".into();
        profile.wallets.push(wallet);
        profile_save_in(data, &lock, &vault, profile, &recording(true)).unwrap();
        lock_vault_session(&vault).lock_now();
        assert_eq!(unlock(data, &lock, &vault).profile.wallets[0].id, "second");
        let session = lock_vault_session(&vault);
        let items = &session.unlocked.as_ref().unwrap().transaction_reminders;
        assert_eq!(items.len(), count as usize);
        assert!(items.last() == Some(&reminder(count)));
        let session_id = session.generation.to_string();
        drop(session);
        let resolved = transaction_reminders_in(
            data,
            &lock,
            &vault,
            PROFILE_ID.into(),
            session_id,
            ReminderRequest::Resolve {
                scope: ReminderScope {
                    wallet_id: "second".into(),
                    ..reminder_scope()
                },
                revision: "0".into(),
                transaction_id: reminder(1).transaction_id,
            },
        )
        .unwrap();
        assert!(matches!(resolved.result, ReminderResult::Resolved { .. }));
        assert!(read_vault_file(data, PROFILE_ID).unwrap().len() < last_good.len());
    }

    fn reminder_scope() -> ReminderScope {
        let item = reminder(1);
        ReminderScope {
            wallet_id: "before".into(),
            sender: item.sender,
            chain_id: item.chain_id,
            genesis_hash: item.genesis_hash,
        }
    }

    fn add_reminder(number: u32, version: u64) -> ReminderRequest {
        ReminderRequest::Record {
            scope: reminder_scope(),
            transaction_id: reminder(number).transaction_id,
            revision: version.to_string(),
        }
    }

    #[test]
    fn reminder_writes_are_conditional_and_survive_a_new_session() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = reminder_profile();
        let opened =
            profile_create_in(data, &lock, &vault, profile.clone(), secret_of(PASSWORD)).unwrap();
        let generation = opened.reminder_session.unwrap();
        let call = |session: &str, request| {
            transaction_reminders_in(
                data,
                &lock,
                &vault,
                PROFILE_ID.into(),
                session.into(),
                request,
            )
            .map(|reply| reply.result)
        };
        let read = || ReminderRequest::List {
            scope: reminder_scope(),
        };
        let check = || ReminderRequest::Affected {
            wallet_ids: vec!["before".into()],
        };
        let resolve = |version: u64| ReminderRequest::Resolve {
            scope: reminder_scope(),
            revision: version.to_string(),
            transaction_id: reminder(1).transaction_id,
        };
        let before = read_vault_file(data, PROFILE_ID).unwrap();
        assert!(
            matches!(call(&generation, read()), Ok(ReminderResult::Listed { ids, revision, .. }) if ids.is_empty() && revision == "0")
        );
        assert!(matches!(
            call(&generation, check()),
            Ok(ReminderResult::Affected { affected: false })
        ));
        assert!(transaction_reminders_in(
            data,
            &lock,
            &vault,
            "other".into(),
            generation.clone(),
            add_reminder(1, 0)
        )
        .is_err());
        let mut wrong = reminder_scope();
        wrong.genesis_hash = "ab".repeat(32);
        assert!(call(&generation, ReminderRequest::List { scope: wrong }).is_err());
        let mut wrong = reminder_scope();
        wrong.sender = "not-a-wallet".into();
        assert!(call(
            &generation,
            ReminderRequest::Record {
                scope: wrong,
                revision: "0".into(),
                transaction_id: reminder(1).transaction_id
            }
        )
        .is_err());
        assert!(call(&generation, resolve(0)).is_err());
        assert!(read_vault_file(data, PROFILE_ID).unwrap() == before);
        assert!(
            matches!(call(&generation, add_reminder(1,0)), Ok(ReminderResult::Recorded { existed:false, revision, .. }) if revision == "1")
        );
        let once = read_vault_file(data, PROFILE_ID).unwrap();
        assert!(
            matches!(call(&generation, add_reminder(1,1)), Ok(ReminderResult::Recorded { existed:true, revision, .. }) if revision == "2")
        );
        assert!(call(&generation, resolve(1)).is_err());
        assert!(read_vault_file(data, PROFILE_ID).unwrap() == once);
        profile.hide_balances = true;
        profile_save_in(data, &lock, &vault, profile, &recording(true)).unwrap();
        assert!(call(&generation, add_reminder(2, 1)).is_err());
        assert!(call(&generation, add_reminder(2, 2)).is_ok());
        assert!(matches!(
            call(&generation, check()),
            Ok(ReminderResult::Affected { affected: true })
        ));
        lock_vault_session(&vault).lock_now();
        assert!(call(&generation, read()).is_err());
        let reopened = unlock(data, &lock, &vault);
        assert!(reopened.profile.hide_balances);
        let next = reopened.reminder_session.unwrap();
        assert_ne!(generation, next);
        assert!(call(&generation, resolve(0)).is_err());
        assert!(call(&generation, add_reminder(3, 0)).is_err());
        assert!(
            matches!(call(&next, read()), Ok(ReminderResult::Listed { ids, .. }) if ids == [reminder(1).transaction_id, reminder(2).transaction_id])
        );
        assert!(
            matches!(call(&next, resolve(0)), Ok(ReminderResult::Resolved {revision,..}) if revision == "1")
        );
        assert!(
            matches!(call(&next, read()), Ok(ReminderResult::Listed { ids, .. }) if ids == [reminder(2).transaction_id])
        );
        assert!(call(&next, add_reminder(1, 1)).is_ok());
        assert!(call(&next, resolve(0)).is_err());
        assert!(
            matches!(call(&next, read()), Ok(ReminderResult::Listed { ids, .. }) if ids.len() == 2)
        );
    }

    #[test]
    fn reminder_notice_needs_no_network_and_a_watch_entry_cannot_read_or_replace_a_record() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = reminder_profile();
        let opened =
            profile_create_in(data, &lock, &vault, profile.clone(), secret_of(PASSWORD)).unwrap();
        let session = opened.reminder_session.unwrap();
        let call = |request| {
            transaction_reminders_in(
                data,
                &lock,
                &vault,
                PROFILE_ID.into(),
                session.clone(),
                request,
            )
        };
        call(add_reminder(1, 0)).unwrap();
        let check = || ReminderRequest::Affected {
            wallet_ids: vec!["before".into()],
        };
        let original = profile.clone();
        profile.network.nethash = None;
        profile.network.chain_id = None;
        profile_save_in(data, &lock, &vault, profile.clone(), &recording(true)).unwrap();
        let reply = serde_json::to_value(call(check()).unwrap()).unwrap();
        assert_eq!(reply["result"]["affected"], true);
        assert_eq!(reply["result"].as_object().unwrap().len(), 2);
        let list = || ReminderRequest::List {
            scope: reminder_scope(),
        };
        assert!(call(list()).is_err());
        profile.wallets.clear();
        profile_save_in(data, &lock, &vault, profile, &recording(true)).unwrap();
        assert!(call(check()).is_err());
        assert!(call(add_reminder(2, 1)).is_err());
        let mut tracked = original.clone();
        let wallet = &mut tracked.wallets[0];
        wallet.kind = WalletKind::Watch;
        wallet.index = None;
        wallet.public_key = None;
        wallet.selection = None;
        profile_save_in(data, &lock, &vault, tracked, &recording(true)).unwrap();
        assert!(call(list()).is_err());
        assert!(call(add_reminder(2, 1)).is_err());
        assert!(matches!(
            call(check()).unwrap().result,
            ReminderResult::Affected { affected: false }
        ));
        let mut imported = original;
        imported.wallets[0].id = "after".into();
        profile_save_in(data, &lock, &vault, imported, &recording(true)).unwrap();
        assert!(call(list()).is_err());
        let mut scope = reminder_scope();
        scope.wallet_id = "after".into();
        assert!(
            matches!(call(ReminderRequest::List {scope}).unwrap().result, ReminderResult::Listed {ids,..} if ids == [reminder(1).transaction_id])
        );
    }

    #[test]
    fn stale_reminder_reads_retries_and_writes_fail_without_replacing_the_other_vault() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let opened =
            profile_create_in(data, &lock, &vault, reminder_profile(), secret_of(PASSWORD))
                .unwrap();
        let session = opened.reminder_session.unwrap();
        let call = |request| {
            transaction_reminders_in(
                data,
                &lock,
                &vault,
                PROFILE_ID.into(),
                session.clone(),
                request,
            )
        };
        call(add_reminder(1, 0)).unwrap();
        let other = Arc::new(Mutex::new(VaultSession::default()));
        let mut updated = unlock(data, &lock, &other).profile;
        updated.hide_balances = true;
        profile_save_in(data, &lock, &other, updated, &recording(true)).unwrap();
        let saved = read_vault_file(data, PROFILE_ID).unwrap();
        assert!(call(ReminderRequest::List {
            scope: reminder_scope()
        })
        .is_err());
        assert!(call(add_reminder(1, 1)).is_err());
        assert!(call(add_reminder(2, 1)).is_err());
        assert!(read_vault_file(data, PROFILE_ID).unwrap() == saved);
    }

    #[test]
    fn connected_swap_receipt_survives_save_and_lock_in_the_encrypted_vault() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = preset_profile(
            "swap-test",
            "testnet",
            TEST_PRESET_RELAY,
            TEST_PRESET_INDEXER,
            Some(("17668", SWAP_GENESIS)),
        );
        let wallet = phrase_wallet("swap-maker");
        let taker = wallet.address.clone();
        profile.wallets.push(wallet);
        let mut other = phrase_wallet("another");
        other.address = "tice1another".into();
        let second = other.address.clone();
        profile.wallets.push(other);
        profile_create_in(
            data,
            &lock,
            &vault,
            profile.clone(),
            secret_of("correct horse battery"),
        )
        .unwrap();
        let receipt = SwapReceipt {
            taker: taker.clone(),
            offer_id: "ab".repeat(32),
            transaction_id: "cd".repeat(32),
            chain_id: 17668,
            genesis_hash: SWAP_GENESIS.into(),
            expiry_height: 200,
        };
        {
            let mut session = lock_vault_session(&vault);
            let active = session.unlocked.as_mut().unwrap();
            update_swap_receipt(data, active, &taker, Some(receipt.clone()), None, false).unwrap();
            assert!(
                update_swap_receipt(data, active, &taker, Some(receipt.clone()), None, false)
                    .is_err()
            );
        }
        profile_save_in(data, &lock, &vault, profile, &recording(true)).unwrap();
        lock_vault_session(&vault).lock_now();
        assert!(!fs::read_to_string(data.join(STATE_FILE_NAME))
            .unwrap()
            .contains(&receipt.transaction_id));
        let sealed = read_vault_file(data, "swap-test").unwrap();
        assert!(!String::from_utf8_lossy(&sealed).contains(&receipt.transaction_id));
        profile_unlock_in(
            data,
            &data.join("local"),
            &lock,
            &vault,
            "swap-test",
            secret_of("correct horse battery"),
            Instant::now(),
        )
        .unwrap();
        let mut session = lock_vault_session(&vault);
        let active = session.unlocked.as_mut().unwrap();
        let saved = update_swap_receipt(data, active, &taker, None, None, false)
            .unwrap()
            .unwrap();
        assert_eq!(saved.transaction_id, receipt.transaction_id);
        assert_eq!(saved.offer_id, receipt.offer_id);

        let another = SwapReceipt {
            taker: second.clone(),
            transaction_id: "ef".repeat(32),
            ..receipt.clone()
        };
        update_swap_receipt(data, active, &second, Some(another.clone()), None, false).unwrap();
        let id = Some(receipt.transaction_id.as_str());
        let before = read_vault_file(data, "swap-test").unwrap();
        assert!(update_swap_receipt(data, active, &taker, None, None, true).is_err());
        assert!(update_swap_receipt(
            data,
            active,
            &taker,
            None,
            Some(&another.transaction_id),
            true
        )
        .is_err());
        active.saved_network.chain_id = Some("27668".into());
        assert!(update_swap_receipt(data, active, &taker, None, id, true).is_err());
        active.saved_network.chain_id = Some("17668".into());
        assert_eq!(before, read_vault_file(data, "swap-test").unwrap());
        assert!(update_swap_receipt(data, active, &taker, None, id, true)
            .unwrap()
            .is_none());
        let envelope = read_vault_file(data, "swap-test").unwrap();
        let plaintext = tauri_plugin_iceroot::vault_crypto::open_vault_with_key(
            &active.vault_key,
            b"swap-test",
            &envelope,
        )
        .unwrap();
        let kept = decode_vault_payload(&plaintext, "swap-test")
            .unwrap()
            .swap_receipts;
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].transaction_id, another.transaction_id);
        assert_eq!(active.swap_receipts[0].taker, second);
    }

    #[test]
    fn unused_keystore_requires_its_password_after_start_over() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let sealed = tauri_plugin_iceroot::seal_typed_for_profile(
            &pq_profile_json(&user_profile(PROFILE_ID).network).unwrap(),
            secret_of(TEST_PHRASE_A),
            tauri_plugin_iceroot::Zeroizing::new(PASSWORD.as_bytes().to_vec()),
        )
        .unwrap();
        write_keystore(root, PROFILE_ID, "signing", &sealed.keystore).unwrap();
        let index = root.join(STATE_FILE_NAME);
        let reveal = |password: &str| {
            reveal_orphan_in(
                root,
                root,
                &lock,
                &vault,
                0,
                OrphanKeystore {
                    profile_id: PROFILE_ID.into(),
                    wallet_id: "signing".into(),
                },
                secret_of(password),
            )
        };

        fs::write(&index, b"unreadable").unwrap();
        assert!(reveal(PASSWORD).is_err());
        start_over_in(root, &index, "20261219T000000Z").unwrap();
        let words = reveal(PASSWORD).unwrap();
        assert_eq!(
            serde_json::to_value(&words).unwrap(),
            json!(TEST_PHRASE_A.as_bytes())
        );
        drop(words);
        for _ in 1..BACKOFF_THRESHOLD {
            lock_vault_session(&vault).record_failure("orphan/savings/signing", Instant::now());
        }
        assert_eq!(
            reveal("different password").err().unwrap().code,
            "WrongPasswordOrCorrupt"
        );
        assert_eq!(reveal(PASSWORD).err().unwrap().code, "TooManyAttempts");
    }

    #[test]
    fn unused_keystore_excludes_saved_wallets_invalid_ids_and_late_requests() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let reason = |profile: &str, wallet: &str| {
            reveal_orphan_in(
                dir,
                dir,
                &lock,
                &vault,
                0,
                OrphanKeystore {
                    profile_id: profile.into(),
                    wallet_id: wallet.into(),
                },
                secret_of(PASSWORD),
            )
            .err()
            .unwrap()
            .code
        };
        assert_eq!(reason("../", "w1"), "InvalidArgument");
        assert_eq!(reason(PROFILE_ID, "bad/id"), "InvalidArgument");
        assert_eq!(reason(PROFILE_ID, "w1"), "KeystoreMissing");
        write_keystore(dir, PROFILE_ID, "w1", &keystore_text("Aa")).unwrap();
        let index = dir.join(STATE_FILE_NAME);
        fs::write(&index, fixture("app-state.json")).unwrap();
        assert_eq!(reason(PROFILE_ID, "w1"), "KeystoreMissing");
        let legacy = AppIndexV3 {
            legacy_profiles: vec![profile_with_wallets(PROFILE_ID)],
            ..Default::default()
        };
        write_index_file(&index, &legacy).unwrap();
        assert_eq!(reason(PROFILE_ID, "w1"), "KeystoreMissing");
        lock_vault_session(&vault).lock_now();
        assert_eq!(reason(PROFILE_ID, "w1"), "VaultLocked");
    }

    #[test]
    fn only_one_instance_can_hold_the_wallet_data_directory() {
        let config: Value = serde_json::from_slice(&fs::read("tauri.conf.json").unwrap()).unwrap();
        assert_eq!(config["identifier"], APP_IDENTIFIER);
        let dir = tempfile::tempdir().unwrap();
        let first = lock_directory(dir.path()).unwrap();
        assert!(
            matches!(lock_directory(dir.path()), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock)
        );
        drop(first);
        lock_directory(dir.path()).unwrap();
    }

    #[test]
    fn stale_session_cannot_replace_a_saved_wallet_or_change_its_password() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let first = Arc::new(Mutex::new(VaultSession::default()));
        let second = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = profile_with_wallets(PROFILE_ID);
        let extra = profile.wallets.pop().unwrap();
        profile_create_in(dir, &lock, &first, profile.clone(), secret_of(PASSWORD)).unwrap();
        let mut stale = unlock(dir, &lock, &second).profile;
        profile.wallets.push(extra);
        profile_save_in(dir, &lock, &first, profile.clone(), &recording(true)).unwrap();
        stale.hide_balances = true;
        assert_eq!(
            profile_save_in(dir, &lock, &second, stale, &recording(true))
                .unwrap_err()
                .code,
            "VaultChanged"
        );
        assert_eq!(
            profile_change_password_in(
                dir,
                dir,
                &lock,
                &second,
                PROFILE_ID,
                secret_of(PASSWORD),
                secret_of("replacement profile password"),
                Instant::now(),
                false
            )
            .unwrap_err()
            .code,
            "VaultChanged"
        );
        assert_eq!(unlock(dir, &lock, &second).profile.wallets[1].id, "w2");
    }

    #[test]
    fn stale_session_cannot_save_after_a_password_change() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let first = Arc::new(Mutex::new(VaultSession::default()));
        let second = Arc::new(Mutex::new(VaultSession::default()));
        let profile = user_profile(PROFILE_ID);
        profile_create_in(dir, &lock, &first, profile.clone(), secret_of(PASSWORD)).unwrap();
        unlock(dir, &lock, &second);
        let replacement = "replacement profile password";
        profile_change_password_in(
            dir,
            dir,
            &lock,
            &second,
            PROFILE_ID,
            secret_of(PASSWORD),
            secret_of(replacement),
            Instant::now(),
            false,
        )
        .unwrap();
        profile_save_in(dir, &lock, &second, profile.clone(), &recording(true)).unwrap();
        assert_eq!(
            profile_save_in(dir, &lock, &first, profile, &recording(true))
                .unwrap_err()
                .code,
            "VaultChanged"
        );
        profile_unlock_in(
            dir,
            dir,
            &lock,
            &first,
            PROFILE_ID,
            secret_of(replacement),
            Instant::now(),
        )
        .unwrap();
    }

    #[test]
    fn profile_vault_lifecycle_index_privacy_and_session_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let ks_root = dir.path().join("local");
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));

        let mut profile = profile_with_wallets("prof-1");
        profile.name = "Alice".into();
        profile.hide_name = Some(true);
        profile.avatar_id = Some("avatar-03".into());
        profile.badge = Some("A7".into());
        profile.wallets[0].icon = Some("tree-pine".into());
        profile.wallets[1].icon = Some("9B".into());
        profile.network = NetworkSetting {
            kind: "custom".into(),
            relay: "http://192.168.10.42:27669/api".into(),
            indexer: None,
            nethash: Some("ab".repeat(32)),
            chain_id: Some("27668".into()),
        };
        profile.contacts.push(private_contact("avatar-24"));

        let created = profile_create_in(
            &data_dir,
            &lock,
            &vault,
            profile.clone(),
            secret_of("correct horse battery"),
        )
        .unwrap();
        assert_eq!(created.profile.id, "prof-1");
        assert!(created.legacy_password_wallet_ids.is_empty());

        // Verify app-state.json contains ONLY non-sensitive chooser fields.
        let index_text = fs::read_to_string(data_dir.join(STATE_FILE_NAME)).unwrap();
        assert!(index_text.contains("\"Alice\""));
        let chooser = index_response(&decode_index(index_text.as_bytes()).unwrap());
        assert_eq!(chooser.profiles[0].name, "Alice");
        assert_eq!(chooser.profiles[0].hide_name, Some(true));
        assert!(index_text.contains("\"Custom network\""));
        assert!(!index_text.contains("192.168.10.42"));
        assert!(!index_text.contains("Private Contact"));
        assert!(!index_text.contains("avatar-24"));
        assert!(!index_text.contains("\"badge\""));
        assert!(!index_text.contains("\"icon\""));
        assert!(index_text.contains("avatar-03"));
        assert!(!index_text.contains("tice1privatecontactaddress"));
        assert!(!index_text.contains("correct horse battery"));

        // Vault file exists and on Unix is owner-only.
        let vpath = vault_file_path(&data_dir, "prof-1").unwrap();
        assert!(vpath.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let vmode = fs::metadata(&vpath).unwrap().permissions().mode() & 0o777;
            assert_eq!(vmode, 0o600);
            let dmode = fs::metadata(vault_dir(&data_dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dmode, 0o700);
        }

        // Debug of UnlockedVault never leaks password.
        {
            let session = lock_vault_session(&vault);
            let dbg = format!("{:?}", session.unlocked);
            assert!(!dbg.contains("correct horse battery"));
        }

        // SavedProfiles and active_node_bases resolve while unlocked, and stop on session end.
        let source = SavedProfiles {
            dir: Some(data_dir.clone()),
            lock: Arc::clone(&lock.0),
            vault: Arc::clone(&vault),
        };
        assert!(tauri_plugin_iceroot::ProfileSource::profile(&source, None, "prof-1").is_some());
        let bases_open = active_node_bases(&data_dir.join(STATE_FILE_NAME), &vault);
        assert!(bases_open.contains("http://192.168.10.42:27669/api"));

        // Lock via on_session_end: profile no longer resolves and node bases drop it.
        tauri_plugin_iceroot::ProfileSource::on_session_end(&source);
        assert!(tauri_plugin_iceroot::ProfileSource::profile(&source, None, "prof-1").is_none());
        let bases_locked = active_node_bases(&data_dir.join(STATE_FILE_NAME), &vault);
        assert!(!bases_locked.contains("http://192.168.10.42:27669/api"));

        // Locked profile refuses profile_save.
        let locked_err = profile_save_in(
            &data_dir,
            &lock,
            &vault,
            profile.clone(),
            &FixedConfirm {
                allow: true,
                on_prompt: None,
            },
        )
        .unwrap_err();
        assert_eq!(locked_err.code, "VaultLocked");

        // Unlock again and verify full profile restored.
        let unlocked = profile_unlock_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "prof-1",
            secret_of("correct horse battery"),
            Instant::now(),
        )
        .unwrap();
        assert_eq!(unlocked.profile.avatar_id.as_deref(), Some("avatar-03"));
        assert_eq!(unlocked.profile.badge.as_deref(), Some("A7"));
        assert_eq!(unlocked.profile.hide_name, Some(true));
        assert!(!unlocked.profile.hide_balances);
        assert_eq!(
            unlocked.profile.wallets[0].icon.as_deref(),
            Some("tree-pine")
        );
        assert_eq!(unlocked.profile.wallets[1].icon.as_deref(), Some("9B"));
        assert_eq!(unlocked.profile.contacts.len(), 1);
        assert_eq!(unlocked.profile.contacts[0].name, "Private Contact");
        assert_eq!(
            unlocked.profile.contacts[0].icon.as_deref(),
            Some("avatar-24")
        );

        // Valid v3 index refuses start_over_in and refuses legacy v2 downgrade via save_state_at.
        assert!(start_over_in(
            &data_dir,
            &data_dir.join(STATE_FILE_NAME),
            "20261208T000000Z"
        )
        .is_err());
        assert!(save_state_at(
            &data_dir.join(STATE_FILE_NAME),
            &lock,
            AppState::default(),
            &FixedConfirm {
                allow: true,
                on_prompt: None,
            }
        )
        .is_err());
    }

    #[test]
    fn progressive_backoff_escalates_2_4_8_15_after_five_failures_and_resets_on_success() {
        let mut session = VaultSession::default();
        let t0 = Instant::now();
        for i in 1..=4 {
            assert!(session.check_backoff("p1", t0).is_ok());
            assert_eq!(session.record_failure("p1", t0), None, "attempt {i}");
        }
        assert_eq!(session.record_failure("p1", t0), Some(2));
        let err = session
            .check_backoff("p1", t0 + Duration::from_secs(1))
            .unwrap_err();
        assert_eq!(err.code, "TooManyAttempts");

        let t1 = t0 + Duration::from_secs(3);
        assert!(session.check_backoff("p1", t1).is_ok());
        assert_eq!(session.record_failure("p1", t1), Some(4));

        let t2 = t1 + Duration::from_secs(5);
        assert_eq!(session.record_failure("p1", t2), Some(8));

        let t3 = t2 + Duration::from_secs(9);
        assert_eq!(session.record_failure("p1", t3), Some(15));

        let t4 = t3 + Duration::from_secs(16);
        assert_eq!(session.record_failure("p1", t4), Some(15));

        // Other profiles are unaffected by p1's backoff.
        assert!(session.check_backoff("p2", t4).is_ok());

        // Reset on success clears failure count completely.
        session.clear_failures("p1");
        assert!(session.check_backoff("p1", t4).is_ok());
        assert_eq!(session.record_failure("p1", t4), None);
    }

    #[test]
    fn profile_save_enforces_pin_confirmation_and_post_dialog_toctou() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));

        let mut profile = user_profile("pin-1");
        profile.network.nethash = Some("aa".repeat(32));
        profile.network.chain_id = Some("100".into());
        profile_create_in(
            &data_dir,
            &lock,
            &vault,
            profile.clone(),
            secret_of("correct horse battery"),
        )
        .unwrap();

        let mut changed = profile.clone();
        changed.network.nethash = Some("bb".repeat(32));

        // Refusing dialog returns PinNotChanged with exact PIN_NOT_CHANGED message.
        let refused = profile_save_in(
            &data_dir,
            &lock,
            &vault,
            changed.clone(),
            &FixedConfirm {
                allow: false,
                on_prompt: None,
            },
        )
        .unwrap_err();
        assert_eq!(refused.code, "PinNotChanged");
        assert_eq!(refused.message, PIN_NOT_CHANGED);

        // TOCTOU: vault locks while dialog is open -> save rejected even if user clicked accept.
        let vault_clone = Arc::clone(&vault);
        let toctou = profile_save_in(
            &data_dir,
            &lock,
            &vault,
            changed.clone(),
            &FixedConfirm {
                allow: true,
                on_prompt: Some(Box::new(move || {
                    lock_vault_session(&vault_clone).lock_now();
                })),
            },
        )
        .unwrap_err();
        assert_eq!(toctou.code, "VaultLocked");

        // Re-unlock, then confirm cleanly -> pin updates and persists with a fresh nonce.
        profile_unlock_in(
            &data_dir,
            &dir.path().join("local"),
            &lock,
            &vault,
            "pin-1",
            secret_of("correct horse battery"),
            Instant::now(),
        )
        .unwrap();
        let before_bytes = read_vault_file(&data_dir, "pin-1").unwrap();
        let saved = profile_save_in(
            &data_dir,
            &lock,
            &vault,
            changed,
            &FixedConfirm {
                allow: true,
                on_prompt: None,
            },
        )
        .unwrap();
        assert_eq!(
            saved.profile.network.nethash.as_deref(),
            Some("bb".repeat(32).as_str())
        );
        let after_bytes = read_vault_file(&data_dir, "pin-1").unwrap();
        assert_ne!(&before_bytes[53..77], &after_bytes[53..77]);
    }

    /// The Devnet and Testnet presets as the wallet stores them (src/shared/wallet-ops/networks.ts).
    const DEV_PRESET_RELAY: &str = "https://api-devnet.iceroot.com/api";
    const DEV_PRESET_INDEXER: &str = "https://api-devnet.iceroot.com/indexer/api";
    const TEST_PRESET_RELAY: &str = "https://api-testnet.iceroot.com/api";
    const TEST_PRESET_INDEXER: &str = "https://api-testnet.iceroot.com/indexer/api";

    fn preset_profile(
        id: &str,
        kind: &str,
        relay: &str,
        indexer: &str,
        pin: Option<(&str, &str)>,
    ) -> UserProfile {
        let mut profile = user_profile(id);
        profile.network = NetworkSetting {
            kind: kind.into(),
            relay: relay.into(),
            indexer: Some(indexer.into()),
            nethash: pin.map(|(_, hash)| hash.to_string()),
            chain_id: pin.map(|(chain, _)| chain.to_string()),
        };
        profile
    }

    /// Remembers the changes it was shown and answers a fixed way.
    struct RecordingConfirm {
        allow: bool,
        shown: std::sync::Mutex<Vec<Vec<PinChange>>>,
    }

    impl PinConfirm for RecordingConfirm {
        fn confirm(&self, changes: &[PinChange]) -> bool {
            self.shown.lock().unwrap().push(changes.to_vec());
            self.allow
        }
    }

    fn recording(allow: bool) -> RecordingConfirm {
        RecordingConfirm {
            allow,
            shown: std::sync::Mutex::new(Vec::new()),
        }
    }

    #[test]
    fn hidden_names_stay_out_of_pin_dialogs_without_renaming_the_profile() {
        let dir = tempfile::tempdir().unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = user_profile("private-pin");
        profile.hide_name = Some(true);
        profile.network.nethash = Some("aa".repeat(32));
        profile_create_in(
            dir.path(),
            &lock,
            &vault,
            profile.clone(),
            secret_of("correct horse battery"),
        )
        .unwrap();
        let mut changed = profile.clone();
        changed.network.nethash = Some("bb".repeat(32));

        let changes = pin_changes(
            &pin_state_with(vec![profile.clone()]),
            &pin_state_with(vec![changed.clone()]),
        );
        let text = dialog_text(&changes);
        assert!(text.starts_with("Hidden profile ("));
        assert!(!text.contains(&profile.name));
        assert!(text.contains("aaaaaaaa...aaaaaaaa"));
        assert!(text.contains("bbbbbbbb...bbbbbbbb"));

        let accept = recording(true);
        let saved = profile_save_in(dir.path(), &lock, &vault, changed, &accept).unwrap();
        assert_eq!(dialog_text(&accept.shown.lock().unwrap()[0]), text);
        assert_eq!(saved.profile.name, profile.name);
    }

    #[test]
    fn switching_a_pinned_devnet_profile_to_testnet_asks_once_as_a_switch_and_a_refusal_changes_nothing(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let devnet_hash = "ab".repeat(32);
        let devnet = preset_profile(
            "sw-1",
            "custom",
            DEV_PRESET_RELAY,
            DEV_PRESET_INDEXER,
            Some(("27668", devnet_hash.as_str())),
        );
        profile_create_in(
            &data_dir,
            &lock,
            &vault,
            devnet,
            secret_of("correct horse battery"),
        )
        .unwrap();
        let before = read_vault_file(&data_dir, "sw-1").unwrap();

        // What the page saves for the switch: the testnet node and no identity (PickedNetwork has none).
        let testnet = preset_profile(
            "sw-1",
            "testnet",
            TEST_PRESET_RELAY,
            TEST_PRESET_INDEXER,
            None,
        );

        // Refused: one question, worded as a switch (not a reset), naming both hosts; nothing is written.
        let refuse = recording(false);
        let refused =
            profile_save_in(&data_dir, &lock, &vault, testnet.clone(), &refuse).unwrap_err();
        assert_eq!(refused.code, "PinNotChanged");
        {
            let asked = refuse.shown.lock().unwrap();
            assert_eq!(asked.len(), 1);
            assert_eq!(asked[0].len(), 1);
            assert!(asked[0][0].is_switch());
            assert_eq!(words_for(&asked[0]).title, SWITCH_WORDS.title);
            let text = dialog_text(&asked[0]);
            assert!(
                text.contains("Now: api-devnet.iceroot.com\nSwitch to: api-testnet.iceroot.com\n")
            );
            assert!(text.contains(&format!(
                "Pinned now: chain id 27668, genesis hash {}",
                short_hash(&devnet_hash)
            )));
            assert!(text.contains("New: chain id none, genesis hash none"));
            assert!(!text.to_lowercase().contains("reset"));
            assert!(!SWITCH_WORDS.title.to_lowercase().contains("pinned"));
        }
        assert_eq!(read_vault_file(&data_dir, "sw-1").unwrap(), before);

        // Accepted: the switch is saved as one step, the old identity is gone.
        let accept = recording(true);
        let saved = profile_save_in(&data_dir, &lock, &vault, testnet, &accept).unwrap();
        assert_eq!(accept.shown.lock().unwrap().len(), 1);
        assert_eq!(saved.profile.network.relay, TEST_PRESET_RELAY);
        assert_eq!(saved.profile.network.kind, "testnet");
        assert_eq!(saved.profile.network.nethash, None);
        assert_eq!(saved.profile.network.chain_id, None);

        // The first contact then pins the testnet's identity without another question.
        let first_pin = preset_profile(
            "sw-1",
            "testnet",
            TEST_PRESET_RELAY,
            TEST_PRESET_INDEXER,
            Some(("17668", "cd".repeat(32).as_str())),
        );
        let silent = recording(false);
        profile_save_in(&data_dir, &lock, &vault, first_pin, &silent).unwrap();
        assert!(silent.shown.lock().unwrap().is_empty());

        // A later change of that pinned identity on the same node is still a question, and a reset one.
        let reset = preset_profile(
            "sw-1",
            "testnet",
            TEST_PRESET_RELAY,
            TEST_PRESET_INDEXER,
            Some(("17668", "ef".repeat(32).as_str())),
        );
        let no = recording(false);
        let refused = profile_save_in(&data_dir, &lock, &vault, reset, &no).unwrap_err();
        assert_eq!(refused.code, "PinNotChanged");
        let asked = no.shown.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert!(!asked[0][0].is_switch());
        assert_eq!(words_for(&asked[0]).title, RESET_WORDS.title);
    }

    #[test]
    fn switching_a_devnet_profile_that_never_pinned_to_testnet_asks_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let devnet = preset_profile("sw-2", "custom", DEV_PRESET_RELAY, DEV_PRESET_INDEXER, None);
        profile_create_in(
            &data_dir,
            &lock,
            &vault,
            devnet,
            secret_of("correct horse battery"),
        )
        .unwrap();

        let testnet = preset_profile(
            "sw-2",
            "testnet",
            TEST_PRESET_RELAY,
            TEST_PRESET_INDEXER,
            None,
        );
        let never = recording(false);
        let saved = profile_save_in(&data_dir, &lock, &vault, testnet, &never).unwrap();
        assert!(never.shown.lock().unwrap().is_empty());
        assert_eq!(saved.profile.network.relay, TEST_PRESET_RELAY);
    }

    #[test]
    fn password_change_rotates_keystores_and_recovers_from_both_crash_windows() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let ks_root = dir.path().join("local");
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));

        let mut profile = user_profile("rot-1");
        let profile_json = pq_profile_json(&profile.network).unwrap();
        let old_pw = "old strong password 2026";
        let new_pw = "new strong password 2026";
        let sealed = tauri_plugin_iceroot::seal_typed_for_profile(
            &profile_json,
            secret_of(TEST_PHRASE_A),
            tauri_plugin_iceroot::Zeroizing::new(old_pw.as_bytes().to_vec()),
        )
        .unwrap();
        write_keystore(&ks_root, "rot-1", "w-1", &sealed.keystore).unwrap();
        profile.wallets.push(WalletReference {
            id: "w-1".into(),
            name: "Main".into(),
            kind: WalletKind::Phrase,
            address: sealed.address.clone(),
            created_at: "2026-12-08T00:00:00.000Z".into(),
            index: Some(0),
            public_key: Some(sealed.public_key.clone()),
            first_address: None,
            selection: None,
            icon: None,
            alerts: None,
        });

        profile_create_in(&data_dir, &lock, &vault, profile.clone(), secret_of(old_pw)).unwrap();
        let pending = vec![reminder(1), reminder(2)];
        lock_vault_session(&vault)
            .unlocked
            .as_mut()
            .unwrap()
            .transaction_reminders = pending.clone();
        profile_save_in(&data_dir, &lock, &vault, profile, &recording(true)).unwrap();

        // Crash window 1: interrupted AFTER swapping .irks, BEFORE committing new .irvault.
        let crash_err = profile_change_password_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "rot-1",
            secret_of(old_pw),
            secret_of(new_pw),
            Instant::now(),
            true,
        )
        .unwrap_err();
        assert_eq!(crash_err.code, "IoError");
        assert!(keystore_backup_path(&ks_root, "rot-1", "w-1", 1)
            .unwrap()
            .is_file());

        // Next unlock with OLD password restores w-1.irks from .bak-1 so old_pw still opens it!
        lock_vault_session(&vault).lock_now();
        profile_unlock_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "rot-1",
            secret_of(old_pw),
            Instant::now(),
        )
        .unwrap();
        assert!(!keystore_backup_path(&ks_root, "rot-1", "w-1", 1)
            .unwrap()
            .exists());
        let restored_irks = read_keystore(&ks_root, "rot-1", "w-1").unwrap().unwrap();
        assert!(
            lock_vault_session(&vault)
                .unlocked
                .as_ref()
                .unwrap()
                .transaction_reminders
                == pending
        );
        assert!(tauri_plugin_iceroot::check_keystore_password_for_profile(
            &profile_json,
            &restored_irks,
            tauri_plugin_iceroot::Zeroizing::new(old_pw.as_bytes().to_vec()),
            0,
            &sealed.address,
        )
        .unwrap());

        // Normal rotation succeeds: vault and keystore now open with new_pw, and backups are gone.
        profile_change_password_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "rot-1",
            secret_of(old_pw),
            secret_of(new_pw),
            Instant::now(),
            false,
        )
        .unwrap();
        let rotated_irks = read_keystore(&ks_root, "rot-1", "w-1").unwrap().unwrap();
        assert!(tauri_plugin_iceroot::check_keystore_password_for_profile(
            &profile_json,
            &rotated_irks,
            tauri_plugin_iceroot::Zeroizing::new(new_pw.as_bytes().to_vec()),
            0,
            &sealed.address,
        )
        .unwrap());

        // Crash window 2: stale .bak-1 left on disk when vault is already at epoch 2 -> cleaned up!
        let stale_bak = keystore_backup_path(&ks_root, "rot-1", "w-1", 1).unwrap();
        write_named_text_atomic(&stale_bak, &sealed.keystore).unwrap();
        assert!(stale_bak.is_file());
        lock_vault_session(&vault).lock_now();
        profile_unlock_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "rot-1",
            secret_of(new_pw),
            Instant::now(),
        )
        .unwrap();
        assert!(!stale_bak.exists());
        let still_new_irks = read_keystore(&ks_root, "rot-1", "w-1").unwrap().unwrap();
        assert!(
            lock_vault_session(&vault)
                .unlocked
                .as_ref()
                .unwrap()
                .transaction_reminders
                == pending
        );
        assert_eq!(still_new_irks, rotated_irks);
    }

    #[test]
    fn legacy_v2_migration_auto_matches_and_upgrades_remaining_wallets_and_orphan_scan_skips_locked_v3(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let ks_root = dir.path().join("local");
        fs::create_dir_all(&data_dir).unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));

        let mut legacy = user_profile("leg-1");
        legacy.name = "Legacy User".into();
        let profile_json = pq_profile_json(&legacy.network).unwrap();
        let chosen_pw = "unified profile pass 2026";
        let other_pw = "separate legacy pass 2026";

        let sealed_a = tauri_plugin_iceroot::seal_typed_for_profile(
            &profile_json,
            secret_of(TEST_PHRASE_A),
            tauri_plugin_iceroot::Zeroizing::new(chosen_pw.as_bytes().to_vec()),
        )
        .unwrap();
        let sealed_b = tauri_plugin_iceroot::seal_typed_for_profile(
            &profile_json,
            secret_of(TEST_PHRASE_B),
            tauri_plugin_iceroot::Zeroizing::new(other_pw.as_bytes().to_vec()),
        )
        .unwrap();
        write_keystore(&ks_root, "leg-1", "w-match", &sealed_a.keystore).unwrap();
        write_keystore(&ks_root, "leg-1", "w-diff", &sealed_b.keystore).unwrap();
        legacy.wallets.push(WalletReference {
            id: "w-match".into(),
            name: "Matched".into(),
            kind: WalletKind::Phrase,
            address: sealed_a.address.clone(),
            created_at: "2026-12-08T00:00:00.000Z".into(),
            index: Some(0),
            public_key: Some(sealed_a.public_key),
            first_address: None,
            selection: None,
            icon: None,
            alerts: None,
        });
        legacy.wallets.push(WalletReference {
            id: "w-diff".into(),
            name: "Different".into(),
            kind: WalletKind::Phrase,
            address: sealed_b.address.clone(),
            created_at: "2026-12-08T00:00:00.000Z".into(),
            index: Some(0),
            public_key: Some(sealed_b.public_key),
            first_address: None,
            selection: None,
            icon: None,
            alerts: None,
        });

        let v2_state = AppState {
            version: 2,
            theme: Theme::Dark,
            user_profiles: vec![legacy],
        };
        let state_file = data_dir.join(STATE_FILE_NAME);
        let v2_bytes = serde_json::to_vec_pretty(&v2_state).unwrap();
        fs::write(&state_file, &v2_bytes).unwrap();

        // Reading index lifts v2 read-only without rewriting disk.
        let lifted = read_index(&state_file).unwrap();
        assert!(lifted.profiles.is_empty());
        assert_eq!(lifted.legacy_profiles.len(), 1);
        assert_eq!(fs::read(&state_file).unwrap(), v2_bytes);
        let summary = index_response(&lifted);
        assert_eq!(summary.profiles.len(), 1);
        assert!(summary.profiles[0].requires_migration);

        // Legacy info reports both phrase wallets with keystores.
        let info = profile_legacy_info_in(&data_dir, &ks_root, &lock, "leg-1").unwrap();
        assert_eq!(info.wallets.len(), 2);
        assert!(info.wallets.iter().all(|w| w.has_keystore));

        // Begin migration: w-match auto-matches chosen_pw; w-diff stays in remaining_legacy_wallet_ids!
        let began = profile_migrate_begin_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "leg-1",
            secret_of(chosen_pw),
        )
        .unwrap();
        assert_eq!(began.auto_matched_wallet_ids, vec!["w-match".to_string()]);
        assert_eq!(
            began.remaining_legacy_wallet_ids,
            vec!["w-diff".to_string()]
        );

        // Migrate remaining wallet w-diff using its old password.
        let migrated = profile_migrate_wallet_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "leg-1",
            "w-diff",
            secret_of(other_pw),
        )
        .unwrap();
        assert!(migrated.remaining_legacy_wallet_ids.is_empty());
        let upgraded_b = read_keystore(&ks_root, "leg-1", "w-diff").unwrap().unwrap();
        assert!(tauri_plugin_iceroot::check_keystore_password_for_profile(
            &profile_json,
            &upgraded_b,
            tauri_plugin_iceroot::Zeroizing::new(chosen_pw.as_bytes().to_vec()),
            0,
            &sealed_b.address,
        )
        .unwrap());

        // Rename locked profile, remove with force_confirm_name, and verify orphan exclusion.
        lock_vault_session(&vault).lock_now();
        // Add an orphan in another profile dir and verify locked v3 profile dir is skipped.
        write_keystore(&ks_root, "stray-prof", "w-orphan", &sealed_a.keystore).unwrap();
        let mut skip = HashSet::new();
        skip.insert("leg-1".to_string());
        let orphans = find_orphan_keystores_excluding(&ks_root, &HashSet::new(), &skip).unwrap();
        assert_eq!(
            orphans,
            vec![OrphanKeystore {
                profile_id: "stray-prof".into(),
                wallet_id: "w-orphan".into(),
            }]
        );

        let renamed = profile_rename_locked_in(
            &data_dir,
            &lock,
            &vault,
            "leg-1",
            "Upgraded Alice",
            secret_of(chosen_pw),
            Instant::now(),
        )
        .unwrap();
        assert_eq!(renamed.profiles[0].name, "Upgraded Alice");

        // Remove with wrong confirm name fails; exact confirm name succeeds and deletes vault+keystores.
        assert!(profile_remove_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "leg-1",
            None,
            Some("Wrong Name"),
            Instant::now(),
        )
        .is_err());
        let (after_remove, _) = profile_remove_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "leg-1",
            None,
            Some("Upgraded Alice"),
            Instant::now(),
        )
        .unwrap();
        assert!(after_remove.profiles.is_empty());
        assert!(!vault_file_path(&data_dir, "leg-1").unwrap().exists());
        assert!(!profile_keystore_dir(&ks_root, "leg-1").unwrap().exists());
    }

    /// "Update wallet" writes the keystore before the vault. When the vault cannot be written, the next
    /// try with the same earlier password finishes the work; a wrong password is refused as before.
    #[cfg(unix)]
    #[test]
    fn a_wallet_update_that_stopped_before_the_vault_was_saved_can_be_finished() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let ks_root = dir.path().join("local");
        fs::create_dir_all(&data_dir).unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut legacy = user_profile("leg-2");
        let profile_json = pq_profile_json(&legacy.network).unwrap();
        let chosen_pw = "unified profile pass 2026";
        let other_pw = "separate legacy pass 2026";
        for (id, phrase, password) in [
            ("w-match", TEST_PHRASE_A, chosen_pw),
            ("w-diff", TEST_PHRASE_B, other_pw),
        ] {
            let sealed = tauri_plugin_iceroot::seal_typed_for_profile(
                &profile_json,
                secret_of(phrase),
                tauri_plugin_iceroot::Zeroizing::new(password.as_bytes().to_vec()),
            )
            .unwrap();
            write_keystore(&ks_root, "leg-2", id, &sealed.keystore).unwrap();
            legacy.wallets.push(WalletReference {
                id: id.into(),
                name: id.into(),
                kind: WalletKind::Phrase,
                address: sealed.address,
                created_at: "2026-12-08T00:00:00.000Z".into(),
                index: Some(0),
                public_key: Some(sealed.public_key),
                first_address: None,
                selection: None,
                icon: None,
                alerts: None,
            });
        }
        let v2_state = AppState {
            version: 2,
            theme: Theme::Dark,
            user_profiles: vec![legacy],
        };
        let v2_bytes = serde_json::to_vec_pretty(&v2_state).unwrap();
        fs::write(data_dir.join(STATE_FILE_NAME), v2_bytes).unwrap();
        let began = profile_migrate_begin_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            "leg-2",
            secret_of(chosen_pw),
        )
        .unwrap();
        assert_eq!(began.remaining_legacy_wallet_ids, ["w-diff"]);

        let update = |password: &str| {
            profile_migrate_wallet_in(
                &data_dir,
                &ks_root,
                &lock,
                &vault,
                "leg-2",
                "w-diff",
                secret_of(password),
            )
            .map(|done| done.remaining_legacy_wallet_ids)
            .map_err(|error| error.message)
        };
        let wrong = update("a wrong password 2026").unwrap_err();
        assert!(wrong.contains("did not open"), "{wrong}");

        let vaults = vault_file_path(&data_dir, "leg-2").unwrap();
        let vaults = vaults.parent().unwrap();
        fs::set_permissions(vaults, fs::Permissions::from_mode(0o500)).unwrap();
        let stopped = update(other_pw);
        fs::set_permissions(vaults, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(stopped.is_err());

        assert_eq!(update(other_pw), Ok(vec![]));
    }

    #[test]
    fn v1_metadata_is_still_refused_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE_NAME);
        let raw = br#"{"version":1,"theme":"dark","userProfiles":[]}"#;
        fs::write(&path, raw).unwrap();
        assert!(read_index(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
    }

    struct ResetFixture {
        dir: tempfile::TempDir,
        lock: PersistenceLock,
        session: Arc<Mutex<VaultSession>>,
        state: PathBuf,
        vault: PathBuf,
        marker: PathBuf,
        backup: PathBuf,
    }

    impl ResetFixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let lock = PersistenceLock(Arc::new(Mutex::new(())));
            let session = Arc::new(Mutex::new(VaultSession::default()));
            profile_create_in(
                root,
                &lock,
                &session,
                user_profile(PROFILE_ID),
                secret_of(PASSWORD),
            )
            .unwrap();
            let state = root.join(STATE_FILE_NAME);
            let vault = vault_file_path(root, PROFILE_ID).unwrap();
            let marker = root
                .join("local")
                .join(KEYSTORE_DIR_NAME)
                .join("test-marker");
            fs::create_dir_all(marker.parent().unwrap()).unwrap();
            fs::write(&marker, []).unwrap();
            let backup = state.with_extension(UPGRADE_INDEX_BACKUP);
            fs::copy(&state, &backup).unwrap();
            Self {
                dir,
                lock,
                session,
                state,
                vault,
                marker,
                backup,
            }
        }

        fn clear(&self) -> Result<ProfileIndexResponse, VaultError> {
            profile_reset_all_in(
                self.dir.path(),
                &self.dir.path().join("local"),
                &self.lock,
                &self.session,
                Some(PROFILE_ID),
                Some(secret_of(PASSWORD)),
                true,
                Instant::now(),
            )
        }
    }

    #[test]
    fn confirmed_reset_removes_the_index_backup_only_on_success() {
        let f = ResetFixture::new();
        let untouched = f.dir.path().join("unrelated");
        fs::write(&untouched, []).unwrap();
        assert!(f.clear().unwrap().profiles.is_empty());
        assert!(read_index(&f.state).unwrap().profiles.is_empty());
        assert!(!f.vault.exists());
        assert!(!f.marker.exists());
        assert!(!f.backup.exists());
        assert!(untouched.is_file());
    }

    #[cfg(target_os = "windows")]
    fn hold_for_read(path: &Path) -> File {
        use std::os::windows::fs::OpenOptionsExt;
        // Allow read/write, but not replacement while the test holds this handle.
        fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(path)
            .unwrap()
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn confirmed_reset_can_retry_after_the_index_was_busy() {
        let f = ResetFixture::new();
        let before = fs::read(&f.state).unwrap();
        let original = fs::read(&f.vault).unwrap();
        let busy = hold_for_read(&f.state);
        let failure = f.clear().unwrap_err();
        drop(busy);
        assert!(fs::read(&f.state).unwrap() == before);
        assert!(f.vault.is_file() && fs::read(&f.vault).unwrap() == original);
        assert!(f.marker.is_file() && f.backup.is_file());
        assert_eq!(failure.code, "ResetFailed");
        assert!(f.clear().unwrap().profiles.is_empty());
        assert!(!f.vault.exists() && !f.marker.exists() && !f.backup.exists());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn confirmed_reset_reports_a_busy_file_in_either_directory() {
        for hold_vault in [false, true] {
            let f = ResetFixture::new();
            let busy = hold_for_read(if hold_vault { &f.vault } else { &f.marker });
            let result = f.clear();
            drop(busy);
            // Windows can refuse the directory move or the later file removal.
            match result.unwrap_err().code {
                "ResetFailed" => {
                    assert!(f.vault.is_file() && f.marker.is_file());
                    f.clear().unwrap();
                }
                "ResetCleanupPending" => {
                    assert!(lock_vault_session(&f.session).unlocked.is_none());
                    assert!(f.reopen().unwrap().profiles.is_empty());
                }
                _ => panic!("unexpected reset result"),
            }
            assert!(f.reopen().unwrap().profiles.is_empty());
            assert!(!f.vault.exists() && !f.marker.exists() && !f.backup.exists());
        }
    }

    impl ResetFixture {
        fn pending(&self) -> PendingReset {
            PendingReset {
                version: 3,
                clearing_index: saved_index(&self.state).unwrap().1,
            }
        }

        fn local(&self) -> PathBuf {
            self.dir.path().join("local")
        }

        fn reopen(&self) -> Result<AppIndexV3, VaultError> {
            load_or_recover_index(self.dir.path(), &self.local())
        }
    }

    #[test]
    fn reset_restart_restores_each_uncommitted_stage_and_finishes_only_after_commit() {
        let f = ResetFixture::new();
        let data = f.dir.path();
        let old = fs::read(&f.state).unwrap();
        let original = fs::read(&f.vault).unwrap();
        let pending = f.pending();
        let items = pending.items(data, &f.local());

        for count in 1..=items.len() {
            for item in &items[..count] {
                item.move_if_present(&item.live, &item.staged).unwrap();
            }
            assert_eq!(f.reopen().unwrap().profiles.len(), 1);
            assert!(fs::read(&f.state).unwrap() == old);
            assert!(fs::read(&f.vault).unwrap() == original);
            assert!(f.marker.is_file() && f.backup.is_file());
            assert!(items.iter().all(|item| !item.staged.exists()));
        }

        pending.commit(data, &f.local()).unwrap();
        assert!(read_index(&f.state).is_err());
        assert!(start_over_in(data, &f.state, "test").is_err());
        assert!(!f.vault.exists() && !f.marker.exists() && !f.backup.exists());
        assert!(items.iter().all(|item| item.staged.exists()));
        // Model a shutdown after the first removal, before cleanup finished.
        fs::remove_file(&items[0].staged).unwrap();
        assert!(f.reopen().unwrap().profiles.is_empty());
        assert!(f.reopen().unwrap().profiles.is_empty());
        assert!(items.iter().all(|item| !item.staged.exists()));
        assert!(!f.backup.exists());
    }

    #[test]
    fn start_over_still_accepts_an_oversized_readable_index() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join(STATE_FILE_NAME);
        File::create(&state)
            .unwrap()
            .set_len(MAX_STATE_BYTES + 1)
            .unwrap();
        assert!(read_index_bytes(&state).is_err());
        let moved = start_over_in(dir.path(), &state, "test").unwrap();
        assert!(!state.exists());
        assert_eq!(
            fs::metadata(dir.path().join(moved)).unwrap().len(),
            MAX_STATE_BYTES + 1
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn reset_start_over_keeps_a_temporarily_unreadable_decision() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join(STATE_FILE_NAME);
        let decision = serde_json::to_vec(&PendingReset {
            version: 3,
            clearing_index: [0; 32],
        })
        .unwrap();
        fs::write(&state, &decision).unwrap();
        // A busy file can be unavailable for reading but still movable.
        let busy = fs::OpenOptions::new()
            .read(true)
            .share_mode(6)
            .open(&state)
            .unwrap();
        assert!(read_index_bytes(&state).is_err());
        let result = start_over_in(dir.path(), &state, "test");
        drop(busy);
        assert!(result.is_err());
        assert!(fs::read(&state).unwrap() == decision);
        assert!(load_or_recover_index(dir.path(), dir.path())
            .unwrap()
            .profiles
            .is_empty());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn reset_restart_finishes_after_the_final_empty_index_write_failed() {
        let f = ResetFixture::new();
        let data = f.dir.path();
        let reset = f.pending();
        reset.commit(data, &f.local()).unwrap();
        let busy = hold_for_read(&f.state);
        let error = f.reopen().unwrap_err();
        drop(busy);
        assert_eq!(error.code, "ResetCleanupPending");
        assert!(reset
            .items(data, &f.local())
            .iter()
            .all(|item| !item.staged.exists()));
        assert!(PendingReset::from_bytes(&fs::read(&f.state).unwrap()).is_some());
        assert!(f.reopen().unwrap().profiles.is_empty());
        assert!(read_index(&f.state).unwrap().profiles.is_empty());
        assert!(!f.backup.exists());
    }

    #[test]
    fn reset_recovery_does_not_overwrite_or_remove_other_data() {
        let f = ResetFixture::new();
        let data = f.dir.path();
        let pending = f.pending();
        let items = pending.items(data, &f.local());
        fs::write(&items[0].staged, b"unrelated").unwrap();
        assert_eq!(f.reopen().unwrap_err().code, "ResetRestorePending");
        assert_eq!(fs::read(&items[0].staged).unwrap(), b"unrelated");
        assert!(f.backup.is_file());
        fs::remove_file(&items[0].staged).unwrap();

        pending.commit(data, &f.local()).unwrap();
        let record = fs::read(&f.state).unwrap();
        fs::remove_file(&f.state).unwrap();
        assert!(pending.finish(data, &f.local()).is_err());
        assert!(items.iter().all(|item| item.staged.exists()));
        fs::write(&f.state, &record).unwrap();
        fs::create_dir_all(f.marker.parent().unwrap()).unwrap();
        fs::write(&f.marker, b"new").unwrap();
        assert_eq!(f.reopen().unwrap_err().code, "ResetCleanupPending");
        assert_eq!(fs::read(&f.marker).unwrap(), b"new");
        assert!(items.iter().all(|item| item.staged.exists()));
        assert!(fs::read(&f.state).unwrap() == record);
    }

    #[test]
    fn reset_rejects_an_unverified_request_before_moving_any_files() {
        let f = ResetFixture::new();
        let before = fs::read(&f.state).unwrap();
        let current = fs::read(&f.vault).unwrap();
        for (profile, password, confirm) in [
            (None, Some(PASSWORD), true),
            (Some("unknown"), Some(PASSWORD), true),
            (Some(PROFILE_ID), None, true),
            (Some(PROFILE_ID), Some(PASSWORD), false),
        ] {
            assert!(profile_reset_all_in(
                f.dir.path(),
                &f.local(),
                &f.lock,
                &f.session,
                profile,
                password.map(secret_of),
                confirm,
                Instant::now(),
            )
            .is_err());
            assert!(fs::read(&f.state).unwrap() == before);
            assert!(fs::read(&f.vault).unwrap() == current);
            assert!(f.marker.is_file() && f.backup.is_file());
        }
    }

    #[cfg(unix)]
    #[test]
    fn reset_refuses_a_link_in_place_of_a_managed_backup() {
        let f = ResetFixture::new();
        let outside = f.dir.path().join("separate");
        fs::rename(&f.backup, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &f.backup).unwrap();
        assert_eq!(f.clear().unwrap_err().code, "ResetFailed");
        assert!(outside.is_file() && f.vault.is_file() && f.marker.is_file());
    }

    #[test]
    fn profile_reset_all_requires_password_for_v3_profile_and_wipes_all_data() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let ks_root = dir.path().join("local");
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));

        let profile = user_profile("rst-1");
        profile_create_in(
            &data_dir,
            &lock,
            &vault,
            profile,
            secret_of("reset password 2026"),
        )
        .unwrap();

        // Wrong password refused.
        let wrong = profile_reset_all_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            Some("rst-1"),
            Some(secret_of("wrong password 2026")),
            true,
            Instant::now(),
        )
        .unwrap_err();
        assert_eq!(wrong.code, "WrongPassword");
        assert!(vault_file_path(&data_dir, "rst-1").unwrap().exists());

        // Correct password clears vaults, keystores, session, and resets index.
        let cleared = profile_reset_all_in(
            &data_dir,
            &ks_root,
            &lock,
            &vault,
            Some("rst-1"),
            Some(secret_of("reset password 2026")),
            true,
            Instant::now(),
        )
        .unwrap();
        assert!(cleared.profiles.is_empty());
        assert!(!vault_dir(&data_dir).exists());
        assert!(lock_vault_session(&vault).unlocked.is_none());
    }

    const PROFILE_ID: &str = "savings";
    const PASSWORD: &str = "test profile passphrase";

    fn fixture(name: &str) -> Vec<u8> {
        fs::read(Path::new("../src/test/fixtures/upgrade-0.1.10").join(name)).unwrap()
    }

    fn payload_fixture() -> Value {
        serde_json::from_slice(&fixture("vault-payload.json")).unwrap()
    }

    fn seed_v3(dir: &Path) -> Vec<u8> {
        seed_v3_files(
            dir,
            &fixture("app-state.json"),
            &fixture("vault-payload.json"),
        )
    }

    fn seed_v3_files(dir: &Path, index: &[u8], payload: &[u8]) -> Vec<u8> {
        fs::write(dir.join(STATE_FILE_NAME), index).unwrap();
        let (envelope, _) = tauri_plugin_iceroot::vault_crypto::seal_vault(
            PASSWORD,
            PROFILE_ID.as_bytes(),
            payload,
        )
        .unwrap();
        let path = vault_file_path(dir, PROFILE_ID).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, &envelope).unwrap();
        envelope
    }

    fn unlock(
        dir: &Path,
        lock: &PersistenceLock,
        vault: &Arc<Mutex<VaultSession>>,
    ) -> UnlockedProfileResponse {
        profile_unlock_in(
            dir,
            &dir.join("keystores"),
            lock,
            vault,
            PROFILE_ID,
            secret_of(PASSWORD),
            Instant::now(),
        )
        .unwrap()
    }

    #[test]
    fn index_from_0_1_10_loads_unchanged() {
        let index = decode_index(&fixture("app-state.json")).unwrap();
        assert_eq!(index.profiles[1].background_id.as_deref(), Some("roots"));
        for entry in &index.profiles {
            assert_eq!(entry.hide_name, None);
        }
        let response = serde_json::to_value(index_response(&index)).unwrap();
        assert!(response["profiles"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry.get("hideName").is_none()));
        for id in [
            "roots", "glacier", "contours", "stars", "crystal", "plain", "aurora", "icefall",
            "frost", "tides", "orbit", "halo",
        ] {
            assert!(validate_background_id(id), "{id}");
        }

        let dir = tempfile::tempdir().unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let original = seed_v3(dir.path());
        let profile = unlock(dir.path(), &lock, &vault).profile;
        assert_eq!(
            fs::read(vault_file_path(dir.path(), PROFILE_ID).unwrap()).unwrap(),
            original
        );
        let path = dir.path().join(STATE_FILE_NAME);
        assert_eq!(fs::read(&path).unwrap(), fixture("app-state.json"));
        assert!(!path.with_extension(UPGRADE_INDEX_BACKUP).exists());
        profile_save_in(
            dir.path(),
            &lock,
            &vault,
            profile,
            &FixedConfirm {
                allow: false,
                on_prompt: None,
            },
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), fixture("app-state.json"));
    }

    #[test]
    fn v0_1_10_vault_payload_unlocks_and_resaves_without_new_keys() {
        let decoded = decode_vault_payload(&fixture("vault-payload.json"), PROFILE_ID).unwrap();
        let encoded = encode_vault_payload(&decoded).unwrap();
        let actual: Value = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(actual, payload_fixture());
        assert!(actual["profile"].get("badge").is_none());
        assert!(actual["profile"].get("hideName").is_none());
        for key in ["wallets", "contacts"] {
            assert!(actual["profile"][key]
                .as_array()
                .unwrap()
                .iter()
                .all(|entry| entry.get("icon").is_none()));
        }
    }

    #[test]
    fn v0_2_0_profile_round_trips_and_preserves_earlier_backups() {
        check_profile_upgrade("0.2.0");
    }

    #[test]
    fn v0_2_1_profile_round_trips_and_preserves_earlier_backups() {
        check_profile_upgrade("0.2.1");
    }

    #[test]
    fn v0_2_2_profile_round_trips_and_preserves_earlier_backups() {
        check_profile_upgrade("0.2.2");
    }

    #[test]
    fn v0_2_3_profile_round_trips_and_preserves_earlier_backups() {
        check_profile_upgrade("0.2.3");
    }

    #[test]
    fn v0_2_4_profile_round_trips_and_preserves_earlier_backups() {
        check_profile_upgrade("0.2.4");
    }

    #[test]
    fn v0_2_5_profile_round_trips_and_preserves_earlier_backups() {
        check_profile_upgrade("0.2.5");
    }

    #[test]
    fn v0_2_6_profile_round_trips_and_preserves_swap_receipt_and_backups() {
        check_profile_upgrade("0.2.6");
    }

    #[test]
    fn v0_2_7_profile_round_trips_and_preserves_swap_receipt_and_backups() {
        check_profile_upgrade("0.2.7");
    }

    #[test]
    fn v0_2_8_profile_round_trips_and_preserves_swap_receipt_and_backups() {
        check_profile_upgrade("0.2.8");
    }

    #[test]
    fn v0_2_9_profile_round_trips_and_preserves_swap_receipt_and_backups() {
        check_profile_upgrade("0.2.9");
    }

    fn check_profile_upgrade(version: &str) {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let index = dir.join(STATE_FILE_NAME);
        let path = vault_file_path(dir, PROFILE_ID).unwrap();
        let old_vault = seed_v3(dir);
        let index_backup = index.with_extension(UPGRADE_INDEX_BACKUP);
        let vault_backup = path.with_extension(UPGRADE_VAULT_BACKUP);
        fs::rename(&index, &index_backup).unwrap();
        fs::rename(&path, &vault_backup).unwrap();

        let source = Path::new("../src/test/fixtures").join(format!("upgrade-{version}"));
        let metadata = fs::read(source.join("app-state.json")).unwrap();
        let payload = fs::read(source.join("vault-payload.json")).unwrap();
        let original = seed_v3_files(dir, &metadata, &payload);
        let mut expected_index: Value = serde_json::from_slice(&metadata).unwrap();
        let mut expected_vault: Value = serde_json::from_slice(&payload).unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = unlock(dir, &lock, &vault).profile;
        assert_eq!(
            serde_json::to_value(&profile).unwrap(),
            expected_vault["profile"]
        );
        assert_eq!(fs::read(&index).unwrap(), metadata);
        assert_eq!(fs::read(&path).unwrap(), original);

        // Change one field to force both writes and compare every other saved field.
        profile.name = "Updated savings".into();
        expected_index["profiles"][0]["name"] = json!(profile.name);
        expected_vault["profile"]["name"] = json!(profile.name);
        profile_save_in(
            dir,
            &lock,
            &vault,
            profile,
            &FixedConfirm {
                allow: false,
                on_prompt: None,
            },
        )
        .unwrap();
        let (saved, _) = tauri_plugin_iceroot::vault_crypto::open_vault(
            PASSWORD,
            PROFILE_ID.as_bytes(),
            &fs::read(&path).unwrap(),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&saved).unwrap(),
            expected_vault
        );
        assert_eq!(
            serde_json::to_value(read_index(&index).unwrap()).unwrap(),
            expected_index
        );
        assert_eq!(fs::read(&index_backup).unwrap(), fixture("app-state.json"));
        assert_eq!(fs::read(&vault_backup).unwrap(), old_vault);
    }

    fn interrupted_upgrade(dir: &Path, password_epoch: u64) -> Vec<u8> {
        let legacy = user_profile(PROFILE_ID);
        let raw = serde_json::to_vec_pretty(&AppState {
            version: 2,
            theme: Theme::Dark,
            user_profiles: vec![legacy.clone(), user_profile("another")],
        })
        .unwrap();
        let payload = ProfileVaultPayload {
            vault_version: VAULT_PAYLOAD_VERSION,
            password_epoch,
            profile: legacy,
            transaction_reminders: Vec::new(),
            swap_receipts: Vec::new(),
            legacy_password_wallet_ids: Vec::new(),
        };
        seed_v3_files(dir, &raw, &encode_vault_payload(&payload).unwrap())
    }

    #[test]
    fn interrupted_upgrade_reuses_only_the_matching_vault() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let original = interrupted_upgrade(root, 1);
        let path = vault_file_path(root, PROFILE_ID).unwrap();
        let state = root.join(STATE_FILE_NAME);
        let before = fs::read(&state).unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let session = Arc::new(Mutex::new(VaultSession::default()));
        let retry =
            |pw| profile_migrate_begin_in(root, root, &lock, &session, PROFILE_ID, secret_of(pw));

        let other = format!("{PASSWORD}-other");
        assert_eq!(
            retry(&other).unwrap_err().code,
            "UpgradeAuthenticationFailed"
        );
        assert_eq!(
            lock_vault_session(&session).attempts[PROFILE_ID].consecutive_failures,
            1
        );
        assert!(lock_vault_session(&session).unlocked.is_none());
        assert!(fs::read(&path).unwrap() == original);
        assert!(fs::read(&state).unwrap() == before);
        assert!(!state.with_extension(UPGRADE_INDEX_BACKUP).exists());

        // A second index failure must not remove a vault from a previous attempt.
        let backup = state.with_extension(UPGRADE_INDEX_BACKUP);
        fs::create_dir(&backup).unwrap();
        assert_eq!(retry(PASSWORD).unwrap_err().code, "IoError");
        assert!(fs::read(&path).unwrap() == original);
        assert!(fs::read(&state).unwrap() == before);
        assert!(lock_vault_session(&session).unlocked.is_none());
        fs::remove_dir(&backup).unwrap();

        let migrated = retry(PASSWORD).unwrap();
        assert_eq!(migrated.profile.id, PROFILE_ID);
        assert!(fs::read(&path).unwrap() == original);
        assert!(fs::read(&backup).unwrap() == before);
        let index = read_index(&state).unwrap();
        assert_eq!(index.profiles.len(), 1);
        assert_eq!(index.legacy_profiles.len(), 1);
        assert_eq!(index.legacy_profiles[0].id, "another");
        let mut active = lock_vault_session(&session);
        assert_eq!(
            active.unlocked.as_ref().unwrap().fingerprint,
            sha256(&original)
        );
        assert!(active.attempts.is_empty());
        active.lock_now();
        drop(active);
        assert_eq!(unlock(root, &lock, &session).profile.id, PROFILE_ID);
    }

    #[test]
    fn interrupted_upgrade_preserves_a_vault_with_different_private_settings() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let original = interrupted_upgrade(root, 1);
        let state = root.join(STATE_FILE_NAME);
        let mut index = read_index(&state).unwrap();
        index.legacy_profiles[0].hide_balances = true;
        write_index_file(&state, &index).unwrap();
        let before = fs::read(&state).unwrap();
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let session = Arc::new(Mutex::new(VaultSession::default()));
        let result =
            profile_migrate_begin_in(root, root, &lock, &session, PROFILE_ID, secret_of(PASSWORD));
        assert_eq!(result.unwrap_err().code, "UpgradeConflict");
        assert!(lock_vault_session(&session).unlocked.is_none());
        assert!(read_vault_file(root, PROFILE_ID).unwrap() == original);
        assert!(fs::read(&state).unwrap() == before);
        assert!(!vault_file_path(root, PROFILE_ID)
            .unwrap()
            .with_extension(UPGRADE_VAULT_BACKUP)
            .exists());
    }

    #[test]
    fn interrupted_upgrade_does_not_reuse_a_later_password_epoch() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let original = interrupted_upgrade(root, 2);
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let session = Arc::new(Mutex::new(VaultSession::default()));
        let result =
            profile_migrate_begin_in(root, root, &lock, &session, PROFILE_ID, secret_of(PASSWORD));
        assert_eq!(result.unwrap_err().code, "UpgradeConflict");
        assert!(lock_vault_session(&session).unlocked.is_none());
        assert!(read_vault_file(root, PROFILE_ID).unwrap() == original);
        assert!(read_index(&root.join(STATE_FILE_NAME))
            .unwrap()
            .profiles
            .is_empty());
    }

    #[test]
    fn v0_1_10_v2_legacy_file_loads_and_migrates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE_NAME);
        let expected = &payload_fixture()["profile"];
        let bytes = serde_json::to_vec_pretty(
            &json!({"version": 2, "theme": "light", "userProfiles": [expected]}),
        )
        .unwrap();
        fs::write(&path, &bytes).unwrap();
        let index = read_index(&path).unwrap();
        assert!(index.profiles.is_empty());
        assert_eq!(
            serde_json::to_value(&index.legacy_profiles[0]).unwrap(),
            *expected
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(!path.with_extension(UPGRADE_INDEX_BACKUP).exists());

        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        profile_migrate_begin_in(
            dir.path(),
            &dir.path().join("keystores"),
            &lock,
            &vault,
            PROFILE_ID,
            secret_of(PASSWORD),
        )
        .unwrap();
        let index = read_index(&path).unwrap();
        assert!(index.legacy_profiles.is_empty());
        assert_eq!(index.profiles[0].background_id.as_deref(), Some("glacier"));
        assert_eq!(
            serde_json::to_value(unlock(dir.path(), &lock, &vault).profile).unwrap(),
            *expected
        );
        assert_eq!(
            fs::read(path.with_extension(UPGRADE_INDEX_BACKUP)).unwrap(),
            bytes
        );
    }

    #[test]
    fn corrupt_new_fields_are_refused_without_panic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE_NAME);
        let index: Value = serde_json::from_slice(&fixture("app-state.json")).unwrap();
        for (field, bad) in [
            ("hideName", Value::Null),
            ("hideName", json!(1)),
            ("hideName", json!("true")),
            ("backgroundId", json!(5)),
            ("backgroundId", json!("nope")),
            ("extra", json!(true)),
        ] {
            let mut invalid = index.clone();
            invalid["profiles"][0][field] = bad;
            let bytes = serde_json::to_vec(&invalid).unwrap();
            fs::write(&path, &bytes).unwrap();
            assert!(read_index(&path).is_err(), "{field}");
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
        let mut invalid = index;
        invalid["version"] = json!(4);
        let bytes = serde_json::to_vec(&invalid).unwrap();
        fs::write(&path, &bytes).unwrap();
        assert!(read_index(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(!path.with_extension(UPGRADE_INDEX_BACKUP).exists());

        let cases = [
            ("/profile", "badge", Value::Null),
            ("/profile", "badge", json!("ab")),
            ("/profile", "badge", json!(5)),
            ("/profile/wallets/0", "icon", Value::Null),
            ("/profile/wallets/0", "icon", json!("")),
            ("/profile/wallets/0", "icon", json!("avatar-25")),
            ("/profile/contacts/0", "icon", Value::Null),
            ("/profile/contacts/0", "icon", json!("")),
            ("/profile/contacts/0", "icon", json!("avatar-25")),
        ];
        seed_v3(dir.path());
        let vault_path = vault_file_path(dir.path(), PROFILE_ID).unwrap();
        let (envelope, key) = tauri_plugin_iceroot::vault_crypto::seal_vault(
            PASSWORD,
            PROFILE_ID.as_bytes(),
            &fixture("vault-payload.json"),
        )
        .unwrap();
        fs::write(&vault_path, envelope).unwrap();
        for (location, field, bad) in cases {
            let mut invalid = payload_fixture();
            invalid.pointer_mut(location).unwrap()[field] = bad;
            let bytes = serde_json::to_vec(&invalid).unwrap();
            assert!(
                decode_vault_payload(&bytes, PROFILE_ID).is_err(),
                "{location}/{field}"
            );
            let encrypted = tauri_plugin_iceroot::vault_crypto::reseal_vault(
                &key,
                PROFILE_ID.as_bytes(),
                &bytes,
            )
            .unwrap();
            fs::write(&vault_path, &encrypted).unwrap();
            let lock = PersistenceLock(Arc::new(Mutex::new(())));
            let vault = Arc::new(Mutex::new(VaultSession::default()));
            assert!(profile_unlock_in(
                dir.path(),
                &dir.path().join("keystores"),
                &lock,
                &vault,
                PROFILE_ID,
                secret_of(PASSWORD),
                Instant::now()
            )
            .is_err());
            assert_eq!(fs::read(&vault_path).unwrap(), encrypted);
            assert_eq!(fs::read(&path).unwrap(), fixture("app-state.json"));
        }
        assert!(!vault_path.with_extension(UPGRADE_VAULT_BACKUP).exists());
    }

    #[test]
    fn fresh_install_creates_an_alpine_profile_without_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE_NAME);
        let index = read_index(&path).unwrap();
        assert_eq!(
            serde_json::to_value(index).unwrap(),
            json!({"version": 3, "theme": "dark", "profiles": []})
        );
        assert!(!path.exists());
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = user_profile("fresh");
        profile.background_id = Some("alpine".into());
        profile_create_in(dir.path(), &lock, &vault, profile, secret_of(PASSWORD)).unwrap();
        let index: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(index["profiles"][0]["backgroundId"], "alpine");
        assert!(index["profiles"][0].get("hideName").is_none());
        assert!(!path.with_extension(UPGRADE_INDEX_BACKUP).exists());
        assert!(!vault_file_path(dir.path(), "fresh")
            .unwrap()
            .with_extension(UPGRADE_VAULT_BACKUP)
            .exists());
    }

    #[test]
    fn upgrade_safety_copies_are_byte_exact_and_created_once() {
        let dir = tempfile::tempdir().unwrap();
        let original_vault = seed_v3(dir.path());
        let lock = PersistenceLock(Arc::new(Mutex::new(())));
        let vault = Arc::new(Mutex::new(VaultSession::default()));
        let mut profile = unlock(dir.path(), &lock, &vault).profile;
        let index_path = dir.path().join(STATE_FILE_NAME);
        let vault_path = vault_file_path(dir.path(), PROFILE_ID).unwrap();
        let index_backup = index_path.with_extension(UPGRADE_INDEX_BACKUP);
        let vault_backup = vault_path.with_extension(UPGRADE_VAULT_BACKUP);
        assert!(!index_backup.exists());
        assert!(!vault_backup.exists());

        let confirm = FixedConfirm {
            allow: false,
            on_prompt: None,
        };
        for name in ["Updated savings", "Long-term savings"] {
            profile.name = name.into();
            profile_save_in(dir.path(), &lock, &vault, profile.clone(), &confirm).unwrap();
            assert_eq!(fs::read(&index_backup).unwrap(), fixture("app-state.json"));
            assert_eq!(fs::read(&vault_backup).unwrap(), original_vault);
            assert_ne!(fs::read(&index_path).unwrap(), fixture("app-state.json"));
            assert_ne!(fs::read(&vault_path).unwrap(), original_vault);
            assert_eq!(read_index(&index_path).unwrap().profiles[0].name, name);
        }
    }

    #[test]
    fn new_fields_are_refused_by_the_old_shape() {
        // The 0.1.10 profile shape pins the downgrade behavior.
        #[allow(dead_code)]
        #[derive(Deserialize)]
        #[serde(rename_all = "lowercase")]
        enum Background {
            Roots,
            Glacier,
            Contours,
            Stars,
            Crystal,
            Plain,
            Aurora,
            Icefall,
            Frost,
            Tides,
            Orbit,
            Halo,
        }

        #[allow(dead_code)]
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Profile {
            id: String,
            name: String,
            avatar_id: Option<String>,
            background_id: Option<Background>,
            #[serde(default)]
            background_motion: bool,
            created_at: String,
            network: NetworkSetting,
            currency: Currency,
            hide_balances: bool,
            selected_wallet_id: Option<String>,
            wallets: Vec<Wallet>,
            contacts: Vec<Contact>,
        }

        #[allow(dead_code)]
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Wallet {
            id: String,
            name: String,
            kind: WalletKind,
            address: String,
            created_at: String,
            index: Option<u32>,
            public_key: Option<String>,
            first_address: Option<String>,
            selection: Option<String>,
            #[serde(default, deserialize_with = "present")]
            alerts: Option<AlertRule>,
        }

        #[allow(dead_code)]
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Contact {
            id: String,
            name: String,
            address: String,
            note: String,
        }

        let mut legacy = payload_fixture()["profile"].clone();
        legacy["backgroundId"] = json!("roots");
        assert!(serde_json::from_value::<Profile>(legacy.clone()).is_ok());
        for (location, field, value) in [
            ("", "backgroundId", json!("alpine")),
            ("", "hideName", json!(true)),
            ("", "badge", json!("AB")),
            ("/wallets/0", "icon", json!("AB")),
            ("/contacts/0", "icon", json!("avatar-07")),
        ] {
            let mut updated = legacy.clone();
            updated.pointer_mut(location).unwrap()[field] = value;
            let profile: UserProfile = serde_json::from_value(updated.clone()).unwrap();
            assert!(
                validate_user_profile(&profile).is_ok(),
                "{location}/{field}"
            );
            assert!(serde_json::from_value::<Profile>(updated).is_err());
        }
    }
}
