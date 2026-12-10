//! A validator's registration and resignation, driven through the plugin's own commands the way the page
//! calls them (`plugin:iceroot|<command>`, the app's real capability file), against a relay that answers from
//! recorded replies. The key files go to a folder of the test's own (the app source names it; no page can).
//!
//! What this holds in CI, without the node's binary:
//! - the files do not exist while the keys are only made and the registration is only previewed;
//! - a registration cannot be signed before its files were saved (`KeyFilesNotSaved`), and the signed
//!   registration (its signatures and both proofs of possession are verified by the plugin when it signs)
//!   is what the preview said;
//! - the two files are 146 bytes, private to their user (mode 0600 on Unix; on Windows one protected,
//!   not inherited access-list entry for the current user, read back with `icacls`), version 1 of the
//!   key file format at the default cost (256 MiB, 3 passes), and their headers name the key ids the
//!   page was shown;
//! - an existing file is never overwritten, and the files exist and open before the relay is asked to take
//!   the transaction;
//! - nothing in an answer is a seed or the passphrase.
//!
//! `live_the_real_node_opens_the_key_files` (Unix; run with `--ignored`) feeds files the wallet wrote to the
//! node's own `heartwood key inspect --unlock --passphrase-file`.

#![cfg(any(unix, windows))]

use std::io::{Read, Write};
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    App, WebviewWindow,
};

/// `tauri://localhost` everywhere but on Windows, where the webview serves the pages from
/// `http://tauri.localhost` (the navigation rule in `src/lib.rs`; the same as in `native_flow.rs`).
#[cfg(unix)]
const PAGE_ORIGIN: &str = "tauri://localhost";
#[cfg(not(unix))]
const PAGE_ORIGIN: &str = "http://tauri.localhost";
const PASSWORD: &str = "a long test password 2026";
const PASSPHRASE: &str = "correct horse battery staple";
const PROFILE_ID: &str = "profile-1";
const GENESIS: &str = "6c682c47c636de7d1f89ec1ee80caa9b669a260ecff1e40c0f63c7d7fc2f46f0";
const CONFIGURATION: &str = include_str!(
    "../../vendor/iceroot-sdk/crates/tauri-plugin-iceroot/src/testdata/configuration.json"
);
const FEES: &str =
    include_str!("../../vendor/iceroot-sdk/crates/tauri-plugin-iceroot/src/testdata/fees.json");

/// The key file format of `heartwood-keystore` (docs/keystore-format.md), read here by hand so that this
/// test needs no crate of the node: magic, version, kind, KDF id, AEAD id, reserved, memory KiB, passes, lanes,
/// salt, nonce, key id, then the sealed seed and its tag.
const FILE_LEN: usize = 146;
const KEY_ID_AT: usize = 66;

/// The app's profile source: the saved profiles, and the folder this test wants the key files in.
struct Source {
    inner: iceroot_wallet_lib::SavedProfiles,
    folder: PathBuf,
}

impl tauri_plugin_iceroot::ProfileSource for Source {
    fn profile(&self, data_dir: Option<&Path>, id: &str) -> Option<String> {
        self.inner.profile(data_dir, id)
    }
    fn on_session_end(&self) {
        self.inner.on_session_end();
    }
    fn validator_keys_folder(&self) -> Option<PathBuf> {
        Some(self.folder.clone())
    }
}

struct Wallet {
    _app: App<MockRuntime>,
    window: WebviewWindow<MockRuntime>,
}

fn wallet(dir: &Path, folder: &Path, relay: &str) -> Wallet {
    let state = json!({
        "version": 2, "theme": "dark",
        "userProfiles": [{
            "id": PROFILE_ID, "name": "Test", "createdAt": "2026-12-10T00:00:00.000Z",
            "network": { "kind": "custom", "relay": relay, "chainId": "27668", "nethash": GENESIS },
            "currency": "USD", "hideBalances": false, "selectedWalletId": null, "wallets": [], "contacts": []
        }]
    });
    std::fs::write(dir.join("app-state.json"), state.to_string()).expect("the saved state");
    let source = Source {
        inner: iceroot_wallet_lib::SavedProfiles::in_dir(dir.to_path_buf()),
        folder: folder.to_path_buf(),
    };
    let app = mock_builder()
        .plugin(tauri_plugin_iceroot::init_with_source(source))
        .build(tauri::generate_context!())
        .expect("the app builds with the real capability file");
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("the main window");
    Wallet { _app: app, window }
}

fn bytes(text: &str) -> Value {
    json!(text.as_bytes())
}

impl Wallet {
    fn call(&self, command: &str, args: Value) -> Result<Value, Value> {
        let request = InvokeRequest {
            cmd: format!("plugin:iceroot|{command}"),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: PAGE_ORIGIN.parse().expect("url"),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        get_ipc_response(&self.window, request)
            .map(|body| body.deserialize::<Value>().expect("a JSON answer"))
    }

    fn ok(&self, command: &str, args: Value) -> Value {
        self.call(command, args)
            .unwrap_or_else(|error| panic!("{command} refused: {error}"))
    }

    /// A new wallet, sealed and opened: its key handle and its address.
    fn open_wallet(&self) -> (Value, String) {
        let held = self.ok("wallet_phrase_new", json!({}));
        let sealed = self.ok(
            "wallet_seal_new",
            json!({ "profile": PROFILE_ID, "phrase": held, "password": bytes(PASSWORD) }),
        );
        let address = sealed["address"].as_str().expect("address").to_owned();
        let opened = self.ok(
            "wallet_unlock",
            json!({ "profile": PROFILE_ID, "keystore": sealed["keystore"], "password": bytes(PASSWORD), "index": 0, "address": address }),
        );
        (opened["key"].clone(), address)
    }
}

/// A relay on a loopback port that answers what a link and a draft read, and what the submit route is asked.
/// When it is asked to take a transaction it first records the sizes of `watched` files, so a test can say
/// what existed at the moment of the send.
struct Relay {
    url: String,
    stop: Arc<AtomicBool>,
    seen: Arc<Mutex<Vec<String>>>,
    files_at_submit: Arc<Mutex<Option<Vec<Option<u64>>>>>,
    /// The id the relay admits on `/transaction/submit`; the test names it once it has signed.
    accept: Arc<Mutex<String>>,
}

impl Relay {
    fn start(watched: Vec<PathBuf>) -> Relay {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        listener.set_nonblocking(true).expect("nonblocking");
        let url = format!("http://{}/api", listener.local_addr().expect("addr"));
        let stop = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let files_at_submit = Arc::new(Mutex::new(None));
        let accept = Arc::new(Mutex::new(String::new()));
        let (s, v, f, a) = (
            stop.clone(),
            seen.clone(),
            files_at_submit.clone(),
            accept.clone(),
        );
        std::thread::spawn(move || {
            while !s.load(Ordering::SeqCst) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).expect("blocking");
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .expect("timeout");
                let mut data = Vec::new();
                let mut chunk = [0u8; 8192];
                let body = loop {
                    let Ok(read) = stream.read(&mut chunk) else {
                        break String::new();
                    };
                    data.extend_from_slice(&chunk[..read]);
                    let text = String::from_utf8_lossy(&data).into_owned();
                    if let Some((head, rest)) = text.split_once("\r\n\r\n") {
                        let length = head
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|n| n.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if rest.len() >= length || read == 0 {
                            break rest.to_owned();
                        }
                    } else if read == 0 {
                        break String::new();
                    }
                };
                let head = String::from_utf8_lossy(&data).into_owned();
                let path = head
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .trim_start_matches("/api")
                    .to_owned();
                v.lock().expect("lock").push(path.clone());
                let request: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                let (status, reply) = match path.as_str() {
                    "/network/list" => (200, json!({"network_identifiers":[{"blockchain":"iceroot","network":"devnet"}]}).to_string()),
                    "/network/configuration" => (200, CONFIGURATION.to_owned()),
                    "/network/fees" => (200, FEES.to_owned()),
                    "/account/details" => {
                        let address = request["account_identifier"]["address"].as_str().unwrap_or_default();
                        (200, json!({
                            "block_identifier": {"index": 937, "hash": "7ca894f1230e48a7d342b5d96bbc25b7ac11138e5940d6c2c03317943067c7c8"},
                            "timestamp": 1795949269000_u64, "address": address, "exists": true,
                            "nonce": "4", "mempool_nonce": "6",
                            "authentication": {"state": "key", "key_id": "7fda9c98370a1c40b337eba160af804c2597ee9e4b1c6398d00603f9e96bdc17"},
                            "ever_validator": false
                        }).to_string())
                    }
                    "/transaction/submit" => {
                        *f.lock().expect("lock") = Some(
                            watched.iter().map(|path| std::fs::metadata(path).ok().map(|meta| meta.len())).collect(),
                        );
                        let id = a.lock().expect("lock").clone();
                        (200, json!({"accepted": [{"hash": id}], "broadcast": [{"hash": id}], "excess": [], "invalid": []}).to_string())
                    }
                    _ => (404, "{}".to_owned()),
                };
                let text = match status {
                    200 => "OK",
                    404 => "Not Found",
                    _ => "Unprocessable Entity",
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} {text}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                    reply.len()
                );
            }
        });
        Relay {
            url,
            stop,
            seen,
            files_at_submit,
            accept,
        }
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

fn names(folder: &Path) -> Vec<String> {
    let mut found: Vec<String> = std::fs::read_dir(folder)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    found.sort();
    found
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The folder or file is private to its user: mode 0700 or 0600 on Unix.
#[cfg(unix)]
fn assert_private(path: &Path, folder: bool) {
    let mode = std::fs::metadata(path)
        .expect("the key file or folder")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(
        mode,
        if folder { 0o700 } else { 0o600 },
        "{path:?} is private to its user"
    );
}

/// The folder or file is private to its user on Windows: `icacls` lists one entry, for the current
/// user, full control, not inherited (a folder's passes on to what is made in it).
#[cfg(windows)]
fn assert_private(path: &Path, folder: bool) {
    let output = std::process::Command::new("icacls")
        .arg(path)
        .output()
        .expect("icacls runs");
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    println!("icacls {}:\n{text}", path.display());
    let rest = text.replace(path.to_string_lossy().as_ref(), "");
    let entries: Vec<&str> = rest
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("Successfully processed"))
        .collect();
    assert_eq!(entries.len(), 1, "{path:?} has one access entry: {text}");
    let user = std::env::var("USERNAME").expect("USERNAME");
    let expected = if folder { ":(OI)(CI)(F)" } else { ":(F)" };
    assert!(
        entries[0].contains(&format!("\\{user}{expected}")),
        "{path:?} is for {user} only, full control, not inherited: {text}"
    );
    assert!(
        !entries[0].contains("(I)"),
        "{path:?} inherits nothing: {text}"
    );
}

/// Checks one key file by hand: its length, access, header fields, and the key id its header holds.
fn check_file(path: &Path, key_id: &str) {
    let meta = std::fs::metadata(path).expect("the key file");
    assert_eq!(
        meta.len(),
        FILE_LEN as u64,
        "{path:?} is a version 1 key file"
    );
    assert_private(path, false);
    let raw = std::fs::read(path).expect("read");
    assert_eq!(&raw[..8], b"HWKEYSTR");
    assert_eq!(u16::from_be_bytes([raw[8], raw[9]]), 1, "version 1");
    // The default cost of `heartwood key new`: 256 MiB, 3 passes, 1 lane.
    let word = |at: usize| u32::from_be_bytes([raw[at], raw[at + 1], raw[at + 2], raw[at + 3]]);
    assert_eq!((word(14), word(18), word(22)), (256 * 1024, 3, 1));
    assert_eq!(
        hex(&raw[KEY_ID_AT..KEY_ID_AT + 32]),
        key_id,
        "the header names the key the page was shown"
    );
}

fn preview(draft: &Value) -> Value {
    serde_json::from_str(draft["preview"].as_str().expect("preview")).expect("preview json")
}

#[test]
fn a_registration_is_signed_only_after_its_key_files_were_saved_and_sent_only_after_they_exist() {
    let data = tempfile::tempdir().expect("a data directory");
    let home = tempfile::tempdir().expect("a folder");
    let folder = home.path().join("iceroot-validator-keys");
    let consensus_file = folder.join("alder-consensus.key");
    let node_file = folder.join("alder-node.key");
    let relay = Relay::start(vec![consensus_file.clone(), node_file.clone()]);
    let w = wallet(data.path(), &folder, &relay.url);
    let (key, address) = w.open_wallet();
    let link = w.ok("id_link_open", json!({ "profile": PROFILE_ID }));

    // The passphrase is typed twice and has the keystore's rule; a refusal makes no key and no file.
    for (passphrase, again, code) in [
        (PASSPHRASE, "another passphrase here", "PassphrasesDiffer"),
        ("short", "short", "PassphraseLength"),
    ] {
        let refused = w
            .call(
                "id_validator_keys_new",
                json!({ "passphrase": bytes(passphrase), "again": bytes(again), "label": "alder" }),
            )
            .expect_err("refused");
        assert_eq!(refused["code"], code, "{refused}");
    }
    let bad_label = w
        .call("id_validator_keys_new", json!({ "passphrase": bytes(PASSPHRASE), "again": bytes(PASSPHRASE), "label": "../etc" }))
        .expect_err("a label that is not a validator name");
    assert_eq!(bad_label["code"], "InvalidArgument", "{bad_label}");
    assert!(names(&folder).is_empty(), "nothing is written by a refusal");

    // The keys are made natively. The answer names public things only, and nothing is on disk yet.
    let made = w.ok(
        "id_validator_keys_new",
        json!({ "passphrase": bytes(PASSPHRASE), "again": bytes(PASSPHRASE), "label": "alder" }),
    );
    let consensus_id = made["consensusKeyId"].as_str().expect("id").to_owned();
    let node_id = made["nodeKeyId"].as_str().expect("id").to_owned();
    assert_eq!(consensus_id.len(), 64);
    assert_ne!(consensus_id, node_id, "two different keys");
    assert_eq!(made["nodeId"].as_str().expect("node id").len(), 64);
    assert_eq!(
        made["consensusFile"],
        json!(consensus_file.to_string_lossy())
    );
    assert_eq!(made["nodeFile"], json!(node_file.to_string_lossy()));
    assert!(!made.to_string().contains(PASSPHRASE));
    assert!(names(&folder).is_empty(), "making the keys writes nothing");

    // The registration is built with each key's proof for this account; the preview names the keys.
    let draft = w.ok(
        "id_draft_validator_register_files",
        json!({ "link": link["link"], "key": key, "keys": made["keys"], "name": "alder" }),
    );
    let shown = preview(&draft);
    assert_eq!(shown["kind"], "validator-register");
    assert_eq!(shown["sender"], json!(address));
    assert_eq!(
        shown["operation"],
        json!({ "name": "alder", "consensusKeyId": consensus_id, "nodeKeyId": node_id })
    );
    assert!(names(&folder).is_empty(), "previewing writes nothing");

    // Not signed before the files are saved.
    let early = w
        .call("id_draft_sign", json!({ "draft": draft["draft"] }))
        .expect_err("refused");
    assert_eq!(early["code"], "KeyFilesNotSaved", "{early}");
    assert!(names(&folder).is_empty());
    assert!(!relay
        .seen
        .lock()
        .expect("lock")
        .contains(&"/transaction/submit".to_owned()));

    // Saving writes both files, reads them again, opens them with the passphrase and compares the keys.
    let saved = w.ok("id_validator_keys_save", json!({ "keys": made["keys"] }));
    assert_eq!(saved["consensusKeyId"], json!(consensus_id));
    assert_eq!(saved["nodeKeyId"], json!(node_id));
    assert_eq!(names(&folder), ["alder-consensus.key", "alder-node.key"]);
    assert_private(&folder, true);
    check_file(&consensus_file, &consensus_id);
    check_file(&node_file, &node_id);
    let before = (
        std::fs::read(&consensus_file).expect("read"),
        std::fs::read(&node_file).expect("read"),
    );

    // Saving again checks the same files again and does not rewrite them.
    w.ok("id_validator_keys_save", json!({ "keys": made["keys"] }));
    assert_eq!(
        before,
        (
            std::fs::read(&consensus_file).expect("read"),
            std::fs::read(&node_file).expect("read")
        )
    );

    // A new pair of the same name is refused, and the files are untouched: nothing is overwritten.
    let again = w
        .call("id_validator_keys_new", json!({ "passphrase": bytes(PASSPHRASE), "again": bytes(PASSPHRASE), "label": "alder" }))
        .expect_err("existing files are not overwritten");
    assert_eq!(again["code"], "KeyFileExists", "{again}");
    assert_eq!(
        before,
        (
            std::fs::read(&consensus_file).expect("read"),
            std::fs::read(&node_file).expect("read")
        )
    );

    // Now the registration signs; the plugin verifies both proofs and the signatures and reads the signed
    // bytes back against the preview, so the id is the previewed one.
    let signed = w.ok("id_draft_sign", json!({ "draft": draft["draft"] }));
    assert_eq!(signed["id"], shown["id"]);
    let summary = signed["summary"].to_string();
    assert!(!summary.contains(PASSPHRASE));
    assert!(
        relay.files_at_submit.lock().expect("lock").is_none(),
        "nothing was sent yet"
    );
    *relay.accept.lock().expect("lock") = signed["id"].as_str().expect("id").to_owned();
    let sent = w.ok("id_signed_submit", json!({ "signed": signed["signed"] }));
    assert_eq!(sent["id"], shown["id"]);

    // At the moment the relay was asked to take the transaction both files existed, whole.
    let at_submit = relay
        .files_at_submit
        .lock()
        .expect("lock")
        .clone()
        .expect("the relay was asked");
    assert_eq!(
        at_submit,
        vec![Some(FILE_LEN as u64), Some(FILE_LEN as u64)]
    );
}

#[test]
fn a_registration_whose_files_cannot_be_written_is_never_signed_and_leaves_nothing() {
    let data = tempfile::tempdir().expect("a data directory");
    let home = tempfile::tempdir().expect("a folder");
    let folder = home.path().join("iceroot-validator-keys");
    let relay = Relay::start(vec![]);
    let w = wallet(data.path(), &folder, &relay.url);
    let (key, _) = w.open_wallet();
    let link = w.ok("id_link_open", json!({ "profile": PROFILE_ID }));
    let made = w.ok(
        "id_validator_keys_new",
        json!({ "passphrase": bytes(PASSPHRASE), "again": bytes(PASSPHRASE), "label": "maple" }),
    );
    let draft = w.ok(
        "id_draft_validator_register_files",
        json!({ "link": link["link"], "key": key, "keys": made["keys"], "name": "maple" }),
    );
    // A file of the same name appears between the review and the confirmation: the save refuses and
    // writes neither file, and the registration cannot be signed.
    std::fs::create_dir_all(&folder).expect("folder");
    std::fs::write(folder.join("maple-node.key"), b"not a key file").expect("blocker");
    let refused = w
        .call("id_validator_keys_save", json!({ "keys": made["keys"] }))
        .expect_err("refused");
    assert_eq!(refused["code"], "KeyFileExists", "{refused}");
    assert_eq!(
        names(&folder),
        ["maple-node.key"],
        "the other file was not written"
    );
    assert_eq!(
        std::fs::read(folder.join("maple-node.key")).expect("read"),
        b"not a key file"
    );
    let unsigned = w
        .call("id_draft_sign", json!({ "draft": draft["draft"] }))
        .expect_err("refused");
    assert_eq!(unsigned["code"], "KeyFilesNotSaved", "{unsigned}");
    assert!(!relay
        .seen
        .lock()
        .expect("lock")
        .contains(&"/transaction/submit".to_owned()));

    // Releasing the keys drops them and the drafts that need their files.
    w.ok("id_validator_keys_release", json!({ "keys": made["keys"] }));
    assert!(w
        .call("id_validator_keys_save", json!({ "keys": made["keys"] }))
        .is_err());
    assert!(w
        .call("id_draft_sign", json!({ "draft": draft["draft"] }))
        .is_err());
}

#[test]
fn a_resignation_and_its_revocation_are_previewed_and_signed_with_no_key_files() {
    let data = tempfile::tempdir().expect("a data directory");
    let home = tempfile::tempdir().expect("a folder");
    let folder = home.path().join("iceroot-validator-keys");
    let relay = Relay::start(vec![]);
    let w = wallet(data.path(), &folder, &relay.url);
    let (key, address) = w.open_wallet();
    let link = w.ok("id_link_open", json!({ "profile": PROFILE_ID }));
    for kind in ["temporary", "permanent", "revoke"] {
        let draft = w.ok(
            "id_draft_validator_resign",
            json!({ "link": link["link"], "key": key, "kind": kind }),
        );
        let shown = preview(&draft);
        assert_eq!(shown["kind"], "validator-resign");
        assert_eq!(shown["sender"], json!(address));
        assert_eq!(shown["operation"], json!({ "resign": kind }));
        assert_eq!(shown["fee"], "0", "a resignation's fee floor is 0");
        let signed = w.ok("id_draft_sign", json!({ "draft": draft["draft"] }));
        assert_eq!(signed["id"], shown["id"]);
        w.ok("id_signed_release", json!({ "signed": signed["signed"] }));
    }
    let unknown = w
        .call(
            "id_draft_validator_resign",
            json!({ "link": link["link"], "key": key, "kind": "forever" }),
        )
        .expect_err("an unknown kind");
    assert!(unknown["code"].is_string(), "{unknown}");
    assert!(names(&folder).is_empty());
}

/// Feeds the files the wallet wrote to the node's own `heartwood key inspect --unlock --passphrase-file`.
///
/// Environment: `HEARTWOOD_BIN`, the node's binary (`v0.1.0-testnet.2`, its SHA-256 checked by the caller).
/// The passphrase is handed over as the node asks for it in a script: a private file (mode 0600) named by
/// `--passphrase-file`, never an argument or the environment.
#[cfg(unix)]
#[test]
#[ignore = "needs the node's binary: set HEARTWOOD_BIN"]
fn live_the_real_node_opens_the_key_files() {
    let binary = std::env::var("HEARTWOOD_BIN").expect("HEARTWOOD_BIN names the node's binary");
    let data = tempfile::tempdir().expect("a data directory");
    let home = tempfile::tempdir().expect("a folder");
    let folder = home.path().join("iceroot-validator-keys");
    let relay = Relay::start(vec![]);
    let w = wallet(data.path(), &folder, &relay.url);
    let made = w.ok(
        "id_validator_keys_new",
        json!({ "passphrase": bytes(PASSPHRASE), "again": bytes(PASSPHRASE), "label": "alder" }),
    );
    w.ok("id_validator_keys_save", json!({ "keys": made["keys"] }));
    let passphrase_file = home.path().join("passphrase");
    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&passphrase_file)
            .expect("a private file");
        file.write_all(PASSPHRASE.as_bytes()).expect("write");
    }
    for (file, id) in [
        ("alder-consensus.key", &made["consensusKeyId"]),
        ("alder-node.key", &made["nodeKeyId"]),
    ] {
        let output = std::process::Command::new(&binary)
            .args(["key", "inspect"])
            .arg(folder.join(file))
            .args(["--unlock", "--passphrase-file"])
            .arg(&passphrase_file)
            .output()
            .expect("the node's binary runs");
        let text = String::from_utf8_lossy(&output.stdout).into_owned()
            + &String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{file}: {text}");
        assert!(
            text.contains(id.as_str().expect("id")),
            "{file}: the node names the key id {id}: {text}"
        );
        assert!(!text.contains(PASSPHRASE));
        let summary: Vec<&str> = text
            .lines()
            .filter(|line| {
                line.starts_with("key kind")
                    || line.starts_with("key derivation")
                    || line.starts_with("key id")
            })
            .collect();
        println!("{file}: {}", summary.join("; "));
    }
}
