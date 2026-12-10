//! Private files on Unix: a folder of mode `0700`, files of mode `0600`, a finished temporary file
//! linked into place (which fails when anything is there). The same code that the first version of
//! the validator key commands held in `validator_keys.rs`, moved here beside the Windows code.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

use heartwood_keystore::format::FILE_LEN;
use zeroize::Zeroizing;

use super::{io_refusal, key_file_exists, refusal};
use crate::error::{Error, Result};

/// Makes the folder with mode `0700` (one level; its parent must exist).
pub(super) fn create_private_folder(folder: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.mode(0o700);
    builder.create(folder)
}

/// Writes `bytes` to the new file `path`, mode 0600: to `temporary` beside it, synced, then
/// linked into place, which fails when `path` exists. The caller removes `temporary`.
pub(super) fn write_new(path: &Path, temporary: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(temporary)
        .map_err(|error| io_refusal("the key file could not be written", &error))?;
    fs::set_permissions(temporary, fs::Permissions::from_mode(0o600))
        .map_err(|error| io_refusal("the key file could not be made private", &error))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|error| io_refusal("the key file could not be written", &error))?;
    drop(file);
    fs::hard_link(temporary, path).map_err(|error| {
        if error.kind() == ErrorKind::AlreadyExists {
            key_file_exists(path)
        } else {
            io_refusal("the key file could not be put in place", &error)
        }
    })
}

/// The folder's entry is on disk too (best effort).
pub(super) fn sync_folder(folder: &Path) {
    if let Ok(dir) = File::open(folder) {
        let _ = dir.sync_all();
    }
}

/// The bytes of the key file at `path`, which must be a regular file (a link is not followed) of
/// exactly the format's length that neither the group nor others have any permission over.
pub(super) fn read_private(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
    let meta = fs::symlink_metadata(path)
        .map_err(|error| io_refusal("the key file could not be read again", &error))?;
    if !meta.is_file() || meta.mode() & 0o077 != 0 || meta.len() != FILE_LEN as u64 {
        return Err(not_private_or_wrong_size());
    }
    fs::read(path)
        .map(Zeroizing::new)
        .map_err(|error| io_refusal("the key file could not be read again", &error))
}

fn not_private_or_wrong_size() -> Error {
    refusal(
        "KeyFileCheck",
        "the key file written is not a private file of the right size",
    )
}

#[cfg(test)]
pub(super) mod tests {
    #![allow(clippy::unwrap_used)]

    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    /// The folder is mode 0700.
    pub(crate) fn assert_private_folder(path: &Path) {
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    /// The file is mode 0600.
    pub(crate) fn assert_private_file(path: &Path) {
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
