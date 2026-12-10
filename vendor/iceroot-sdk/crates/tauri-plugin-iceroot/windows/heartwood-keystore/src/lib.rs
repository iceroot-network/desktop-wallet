//! The node's encrypted key file crate, `heartwood-keystore`, for Windows.
//!
//! The wallet writes a validator's two key files with the node's own sealing, opening and format
//! code, so that the files are the ones the node opens (`docs/keystore-format.md` of Heartwood
//! Core, 146 bytes). The node's crate cannot be built for Windows as it is: its `file` module is
//! written with Unix system calls, and its secret-memory crate, `heartwood-memlock`, with `mmap` and
//! `mlock`. The two crates are frozen (their sources are pinned byte for byte and must not be
//! edited), so this crate does not change them. It takes the node's sources that hold no Unix call
//! (`error`, `format`, `keystore`, `passphrase`, `secret`) from `vendor/heartwood-keystore/src/` by
//! path, unchanged, and leaves `file` out (the wallet writes and reads the files with its own
//! Windows code, `private-files`, beside this crate).
//!
//! What the node's crates would give and this crate does not: [`SecretBuf`] here is a buffer of fixed
//! capacity that is wiped when dropped, but it is ordinary heap memory: it is **not locked out of the
//! paging file** (`is_locked()` is always `false`), as the node's is on Linux. The passphrase and the
//! opened seeds are held in such buffers for as long as a registration is open and are wiped with
//! them.
//!
//! The plugin depends on this crate under the name `heartwood_keystore` on Windows, and on the node's
//! crate under the same name on Unix, so the code that uses it is one code.

#![forbid(unsafe_code)]

// The node's sources name their secret-memory crate `heartwood_memlock`; here that name is this
// crate's own module (`secret_buf`), re-exported below.
extern crate self as heartwood_memlock;

#[path = "../../../../../vendor/heartwood-keystore/src/error.rs"]
pub mod error;
#[path = "../../../../../vendor/heartwood-keystore/src/format.rs"]
pub mod format;
#[path = "../../../../../vendor/heartwood-keystore/src/keystore.rs"]
mod keystore;
#[path = "../../../../../vendor/heartwood-keystore/src/passphrase.rs"]
pub mod passphrase;
#[path = "../../../../../vendor/heartwood-keystore/src/secret.rs"]
mod secret;
mod secret_buf;

pub use crate::error::KeystoreError;
pub use crate::format::{KdfParams, KeyKind};
pub use crate::keystore::{KeyInfo, Keystore, LockedKey, Unlocked};
pub use crate::passphrase::Passphrase;
pub use crate::secret_buf::{CapacityError, SecretBuf, failure_count, take_failure_note};
