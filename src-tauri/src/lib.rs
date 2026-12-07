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
//! `open_public_page` opens one of three fixed public pages in the system browser. The page names
//! which one (`terms`, `privacy` or `test-root`), never an address: the https addresses are held
//! here, the opener crate is called with nothing else, and no opener plugin is registered or
//! granted to the page.
//!
//! Elsewhere: the browser wallet keeps the same kind of metadata in its extension storage and its
//! identity metadata next to the encrypted vault; the mobile wallet in its preferences, with the
//! hosted endpoint's token. Neither needs this file or these commands.

use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const STATE_FILE_NAME: &str = "app-state.json";
const MAX_STATE_BYTES: u64 = 1_048_576;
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
    address: String,
    note: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UserProfile {
    id: String,
    name: String,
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
            || !validate_address(&contact.address)
            || !validate_text(&contact.note, 1_000, true, true)
        {
            return Err("A contact has invalid metadata.".into());
        }
    }
    Ok(())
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
        if !validate_network(&profile.network) {
            return Err("A user profile has invalid network settings.".into());
        }
        if !validate_id(&profile.id) || !profile_ids.insert(profile.id.as_str()) {
            return Err("A user profile has an invalid or duplicate ID.".into());
        }
        if !validate_text(&profile.name, 80, false, false)
            || !validate_text(&profile.created_at, 64, false, false)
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
        )?;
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
                profile_name: profile.name.clone(),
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

fn escape_gtk_description(text: String) -> String {
    text.replace('%', "%%")
}

impl PinConfirm for DialogConfirm {
    fn confirm(&self, changes: &[PinChange]) -> bool {
        let words = words_for(changes);
        let raw_description = dialog_text(changes);
        let description = if std::env::consts::OS == "linux" {
            escape_gtk_description(raw_description)
        } else {
            raw_description
        };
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

fn write_state_file(path: &Path, serialized: &[u8]) -> Result<(), String> {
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

#[tauri::command]
fn save_keystore(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
    wallet_id: String,
    keystore: String,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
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
    delete_keystore(&keystore_root(&app)?, &profile_id, &wallet_id)
}

#[tauri::command]
fn remove_profile_keystores(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    profile_id: String,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
    delete_profile_keystores(&keystore_root(&app)?, &profile_id)
}

#[tauri::command]
fn remove_all_keystores(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
) -> Result<(), String> {
    let _guard = keystore_guard(&lock)?;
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
/// sorted. Symlinks, and names that are not the app's own, are skipped. A missing directory is none.
fn find_orphan_keystores(
    root: &Path,
    referenced: &HashSet<(String, String)>,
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
    if read_state(state_file).is_ok() {
        return Err("The wallet data opens, so nothing was set aside.".to_string());
    }
    let moved = set_state_file_aside(dir, stamp)?;
    Ok(moved
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default())
}

/// The keystores no account of the current `app-state.json` points to. A file that is refused
/// names none, so then every keystore is listed.
#[tauri::command]
fn list_orphan_keystores(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
) -> Result<Vec<OrphanKeystore>, String> {
    let _guard = keystore_guard(&lock)?;
    let referenced: HashSet<(String, String)> = read_state(&state_path(&app)?)
        .map(|state| {
            state
                .user_profiles
                .iter()
                .flat_map(|profile| {
                    profile
                        .wallets
                        .iter()
                        .map(|wallet| (profile.id.clone(), wallet.id.clone()))
                })
                .collect()
        })
        .unwrap_or_default();
    find_orphan_keystores(&keystore_root(&app)?, &referenced)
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
const LATEST_RELEASE_USER_AGENT: &str = "iceroot-desktop-wallet/0.1.1";
const LATEST_RELEASE_TIMEOUT_SECONDS: u64 = 5;
const MAX_RELEASE_BODY_BYTES: usize = 32_768;

#[derive(Deserialize)]
struct LatestRelease {
    tag_name: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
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

fn parse_latest_release_tag(body: &[u8]) -> Option<String> {
    let release: LatestRelease = serde_json::from_slice(body).ok()?;
    if release.draft || release.prerelease {
        return None;
    }
    let tag = release.tag_name?;
    is_valid_release_tag(&tag).then_some(tag)
}

/// Read-only check for the latest published desktop wallet release tag on GitHub.
/// Uses a fixed HTTPS URL, no proxy, no redirects, a 5-second timeout, and a 32 KiB body cap.
#[tauri::command]
async fn check_latest_release() -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(
            LATEST_RELEASE_TIMEOUT_SECONDS,
        ))
        .build()
        .map_err(|error| format!("Could not set up the release check: {error}"))?;
    let mut response = client
        .get(LATEST_RELEASE_URL)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", LATEST_RELEASE_USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("Could not check for updates: {error}"))?;
    if response.status().as_u16() != 200 {
        return Ok(None);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Could not read the release answer: {error}"))?
    {
        if body.len() + chunk.len() > MAX_RELEASE_BODY_BYTES {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(parse_latest_release_tag(&body))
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

/// The node addresses the saved profiles name.
fn saved_node_bases(state: &AppState) -> HashSet<String> {
    state
        .user_profiles
        .iter()
        .flat_map(|profile| {
            let network = &profile.network;
            let mut bases = vec![network.relay.clone()];
            if let Some(indexer) = &network.indexer {
                bases.push(indexer.clone());
            } else if let Some(derived) = derived_indexer(&network.relay) {
                bases.push(derived);
            }
            bases
        })
        .collect()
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
    request: NodeRequest,
) -> Result<NodeAnswer, String> {
    let saved = {
        let _guard = keystore_guard(&lock)?;
        // A state file that does not open names no address: only probes work.
        read_state(&state_path(&app)?)
            .map(|state| saved_node_bases(&state))
            .unwrap_or_default()
    };
    node_request_allowed(&request, &saved)?;
    let base = request.base.clone();
    send_node_request(&base, request).await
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
/// its id, and the relay, the indexer and the chain pin are what `app-state.json` holds for it.
pub struct SavedProfiles {
    dir: Option<std::path::PathBuf>,
    lock: Arc<Mutex<()>>,
}

impl SavedProfiles {
    /// The profiles in the app's own data directory, sharing the state persistence lock.
    pub fn new() -> SavedProfiles {
        SavedProfiles {
            dir: None,
            lock: shared_persistence_lock(),
        }
    }

    /// The profiles in `dir`, for a test that has no app data directory.
    pub fn in_dir(dir: std::path::PathBuf) -> SavedProfiles {
        SavedProfiles {
            dir: Some(dir),
            lock: Arc::new(Mutex::new(())),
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
        let _guard = self.lock.lock().ok()?;
        let dir = self.dir.as_deref().or(data_dir)?;
        let state = read_state(&dir.join(STATE_FILE_NAME)).ok()?;
        let profile = state
            .user_profiles
            .iter()
            .find(|profile| profile.id == id)?;
        pq_profile_json(&profile.network)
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
        .invoke_handler(tauri::generate_handler![
            load_app_state,
            save_app_state,
            save_keystore,
            load_keystore,
            remove_keystore,
            remove_profile_keystores,
            remove_all_keystores,
            start_over,
            list_orphan_keystores,
            node_request,
            open_public_page,
            check_latest_release
        ])
        .run(tauri::generate_context!())
        .expect("error while running IceRoot Wallet");
}

#[cfg(test)]
mod tests {
    use super::*;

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
            alerts: None,
        }
    }

    fn user_profile(id: &str) -> UserProfile {
        UserProfile {
            id: id.into(),
            name: "Operator".into(),
            avatar_id: None,
            background_id: default_background(),
            background_motion: false,
            created_at: "2026-09-25T00:00:00.000Z".into(),
            network: node_network(None),
            currency: Currency::Usd,
            hide_balances: false,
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
        assert_eq!(fs::read_to_string(file.path()).unwrap(), old);
        let canonical = serde_json::to_value(state).expect("encode canonical state");
        assert!(canonical["userProfiles"][0]["avatarId"].is_null());
        assert_eq!(canonical["userProfiles"][0]["backgroundId"], "roots");
        assert_eq!(canonical["userProfiles"][0]["backgroundMotion"], false);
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
                "frost", "tides", "orbit", "halo",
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
        ] {
            open_page_with(page, |got| {
                opened.push(got.to_string());
                Ok(())
            })
            .expect("opened");
            assert_eq!(opened.last().map(String::as_str), Some(address));
        }
        assert_eq!(opened.len(), 2);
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
        for name in ["terms", "privacy", "test-root", "downloads"] {
            assert!(serde_json::from_value::<PublicPage>(serde_json::json!(name)).is_ok());
        }
        assert_eq!(
            PublicPage::Downloads.address(),
            Some("https://iceroot.com/downloads")
        );
        for other in [
            "https://iceroot.com/terms",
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

    #[test]
    fn latest_release_tag_parsing_accepts_stable_semver_and_ignores_drafts_or_malformed() {
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"v0.1.2","draft":false,"prerelease":false}"#),
            Some("v0.1.2".to_string())
        );
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"0.2.0"}"#),
            Some("0.2.0".to_string())
        );
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"v0.2.0","draft":true,"prerelease":false}"#),
            None
        );
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"v0.2.0","draft":false,"prerelease":true}"#),
            None
        );
        assert_eq!(
            parse_latest_release_tag(br#"{"tag_name":"v0.2.0-rc.1"}"#),
            None
        );
        assert_eq!(parse_latest_release_tag(br#"{"tag_name":"latest"}"#), None);
        assert_eq!(parse_latest_release_tag(b"not json"), None);
    }

    #[test]
    fn gtk_description_escapes_percent_format_specifiers() {
        assert_eq!(
            escape_gtk_description("100% safe %s %n".to_string()),
            "100%% safe %%s %%n"
        );
    }

    #[test]
    fn node_address_accepts_port_80_http_and_still_rejects_traversal() {
        let ok = node_address("http://node.example.org:80/api", "/network/status").unwrap();
        assert_eq!(ok.as_str(), "http://node.example.org/api/network/status");
        assert!(node_address("http://node.example.org:80/api", "/../secret").is_err());
        assert!(node_address("http://node.example.org:80/api", "/%2e%2e/secret").is_err());
    }
}
