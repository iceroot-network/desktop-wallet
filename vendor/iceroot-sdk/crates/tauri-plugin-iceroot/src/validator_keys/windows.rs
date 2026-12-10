//! Private files on Windows. There is no file mode: every folder and file is made with an explicit,
//! protected access list (see `iceroot-private-files`): the owner is the current user's SID, nothing
//! is inherited from the parent folder, and one access-allowed entry gives that SID full control and
//! nobody else anything. A file is made with `CREATE_NEW` under a temporary name beside its target,
//! written, flushed to the disk, closed, and moved to its name without replacing anything
//! (`MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`, written through). It is read back through a
//! handle that does not follow a link, and its access list is read from that handle and must be
//! exactly the one entry, which is the Windows form of the Unix mode check, before anything is
//! signed.

use std::io::{ErrorKind, Read, Write};
use std::path::Path;

use heartwood_keystore::format::FILE_LEN;
use zeroize::Zeroizing;

use super::{io_refusal, key_file_exists, refusal};
use crate::error::{Error, Result};

/// Makes the folder (one level; its parent must exist) with the access list of a private folder.
pub(super) fn create_private_folder(folder: &Path) -> std::io::Result<()> {
    iceroot_private_files::create_private_dir(folder)
}

/// Writes `bytes` to the new file `path`, private to the current user: to `temporary` beside it
/// (created new, with the private access list, held by no one else while it is open), flushed to the
/// disk, closed, then moved to `path`, which is refused when anything is there. The caller removes
/// `temporary`.
pub(super) fn write_new(path: &Path, temporary: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = iceroot_private_files::create_private_file_new(temporary)
        .map_err(|error| io_refusal("the key file could not be written", &error))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|error| io_refusal("the key file could not be written", &error))?;
    // Closed before the move: a file that is open cannot be renamed.
    drop(file);
    iceroot_private_files::move_new(temporary, path).map_err(|error| {
        if error.kind() == ErrorKind::AlreadyExists {
            key_file_exists(path)
        } else {
            io_refusal("the key file could not be put in place", &error)
        }
    })
}

/// Nothing to do: the move was written through to the disk.
pub(super) fn sync_folder(_folder: &Path) {}

/// The bytes of the key file at `path`, read through one handle that does not follow a link: it
/// must be a regular file of exactly the format's length whose owner is the current user and whose
/// access list is the one protected entry for that user and nothing else.
pub(super) fn read_private(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
    let reread = |error: &std::io::Error| io_refusal("the key file could not be read again", error);
    let refused = |error: std::io::Error| {
        if error.kind() == ErrorKind::InvalidInput {
            not_private_or_wrong_size()
        } else {
            reread(&error)
        }
    };
    let mut file = iceroot_private_files::open_no_follow(path).map_err(refused)?;
    let meta = file.metadata().map_err(|error| reread(&error))?;
    let private = iceroot_private_files::is_private(&file).map_err(|error| reread(&error))?;
    if !meta.is_file() || !private || meta.len() != FILE_LEN as u64 {
        return Err(not_private_or_wrong_size());
    }
    // One byte more than the format, so that a file that grew meanwhile is seen to be longer.
    let mut bytes = Zeroizing::new(Vec::with_capacity(FILE_LEN + 1));
    (&mut file)
        .take(FILE_LEN as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| reread(&error))?;
    if bytes.len() != FILE_LEN {
        return Err(not_private_or_wrong_size());
    }
    Ok(bytes)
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

    use std::path::Path;

    fn sid() -> String {
        iceroot_private_files::current_user_sid().unwrap()
    }

    /// The folder's list is the one protected entry for the current user, passed on to its content.
    pub(crate) fn assert_private_folder(path: &Path) {
        let folder = iceroot_private_files::open_folder(path).unwrap();
        let me = sid();
        let text = iceroot_private_files::describe(&folder).unwrap();
        assert!(
            text.starts_with(&format!("O:{me}D:P(A;OICI;FA;;;{me})")),
            "{text}"
        );
        assert!(iceroot_private_files::is_private(&folder).unwrap());
    }

    /// The file's list is the one protected entry for the current user and nothing else.
    pub(crate) fn assert_private_file(path: &Path) {
        let file = iceroot_private_files::open_no_follow(path).unwrap();
        let me = sid();
        assert_eq!(
            iceroot_private_files::describe(&file).unwrap(),
            format!("O:{me}D:P(A;;FA;;;{me})")
        );
        assert!(iceroot_private_files::is_private(&file).unwrap());
    }
}
