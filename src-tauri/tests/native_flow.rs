//! The wallet's native flows, driven through the plugin's own commands the way the page calls them.
//!
//! Every call below is an IPC request, `plugin:iceroot|<command>` with the JSON arguments of
//! `src/pqKeys.ts` and `src/pqSend.ts`, handled by the app's real capability file (`capabilities/main.json`),
//! the plugin's command functions, the SDK and the app's own saved profiles (`SavedProfiles`, reading a
//! real `app-state.json`: the page names a profile by id and never sends a relay or a chain pin). Only the
//! window is a mock (no display is needed). So a command the page is not granted is refused here as it is
//! in the app, and what a command returns is exactly what the page would read.
//!
//! - `a_phrase_wallet_is_sealed_exported_wiped_and_restored_to_the_same_address`: offline, always runs.
//! - `live_a_valid_transfer_is_accepted_by_the_first_devnet`: sends ONE valid transfer from a public funded
//!   fixture wallet and waits for its block; runs only with `--ignored` and the environment named at the test.

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    App, WebviewWindow,
};

/// The origin the page is served from. A plugin command is granted only to the app's own pages: that is
/// `tauri://localhost` everywhere but on Windows, where the webview treats a custom scheme as a remote
/// site and serves the pages from `http://tauri.localhost` (the navigation rule in `src/lib.rs`).
#[cfg(unix)]
const PAGE_ORIGIN: &str = "tauri://localhost";
#[cfg(not(unix))]
const PAGE_ORIGIN: &str = "http://tauri.localhost";

const PASSWORD: &str = "a long test password 2026";

/// The id the profile is saved under in the app's state.
const PROFILE_ID: &str = "profile-1";

struct Wallet {
    // The app owns the plugin's state: dropping it wipes every key, draft and link.
    _app: App<MockRuntime>,
    window: WebviewWindow<MockRuntime>,
}

/// An app whose saved profile `PROFILE_ID` names `relay`, `indexer` and the pin, in `dir`.
fn wallet(
    dir: &Path,
    relay: &str,
    indexer: Option<&str>,
    chain_id: Option<&str>,
    genesis: Option<&str>,
) -> Wallet {
    let mut network = json!({ "kind": "custom", "relay": relay });
    if let Some(url) = indexer {
        network["indexer"] = json!(url);
    }
    if let Some(id) = chain_id {
        network["chainId"] = json!(id);
    }
    if let Some(hash) = genesis {
        network["nethash"] = json!(hash);
    }
    let state = json!({
        "version": 2,
        "theme": "dark",
        "userProfiles": [{
            "id": PROFILE_ID, "name": "Test", "createdAt": "2026-11-29T00:00:00.000Z",
            "network": network, "currency": "USD", "hideBalances": false,
            "selectedWalletId": null, "wallets": [], "contacts": []
        }]
    });
    std::fs::write(dir.join("app-state.json"), state.to_string()).expect("the saved state");
    let app = mock_builder()
        .plugin(tauri_plugin_iceroot::init_with_source(
            iceroot_wallet_lib::SavedProfiles::in_dir(dir.to_path_buf()),
        ))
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

/// The text of a secret the plugin answered with: an array of UTF-8 bytes, as the page's decoder
/// (`revealed` in src/pqKeys.ts) reads it. A string answer is refused here.
fn answered(value: &Value) -> String {
    let array = value.as_array().expect("an array of bytes, not a string");
    let raw: Vec<u8> = array
        .iter()
        .map(|byte| u8::try_from(byte.as_u64().expect("a byte")).expect("a byte"))
        .collect();
    String::from_utf8(raw).expect("UTF-8 text")
}

impl Wallet {
    /// One command of the plugin, as the page calls it. The error is the plugin's `{ code, message, ... }`.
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
}

#[test]
fn a_phrase_wallet_is_sealed_exported_wiped_and_restored_to_the_same_address() {
    let dir = tempfile::tempdir().expect("a data directory");
    let first = wallet(dir.path(), "http://127.0.0.1:1/api", None, None, None);
    // A new phrase is held natively: its words are shown once, and it is sealed by its number.
    let held = first.ok("wallet_phrase_new", json!({}));
    let phrase = answered(&first.ok("wallet_phrase_words", json!({ "phrase": held })));
    assert_eq!(phrase.split(' ').count(), 24);
    let again = first
        .call("wallet_phrase_words", json!({ "phrase": held }))
        .expect_err("the words are shown once");
    assert_eq!(again["code"], "AlreadyShown", "{again}");
    let check: Value = serde_json::from_str(
        first
            .ok("phrase_check", json!({ "text": bytes(&phrase) }))
            .as_str()
            .expect("json"),
    )
    .expect("check");
    assert_eq!(check["ok"], json!(true));

    // The password rule is the plugin's: 12 characters, whatever the page checked.
    let short = first
        .call(
            "wallet_seal_new",
            json!({ "profile": PROFILE_ID, "phrase": held, "password": bytes("eleven char") }),
        )
        .expect_err("a short password seals nothing");
    assert_eq!(short["code"], "InvalidPassword", "{short}");

    // Create: seal at the desktop preset (the plugin's choice; the page names no parameters), opened again
    // to the phrase's own address before it comes back.
    let sealed = first.ok(
        "wallet_seal_new",
        json!({ "profile": PROFILE_ID, "phrase": held, "password": bytes(PASSWORD) }),
    );
    let address = sealed["address"].as_str().expect("address").to_owned();
    let public_key = sealed["publicKey"].clone();
    let text = sealed["keystore"].as_str().expect("keystore").to_owned();
    assert!(address.starts_with("tice1"), "{address}");
    assert!(text.starts_with("irks:"));
    // The phrase was spent by the seal.
    assert!(first
        .call("wallet_phrase_words", json!({ "phrase": held }))
        .is_err());

    // The keystore opens to that address at index 0 with that password, and to nothing else.
    let opened = first.ok("wallet_unlock", json!({ "profile": PROFILE_ID, "keystore": text, "password": bytes(PASSWORD), "index": 0, "address": address }));
    assert_eq!(opened["address"], json!(address));
    assert_eq!(opened["publicKey"], public_key);
    let wrong = first.call("wallet_unlock", json!({ "profile": PROFILE_ID, "keystore": text, "password": bytes("not the password at all"), "index": 0, "address": address })).expect_err("a wrong password opens nothing");
    assert_eq!(wrong["code"], "WrongPasswordOrCorrupt", "{wrong}");
    assert!(!wrong.to_string().contains(PASSWORD));
    let other = first.call("wallet_unlock", json!({ "profile": PROFILE_ID, "keystore": text, "password": bytes(PASSWORD), "index": 1, "address": address })).expect_err("another index is another address");
    assert_eq!(other["code"], "WrongWallet", "{other}");

    // No answer carries the phrase, the password or a key: only handles, addresses, public keys, text.
    for answer in [&sealed, &opened] {
        let shown = answer.to_string();
        assert!(
            !shown.contains(&phrase) && !shown.contains(PASSWORD),
            "a secret in an answer"
        );
    }
    // The words come back only behind the password and the saved address.
    let revealed = first.ok("wallet_reveal", json!({ "profile": PROFILE_ID, "keystore": text, "password": bytes(PASSWORD), "index": 0, "address": address }));
    assert_eq!(answered(&revealed), phrase);
    assert!(first.call("wallet_reveal", json!({ "profile": PROFILE_ID, "keystore": text, "password": bytes("not the password at all"), "index": 0, "address": address })).is_err());

    // The native lock answers with a new generation and leaves nothing open.
    assert_eq!(first.ok("wallet_lock", json!({})), json!(1));

    // A restore of this keystore keeps it as it is: it already holds the desktop preset.
    let kept = first.ok(
        "wallet_restore",
        json!({ "profile": PROFILE_ID, "keystore": text, "password": bytes(PASSWORD) }),
    );
    assert_eq!(kept["moved"], json!(false));
    assert_eq!(kept["keystore"], json!(text));

    // Export: the web preset, same password (what another wallet opens).
    let exported = first
        .ok(
            "wallet_export",
            json!({ "keystore": text, "password": bytes(PASSWORD) }),
        )
        .as_str()
        .expect("text")
        .to_owned();
    assert_ne!(exported, text);

    // Wipe: the app, with every key and handle it held, is dropped.
    drop(first);

    // Restore in a fresh app from the exported file: the same address and public key, and the plugin moved
    // the weaker keystore up to the desktop preset and opened it again before handing it over.
    let second = wallet(dir.path(), "http://127.0.0.1:1/api", None, None, None);
    let restored = second.ok(
        "wallet_restore",
        json!({ "profile": PROFILE_ID, "keystore": exported, "password": bytes(PASSWORD) }),
    );
    assert_eq!(
        restored["address"],
        json!(address),
        "the restored wallet has the same address"
    );
    assert_eq!(restored["publicKey"], public_key);
    assert_eq!(
        restored["moved"],
        json!(true),
        "the export is at a weaker preset than the desktop's"
    );
    let moved = restored["keystore"].as_str().expect("keystore").to_owned();
    assert_ne!(moved, exported);
    let reopened = second.ok("wallet_unlock", json!({ "profile": PROFILE_ID, "keystore": moved, "password": bytes(PASSWORD), "index": 0, "address": address }));
    assert_eq!(reopened["address"], json!(address));

    // Importing the phrase the holder typed gives the same address.
    let typed = second.ok(
        "wallet_seal_typed",
        json!({ "profile": PROFILE_ID, "phrase": bytes(&phrase), "password": bytes(PASSWORD) }),
    );
    assert_eq!(typed["address"], json!(address));

    // The profile is named by id and resolved from the saved state: a profile the page writes out, with a
    // relay and a pin of its own, is not one this app saved.
    let forged = json!({ "id": "wallet", "backend": "iceroot", "api": { "relays": ["http://127.0.0.1:9/api"] }, "chain": {}, "keyScheme": "slip10-mldsa65" }).to_string();
    for profile in [forged.as_str(), "no-such-profile"] {
        let refused = second
            .call("id_link_open", json!({ "profile": profile }))
            .expect_err("not a saved profile");
        assert_eq!(refused["code"], "InvalidProfile", "{refused}");
        let refused = second.call("wallet_unlock", json!({ "profile": profile, "keystore": moved, "password": bytes(PASSWORD), "index": 0, "address": address })).expect_err("not a saved profile");
        assert_eq!(refused["code"], "InvalidProfile", "{refused}");
    }

    // The grants are exactly the capability's: a command outside it is refused as in the app, the raw phrase
    // and keystore commands among them.
    for (command, args) in [
        (
            "id_key_info",
            json!({ "key": reopened["key"], "hrp": "tice" }),
        ),
        ("phrase_generate", json!({})),
        (
            "keystore_decrypt",
            json!({ "keystore": "00", "password": bytes(PASSWORD) }),
        ),
        (
            "keystore_encrypt",
            json!({ "phrase": bytes(&phrase), "password": bytes(PASSWORD), "params": "{}" }),
        ),
        (
            "id_key_from_phrase",
            json!({ "profile": PROFILE_ID, "phrase": bytes(&phrase), "account": 0, "index": 0 }),
        ),
        (
            "id_key_unlock",
            json!({ "profile": PROFILE_ID, "keystore": "00", "password": bytes(PASSWORD), "account": 0, "index": 0 }),
        ),
    ] {
        let refused = second.call(command, args).expect_err("not granted");
        assert!(
            refused.to_string().contains("not allowed"),
            "{command}: {refused}"
        );
    }
}

/// A POST of a JSON body to a node's API address (`base` ends in `/api`, as the picker stores it, for
/// example a loopback node or the https front door of a hosted devnet), no proxy and no redirect, the
/// JSON answer. The same client the app's node requests use, so https is checked against the platform's roots.
fn post(base: &str, route: &str, body: &Value) -> Value {
    let url = format!("{base}{route}");
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .expect("a client");
    let answer = tauri::async_runtime::block_on(async {
        let response = client
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .unwrap_or_else(|error| panic!("{url}: {error}"));
        response.bytes().await.expect("the answer")
    });
    serde_json::from_slice(&answer).unwrap_or_else(|error| panic!("{url}: {error}"))
}

/// Sends one transfer to two recipients on devnet from a public funded fixture wallet, through the plugin's
/// commands, and waits until the indexer lists it in a block. The result is checked exactly: the indexer
/// finds the transaction by the id the preview named and lists it once, the relay's block at that height
/// holds the same id, the height is after the chain's tip when the transaction was sent, and the
/// operations are both recipients' credits of the typed amounts and the sender's fee as previewed.
///
/// Environment: `ICEROOT_RELAY` (the relay's API URL), `ICEROOT_INDEXER` (the indexer's API URL), each plain
/// http or https and ending in `/api` (the public devnet: `https://api-devnet.iceroot.com/api` and
/// `https://api-devnet.iceroot.com/indexer/api`),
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
    let genesis = configuration["genesis_hash"]
        .as_str()
        .expect("genesis")
        .to_owned();
    assert_eq!(
        post(&indexer, "/indexer/status", &network)["genesis_hash"],
        json!(genesis),
        "the indexer follows the relay's chain"
    );

    let dir = tempfile::tempdir().expect("a data directory");
    // The saved profile pins the chain the holder confirmed: a transfer is built only on it.
    let w = wallet(
        dir.path(),
        &relay,
        Some(&indexer),
        Some(&chain_id),
        Some(&genesis),
    );
    // The funded wallet's keystore: seal the fixture phrase as an import, then open the funded index.
    let sealed = w.ok(
        "wallet_seal_typed",
        json!({ "profile": PROFILE_ID, "phrase": bytes(&phrase), "password": bytes(PASSWORD) }),
    );
    let keystore = sealed["keystore"].as_str().expect("keystore").to_owned();
    let key = w.ok("wallet_unlock", json!({ "profile": PROFILE_ID, "keystore": keystore, "password": bytes(PASSWORD), "index": index, "address": expected }));
    assert_eq!(
        key["address"],
        json!(expected),
        "the fixture phrase does not give the funded address"
    );

    // Create two independent recipient addresses through the plugin.
    let new_recipient = || {
        let held = w.ok("wallet_phrase_new", json!({}));
        let recipient = w.ok(
            "wallet_seal_new",
            json!({ "profile": PROFILE_ID, "phrase": held, "password": bytes(PASSWORD) }),
        );
        recipient["address"].as_str().expect("address").to_owned()
    };
    let recipient_address = new_recipient();
    let second_address = new_recipient();
    assert_ne!(recipient_address, second_address);

    let link = w.ok("id_link_open", json!({ "profile": PROFILE_ID }));
    assert_eq!(link["token"], json!({ "symbol": "ROOT", "decimals": 18 }));
    assert_eq!(link["pinned"], json!(true));
    // 1 ROOT, typed as the screen takes it and parsed by the SDK.
    let amount = w.ok("id_amount_parse", json!({ "text": "1" }));
    assert_eq!(amount["display"], "1");
    assert_eq!(amount["baseUnits"], "1000000000000000000");
    let second_amount = w.ok("id_amount_parse", json!({ "text": "0.25" }));
    assert_eq!(second_amount["baseUnits"], "250000000000000000");
    let outputs = json!([
        { "address": recipient_address, "amount": amount["baseUnits"] },
        { "address": second_address, "amount": second_amount["baseUnits"] },
    ]);
    let draft = w.ok("id_draft_transfer", json!({ "link": link["link"], "key": key["key"], "outputs": outputs.to_string(), "memo": "native flow test" }));
    let preview: Value =
        serde_json::from_str(draft["preview"].as_str().expect("preview")).expect("preview json");
    assert_eq!(preview["kind"], "transfer");
    assert_eq!(preview["sender"], json!(expected));
    assert_eq!(preview["operation"]["outputs"], outputs);
    assert_eq!(preview["memo"], "native flow test");
    assert_eq!(preview["chainId"], json!(chain_id));
    assert_eq!(preview["genesisHash"], json!(genesis));
    assert_eq!(preview["network"], "devnet");

    let signed = w.ok("id_draft_sign", json!({ "draft": draft["draft"] }));
    assert_eq!(
        signed["id"], preview["id"],
        "the signed transaction is the previewed one"
    );
    let before = post(&relay, "/network/status", &network)["current_block_identifier"]["index"]
        .as_u64()
        .expect("the tip");
    let sent = w.ok("id_signed_submit", json!({ "signed": signed["signed"] }));
    assert_eq!(sent["id"], preview["id"]);
    assert_eq!(sent["broadcast"], json!(true));
    let id = sent["id"].as_str().expect("id").to_owned();

    // The indexer lists it in a block: found by the exact id, once.
    let deadline = Instant::now() + Duration::from_secs(120);
    let (height, row) = loop {
        let found = post(
            &indexer,
            "/search/transactions",
            &json!({ "network_identifier": network["network_identifier"], "transaction_identifier": { "hash": id } }),
        );
        let rows: Vec<Value> = found["transactions"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|row| row["transaction"]["transaction_identifier"]["hash"] == json!(id))
            .collect();
        if let [row] = rows.as_slice() {
            break (
                row["block_identifier"]["index"].as_u64().expect("a height"),
                row.clone(),
            );
        }
        assert!(rows.len() <= 1, "the indexer lists the transaction twice");
        assert!(
            Instant::now() < deadline,
            "the transaction {id} was not in a block within 120 s"
        );
        std::thread::sleep(Duration::from_secs(4));
    };
    assert!(
        height > before,
        "the block {height} is not after the tip {before} the transaction was sent at"
    );
    // The relay's own block at that height holds exactly this transaction.
    let block = post(
        &relay,
        "/block",
        &json!({ "network_identifier": network["network_identifier"], "block_identifier": { "index": height } }),
    );
    assert_eq!(block["block"]["block_identifier"]["index"], json!(height));
    let in_block = block["block"]["transactions"]
        .as_array()
        .expect("transactions")
        .iter()
        .filter(|tx| tx["transaction_identifier"]["hash"] == json!(id))
        .count();
    assert_eq!(
        in_block, 1,
        "the relay's block {height} holds the transaction once"
    );
    // The operations: the recipient's credit of the typed amount, and the sender's fee as previewed.
    let operations = row["transaction"]["operations"]
        .as_array()
        .expect("operations");
    let value_of = |address: &str, kind: &str| {
        operations
            .iter()
            .find(|op| op["account"]["address"] == json!(address) && op["type"] == json!(kind))
            .map(|op| op["amount"]["value"].as_str().expect("a value").to_owned())
    };
    let fee = preview["fee"].as_str().expect("fee");
    assert_eq!(
        value_of(&recipient_address, "TRANSFER"),
        Some(amount["baseUnits"].as_str().expect("units").to_owned()),
        "the recipient was credited the typed amount"
    );
    assert_eq!(
        value_of(&second_address, "TRANSFER"),
        Some(
            second_amount["baseUnits"]
                .as_str()
                .expect("units")
                .to_owned()
        ),
        "the second recipient was credited the typed amount"
    );
    assert_eq!(
        value_of(&expected, "FEE"),
        Some(format!("-{fee}")),
        "the sender paid the previewed fee"
    );
    println!("LIVE tx {id} block {height} sender {expected} recipients {recipient_address} {second_address}");
    w.ok("id_link_close", json!({ "link": link["link"] }));
}

/// Exercises the operation commands through the desktop capability. The public fixture funds two
/// new accounts so the test can verify isolated debits, vote changes, and a first-transaction claim.
#[test]
#[ignore = "needs a funded devnet fixture with a released asset"]
fn live_wallet_operations_are_confirmed_by_devnet() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    let (relay, indexer) = (env("ICEROOT_RELAY"), env("ICEROOT_INDEXER"));
    let fixture_address = env("ICEROOT_FUNDED_ADDRESS");
    let phrase =
        std::fs::read_to_string(env("ICEROOT_FUNDED_PHRASE_FILE")).expect("fixture phrase");
    let fixture_index: u32 = env("ICEROOT_FUNDED_INDEX").parse().expect("fixture index");
    let network = json!({ "network_identifier": { "blockchain": "iceroot", "network": "devnet" } });
    let config = post(&relay, "/network/configuration", &network);
    let chain_id = config["chain_id"].to_string();
    let genesis = config["genesis_hash"].as_str().expect("genesis");
    assert_eq!(
        post(&indexer, "/indexer/status", &network)["genesis_hash"],
        json!(genesis)
    );

    let dir = tempfile::tempdir().expect("a data directory");
    let w = wallet(
        dir.path(),
        &relay,
        Some(&indexer),
        Some(&chain_id),
        Some(genesis),
    );
    let unlock = |keystore: &Value, address: &Value, index| {
        let opened = w.ok(
            "wallet_unlock",
            json!({
                "profile": PROFILE_ID, "keystore": keystore, "password": bytes(PASSWORD),
                "index": index, "address": address,
            }),
        );
        assert_eq!(&opened["address"], address);
        opened["key"].clone()
    };
    let sealed = w.ok(
        "wallet_seal_typed",
        json!({
            "profile": PROFILE_ID, "phrase": bytes(phrase.trim()), "password": bytes(PASSWORD),
        }),
    );
    let fixture_key = unlock(&sealed["keystore"], &json!(fixture_address), fixture_index);
    let new_account = || {
        let phrase = w.ok("wallet_phrase_new", json!({}));
        let sealed = w.ok(
            "wallet_seal_new",
            json!({
                "profile": PROFILE_ID, "phrase": phrase, "password": bytes(PASSWORD),
            }),
        );
        let address = sealed["address"].clone();
        let key = unlock(&sealed["keystore"], &address, 0);
        (key, address)
    };
    let (holder_key, holder) = new_account();
    let (claimant_key, claimant) = new_account();
    let link = w.ok("id_link_open", json!({ "profile": PROFILE_ID }));
    assert_eq!(link["pinned"], true);

    let query = |route: &str, address: &Value| {
        post(
            &relay,
            route,
            &json!({
                "network_identifier": network["network_identifier"],
                "account_identifier": { "address": address },
            }),
        )
    };
    let balances = |address: &Value| query("/account/balance", address);
    let details = |address: &Value| query("/account/details", address);
    let units = |answer: &Value, asset: &str| -> u128 {
        answer["balances"]
            .as_array()
            .expect("balances")
            .iter()
            .find(|balance| balance["currency"]["metadata"]["asset_id"] == asset)
            .map(|balance| {
                balance["value"]
                    .as_str()
                    .expect("asset units")
                    .parse()
                    .expect("decimal units")
            })
            .unwrap_or(0)
    };
    let root = "0".repeat(64);
    let fixture_balances = balances(&json!(fixture_address));
    let asset = fixture_balances["balances"]
        .as_array()
        .expect("fixture balances")
        .iter()
        .find_map(|balance| {
            let id = balance["currency"]["metadata"]["asset_id"].as_str()?;
            let amount = balance["value"].as_str()?.parse::<u128>().ok()?;
            (id != root && amount > 0).then_some(id)
        })
        .expect("the fixture has a transferable asset");
    assert_eq!(config["milestone"]["seedbed.assets"], true);
    let preview_of = |draft: &Value| -> Value {
        let preview: Value = serde_json::from_str(draft["preview"].as_str().expect("preview"))
            .expect("preview JSON");
        assert_eq!(preview["chainId"], chain_id);
        assert_eq!(preview["genesisHash"], genesis);
        assert_eq!(preview["network"], "devnet");
        preview
    };
    let tip = || {
        post(&relay, "/network/status", &network)["current_block_identifier"]["index"]
            .as_u64()
            .expect("the tip")
    };
    let send = |label: &str, draft: &Value, preview: &Value| -> Value {
        assert_eq!(preview["fee"], preview["feeFloor"]);
        let signed = w.ok("id_draft_sign", json!({ "draft": draft["draft"] }));
        assert_eq!(signed["id"], preview["id"]);
        let before = tip();
        let sent = w.ok("id_signed_submit", json!({ "signed": signed["signed"] }));
        assert_eq!(sent["id"], preview["id"]);
        assert_eq!(sent["broadcast"], true);
        let id = sent["id"].as_str().expect("transaction id");
        let deadline = Instant::now() + Duration::from_secs(120);
        loop {
            let found = post(
                &indexer,
                "/search/transactions",
                &json!({
                    "network_identifier": network["network_identifier"], "transaction_identifier": { "hash": id },
                }),
            );
            let rows = found["transactions"].as_array().expect("transactions");
            if let [row] = rows.as_slice() {
                assert_eq!(row["transaction"]["transaction_identifier"]["hash"], id);
                let height = row["block_identifier"]["index"]
                    .as_u64()
                    .expect("block height");
                assert!(height > before);
                let block = post(
                    &relay,
                    "/block",
                    &json!({
                        "network_identifier": network["network_identifier"], "block_identifier": { "index": height },
                    }),
                );
                assert!(block["block"]["transactions"]
                    .as_array()
                    .expect("block transactions")
                    .iter()
                    .any(|transaction| transaction["transaction_identifier"]["hash"] == id));
                println!("LIVE {label} {id} block {height}");
                return row["transaction"].clone();
            }
            assert!(
                rows.is_empty(),
                "the indexer returned duplicate transactions"
            );
            assert!(
                Instant::now() < deadline,
                "{label} {id} was not indexed within 120 seconds"
            );
            std::thread::sleep(Duration::from_secs(4));
        }
    };

    let funding = "200000000000000000000";
    let outputs = json!([
        { "address": holder, "amount": funding },
        { "address": claimant, "amount": funding },
    ]);
    let draft = w.ok(
        "id_draft_transfer",
        json!({
            "link": link["link"], "key": fixture_key, "outputs": outputs.to_string(), "memo": null,
        }),
    );
    send("funding", &draft, &preview_of(&draft));
    assert_eq!(units(&balances(&holder), &root).to_string(), funding);
    assert_eq!(units(&balances(&claimant), &root).to_string(), funding);

    let amount = config["milestone"]["burn.minimumAmount"]
        .as_str()
        .expect("minimum burn");
    let draft = w.ok(
        "id_draft_burn",
        json!({
            "link": link["link"], "key": holder_key, "amount": amount, "memo": null,
        }),
    );
    let preview = preview_of(&draft);
    assert_eq!(preview["kind"], "burn");
    assert_eq!(preview["sender"], holder);
    assert_eq!(preview["operation"]["amount"], amount);
    assert_eq!(preview["fee"], "0");
    let burned = send("burn", &draft, &preview);
    assert!(burned["operations"]
        .as_array()
        .expect("operations")
        .iter()
        .any(|op| op["type"] == "BURN"
            && op["account"]["address"] == holder
            && op["amount"]["value"] == format!("-{amount}")));
    assert_eq!(
        units(&balances(&holder), &root),
        funding.parse::<u128>().unwrap() - amount.parse::<u128>().unwrap()
    );

    let rules = &config["milestone"]["vote"];
    let minimum = rules["minEntries"].as_u64().expect("minimum vote entries");
    let maximum_share = rules["maxBasisPointsPerValidator"]
        .as_u64()
        .expect("maximum share");
    let count = minimum.max(10_000u64.div_ceil(maximum_share));
    let validators = post(
        &relay,
        "/validator/list",
        &json!({
            "network_identifier": network["network_identifier"], "status": ["active"], "offset": 0, "limit": 100,
        }),
    );
    let mut names: Vec<&str> = validators["validators"]
        .as_array()
        .expect("validators")
        .iter()
        .take(count as usize)
        .map(|validator| validator["name"].as_str().expect("validator name"))
        .collect();
    assert_eq!(names.len(), count as usize);
    names.sort_unstable();
    let entries: Vec<Value> = names.iter().enumerate().map(|(i, name)| json!({
        "validator": name, "basisPoints": 10_000 / count + u64::from((i as u64) < 10_000 % count),
    })).collect();
    for (label, entries) in [("vote", entries.as_slice()), ("withdrawal", &[][..])] {
        let draft = w.ok("id_draft_vote", json!({
            "link": link["link"], "key": holder_key, "entries": json!(entries).to_string(), "memo": null,
        }));
        let preview = preview_of(&draft);
        assert_eq!(preview["kind"], "vote");
        assert_eq!(preview["sender"], holder);
        assert_eq!(preview["operation"]["entries"], json!(entries));
        send(label, &draft, &preview);
        let expected: Vec<Value> = entries
            .iter()
            .map(|entry| {
                json!({
                    "validator": entry["validator"], "basis_points": entry["basisPoints"],
                })
            })
            .collect();
        let current = details(&holder);
        assert_eq!(
            current["vote"].as_array().map(Vec::as_slice).unwrap_or(&[]),
            expected
        );
    }

    let name: String = "desk"
        .chars()
        .chain(
            holder
                .as_str()
                .expect("address")
                .split_once('1')
                .expect("address prefix")
                .1
                .chars()
                .filter(char::is_ascii_lowercase)
                .take(16),
        )
        .collect();
    let draft = w.ok(
        "id_draft_name_register",
        json!({
            "link": link["link"], "key": holder_key, "name": name, "memo": null,
        }),
    );
    let preview = preview_of(&draft);
    assert_eq!(preview["kind"], "name-register");
    assert_eq!(preview["operation"]["name"], name);
    send("name-register", &draft, &preview);
    assert_eq!(details(&holder)["name"], name);

    let outputs = json!([{ "address": holder, "amount": "1" }]);
    let draft = w.ok("id_draft_asset_transfer", json!({
        "link": link["link"], "key": fixture_key, "asset": asset, "outputs": outputs.to_string(), "memo": null,
    }));
    let preview = preview_of(&draft);
    assert_eq!(preview["kind"], "transfer");
    assert_eq!(preview["operation"]["asset"], asset);
    assert_eq!(preview["operation"]["outputs"], outputs);
    let transferred = send("asset-transfer", &draft, &preview);
    assert!(transferred["operations"]
        .as_array()
        .expect("operations")
        .iter()
        .any(|op| op["type"] == "TRANSFER"
            && op["account"]["address"] == holder
            && op["amount"]["value"] == "1"
            && op["amount"]["currency"]["metadata"]["asset_id"] == asset));
    assert_eq!(units(&balances(&holder), asset), 1);

    let expiry = tip() + 100;
    let permission = w.ok("id_draft_name_authorization", json!({
        "link": link["link"], "key": holder_key, "name": name, "claimant": claimant, "expiry": expiry,
    }));
    let preview = preview_of(&permission);
    assert_eq!(preview["kind"], "name-authorization");
    assert_eq!(preview["holder"], holder);
    assert_eq!(preview["claimant"], claimant);
    assert_eq!(preview["expiry"], expiry);
    let authorization = w.ok(
        "id_name_authorization_sign",
        json!({ "draft": permission["draft"] }),
    );
    let draft = w.ok("id_draft_name_claim", json!({
        "link": link["link"], "key": claimant_key, "authorization": authorization["authorization"], "memo": null,
    }));
    let preview = preview_of(&draft);
    assert_eq!(preview["kind"], "name-claim");
    assert_eq!(preview["sender"], claimant);
    assert_eq!(preview["operation"]["name"], name);
    assert_eq!(preview["operation"]["holder"], holder);
    send("name-claim", &draft, &preview);
    assert_eq!(details(&claimant)["name"], name);
    assert!(details(&holder)["name"].is_null());
    w.ok("id_link_close", json!({ "link": link["link"] }));
    w.ok("wallet_lock", json!({}));
}
