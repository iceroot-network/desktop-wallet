//! Every transaction type the desktop wallet builds, driven through the plugin's own commands the way the
//! page calls them (`plugin:iceroot|<command>`, the app's real capability file), against a live local devnet
//! that has assets, time locks, hash locks and swaps on from height 1. Each transaction is drafted, previewed,
//! signed, submitted and then found in a block by the indexer; the accounts are made new for the run and
//! funded from the public fixture wallet. The devnet and the fixture phrase are public development keys.
//!
//! Run with `--ignored` and ICEROOT_RELAY, ICEROOT_INDEXER (both with `/api`), ICEROOT_FUNDED_PHRASE_FILE,
//! ICEROOT_FUNDED_INDEX and ICEROOT_FUNDED_ADDRESS, as `native_flow.rs`. The validator key files go to a folder
//! of the test's own. Nothing is printed of a key or a seed.

#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    App, WebviewWindow,
};

const PAGE_ORIGIN: &str = "tauri://localhost";
const PASSWORD: &str = "a long test password 2026";
const PASSPHRASE: &str = "correct horse battery staple";
const PROFILE_ID: &str = "profile-1";
const ROOT: u128 = 1_000_000_000_000_000_000;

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

fn wallet(
    dir: &Path,
    folder: &Path,
    relay: &str,
    indexer: &str,
    chain_id: &str,
    genesis: &str,
) -> Wallet {
    let state = json!({
        "version": 2, "theme": "dark",
        "userProfiles": [{
            "id": PROFILE_ID, "name": "Test", "createdAt": "2026-12-10T00:00:00.000Z",
            "network": { "kind": "custom", "relay": relay, "indexer": indexer, "chainId": chain_id, "nethash": genesis },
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
}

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

/// An account of the run: its address, its open key handle and its public key.
#[derive(Clone)]
struct Account {
    address: String,
    key: Value,
    public_key: Value,
}

struct Live<'a> {
    w: &'a Wallet,
    relay: String,
    indexer: String,
    network: Value,
    link: Value,
    chain_id: String,
    genesis: String,
    log: std::cell::RefCell<Vec<String>>,
}

impl Live<'_> {
    fn tip(&self) -> u64 {
        post(&self.relay, "/network/status", &self.network)["current_block_identifier"]["index"]
            .as_u64()
            .expect("the tip")
    }

    fn query(&self, route: &str, address: &str) -> Value {
        post(
            &self.relay,
            route,
            &json!({ "network_identifier": self.network["network_identifier"], "account_identifier": { "address": address } }),
        )
    }

    fn units(&self, address: &str, asset: &str) -> u128 {
        self.query("/account/balance", address)["balances"]
            .as_array()
            .expect("balances")
            .iter()
            .find(|balance| balance["currency"]["metadata"]["asset_id"] == asset)
            .map(|balance| {
                balance["value"]
                    .as_str()
                    .expect("units")
                    .parse()
                    .expect("decimal units")
            })
            .unwrap_or(0)
    }

    fn wait_until(&self, what: &str, seconds: u64, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(seconds);
        while !done() {
            assert!(
                Instant::now() < deadline,
                "{what} did not happen within {seconds} seconds"
            );
            std::thread::sleep(Duration::from_secs(3));
        }
    }

    fn preview(&self, draft: &Value) -> Value {
        let preview: Value = serde_json::from_str(draft["preview"].as_str().expect("preview"))
            .expect("preview JSON");
        assert_eq!(preview["chainId"], self.chain_id);
        assert_eq!(preview["genesisHash"], self.genesis);
        preview
    }

    fn draft(&self, command: &str, key: &Value, mut args: Value) -> Value {
        args["link"] = self.link["link"].clone();
        args["key"] = key.clone();
        self.w.ok(command, args)
    }

    /// Signs the draft, submits it and waits for the block that holds it; returns the indexer's transaction.
    fn send(&self, label: &str, draft: &Value, kind: &str) -> Value {
        let preview = self.preview(draft);
        assert_eq!(preview["kind"], kind, "{label}: the preview names the kind");
        let signed = self
            .w
            .ok("id_draft_sign", json!({ "draft": draft["draft"] }));
        assert_eq!(signed["id"], preview["id"]);
        let sent = self
            .w
            .ok("id_signed_submit", json!({ "signed": signed["signed"] }));
        assert_eq!(sent["id"], preview["id"]);
        assert_eq!(sent["broadcast"], true);
        let id = sent["id"].as_str().expect("transaction id").to_owned();
        let mut found = None;
        self.wait_until(&format!("{label} {id} in a block"), 150, || {
            let answer = post(
                &self.indexer,
                "/search/transactions",
                &json!({ "network_identifier": self.network["network_identifier"], "transaction_identifier": { "hash": id } }),
            );
            if let Some([row]) = answer["transactions"].as_array().map(Vec::as_slice) {
                found = Some(row.clone());
                true
            } else {
                false
            }
        });
        let row = found.expect("the row");
        let name = row["transaction"]["metadata"]["type_name"]
            .as_str()
            .expect("type")
            .to_owned();
        let height = row["block_identifier"]["index"].as_u64().expect("block");
        self.log
            .borrow_mut()
            .push(format!("ACCEPTED {label} {name} block {height} {id}"));
        println!("LIVE {label} {name} block {height} {id}");
        row["transaction"].clone()
    }

    /// A draft the node must refuse: the plugin's own refusal before signing, or the node's after.
    fn refused(&self, label: &str, command: &str, key: &Value, mut args: Value) {
        args["link"] = self.link["link"].clone();
        args["key"] = key.clone();
        match self.w.call(command, args) {
            Err(error) => {
                println!("LIVE refused before signing {label}: {}", error["message"]);
                self.log
                    .borrow_mut()
                    .push(format!("REFUSED(before signing) {label}"));
            }
            Ok(draft) => {
                let signed = self
                    .w
                    .ok("id_draft_sign", json!({ "draft": draft["draft"] }));
                match self
                    .w
                    .call("id_signed_submit", json!({ "signed": signed["signed"] }))
                {
                    Err(error) => {
                        println!("LIVE refused by the node {label}: {}", error["message"]);
                        self.log
                            .borrow_mut()
                            .push(format!("REFUSED(by the node) {label}"));
                    }
                    Ok(answer) => panic!("{label} was accepted: {answer}"),
                }
            }
        }
    }

    /// One of the plugin's own checks that build nothing (`id_check_*`): it answers nothing when the
    /// value is fine and refuses with `BuildRefused` when it is not, as the page calls it before a draft.
    fn check(&self, label: &str, command: &str, key: &Value, mut args: Value, fine: bool) {
        args["link"] = self.link["link"].clone();
        args["key"] = key.clone();
        let answer = self.w.call(command, args);
        assert_eq!(
            answer.is_ok(),
            fine,
            "{label}: {command} answered {answer:?}"
        );
        println!(
            "LIVE check {label}: {}",
            if fine { "fine" } else { "refused" }
        );
        self.log.borrow_mut().push(format!(
            "CHECK({}) {label}",
            if fine { "fine" } else { "refused" }
        ));
    }

    fn new_account(&self) -> Account {
        let phrase = self.w.ok("wallet_phrase_new", json!({}));
        let sealed = self.w.ok(
            "wallet_seal_new",
            json!({ "profile": PROFILE_ID, "phrase": phrase, "password": bytes(PASSWORD) }),
        );
        let address = sealed["address"].clone();
        let opened = self.w.ok(
            "wallet_unlock",
            json!({ "profile": PROFILE_ID, "keystore": sealed["keystore"], "password": bytes(PASSWORD), "index": 0, "address": address }),
        );
        Account {
            address: address.as_str().expect("address").to_owned(),
            key: opened["key"].clone(),
            public_key: opened["publicKey"].clone(),
        }
    }

    /// The signer of an account whose keys are not just its own (the plugin makes it from the account's record).
    fn signer(&self, address: &str, keys: &[&Value]) -> Value {
        let record = self.query("/account/details", address);
        let details = json!({ "address": address, "authentication": record["authentication"] });
        let made = self.w.ok(
            "id_account_signer",
            json!({ "link": self.link["link"], "details": details.to_string(), "keys": keys }),
        );
        assert_eq!(made["address"], address);
        made["key"].clone()
    }

    fn lock_ids(&self, address: &str, role: &str) -> Vec<Value> {
        post(
            &self.relay,
            "/account/locks",
            &json!({ "network_identifier": self.network["network_identifier"], "account_identifier": { "address": address }, "role": role, "offset": 0, "limit": 100 }),
        )["locks"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    }
}

#[test]
#[ignore = "needs the live devnet of the all-types check: see the doc comment"]
fn live_every_transaction_type_is_accepted_by_devnet() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    let (relay, indexer) = (env("ICEROOT_RELAY"), env("ICEROOT_INDEXER"));
    let phrase =
        std::fs::read_to_string(env("ICEROOT_FUNDED_PHRASE_FILE")).expect("fixture phrase");
    let fixture_index: u32 = env("ICEROOT_FUNDED_INDEX").parse().expect("fixture index");
    let fixture_address = env("ICEROOT_FUNDED_ADDRESS");
    let network = json!({ "network_identifier": { "blockchain": "iceroot", "network": "devnet" } });
    let config = post(&relay, "/network/configuration", &network);
    let chain_id = config["chain_id"].to_string();
    let genesis = config["genesis_hash"].as_str().expect("genesis").to_owned();
    for flag in [
        "seedbed.assets",
        "seedbed.timeLocks",
        "seedbed.htlc",
        "seedbed.swaps",
    ] {
        assert_eq!(
            config["milestone"][flag], true,
            "{flag} is on from the start"
        );
    }
    let epoch_unix = config["epoch_unix"].as_u64().expect("epoch");
    let block_time = config["milestone"]["blockTime"].as_u64().unwrap_or(8);

    let dir = tempfile::tempdir().expect("a data directory");
    let folder = dir.path().join("iceroot-validator-keys");
    let w = wallet(dir.path(), &folder, &relay, &indexer, &chain_id, &genesis);
    let link = w.ok("id_link_open", json!({ "profile": PROFILE_ID }));
    assert_eq!(link["pinned"], true);
    let live = Live {
        w: &w,
        relay: relay.clone(),
        indexer: indexer.clone(),
        network: network.clone(),
        link,
        chain_id,
        genesis,
        log: Default::default(),
    };

    let sealed = w.ok("wallet_seal_typed", json!({ "profile": PROFILE_ID, "phrase": bytes(phrase.trim()), "password": bytes(PASSWORD) }));
    let opened = w.ok(
        "wallet_unlock",
        json!({ "profile": PROFILE_ID, "keystore": sealed["keystore"], "password": bytes(PASSWORD), "index": fixture_index, "address": fixture_address }),
    );
    let funder = opened["key"].clone();
    let root = "0".repeat(64);

    // ---- the accounts of the run, funded in one transfer ---------------------------------------------------
    let [x, y, z, s, n, v, k1, k2, k3, m] =
        ["x", "y", "z", "s", "n", "v", "k1", "k2", "k3", "m"].map(|_| live.new_account());
    let funding = (1_000 * ROOT).to_string();
    let accounts = [&x, &y, &z, &s, &n, &v, &k1, &k2, &k3, &m];
    let outputs: Vec<Value> = accounts
        .iter()
        .map(|account| json!({ "address": account.address, "amount": funding }))
        .collect();
    let draft = live.draft(
        "id_draft_transfer",
        &funder,
        json!({ "outputs": json!(outputs).to_string(), "memo": null }),
    );
    live.send("funding", &draft, "transfer");
    assert_eq!(live.units(&x.address, &root), 1_000 * ROOT);

    // ---- a native asset: create, send, document, authority, burn, exit -------------------------------------
    let spec = json!({ "name": "Gold", "symbol": "GLD", "decimals": 2, "supply": "100000000", "distribution": [{ "address": y.address, "amount": "1000000" }] });
    let draft = live.draft(
        "id_draft_asset_create",
        &x.key,
        json!({ "spec": spec.to_string(), "memo": null }),
    );
    let asset = draft["createdAsset"]
        .as_str()
        .expect("the id the asset gets")
        .to_owned();
    let created = live.send("asset-create", &draft, "asset-create");
    assert_eq!(created["metadata"]["type_name"], "ASSET_CREATE");
    assert_eq!(live.units(&y.address, &asset), 1_000_000);
    assert_eq!(live.units(&x.address, &asset), 99_000_000);

    let outputs = json!([{ "address": y.address, "amount": "5000" }]);
    let draft = live.draft(
        "id_draft_asset_transfer",
        &x.key,
        json!({ "asset": asset, "outputs": outputs.to_string(), "memo": null }),
    );
    live.send("asset-transfer", &draft, "transfer");
    assert_eq!(live.units(&y.address, &asset), 1_005_000);

    let metadata = json!({ "uri": "https://example.org/gld.json", "contentHash": "ab".repeat(32) });
    let draft = live.draft(
        "id_draft_asset_metadata_update",
        &x.key,
        json!({ "asset": asset, "metadata": metadata.to_string(), "memo": null }),
    );
    live.send("asset-metadata-update", &draft, "asset-metadata-update");

    let draft = live.draft(
        "id_draft_authority_propose",
        &x.key,
        json!({ "asset": asset, "holder": y.address, "memo": null }),
    );
    live.send("authority-propose", &draft, "authority-propose");
    let draft = live.draft(
        "id_draft_authority_accept",
        &y.key,
        json!({ "asset": asset, "memo": null }),
    );
    live.send("authority-accept", &draft, "authority-accept");
    let draft = live.draft(
        "id_draft_authority_propose",
        &y.key,
        json!({ "asset": asset, "holder": x.address, "memo": null }),
    );
    live.send("authority-propose-again", &draft, "authority-propose");
    let draft = live.draft(
        "id_draft_authority_cancel",
        &y.key,
        json!({ "asset": asset, "memo": null }),
    );
    live.send("authority-cancel", &draft, "authority-cancel");
    live.refused(
        "a metadata update by an account that no longer holds the authority",
        "id_draft_asset_metadata_update",
        &x.key,
        json!({ "asset": asset, "metadata": metadata.to_string(), "memo": null }),
    );

    let draft = live.draft(
        "id_draft_burn_asset",
        &y.key,
        json!({ "asset": asset, "amount": "5000", "memo": null }),
    );
    live.send("burn-asset", &draft, "burn");
    assert_eq!(live.units(&y.address, &asset), 1_000_000);
    let draft = live.draft(
        "id_draft_asset_exit",
        &y.key,
        json!({ "asset": asset, "amount": "1000", "memo": "bridge:elsewhere:0xabc" }),
    );
    live.send("asset-exit", &draft, "asset-exit");
    assert_eq!(live.units(&y.address, &asset), 999_000);
    live.refused(
        "an exit without a destination",
        "id_draft_asset_exit",
        &y.key,
        json!({ "asset": asset, "amount": "1000", "memo": null }),
    );

    // The hash lock to be refunded is made first: its expiry is final only some minutes later.
    let secret = live.w.ok("id_htlc_secret_new", json!({}));
    let hash = live.w.ok("id_htlc_hash_lock", json!({ "secret": secret }));
    let expiry = live.tip() + 14;
    live.check(
        "an expiry far enough ahead",
        "id_check_htlc_expiry",
        &x.key,
        json!({ "expiryHeight": expiry }),
        true,
    );
    live.check(
        "an expiry that is already past",
        "id_check_htlc_expiry",
        &x.key,
        json!({ "expiryHeight": 1 }),
        false,
    );
    let draft = live.draft("id_draft_htlc_lock", &x.key, json!({ "asset": asset, "recipient": y.address, "amount": "10000", "hashLock": hash, "expiryHeight": expiry, "memo": null }));
    let refund_id = draft["escrowIds"][0]
        .as_str()
        .expect("the lock id")
        .to_owned();
    live.send("htlc-lock-for-refund", &draft, "htlc-lock");
    live.refused(
        "a refund before the expiry is final",
        "id_draft_htlc_refund",
        &x.key,
        json!({ "asset": asset, "lockId": refund_id, "memo": null }),
    );

    live.refused(
        "a hash lock claim of a lock id that does not exist",
        "id_draft_htlc_claim",
        &y.key,
        json!({ "asset": asset, "lockId": "17".repeat(32), "secret": secret, "memo": null }),
    );
    live.refused(
        "an accept of the authority by the account that holds it",
        "id_draft_authority_accept",
        &y.key,
        json!({ "asset": asset, "memo": null }),
    );

    // ---- a time lock: make, see it for the recipient, claim it once its time has come -----------------------
    let now_slot = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs()
        - epoch_unix)
        / block_time;
    // The network takes an unlock slot only after the end of the current round (53 slots here).
    let unlock = (now_slot / 53 + 1) * 53 + 6 + if now_slot % 53 > 44 { 53 } else { 0 };
    let entries = json!([{ "address": y.address, "amount": "20000", "unlockSlot": unlock }]);
    live.check(
        "an entry of 200 GLD",
        "id_check_time_lock_minimum",
        &x.key,
        json!({ "decimals": 2, "entries": entries.to_string() }),
        true,
    );
    let small = json!([{ "address": y.address, "amount": "50", "unlockSlot": unlock }]);
    live.check(
        "an entry of half a GLD",
        "id_check_time_lock_minimum",
        &x.key,
        json!({ "decimals": 2, "entries": small.to_string() }),
        false,
    );
    // An unlock slot inside the current round is taken by the plugin and refused by the node: the page checks it first.
    let inside = json!([{ "address": y.address, "amount": "20000", "unlockSlot": now_slot + 8 }]);
    live.refused(
        "a time lock that opens inside the current round",
        "id_draft_time_lock_transfer",
        &x.key,
        json!({ "asset": asset, "entries": inside.to_string(), "memo": null }),
    );
    let draft = live.draft(
        "id_draft_time_lock_transfer",
        &x.key,
        json!({ "asset": asset, "entries": entries.to_string(), "memo": null }),
    );
    let lock_id = draft["escrowIds"][0]
        .as_str()
        .expect("the lock id")
        .to_owned();
    live.send("time-lock-transfer", &draft, "time-lock-transfer");
    let incoming = live.lock_ids(&y.address, "recipient");
    assert!(
        incoming.iter().any(|lock| lock["lock_id"] == lock_id
            && lock["kind"] == "time-lock"
            && lock["claimable_now"] == false),
        "the recipient sees the lock, not open yet"
    );
    let ids = json!([lock_id]);
    live.refused(
        "a claim before the time",
        "id_draft_time_lock_claim",
        &y.key,
        json!({ "asset": asset, "ids": ids.to_string(), "memo": null }),
    );
    live.wait_until("the time lock opening", 700, || {
        live.lock_ids(&y.address, "recipient")
            .iter()
            .any(|lock| lock["lock_id"] == lock_id && lock["claimable_now"] == true)
    });
    let draft = live.draft(
        "id_draft_time_lock_claim",
        &y.key,
        json!({ "asset": asset, "ids": ids.to_string(), "memo": null }),
    );
    live.send("time-lock-claim", &draft, "time-lock-claim");
    assert_eq!(live.units(&y.address, &asset), 1_019_000);

    // ---- hash locks: claim one with its secret, take one back after its expiry is final ---------------------
    let secret = live.w.ok("id_htlc_secret_new", json!({}));
    let hash = live.w.ok("id_htlc_hash_lock", json!({ "secret": secret }));
    let expiry = live.tip() + 40;
    let draft = live.draft("id_draft_htlc_lock", &x.key, json!({ "asset": asset, "recipient": y.address, "amount": "30000", "hashLock": hash, "expiryHeight": expiry, "memo": null }));
    let claim_id = draft["escrowIds"][0]
        .as_str()
        .expect("the lock id")
        .to_owned();
    live.send("htlc-lock", &draft, "htlc-lock");
    let draft = live.draft(
        "id_draft_htlc_claim",
        &y.key,
        json!({ "asset": asset, "lockId": claim_id, "secret": secret, "memo": null }),
    );
    live.send("htlc-claim", &draft, "htlc-claim");
    assert_eq!(live.units(&y.address, &asset), 1_049_000);

    live.wait_until("the hash lock expiry being final", 900, || {
        let answer = post(
            &relay,
            "/lock",
            &json!({ "network_identifier": network["network_identifier"], "lock_id": refund_id }),
        );
        answer["lock"]["expiry_final"] == true
    });
    let before = live.units(&x.address, &asset);
    let draft = live.draft(
        "id_draft_htlc_refund",
        &x.key,
        json!({ "asset": asset, "lockId": refund_id, "memo": null }),
    );
    live.send("htlc-refund", &draft, "htlc-refund");
    assert_eq!(live.units(&x.address, &asset), before + 10_000);

    // ---- a swap: the maker offers 100 GLD for 3 ROOT, the taker takes it ----------------------------------------
    let terms = json!({
        "give": { "asset": asset, "amount": "10000" }, "want": { "asset": root, "amount": (3 * ROOT).to_string() },
        "expiryHeight": live.tip() + 80,
        "makerNonce": live.query("/account/details", &x.address)["nonce"].as_str().expect("nonce"),
    });
    let offer = live.draft(
        "id_draft_offer",
        &x.key,
        json!({ "terms": terms.to_string() }),
    );
    let signed_offer = w.ok(
        "id_offer_sign",
        json!({ "draft": offer["draft"], "carryKey": false }),
    );
    live.check(
        "an offer that is still open",
        "id_check_offer_expiry",
        &y.key,
        json!({ "expiryHeight": live.tip() + 60 }),
        true,
    );
    live.check(
        "an offer that has expired",
        "id_check_offer_expiry",
        &y.key,
        json!({ "expiryHeight": 1 }),
        false,
    );
    let read = w.ok(
        "id_offer_read",
        json!({ "link": live.link["link"], "offerFile": signed_offer["offer"] }),
    );
    let summary: Value =
        serde_json::from_str(read.as_str().expect("offer summary")).expect("offer JSON");
    assert_eq!(summary["maker"], x.address);
    let (gld_x, gld_y, root_x) = (
        live.units(&x.address, &asset),
        live.units(&y.address, &asset),
        live.units(&x.address, &root),
    );
    let draft = live.draft(
        "id_draft_swap",
        &y.key,
        json!({ "offerFile": signed_offer["offer"], "memo": null }),
    );
    live.send("swap", &draft, "swap");
    assert_eq!(live.units(&x.address, &asset), gld_x - 10_000);
    assert_eq!(live.units(&y.address, &asset), gld_y + 10_000);
    assert_eq!(live.units(&x.address, &root), root_x + 3 * ROOT);

    // ---- an account that holds little, and locks left open for the history ------------------------------------------
    // P has 100 ROOT and 10 units of GLD: a burn, an exit, a lock of 11 units or of 200 ROOT is more than it holds. The
    // page refuses those before signing; it is the node that refuses them after (`insufficient_balance`).
    let p = live.new_account();
    let outputs = json!([{ "address": p.address, "amount": (100 * ROOT).to_string() }]);
    let draft = live.draft(
        "id_draft_transfer",
        &funder,
        json!({ "outputs": outputs.to_string(), "memo": null }),
    );
    live.send("fund-poor-account", &draft, "transfer");
    let outputs = json!([{ "address": p.address, "amount": "10" }]);
    let draft = live.draft(
        "id_draft_asset_transfer",
        &x.key,
        json!({ "asset": asset, "outputs": outputs.to_string(), "memo": null }),
    );
    live.send("give-poor-account-gld", &draft, "transfer");
    live.refused(
        "a burn of more GLD than the account holds",
        "id_draft_burn_asset",
        &p.key,
        json!({ "asset": asset, "amount": "11", "memo": null }),
    );
    live.refused(
        "an exit of more GLD than the account holds",
        "id_draft_asset_exit",
        &p.key,
        json!({ "asset": asset, "amount": "11", "memo": "bridge:elsewhere:0xabc" }),
    );
    let far = ((std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs()
        - epoch_unix)
        / block_time
        / 53
        + 40)
        * 53;
    let too_much = json!([{ "address": y.address, "amount": "11", "unlockSlot": far }]);
    live.refused(
        "a time lock of more GLD than the account holds",
        "id_draft_time_lock_transfer",
        &p.key,
        json!({ "asset": asset, "entries": too_much.to_string(), "memo": null }),
    );
    let too_much =
        json!([{ "address": y.address, "amount": (200 * ROOT).to_string(), "unlockSlot": far }]);
    live.refused(
        "a time lock of more ROOT than the account holds",
        "id_draft_time_lock_transfer",
        &p.key,
        json!({ "asset": root, "entries": too_much.to_string(), "memo": null }),
    );
    let secret = live.w.ok("id_htlc_secret_new", json!({}));
    let hash = live.w.ok("id_htlc_hash_lock", json!({ "secret": secret }));
    live.refused(
        "a hash lock of more GLD than the account holds",
        "id_draft_htlc_lock",
        &p.key,
        json!({ "asset": asset, "recipient": y.address, "amount": "11", "hashLock": hash, "expiryHeight": live.tip() + 5000, "memo": null }),
    );
    // Locks for Y that stay open to the end of the run: the history of Y shows them as received.
    let open = json!([{ "address": y.address, "amount": "300", "unlockSlot": far }]);
    let draft = live.draft(
        "id_draft_time_lock_transfer",
        &x.key,
        json!({ "asset": asset, "entries": open.to_string(), "memo": null }),
    );
    live.send("time-lock-left-open", &draft, "time-lock-transfer");
    let draft = live.draft(
        "id_draft_htlc_lock",
        &x.key,
        json!({ "asset": asset, "recipient": y.address, "amount": "400", "hashLock": hash, "expiryHeight": live.tip() + 5000, "memo": null }),
    );
    live.send("htlc-lock-left-open", &draft, "htlc-lock");
    // Y gives the authority of GLD up for good (Y holds it since the offer above): nothing can change the document after.
    let draft = live.draft(
        "id_draft_authority_renounce",
        &y.key,
        json!({ "asset": asset, "memo": null }),
    );
    live.send("authority-renounce", &draft, "authority-renounce");
    live.refused(
        "a metadata update after the authority was given up",
        "id_draft_asset_metadata_update",
        &y.key,
        json!({ "asset": asset, "metadata": metadata.to_string(), "memo": null }),
    );

    // ---- keys: a second key, a replaced key, a multisig, and sends signed by each ---------------------------------
    // Z gets a second key (S): both keys are needed from then on.
    let draft = live.draft(
        "id_draft_second_key_register",
        &z.key,
        json!({ "secondKey": s.key, "memo": null }),
    );
    live.send("second-key-register", &draft, "second-key-register");
    assert_eq!(
        live.query("/account/details", &z.address)["authentication"]["state"],
        "key_and_second"
    );
    let signer = live.signer(&z.address, &[&z.key, &s.key]);
    let outputs = json!([{ "address": x.address, "amount": ROOT.to_string() }]);
    let draft = live.draft(
        "id_draft_transfer",
        &signer,
        json!({ "outputs": outputs.to_string(), "memo": null }),
    );
    live.send("send-signed-by-two-keys", &draft, "transfer");
    // A send signed by the account's own key alone is refused before it is signed.
    live.refused(
        "a send with one of the two keys",
        "id_draft_transfer",
        &z.key,
        json!({ "outputs": outputs.to_string(), "memo": null }),
    );
    // Z replaces its account key by N's key.
    let draft = live.draft(
        "id_draft_key_rotate",
        &signer,
        json!({ "target": "account", "newKey": n.key, "memo": null }),
    );
    live.send("key-rotate", &draft, "key-rotate");
    let signer = live.signer(&z.address, &[&n.key, &s.key]);
    let draft = live.draft(
        "id_draft_transfer",
        &signer,
        json!({ "outputs": outputs.to_string(), "memo": null }),
    );
    live.send("send-after-rotation", &draft, "transfer");

    // M becomes a 2 of 3 multisig of K1, K2 and K3; a send needs two of them.
    let members = json!([k1.public_key, k2.public_key, k3.public_key]);
    let draft = live.draft(
        "id_draft_multisig_register",
        &m.key,
        json!({ "threshold": 2, "members": members.to_string(), "memo": null }),
    );
    live.send("multisig-register", &draft, "multisig-register");
    assert_eq!(
        live.query("/account/details", &m.address)["authentication"]["state"],
        "multisig"
    );
    let signer = live.signer(&m.address, &[&k1.key, &k3.key]);
    let draft = live.draft(
        "id_draft_transfer",
        &signer,
        json!({ "outputs": outputs.to_string(), "memo": null }),
    );
    live.send("multisig-signed-send", &draft, "transfer");
    live.refused("a send with one of three multisig keys", "id_account_signer", &k2.key, json!({ "details": json!({ "address": m.address, "authentication": live.query("/account/details", &m.address)["authentication"] }).to_string(), "keys": [k2.key] }));

    // ---- the validator's own transactions: register, change a key, declare the share, resign -------------------------
    let name = format!(
        "deskv{}",
        m.address
            .split_once('1')
            .expect("prefix")
            .1
            .chars()
            .filter(char::is_ascii_lowercase)
            .take(12)
            .collect::<String>()
    );
    let made = w.ok(
        "id_validator_keys_new",
        json!({ "passphrase": bytes(PASSPHRASE), "again": bytes(PASSPHRASE), "label": "deskv" }),
    );
    w.ok("id_validator_keys_save", json!({ "keys": made["keys"] }));
    let draft = live.draft(
        "id_draft_validator_register_files",
        &v.key,
        json!({ "keys": made["keys"], "name": name, "memo": null }),
    );
    live.send("validator-register", &draft, "validator-register");
    let listed = post(
        &relay,
        "/validator/list",
        &json!({ "network_identifier": network["network_identifier"], "offset": 0, "limit": 100 }),
    );
    assert!(
        listed["validators"]
            .as_array()
            .expect("validators")
            .iter()
            .any(|item| item["address"] == v.address),
        "the validator is listed"
    );
    // The new key must be one no account uses yet: a wallet that was never funded.
    let spare = live.new_account();
    live.refused(
        "a validator key that an account already uses",
        "id_draft_validator_update",
        &v.key,
        json!({ "slot": "node", "newKey": k1.key, "memo": null }),
    );
    let draft = live.draft(
        "id_draft_validator_update",
        &v.key,
        json!({ "slot": "node", "newKey": spare.key, "memo": null }),
    );
    live.send("validator-update", &draft, "validator-update");
    let draft = live.draft(
        "id_draft_share_declare",
        &v.key,
        json!({ "shareBasisPoints": 2500, "intervalDays": 7, "payout": v.address, "memo": null }),
    );
    live.send("share-declare", &draft, "share-declare");
    let draft = live.draft(
        "id_draft_validator_resign",
        &v.key,
        json!({ "kind": "temporary", "memo": null }),
    );
    live.send("validator-resign", &draft, "validator-resign");

    w.ok("id_link_close", json!({ "link": live.link["link"] }));
    w.ok("wallet_lock", json!({}));
    println!(
        "LIVE ACCOUNTS x={} y={} z={} m={} v={} funder={}",
        x.address, y.address, z.address, m.address, v.address, fixture_address
    );
    println!("LIVE ASSET {asset}");
    println!("LIVE POOR {} holds 100 ROOT and 10 units of GLD", p.address);
    println!("LIVE SUMMARY {} steps", live.log.borrow().len());
    for line in live.log.borrow().iter() {
        println!("LIVE LOG {line}");
    }
}
