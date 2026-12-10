//! Files and a folder that only the current Windows user can reach.
//!
//! Windows has no file mode. What `0600` and `0700` mean on Unix is, here, an access list (a DACL)
//! written into the object when it is created, so that no instant exists in which it is reachable by
//! anyone else:
//!
//! - the owner is the current user's SID (not the Administrators group, which an elevated process
//!   would otherwise be made the owner by default);
//! - the DACL is **protected** (nothing is inherited from the parent folder) and holds **one**
//!   access-allowed entry: `FILE_ALL_ACCESS` for the current user's SID alone. A folder's entry also
//!   passes to what is made inside it (object and container inherit). No `Everyone`, no `Users`, no
//!   `Administrators` and no `SYSTEM` entry is written. Windows lets an administrator take ownership
//!   of any file and `SYSTEM` use its backup privilege: that is the operating system's own reach,
//!   not an entry in the list, and no access list can remove it.
//!
//! Files are made with `CREATE_NEW` (a file or a link already at the name makes the call fail, so
//! nothing is ever opened over), written under a temporary name and moved into place with
//! `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` (so a name that appeared meanwhile is never
//! replaced). A file is read back through a handle that does not follow a link, and
//! [`is_private`] reads the list from that same handle and answers whether it is exactly the one
//! entry above.
//!
//! Every Win32 call is in `win32.rs`, the one file where unsafe code is allowed.

#![cfg(windows)]

mod win32;

use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;

pub use crate::win32::FILE_ATTRIBUTE_REPARSE_POINT;

use crate::win32::{Descriptor, UserSid};

/// A path as the wide, NUL-ended string the Win32 calls take. A name with a NUL in it is refused.
fn wide(path: &Path) -> io::Result<Vec<u16>> {
    let mut text: Vec<u16> = path.as_os_str().encode_wide().collect();
    if text.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "a path with a NUL in it",
        ));
    }
    text.push(0);
    Ok(text)
}

/// The folder's own list: the current user, full control, passed on to everything made inside it.
fn folder_descriptor(user: &UserSid) -> io::Result<Descriptor> {
    let sid = user.to_text()?;
    Descriptor::from_sddl(&format!("O:{sid}D:P(A;OICI;FA;;;{sid})"))
}

/// A file's own list: the current user, full control, nothing else.
fn file_descriptor(user: &UserSid) -> io::Result<Descriptor> {
    let sid = user.to_text()?;
    Descriptor::from_sddl(&format!("O:{sid}D:P(A;;FA;;;{sid})"))
}

/// Makes the folder `path` (its parent must exist: one level, like the Unix code) with the list of
/// a private folder. It is an error of kind `AlreadyExists` when anything is at `path`; an existing
/// folder is not changed.
pub fn create_private_dir(path: &Path) -> io::Result<()> {
    let name = wide(path)?;
    let user = UserSid::current()?;
    let descriptor = folder_descriptor(&user)?;
    win32::create_directory(&name, &descriptor)
}

/// Makes the new file `path` with the list of a private file, open for writing, and the only
/// handle to it (nobody else may open it while it is open). It is an error of kind `AlreadyExists`
/// when anything, a link included, is at `path`.
pub fn create_private_file_new(path: &Path) -> io::Result<File> {
    let name = wide(path)?;
    let user = UserSid::current()?;
    let descriptor = file_descriptor(&user)?;
    win32::create_file_new(&name, &descriptor)
}

/// `ERROR_SHARING_VIOLATION`: somebody else, a virus scanner or an indexer that has just seen the
/// closed file, still has it open without allowing a rename.
const SHARING_VIOLATION: i32 = 32;

/// How many times a move that met a sharing violation is tried again, and how long to wait between.
const MOVE_TRIES: u32 = 20;
const MOVE_WAIT: std::time::Duration = std::time::Duration::from_millis(50);

/// Moves the file `from` to `to`, which must not exist: no file is replaced (error kind
/// `AlreadyExists`). The move is written through to the disk before the call returns. The file keeps
/// its list. A sharing violation (see above) is tried again for about a second, nothing else is.
pub fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    let (from, to) = (wide(from)?, wide(to)?);
    let mut tries = 1;
    loop {
        match win32::move_without_replace(&from, &to) {
            Err(error) if error.raw_os_error() == Some(SHARING_VIOLATION) && tries < MOVE_TRIES => {
                tries += 1;
                std::thread::sleep(MOVE_WAIT);
            }
            result => return result,
        }
    }
}

/// Opens `path` for reading without following a link (a link or any reparse point at `path` is an
/// error of kind `InvalidInput`). The handle allows others to read, not to write or delete.
pub fn open_no_follow(path: &Path) -> io::Result<File> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(win32::FILE_SHARE_READ)
        .custom_flags(win32::FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let attributes = std::os::windows::fs::MetadataExt::file_attributes(&file.metadata()?);
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "a link where a file was expected",
        ));
    }
    Ok(file)
}

/// Opens the folder `path` for reading its list, without following a link (a link or any reparse
/// point at `path`, or a file, is an error of kind `InvalidInput`).
pub fn open_folder(path: &Path) -> io::Result<File> {
    let folder = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(win32::FILE_SHARE_READ | win32::FILE_SHARE_WRITE | win32::FILE_SHARE_DELETE)
        .custom_flags(win32::FILE_FLAG_BACKUP_SEMANTICS | win32::FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = folder.metadata()?;
    let attributes = std::os::windows::fs::MetadataExt::file_attributes(&meta);
    if !meta.is_dir() || attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a folder, or a link where a folder was expected",
        ));
    }
    Ok(folder)
}

/// The current user's SID as text (`S-1-5-21-...`), for reports and tests.
pub fn current_user_sid() -> io::Result<String> {
    UserSid::current()?.to_text()
}

/// Whether the object behind `file` is private to the current user: its owner is the current user's
/// SID and its access list is protected (nothing inherited) and holds exactly one entry, an
/// access-allowed entry for that SID that is not inherited. Anything else, a second entry of
/// whatever kind included, is `false`.
pub fn is_private(file: &File) -> io::Result<bool> {
    let user = UserSid::current()?;
    win32::is_private_to(file, &user)
}

/// The security descriptor of the object behind `file` as text (SDDL): the owner and the access
/// list. For reports and tests; nothing decides by it.
pub fn describe(file: &File) -> io::Result<String> {
    win32::descriptor_text(file)
}

#[cfg(test)]
mod tests;
