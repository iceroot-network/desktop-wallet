//! A validator's two keys, the consensus key and the node key: made here, held here and saved as
//! the encrypted key files the Heartwood node opens (`heartwood-keystore`, the node's own crate;
//! the format is `docs/keystore-format.md` of Heartwood Core, 146 bytes).
//!
//! What the page sees is a handle (a number), the ids of the two keys (public) and the paths of
//! the two files. The two seeds come from the operating system's randomness inside the node's
//! key file code and never cross to the page: they live sealed in the files' bytes and, opened,
//! in the two [`IdKey`]s that make the proofs of possession. The passphrase arrives once, as a
//! [`Secret`], is held in locked memory and is wiped with the keys.
//!
//! The order of a registration is: [`new`] (keys made, nothing on disk) -> the draft of the
//! registration, whose proofs the two keys make -> the holder confirms -> [`save`] (the two files
//! are written, read again, opened with the passphrase and their public keys compared with the
//! held keys) -> the draft is signed. `sign` refuses a registration whose keys are not saved
//! (`KeyFilesNotSaved`), so a registration that was sent never lacks its key files.
//!
//! Files are written only on Unix (Linux and macOS); the node's crates use Unix system calls. On
//! another platform every command here answers `Unsupported`.

use serde::Serialize;

use crate::codec::Secret;
use crate::error::{Error, Result};
use crate::state::{Iceroot, Page};

/// The most key pairs a page holds at once (a registration needs one).
#[cfg(unix)]
const MOST_HELD: usize = 2;

/// What the page learns when the keys are made.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeysInfo {
    /// The handle of the pair.
    pub(crate) keys: u64,
    /// The id of the consensus key: what the key file's header says and `heartwood key inspect`
    /// shows.
    pub(crate) consensus_key_id: String,
    /// The id of the node key, as for the consensus key.
    pub(crate) node_key_id: String,
    /// The node id: the hash of the node key's public key that peers pin the relay by.
    pub(crate) node_id: String,
    /// The folder the files will be written to.
    pub(crate) folder: String,
    /// The path of the consensus key file.
    pub(crate) consensus_file: String,
    /// The path of the node key file.
    pub(crate) node_file: String,
}

/// The two files written, read again and checked.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedInfo {
    pub(crate) folder: String,
    pub(crate) consensus_file: String,
    pub(crate) node_file: String,
    pub(crate) consensus_key_id: String,
    pub(crate) node_key_id: String,
}

#[cfg(not(unix))]
fn unsupported() -> Error {
    Error::coded(
        "Unsupported",
        "validator key files can be made on Linux and macOS in this version",
    )
}

#[cfg(not(unix))]
pub(crate) use not_unix::Held;

#[cfg(not(unix))]
mod not_unix {
    use crate::error::Result;
    use iceroot_sdk_bindings::id::build::{Builder, Draft};

    /// Nothing is held where the files cannot be written.
    pub(crate) struct Held;

    impl Held {
        pub(crate) fn is_saved(&self) -> bool {
            false
        }

        #[allow(dead_code)]
        pub(crate) fn mark_saved(&mut self) {}

        pub(crate) fn register(&self, _: &Builder, _: Option<&str>) -> Result<Draft> {
            Err(super::unsupported())
        }
    }
}

#[cfg(not(unix))]
pub(crate) async fn new(
    _state: &Iceroot,
    _page: &Page,
    _passphrase: Secret,
    _again: Secret,
    _label: &str,
) -> Result<KeysInfo> {
    Err(unsupported())
}

#[cfg(not(unix))]
pub(crate) async fn save(_state: &Iceroot, _page: &Page, _keys: u64) -> Result<SavedInfo> {
    Err(unsupported())
}

#[cfg(unix)]
pub(crate) use files::Held;

/// Makes a new pair of keys sealed under `passphrase` (typed twice: `again`), for a validator
/// whose files are named after `label` (1 to 20 lower-case letters), holds it for `page`, and
/// writes nothing. The key derivation is slow on purpose and runs off the async runtime.
#[cfg(unix)]
pub(crate) async fn new(
    state: &Iceroot,
    page: &Page,
    passphrase: Secret,
    again: Secret,
    label: &str,
) -> Result<KeysInfo> {
    let label = label.to_owned();
    let folder = state.validator_keys_folder();
    let (held, info) = tauri::async_runtime::spawn_blocking(move || {
        let held = files::Held::create(&passphrase, &again, &label, folder)?;
        let info = held.info()?;
        Ok::<_, Error>((held, info))
    })
    .await
    .map_err(|error| Error::argument(format!("the call did not complete: {error}")))??;
    let keys = state.add_validator_keys(page, held, MOST_HELD)?;
    Ok(KeysInfo { keys, ..info })
}

/// Writes the two key files of `keys` and checks them: each file is read again, opened with the
/// passphrase, and its public key and key id compared with the held key's. A file that already
/// exists is never overwritten. When anything fails, the files this call wrote are removed.
#[cfg(unix)]
pub(crate) async fn save(state: &Iceroot, page: &Page, keys: u64) -> Result<SavedInfo> {
    let plan = state.with(&page.label, |handles| {
        handles
            .validator_keys
            .get(&keys)
            .map(files::Held::save_plan)
            .ok_or_else(Error::key_released)
    })?;
    let info = tauri::async_runtime::spawn_blocking(move || files::save(plan))
        .await
        .map_err(|error| Error::argument(format!("the call did not complete: {error}")))??;
    // Marked saved only while the page and the keys are still the ones the call started with.
    state.mark_validator_keys_saved(page, keys)?;
    Ok(info)
}

#[cfg(unix)]
mod files {
    use std::fs::{self, File, OpenOptions};
    use std::io::{ErrorKind, Write};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use heartwood_keystore::format::FILE_LEN;
    use heartwood_keystore::{KdfParams, KeyKind, Keystore, Passphrase};
    use iceroot_sdk_bindings::id::build::{Builder, Draft};
    use iceroot_sdk_bindings::id::keys::IdKey;
    use zeroize::Zeroizing;

    use super::{KeysInfo, SavedInfo};
    use crate::codec::{Secret, to_hex};
    use crate::error::{Error, Result};

    /// The folder, in the holder's home, the files are written to.
    const FOLDER: &str = "iceroot-validator-keys";

    /// One of the two keys: the sealed file as it will be written, and the key opened from it.
    struct Entry {
        keystore: Keystore,
        key: IdKey,
        public_key: Vec<u8>,
        key_id: [u8; 32],
        path: PathBuf,
    }

    /// The pair held for one registration.
    pub(crate) struct Held {
        consensus: Entry,
        node: Entry,
        passphrase: Passphrase,
        folder: PathBuf,
        saved: bool,
    }

    /// What [`save`] needs, taken out of the held pair so the work can run off the runtime.
    pub(crate) struct SavePlan {
        folder: PathBuf,
        files: [PlannedFile; 2],
        passphrase: Passphrase,
        /// The files were written by an earlier call: they are checked again, never rewritten.
        already_saved: bool,
    }

    struct PlannedFile {
        path: PathBuf,
        keystore: Keystore,
        public_key: Vec<u8>,
        key_id: [u8; 32],
    }

    fn refusal(code: &'static str, message: &'static str) -> Error {
        Error::coded(code, message)
    }

    fn io_refusal(what: &'static str, error: &std::io::Error) -> Error {
        // The operating system's reason (a kind, never a path or a secret).
        Error::argument(format!("{what}: {}", error.kind()))
    }

    /// The folder when the application names none: `iceroot-validator-keys` in the home folder.
    fn default_folder() -> Result<PathBuf> {
        let home = std::env::home_dir()
            .filter(|home| home.is_absolute())
            .ok_or_else(|| refusal("InvalidArgument", "the home folder could not be found"))?;
        Ok(home.join(FOLDER))
    }

    /// Whether `label` is a validator name: 1 to 20 lower-case letters.
    fn label_ok(label: &str) -> bool {
        (1..=20).contains(&label.len()) && label.bytes().all(|byte| byte.is_ascii_lowercase())
    }

    fn exists(path: &Path) -> bool {
        // A link counts, whatever it points at.
        fs::symlink_metadata(path).is_ok()
    }

    fn key_error(error: heartwood_keystore::KeystoreError) -> Error {
        // The crate's messages never carry a secret, but only a fixed text goes to the page.
        let _ = error;
        refusal("InvalidArgument", "the key file could not be made")
    }

    /// An entry made from a freshly sealed key file: the seed is opened from the file's own
    /// sealed bytes (so the key that proves is the key the file holds) and wiped.
    fn entry_of(keystore: Keystore, passphrase: &Passphrase, path: PathBuf) -> Result<Entry> {
        let unlocked = keystore.open(passphrase).map_err(key_error)?;
        let mut seed = Zeroizing::new(unlocked.secret_bytes().to_vec());
        let key = IdKey::from_seed(&mut seed)?;
        let public_key = key.public_key()?;
        let opened = unlocked.public_key().map_err(key_error)?;
        let key_id = keystore.info().key_id.0;
        if opened.as_bytes() != public_key.as_slice() || opened.key_id().0 != key_id {
            return Err(refusal(
                "InvalidArgument",
                "the key made from the file is not the file's key",
            ));
        }
        Ok(Entry {
            keystore,
            key,
            public_key,
            key_id,
            path,
        })
    }

    impl Held {
        /// Makes the pair: two new keys from the system's randomness, sealed under the passphrase
        /// at the default cost of `heartwood key new` (256 MiB, 3 passes), and the keys opened
        /// from them. Nothing is written.
        pub(crate) fn create(
            passphrase: &Secret,
            again: &Secret,
            label: &str,
            folder: Option<PathBuf>,
        ) -> Result<Held> {
            if !label_ok(label) {
                return Err(refusal(
                    "InvalidArgument",
                    "the name for the key files is 1 to 20 lower-case letters",
                ));
            }
            let typed = passphrase.copy();
            if typed.as_slice() != again.copy().as_slice() {
                return Err(refusal(
                    "PassphrasesDiffer",
                    "the two passphrases are not the same",
                ));
            }
            let mut bytes = typed;
            let passphrase = Passphrase::new(std::mem::take(&mut *bytes));
            passphrase.check_new().map_err(|_| {
                refusal(
                    "PassphraseLength",
                    "the passphrase of a key file is 8 to 1,024 bytes",
                )
            })?;
            let folder = match folder {
                Some(folder) => folder,
                None => default_folder()?,
            };
            let consensus_path = folder.join(format!("{label}-consensus.key"));
            let node_path = folder.join(format!("{label}-node.key"));
            for path in [&consensus_path, &node_path] {
                if exists(path) {
                    return Err(Error::from(
                        iceroot_sdk_bindings::BindingError::with_details(
                            "KeyFileExists",
                            "a key file of this name is already there; nothing was overwritten",
                            serde_json::json!({ "file": path.to_string_lossy() }),
                        ),
                    ));
                }
            }
            let make = |path: PathBuf| -> Result<Entry> {
                let keystore =
                    Keystore::generate(KeyKind::MlDsa65, &passphrase, KdfParams::DEFAULT)
                        .map_err(key_error)?;
                entry_of(keystore, &passphrase, path)
            };
            let consensus = make(consensus_path)?;
            let node = make(node_path)?;
            if consensus.key_id == node.key_id {
                return Err(refusal(
                    "InvalidArgument",
                    "the two keys are the same key: nothing was made",
                ));
            }
            Ok(Held {
                consensus,
                node,
                passphrase,
                folder,
                saved: false,
            })
        }

        /// What the page may know of the pair.
        pub(crate) fn info(&self) -> Result<KeysInfo> {
            let node_id = self.node.key.key()?.node_id();
            Ok(KeysInfo {
                keys: 0,
                consensus_key_id: to_hex(&self.consensus.key_id),
                node_key_id: to_hex(&self.node.key_id),
                node_id: to_hex(&node_id),
                folder: self.folder.to_string_lossy().into_owned(),
                consensus_file: self.consensus.path.to_string_lossy().into_owned(),
                node_file: self.node.path.to_string_lossy().into_owned(),
            })
        }

        /// Whether the files were written and checked.
        pub(crate) fn is_saved(&self) -> bool {
            self.saved
        }

        pub(crate) fn mark_saved(&mut self) {
            self.saved = true;
        }

        /// The `VALIDATOR_REGISTER` of `name` (or of the name the account holds, `None`) with
        /// the two keys, each proving itself for its role at the builder's sender and nonce.
        pub(crate) fn register(&self, builder: &Builder, name: Option<&str>) -> Result<Draft> {
            let consensus = builder.prove("consensus", &self.consensus.key)?;
            let node = builder.prove("node", &self.node.key)?;
            Ok(builder.validator_register(name, &consensus, &node)?)
        }

        pub(crate) fn save_plan(&self) -> SavePlan {
            let planned = |entry: &Entry| PlannedFile {
                path: entry.path.clone(),
                keystore: entry.keystore.clone(),
                public_key: entry.public_key.clone(),
                key_id: entry.key_id,
            };
            SavePlan {
                folder: self.folder.clone(),
                files: [planned(&self.consensus), planned(&self.node)],
                passphrase: self.passphrase.clone(),
                already_saved: self.saved,
            }
        }
    }

    static TEMPORARY: AtomicU64 = AtomicU64::new(0);

    /// The folder, made private if it is new; an existing one must be a real folder.
    fn ensure_folder(folder: &Path) -> Result<()> {
        match fs::symlink_metadata(folder) {
            Ok(meta) if meta.is_dir() => Ok(()),
            Ok(_) => Err(refusal(
                "InvalidArgument",
                "the key folder in the home folder is not a folder",
            )),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                let mut builder = fs::DirBuilder::new();
                std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
                builder
                    .create(folder)
                    .map_err(|error| io_refusal("the key folder could not be made", &error))
            }
            Err(error) => Err(io_refusal("the key folder could not be read", &error)),
        }
    }

    /// Writes `bytes` to the new file `path`, mode 0600: to a temporary file beside it, synced,
    /// then linked into place, which fails when `path` exists, so no file is ever overwritten
    /// and no part of one is ever left at `path`.
    fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
        let folder = path
            .parent()
            .ok_or_else(|| refusal("InvalidArgument", "the key file has no folder"))?;
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let temporary = folder.join(format!(
            ".{name}.{}.{}.tmp",
            std::process::id(),
            TEMPORARY.fetch_add(1, Ordering::Relaxed)
        ));
        let result = (|| -> Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&temporary)
                .map_err(|error| io_refusal("the key file could not be written", &error))?;
            fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
                .map_err(|error| io_refusal("the key file could not be made private", &error))?;
            file.write_all(bytes)
                .and_then(|()| file.sync_all())
                .map_err(|error| io_refusal("the key file could not be written", &error))?;
            drop(file);
            fs::hard_link(&temporary, path).map_err(|error| {
                if error.kind() == ErrorKind::AlreadyExists {
                    Error::from(iceroot_sdk_bindings::BindingError::with_details(
                        "KeyFileExists",
                        "a key file of this name is already there; nothing was overwritten",
                        serde_json::json!({ "file": path.to_string_lossy() }),
                    ))
                } else {
                    io_refusal("the key file could not be put in place", &error)
                }
            })
        })();
        let _ = fs::remove_file(&temporary);
        result?;
        // The folder's entry is on disk too.
        if let Ok(dir) = File::open(folder) {
            let _ = dir.sync_all();
        }
        Ok(())
    }

    /// Reads the file at `path` and opens it: it must be a regular file of exactly the format's
    /// length that nobody but its owner can reach, the passphrase must open it, and the key id
    /// and public key it gives must be the expected ones.
    fn check_file(path: &Path, file: &PlannedFile, passphrase: &Passphrase) -> Result<()> {
        let meta = fs::symlink_metadata(path)
            .map_err(|error| io_refusal("the key file could not be read again", &error))?;
        if !meta.is_file() || meta.mode() & 0o077 != 0 || meta.len() != FILE_LEN as u64 {
            return Err(refusal(
                "KeyFileCheck",
                "the key file written is not a private file of the right size",
            ));
        }
        let bytes = Zeroizing::new(
            fs::read(path)
                .map_err(|error| io_refusal("the key file could not be read again", &error))?,
        );
        let read = Keystore::decode(&bytes).map_err(|_| {
            refusal(
                "KeyFileCheck",
                "the key file written does not read as a key file",
            )
        })?;
        if read.info().key_id.0 != file.key_id {
            return Err(refusal(
                "KeyFileCheck",
                "the key file written names another key than the one made",
            ));
        }
        let opened = read.open(passphrase).map_err(|_| {
            refusal(
                "KeyFileCheck",
                "the key file written does not open with the passphrase",
            )
        })?;
        let public = opened.public_key().map_err(key_error)?;
        if public.as_bytes() != file.public_key.as_slice() || public.key_id().0 != file.key_id {
            return Err(refusal(
                "KeyFileCheck",
                "the key file written holds another key than the one made",
            ));
        }
        Ok(())
    }

    /// Writes both files and checks both; on any failure removes the files this call wrote. For a
    /// pair whose files an earlier call wrote, the files are only read and checked again.
    pub(crate) fn save(plan: SavePlan) -> Result<SavedInfo> {
        if plan.already_saved {
            for file in &plan.files {
                check_file(&file.path, file, &plan.passphrase)?;
            }
            return Ok(saved_info(&plan));
        }
        ensure_folder(&plan.folder)?;
        // The first refusal: a file that is already there, before anything is written.
        for file in &plan.files {
            if exists(&file.path) {
                return Err(Error::from(
                    iceroot_sdk_bindings::BindingError::with_details(
                        "KeyFileExists",
                        "a key file of this name is already there; nothing was overwritten",
                        serde_json::json!({ "file": file.path.to_string_lossy() }),
                    ),
                ));
            }
        }
        let mut written: Vec<&Path> = Vec::new();
        let outcome = (|| -> Result<()> {
            for file in &plan.files {
                write_new(&file.path, &file.keystore.encode())?;
                written.push(&file.path);
            }
            for file in &plan.files {
                check_file(&file.path, file, &plan.passphrase)?;
            }
            Ok(())
        })();
        if let Err(error) = outcome {
            for path in written {
                let _ = fs::remove_file(path);
            }
            return Err(error);
        }
        Ok(saved_info(&plan))
    }

    fn saved_info(plan: &SavePlan) -> SavedInfo {
        let [consensus, node] = &plan.files;
        SavedInfo {
            folder: plan.folder.to_string_lossy().into_owned(),
            consensus_file: consensus.path.to_string_lossy().into_owned(),
            node_file: node.path.to_string_lossy().into_owned(),
            consensus_key_id: to_hex(&consensus.key_id),
            node_key_id: to_hex(&node.key_id),
        }
    }

    #[cfg(test)]
    mod tests {
        #![allow(
            clippy::unwrap_used,
            clippy::expect_used,
            clippy::panic,
            clippy::indexing_slicing
        )]

        use std::os::unix::fs::PermissionsExt;
        use std::sync::atomic::{AtomicU32, Ordering};

        use heartwood_keystore::{KdfParams, Keystore, Passphrase};

        use super::*;

        static NEXT: AtomicU32 = AtomicU32::new(0);

        /// A folder of the test's own under the system's temporary folder, removed at the end.
        struct Scratch(PathBuf);

        impl Scratch {
            fn new() -> Scratch {
                let path = std::env::temp_dir().join(format!(
                    "iceroot-validator-keys-test-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::SeqCst)
                ));
                Scratch(path)
            }
        }

        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        fn secret(text: &str) -> Secret {
            serde_json::from_value(serde_json::json!(text.as_bytes())).unwrap()
        }

        const PASSPHRASE: &str = "correct horse battery staple";

        fn held(folder: &Path) -> Held {
            Held::create(
                &secret(PASSPHRASE),
                &secret(PASSPHRASE),
                "alder",
                Some(folder.to_path_buf()),
            )
            .unwrap()
        }

        #[test]
        fn the_files_open_with_the_nodes_keystore_and_hold_the_keys_the_header_names() {
            let scratch = Scratch::new();
            let keys = held(&scratch.0);
            let info = keys.info().unwrap();
            assert!(!scratch.0.exists(), "making the keys writes nothing");
            let saved = save(keys.save_plan()).unwrap();
            assert_eq!(saved.consensus_key_id, info.consensus_key_id);
            assert_eq!(saved.node_key_id, info.node_key_id);
            assert_eq!(
                fs::metadata(&scratch.0).unwrap().permissions().mode() & 0o777,
                0o700
            );
            for (path, key_id, entry) in [
                (
                    scratch.0.join("alder-consensus.key"),
                    &info.consensus_key_id,
                    &keys.consensus,
                ),
                (scratch.0.join("alder-node.key"), &info.node_key_id, &keys.node),
            ] {
                let raw = fs::read(&path).unwrap();
                assert_eq!(raw.len(), 146, "a version 1 key file");
                assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
                // The node's own crate reads the file and opens it with the passphrase.
                let keystore = Keystore::decode(&raw).unwrap();
                assert_eq!(to_hex(&keystore.info().key_id.0), *key_id);
                assert_eq!(keystore.info().kdf, KdfParams::DEFAULT);
                let unlocked = keystore
                    .open(&Passphrase::new(PASSPHRASE.as_bytes().to_vec()))
                    .unwrap();
                let public = unlocked.public_key().unwrap();
                assert_eq!(public.as_bytes(), entry.public_key.as_slice());
                assert_eq!(to_hex(&public.key_id().0), *key_id);
                assert!(
                    keystore
                        .open(&Passphrase::new(b"not the passphrase".to_vec()))
                        .is_err()
                );
            }
            assert_ne!(info.consensus_key_id, info.node_key_id);
        }

        #[test]
        fn a_file_that_is_there_is_never_overwritten_and_nothing_else_is_written() {
            let scratch = Scratch::new();
            fs::create_dir_all(&scratch.0).unwrap();
            fs::write(scratch.0.join("alder-node.key"), b"keep me").unwrap();
            let error = Held::create(
                &secret(PASSPHRASE),
                &secret(PASSPHRASE),
                "alder",
                Some(scratch.0.clone()),
            )
            .err()
            .unwrap();
            assert_eq!(serde_json::to_value(&error).unwrap()["code"], "KeyFileExists");
            // A file that appears after the keys were made refuses the save before anything is written.
            fs::remove_file(scratch.0.join("alder-node.key")).unwrap();
            let keys = held(&scratch.0);
            fs::write(scratch.0.join("alder-node.key"), b"keep me").unwrap();
            let error = save(keys.save_plan()).err().unwrap();
            assert_eq!(serde_json::to_value(&error).unwrap()["code"], "KeyFileExists");
            assert_eq!(fs::read(scratch.0.join("alder-node.key")).unwrap(), b"keep me");
            assert!(!scratch.0.join("alder-consensus.key").exists());
        }

        #[test]
        fn a_saved_pair_is_checked_again_and_not_rewritten() {
            let scratch = Scratch::new();
            let mut keys = held(&scratch.0);
            save(keys.save_plan()).unwrap();
            keys.mark_saved();
            let before = fs::read(scratch.0.join("alder-consensus.key")).unwrap();
            save(keys.save_plan()).unwrap();
            assert_eq!(fs::read(scratch.0.join("alder-consensus.key")).unwrap(), before);
            // A file changed meanwhile is caught by the check.
            let mut changed = before.clone();
            changed[100] ^= 1;
            fs::write(scratch.0.join("alder-consensus.key"), changed).unwrap();
            assert!(save(keys.save_plan()).is_err());
        }

        #[test]
        fn the_passphrase_and_the_name_follow_the_rules_of_key_new() {
            let scratch = Scratch::new();
            let make = |passphrase: &str, again: &str, label: &str| {
                Held::create(
                    &secret(passphrase),
                    &secret(again),
                    label,
                    Some(scratch.0.clone()),
                )
                .err()
                .map(|error| serde_json::to_value(&error).unwrap()["code"].clone())
            };
            assert_eq!(make("12345678", "1234567x", "alder"), Some("PassphrasesDiffer".into()));
            assert_eq!(make("1234567", "1234567", "alder"), Some("PassphraseLength".into()));
            let long = "x".repeat(1025);
            assert_eq!(make(&long, &long, "alder"), Some("PassphraseLength".into()));
            for label in ["", "Alder", "al-der", "abcdefghijklmnopqrstu", "../x"] {
                assert_eq!(make(PASSPHRASE, PASSPHRASE, label), Some("InvalidArgument".into()), "{label}");
            }
            assert!(!scratch.0.exists(), "a refusal makes no folder and no file");
        }
    }
}
