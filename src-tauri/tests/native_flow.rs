//! The wallet's native flows, driven through the plugin's own commands the way the page calls them.
//!
//! Every call below is an IPC request, `plugin:iceroot|<command>` with the JSON arguments of
//! `src/pqKeys.ts` and `src/pqSend.ts`, handled by the app's real capability file (`capabilities/main.json`),
//! the plugin's command functions and the SDK. Only the window is a mock (no display is needed). So a
//! command the page is not granted is refused here as it is in the app, and what a command returns is
//! exactly what the page would read.
//!
//! - `a_phrase_wallet_is_exported_wiped_and_restored_to_the_same_address`: offline, always runs.
//! - `live_a_valid_transfer_is_accepted_by_the_first_devnet`: sends ONE valid transfer from a public funded
//!   fixture wallet and waits for its block; runs only with `--ignored` and the environment named at the test.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    App, WebviewWindow,
};

const PASSWORD: &str = "a long test password 2026";

struct Wallet {
    // The app owns the plugin's state: dropping it wipes every key, draft and link.
    _app: App<MockRuntime>,
    window: WebviewWindow<MockRuntime>,
}

fn wallet() -> Wallet {
    let app = mock_builder()
        .plugin(tauri_plugin_iceroot::init())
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
    /// One command of the plugin, as the page calls it. The error is the plugin's `{ code, message, ... }`.
    fn call(&self, command: &str, args: Value) -> Result<Value, Value> {
        let request = InvokeRequest {
            cmd: format!("plugin:iceroot|{command}"),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().expect("url"),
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
}

fn profile(
    relay: &str,
    indexer: Option<&str>,
    chain_id: Option<&str>,
    genesis: Option<&str>,
) -> String {
    let mut chain = serde_json::Map::new();
    if let Some(id) = chain_id {
        chain.insert("chainId".into(), json!(id));
    }
    if let Some(hash) = genesis {
        chain.insert("genesisHash".into(), json!(hash));
    }
    let mut api = json!({ "relays": [relay] });
    if let Some(url) = indexer {
        api["indexer"] = json!(url);
    }
    json!({ "id": "wallet", "backend": "iceroot", "api": api, "chain": chain, "keyScheme": "slip10-mldsa65" }).to_string()
}

/// The keystore of `phrase` at the desktop preset, as the wallet seals it (`sealWallet`): hex and text form.
fn seal(wallet: &Wallet, profile: &str, phrase: &str) -> (String, String, String) {
    let derived = wallet.ok(
        "id_key_from_phrase",
        json!({ "profile": profile, "phrase": bytes(phrase), "account": 0, "index": 0 }),
    );
    wallet.ok("id_key_release", json!({ "key": derived["key"] }));
    let hex = wallet
        .ok("keystore_encrypt", json!({ "phrase": bytes(phrase), "password": bytes(PASSWORD), "params": json!({ "memoryKib": 262144, "iterations": 3, "parallelism": 4 }).to_string() }))
        .as_str().expect("hex").to_owned();
    let text = wallet
        .ok("keystore_armor", json!({ "keystore": hex }))
        .as_str()
        .expect("text")
        .to_owned();
    (
        derived["address"].as_str().expect("address").to_owned(),
        hex,
        text,
    )
}

#[test]
fn a_phrase_wallet_is_exported_wiped_and_restored_to_the_same_address() {
    let profile = profile("http://127.0.0.1:1/api", None, None, None);
    let first = wallet();
    let phrase = first
        .ok("phrase_generate", json!({}))
        .as_str()
        .expect("phrase")
        .to_owned();
    assert_eq!(phrase.split(' ').count(), 24);
    let check: Value = serde_json::from_str(
        first
            .ok("phrase_check", json!({ "text": bytes(&phrase) }))
            .as_str()
            .expect("json"),
    )
    .expect("check");
    assert_eq!(check["ok"], json!(true));

    // Create: seal at the desktop preset; the keystore opens to the phrase's own address.
    let (address, hex, text) = seal(&first, &profile, &phrase);
    assert!(address.starts_with("tice1"), "{address}");
    assert!(text.starts_with("irks:"));
    let inspected: Value = serde_json::from_str(
        first
            .ok("keystore_inspect", json!({ "keystore": hex }))
            .as_str()
            .expect("json"),
    )
    .expect("header");
    assert_eq!(
        (
            inspected["memoryKib"].as_u64(),
            inspected["iterations"].as_u64(),
            inspected["parallelism"].as_u64()
        ),
        (Some(262144), Some(3), Some(4))
    );
    assert_eq!(inspected["payloadKind"], "bip39-entropy");
    let opened = first.ok("id_key_unlock", json!({ "profile": profile, "keystore": hex, "password": bytes(PASSWORD), "account": 0, "index": 0, "maxMemoryKib": 262144 }));
    assert_eq!(opened["address"], json!(address));
    let public_key = opened["publicKey"].clone();

    // No answer carries the phrase, the password or a key: only handles, addresses, public keys, text.
    for answer in [&opened, &inspected] {
        let shown = answer.to_string();
        assert!(
            !shown.contains(&phrase) && !shown.contains(PASSWORD),
            "a secret in an answer"
        );
    }

    // A wrong password is refused with the SDK's stable code, and the same account is not opened.
    let wrong = first.call("id_key_unlock", json!({ "profile": profile, "keystore": hex, "password": bytes("not the password at all"), "account": 0, "index": 0, "maxMemoryKib": 262144 })).expect_err("a wrong password opens nothing");
    assert_eq!(wrong["code"], "WrongPasswordOrCorrupt", "{wrong}");
    assert!(!wrong.to_string().contains(PASSWORD));

    // Export: the web preset, same password (what another wallet opens).
    let moved = first.ok("keystore_reencrypt", json!({ "keystore": hex, "password": bytes(PASSWORD), "params": json!({ "memoryKib": 65536, "iterations": 4, "parallelism": 4 }).to_string(), "maxMemoryKib": 262144 }));
    let exported = first
        .ok("keystore_armor", json!({ "keystore": moved }))
        .as_str()
        .expect("text")
        .to_owned();
    assert_ne!(exported, text);

    // Wipe: the app, with every key and handle it held, is dropped.
    drop(first);

    // Restore in a fresh app from the exported file: the same address and public key.
    let second = wallet();
    let from_export = second
        .ok("keystore_dearmor", json!({ "text": exported }))
        .as_str()
        .expect("hex")
        .to_owned();
    let header: Value = serde_json::from_str(
        second
            .ok("keystore_inspect", json!({ "keystore": from_export }))
            .as_str()
            .expect("json"),
    )
    .expect("header");
    assert_eq!(
        (header["memoryKib"].as_u64(), header["iterations"].as_u64()),
        (Some(65536), Some(4)),
        "the export is at the web preset"
    );
    let restored = second.ok("id_key_unlock", json!({ "profile": profile, "keystore": from_export, "password": bytes(PASSWORD), "account": 0, "index": 0, "maxMemoryKib": 262144 }));
    assert_eq!(
        restored["address"],
        json!(address),
        "the restored wallet has the same address"
    );
    assert_eq!(restored["publicKey"], public_key);

    // And from the recovery phrase alone (the backup the holder wrote down).
    let from_phrase = second.ok(
        "id_key_from_phrase",
        json!({ "profile": profile, "phrase": bytes(&phrase), "account": 0, "index": 0 }),
    );
    assert_eq!(from_phrase["address"], json!(address));

    // The original desktop keystore text opens too, after the wipe.
    let again = second
        .ok("keystore_dearmor", json!({ "text": text }))
        .as_str()
        .expect("hex")
        .to_owned();
    let reopened = second.ok("id_key_unlock", json!({ "profile": profile, "keystore": again, "password": bytes(PASSWORD), "account": 0, "index": 0, "maxMemoryKib": 262144 }));
    assert_eq!(reopened["address"], json!(address));

    // The grants are exactly the capability's: a command outside it is refused as in the app.
    let refused = second
        .call(
            "id_key_info",
            json!({ "key": restored["key"], "hrp": "tice" }),
        )
        .expect_err("not granted");
    assert!(refused.to_string().contains("not allowed"), "{refused}");
}

/// A plain HTTP POST to a loopback node (no TLS, no proxy), the JSON answer.
fn post(base: &str, route: &str, body: &Value) -> Value {
    let host = base
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .trim_end_matches("/api");
    let payload = body.to_string();
    let mut stream = TcpStream::connect(host).expect("the node answers");
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .expect("timeout");
    write!(stream, "POST /api{route} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len()).expect("send");
    let mut raw = String::new();
    stream.read_to_string(&mut raw).expect("read");
    let (_, body) = raw.split_once("\r\n\r\n").expect("an HTTP answer");
    // A chunked answer has size lines between the parts: take the JSON between the first brace and the last.
    let start = body.find('{').expect("json");
    let end = body.rfind('}').expect("json");
    serde_json::from_str(&body[start..=end]).expect("json")
}

/// Sends one VALID transfer on the first devnet from a public funded fixture wallet, through the plugin's
/// commands, and waits until the indexer lists it in a block.
///
/// Environment: `ICEROOT_RELAY` (the relay's API URL), `ICEROOT_INDEXER` (the indexer's API URL),
/// `ICEROOT_FUNDED_PHRASE_FILE` (the public fixture phrase), `ICEROOT_FUNDED_INDEX` (its funded address
/// index) and `ICEROOT_FUNDED_ADDRESS` (the address that index must give). The wallet is sealed and
/// opened from its keystore first, as the screens do.
#[test]
#[ignore = "needs the first devnet: see the doc comment"]
fn live_a_valid_transfer_is_accepted_by_the_first_devnet() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    let (relay, indexer) = (env("ICEROOT_RELAY"), env("ICEROOT_INDEXER"));
    let phrase = std::fs::read_to_string(env("ICEROOT_FUNDED_PHRASE_FILE"))
        .expect("phrase file")
        .trim()
        .to_owned();
    let index: u32 = env("ICEROOT_FUNDED_INDEX").parse().expect("index");
    let expected = env("ICEROOT_FUNDED_ADDRESS");

    let network = json!({ "network_identifier": { "blockchain": "iceroot", "network": "devnet" } });
    let configuration = post(&relay, "/network/configuration", &network);
    let chain_id = configuration["chain_id"].to_string();
    let genesis = post(&indexer, "/indexer/status", &network)["genesis_hash"]
        .as_str()
        .expect("genesis")
        .to_owned();
    let profile = profile(&relay, Some(&indexer), Some(&chain_id), Some(&genesis));

    let w = wallet();
    // The funded wallet's keystore: seal the fixture phrase, then open the funded index from it.
    let hex = w.ok("keystore_encrypt", json!({ "phrase": bytes(&phrase), "password": bytes(PASSWORD), "params": json!({ "memoryKib": 262144, "iterations": 3, "parallelism": 4 }).to_string() })).as_str().expect("hex").to_owned();
    let key = w.ok("id_key_unlock", json!({ "profile": profile, "keystore": hex, "password": bytes(PASSWORD), "account": 0, "index": index, "maxMemoryKib": 262144 }));
    assert_eq!(
        key["address"],
        json!(expected),
        "the fixture phrase does not give the funded address"
    );

    // A fresh recipient: a new phrase's first address (natively made, never funded before).
    let other = w
        .ok("phrase_generate", json!({}))
        .as_str()
        .expect("phrase")
        .to_owned();
    let recipient = w.ok(
        "id_key_from_phrase",
        json!({ "profile": profile, "phrase": bytes(&other), "account": 0, "index": 0 }),
    );
    let recipient_address = recipient["address"].as_str().expect("address").to_owned();
    w.ok("id_key_release", json!({ "key": recipient["key"] }));

    let link = w.ok("id_link_open", json!({ "profile": profile }));
    // 1 ROOT, typed as the screen takes it and parsed by the SDK.
    let amount = w.ok("id_amount_parse", json!({ "text": "1" }));
    assert_eq!(amount["display"], "1");
    let outputs =
        json!([{ "address": recipient_address, "amount": amount["baseUnits"] }]).to_string();
    let draft = w.ok("id_draft_transfer", json!({ "link": link["link"], "key": key["key"], "outputs": outputs, "memo": "native flow test" }));
    let preview: Value =
        serde_json::from_str(draft["preview"].as_str().expect("preview")).expect("preview json");
    assert_eq!(preview["kind"], "transfer");
    assert_eq!(preview["sender"], json!(expected));
    assert_eq!(
        preview["operation"]["outputs"][0]["address"],
        json!(recipient_address)
    );
    assert_eq!(
        preview["operation"]["outputs"][0]["amount"],
        amount["baseUnits"]
    );
    assert_eq!(preview["memo"], "native flow test");
    assert_eq!(preview["chainId"], json!(chain_id));

    let signed = w.ok("id_draft_sign", json!({ "draft": draft["draft"] }));
    assert_eq!(
        signed["id"], preview["id"],
        "the signed transaction is the previewed one"
    );
    let sent = w.ok("id_signed_submit", json!({ "signed": signed["signed"] }));
    assert_eq!(sent["id"], preview["id"]);
    assert_eq!(sent["broadcast"], json!(true));
    let id = sent["id"].as_str().expect("id").to_owned();

    // The recipient's history lists it in a block.
    let deadline = Instant::now() + Duration::from_secs(120);
    let block = loop {
        let history = post(
            &indexer,
            "/search/transactions",
            &json!({ "network_identifier": network["network_identifier"], "address": recipient_address, "offset": 0, "limit": 10 }),
        );
        let found = history.to_string().contains(&id);
        if found {
            let rows = history["transactions"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let row = rows
                .iter()
                .find(|row| row.to_string().contains(&id))
                .expect("the row");
            break row["block_identifier"]["index"].clone();
        }
        assert!(
            Instant::now() < deadline,
            "the transaction {id} was not in a block within 120 s"
        );
        std::thread::sleep(Duration::from_secs(4));
    };
    println!("LIVE tx {id} block {block} sender {expected} recipient {recipient_address}");
    w.ok("id_link_close", json!({ "link": link["link"] }));
}
