use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const STATE_FILE_NAME: &str = "app-state.json";
const MAX_STATE_BYTES: u64 = 1_048_576;
const LEGACY_PROFILE_ID: &str = "legacy-v1-profile";
const LEGACY_CREATED_AT: &str = "1970-01-01T00:00:00.000Z";

struct PersistenceLock(Mutex<()>);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
enum Currency {
    #[serde(rename = "USD")]
    Usd,
    #[serde(rename = "EUR")]
    Eur,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Network {
    Mainnet,
    Testnet,
}

impl Default for Network {
    fn default() -> Self {
        Self::Mainnet
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Light,
    Dark,
}

impl Default for Theme {
    fn default() -> Self {
        Self::Dark
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum WalletKind {
    Workspace,
    Watch,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WalletReference {
    id: String,
    name: String,
    kind: WalletKind,
    address: String,
    created_at: String,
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
    network: Network,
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacyAppState {
    version: u8,
    #[serde(default)]
    profile_name: Option<String>,
    #[serde(default)]
    network: Network,
    #[serde(default)]
    theme: Theme,
    currency: Currency,
    hide_balances: bool,
    selected_wallet_id: Option<String>,
    profiles: Vec<WalletReference>,
    contacts: Vec<Contact>,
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
        && number.parse::<u8>().is_ok_and(|value| (1..=24).contains(&value))
}

fn default_background() -> Option<String> {
    Some("roots".into())
}

fn validate_background_id(id: &str) -> bool {
    matches!(id, "roots" | "glacier" | "contours" | "stars" | "crystal" | "plain" | "aurora" | "icefall" | "frost" | "tides" | "orbit" | "halo")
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

fn validate_address(address: &str) -> bool {
    !address.is_empty()
        && address.len() <= 256
        && !address.chars().any(|c| c.is_whitespace() || c.is_control())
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
        {
            return Err("A wallet reference has invalid metadata.".into());
        }
        match wallet.kind {
            WalletKind::Workspace if !wallet.address.is_empty() => {
                return Err("A local workspace cannot have a chain address yet.".into());
            }
            WalletKind::Watch if !validate_address(&wallet.address) => {
                return Err("A watch-only reference has an invalid address.".into());
            }
            _ => {}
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
        if !validate_id(&profile.id) || !profile_ids.insert(profile.id.as_str()) {
            return Err("A user profile has an invalid or duplicate ID.".into());
        }
        if !validate_text(&profile.name, 80, false, false)
            || !validate_text(&profile.created_at, 64, false, false)
            || profile.avatar_id.as_deref().is_some_and(|id| !validate_avatar_id(id))
            || profile.background_id.as_deref().is_some_and(|id| !validate_background_id(id))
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

fn migrate_legacy(legacy: LegacyAppState) -> Result<AppState, String> {
    if legacy.version != 1 {
        return Err("Unsupported wallet metadata version.".into());
    }
    if let Some(name) = legacy.profile_name.as_deref() {
        if !validate_text(name, 80, false, false) {
            return Err("Legacy profile name is invalid.".into());
        }
    }
    validate_references(
        &legacy.profiles,
        &legacy.contacts,
        legacy.selected_wallet_id.as_deref(),
    )?;

    let should_import = legacy.profile_name.is_some()
        || !legacy.profiles.is_empty()
        || !legacy.contacts.is_empty()
        || legacy.network != Network::Mainnet
        || legacy.currency != Currency::Usd
        || legacy.hide_balances;
    let user_profiles = if should_import {
        let created_at = legacy
            .profiles
            .first()
            .map(|wallet| wallet.created_at.clone())
            .unwrap_or_else(|| LEGACY_CREATED_AT.into());
        vec![UserProfile {
            id: LEGACY_PROFILE_ID.into(),
            name: legacy
                .profile_name
                .unwrap_or_else(|| "Imported profile".into()),
            avatar_id: None,
            background_id: default_background(),
            background_motion: false,
            created_at,
            network: legacy.network,
            currency: legacy.currency,
            hide_balances: legacy.hide_balances,
            selected_wallet_id: legacy.selected_wallet_id,
            wallets: legacy.profiles,
            contacts: legacy.contacts,
        }]
    } else {
        Vec::new()
    };
    let state = AppState {
        version: 2,
        theme: legacy.theme,
        user_profiles,
    };
    validate_state(&state)?;
    Ok(state)
}

fn decode_state(data: &[u8]) -> Result<AppState, String> {
    let marker: VersionMarker = serde_json::from_slice(data)
        .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
    match marker.version {
        1 => {
            let legacy: LegacyAppState = serde_json::from_slice(data)
                .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
            migrate_legacy(legacy)
        }
        2 => {
            let state: AppState = serde_json::from_slice(data)
                .map_err(|error| format!("Wallet metadata is invalid: {error}"))?;
            validate_state(&state)?;
            Ok(state)
        }
        _ => Err("Unsupported wallet metadata version.".into()),
    }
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

#[tauri::command]
fn save_app_state(
    app: tauri::AppHandle,
    lock: tauri::State<'_, PersistenceLock>,
    state: AppState,
) -> Result<AppState, String> {
    validate_state(&state)?;
    let serialized = serde_json::to_vec_pretty(&state)
        .map_err(|error| format!("Could not encode wallet metadata: {error}"))?;
    if serialized.len() as u64 > MAX_STATE_BYTES {
        return Err("Wallet metadata is too large.".into());
    }

    let _guard = lock
        .0
        .lock()
        .map_err(|_| "Wallet metadata is busy.".to_string())?;
    let path = state_path(&app)?;
    let dir = path
        .parent()
        .ok_or("Could not find local app data directory.")?;
    fs::create_dir_all(dir)
        .map_err(|error| format!("Could not create local app data directory: {error}"))?;

    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|error| format!("Could not stage wallet metadata: {error}"))?;
    temp.write_all(&serialized)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("Could not write wallet metadata: {error}"))?;
    temp.persist(&path)
        .map_err(|error| format!("Could not save wallet metadata: {}", error.error))?;

    Ok(state)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Node requests of the SDK (`src/network.ts`), limited to the URLs that
        // `capabilities/main.json` allows. Desktop only: the browser wallet uses the page's fetch.
        .plugin(tauri_plugin_http::init())
        .manage(PersistenceLock(Mutex::new(())))
        .invoke_handler(tauri::generate_handler![load_app_state, save_app_state])
        .run(tauri::generate_context!())
        .expect("error while running IceRoot Wallet");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(id: &str) -> WalletReference {
        WalletReference {
            id: id.into(),
            name: "Workspace".into(),
            kind: WalletKind::Workspace,
            address: String::new(),
            created_at: "2026-09-25T00:00:00.000Z".into(),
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
            network: Network::Mainnet,
            currency: Currency::Usd,
            hide_balances: false,
            selected_wallet_id: None,
            wallets: Vec::new(),
            contacts: Vec::new(),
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
        let root = r#"{"version":2,"theme":"light","userProfiles":[],"mnemonic":"never persist"}"#;
        assert!(serde_json::from_str::<AppState>(root).is_err());
        let nested = r#"{"version":2,"theme":"light","userProfiles":[{"id":"p1","name":"Operator","createdAt":"2026-09-25T00:00:00.000Z","network":"mainnet","currency":"USD","hideBalances":false,"selectedWalletId":null,"wallets":[],"contacts":[],"privateKey":"never persist"}]}"#;
        assert!(serde_json::from_str::<AppState>(nested).is_err());
    }

    #[test]
    fn rejects_chain_address_on_local_workspace() {
        let mut profile = user_profile("p1");
        let mut wallet = workspace("w1");
        wallet.address = "ice1unsafe".into();
        profile.wallets.push(wallet);
        let state = AppState {
            user_profiles: vec![profile],
            ..AppState::default()
        };
        assert!(validate_state(&state).is_err());
    }

    #[test]
    fn migrates_named_v1_without_changing_original_file() {
        let legacy = r#"{"version":1,"profileName":"IceRoot Operator","network":"testnet","theme":"dark","currency":"EUR","hideBalances":true,"selectedWalletId":"w1","profiles":[{"id":"w1","name":"Watch","kind":"watch","address":"tice1abc123","createdAt":"2026-09-20T00:00:00.000Z"}],"contacts":[{"id":"c1","name":"Alex","address":"tice1friend","note":"colleague"}]}"#;
        let mut file = tempfile::NamedTempFile::new().expect("temporary file");
        file.write_all(legacy.as_bytes()).expect("write v1 fixture");
        let state = read_state(file.path()).expect("v1 state should migrate in memory");
        assert_eq!(state.version, 2);
        assert_eq!(state.theme, Theme::Dark);
        assert_eq!(state.user_profiles.len(), 1);
        let profile = &state.user_profiles[0];
        assert_eq!(profile.id, LEGACY_PROFILE_ID);
        assert_eq!(profile.name, "IceRoot Operator");
        assert!(profile.avatar_id.is_none());
        assert_eq!(profile.background_id.as_deref(), Some("roots"));
        assert!(!profile.background_motion);
        assert_eq!(profile.created_at, "2026-09-20T00:00:00.000Z");
        assert_eq!(profile.network, Network::Testnet);
        assert_eq!(profile.currency, Currency::Eur);
        assert!(profile.hide_balances);
        assert_eq!(profile.selected_wallet_id.as_deref(), Some("w1"));
        assert_eq!(profile.wallets.len(), 1);
        assert_eq!(profile.contacts.len(), 1);
        assert_eq!(fs::read_to_string(file.path()).unwrap(), legacy);
    }

    #[test]
    fn migrates_unnamed_v1_contacts_to_imported_profile() {
        let legacy = r#"{"version":1,"currency":"USD","hideBalances":false,"selectedWalletId":null,"profiles":[],"contacts":[{"id":"c1","name":"Alex","address":"ice1friend","note":""}]}"#;
        let state = decode_state(legacy.as_bytes()).expect("v1 state should migrate");
        assert_eq!(state.user_profiles.len(), 1);
        let profile = &state.user_profiles[0];
        assert_eq!(profile.id, LEGACY_PROFILE_ID);
        assert_eq!(profile.name, "Imported profile");
        assert_eq!(profile.created_at, LEGACY_CREATED_AT);
        assert_eq!(profile.contacts.len(), 1);
    }

    #[test]
    fn empty_v1_migrates_to_empty_v2() {
        let legacy = r#"{"version":1,"currency":"USD","hideBalances":false,"selectedWalletId":null,"profiles":[],"contacts":[]}"#;
        let state = decode_state(legacy.as_bytes()).expect("v1 state should migrate");
        assert_eq!(state.version, 2);
        assert_eq!(state.theme, Theme::Dark);
        assert!(state.user_profiles.is_empty());
    }

    #[test]
    fn wallet_selection_cannot_cross_user_profiles() {
        let mut first = user_profile("p1");
        first.wallets.push(workspace("w1"));
        first.selected_wallet_id = Some("w1".into());
        let mut second = user_profile("p2");
        second.selected_wallet_id = Some("w1".into());
        let mut state = AppState {
            user_profiles: vec![first, second],
            ..AppState::default()
        };
        assert!(validate_state(&state).is_err());
        state.user_profiles[1].wallets.push(workspace("w1"));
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
        let old = r#"{"version":2,"theme":"dark","userProfiles":[{"id":"p1","name":"Operator","createdAt":"2026-09-25T00:00:00.000Z","network":"testnet","currency":"EUR","hideBalances":true,"selectedWalletId":"w1","wallets":[{"id":"w1","name":"Watch","kind":"watch","address":"tice1reference","createdAt":"2026-09-20T00:00:00.000Z"}],"contacts":[{"id":"c1","name":"Alex","address":"tice1friend","note":"Keep me"}]}]}"#;
        let mut file = tempfile::NamedTempFile::new().expect("temporary file");
        file.write_all(old.as_bytes()).expect("write old v2 fixture");
        let state = read_state(file.path()).expect("old v2 should load");
        let profile = &state.user_profiles[0];
        assert_eq!(profile.avatar_id, None);
        assert_eq!(profile.background_id.as_deref(), Some("roots"));
        assert!(!profile.background_motion);
        assert_eq!(profile.network, Network::Testnet);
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

        for value in [serde_json::json!(null), serde_json::json!(0), serde_json::json!(1), serde_json::json!("true"), serde_json::json!("false"), serde_json::json!([]), serde_json::json!({})] {
            let mut invalid = serde_json::to_value(&state).expect("encode profile");
            invalid["userProfiles"][0]["backgroundMotion"] = value.clone();
            assert!(decode_state(&serde_json::to_vec(&invalid).unwrap()).is_err(), "accepted {value}");
        }
    }

    #[test]
    fn every_avatar_and_background_round_trips() {
        for index in 1..=24 {
            for background in ["roots", "glacier", "contours", "stars", "crystal", "plain", "aurora", "icefall", "frost", "tides", "orbit", "halo"] {
                let mut profile = user_profile("p1");
                profile.avatar_id = Some(format!("avatar-{index:02}"));
                profile.background_id = Some(background.into());
                let state = AppState { user_profiles: vec![profile], ..AppState::default() };
                let encoded = serde_json::to_vec(&state).expect("encode appearance");
                let decoded = decode_state(&encoded).expect("valid appearance should load");
                assert_eq!(decoded.user_profiles[0].avatar_id, Some(format!("avatar-{index:02}")));
                assert_eq!(decoded.user_profiles[0].background_id.as_deref(), Some(background));
            }
        }
    }

    #[test]
    fn appearance_rejects_invalid_ids_and_accepts_explicit_nulls() {
        for avatar in ["avatar-00", "avatar-25", "avatar-1", "avatar-+1", "../avatar-01", "https://example.com/photo.png", "", "avatar-01.png"] {
            let mut profile = user_profile("p1");
            profile.avatar_id = Some(avatar.into());
            assert!(validate_state(&AppState { user_profiles: vec![profile], ..AppState::default() }).is_err(), "accepted {avatar}");
        }
        let mut profile = user_profile("p1");
        profile.background_id = Some("unknown".into());
        assert!(validate_state(&AppState { user_profiles: vec![profile.clone()], ..AppState::default() }).is_err());
        profile.background_id = None;
        profile.avatar_id = None;
        let state = AppState { user_profiles: vec![profile], ..AppState::default() };
        let decoded = decode_state(&serde_json::to_vec(&state).unwrap()).expect("nullable appearance");
        assert!(decoded.user_profiles[0].avatar_id.is_none());
        assert!(decoded.user_profiles[0].background_id.is_none());
    }
}
