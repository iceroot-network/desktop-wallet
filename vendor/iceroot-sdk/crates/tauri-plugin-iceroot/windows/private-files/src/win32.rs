//! Every Win32 call of the crate. Unsafe code is allowed in this file only, one unsafe operation
//! to a block, each block with the reason it holds.
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::fs::File;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_SUCCESS, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, LocalFree,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION, EqualSid, GetAce,
    GetSecurityDescriptorControl, GetTokenInformation, INHERITED_ACE, IsValidSid,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SE_DACL_PROTECTED, SECURITY_ATTRIBUTES,
    TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::{
    CREATE_NEW, CreateDirectoryW, CreateFileW, FILE_ATTRIBUTE_NORMAL, MOVEFILE_WRITE_THROUGH,
    MoveFileExW,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

/// `FILE_SHARE_READ`: others may read the file while it is open, nothing else.
pub const FILE_SHARE_READ: u32 = windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

/// `FILE_SHARE_WRITE` and `FILE_SHARE_DELETE`, for a folder opened only to read its list.
pub const FILE_SHARE_WRITE: u32 = windows_sys::Win32::Storage::FileSystem::FILE_SHARE_WRITE;
/// See above.
pub const FILE_SHARE_DELETE: u32 = windows_sys::Win32::Storage::FileSystem::FILE_SHARE_DELETE;

/// `FILE_FLAG_BACKUP_SEMANTICS`: needed to open a folder.
pub const FILE_FLAG_BACKUP_SEMANTICS: u32 =
    windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;

/// `FILE_FLAG_OPEN_REPARSE_POINT`: open a link itself, do not follow it.
pub const FILE_FLAG_OPEN_REPARSE_POINT: u32 =
    windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

/// `FILE_ATTRIBUTE_REPARSE_POINT`: the file is a link, a junction or another reparse point.
pub const FILE_ATTRIBUTE_REPARSE_POINT: u32 =
    windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

/// `ACCESS_ALLOWED_ACE_TYPE`.
const ACCESS_ALLOWED: u8 = 0;

/// The longest text read back from the system (an SID or a descriptor in SDDL is far shorter).
const LONGEST_TEXT: usize = 16 * 1024;

fn last_error() -> io::Error {
    io::Error::last_os_error()
}

/// Memory the system allocated for the caller with `LocalAlloc`, freed when dropped.
struct Local(*mut c_void);

impl Drop for Local {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: the pointer was allocated by the system for this caller with LocalAlloc
            // (the call that returned it says so) and is freed here once.
            let _ = unsafe { LocalFree(self.0) };
        }
    }
}

/// A handle closed when dropped.
struct Token(HANDLE);

impl Drop for Token {
    fn drop(&mut self) {
        // SAFETY: the handle was opened by OpenProcessToken and is closed here once.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// The text of a NUL-ended wide string the system allocated.
fn text_of(pointer: *const u16) -> io::Result<String> {
    let mut units: Vec<u16> = Vec::new();
    for at in 0..LONGEST_TEXT {
        // SAFETY: the system's string ends with a NUL and the read stops there.
        let place = unsafe { pointer.add(at) };
        // SAFETY: `place` is inside the string, up to and including its NUL.
        let unit = unsafe { place.read() };
        if unit == 0 {
            return String::from_utf16(&units)
                .map_err(|_| io::Error::other("the system's text is not valid UTF-16"));
        }
        units.push(unit);
    }
    Err(io::Error::other("the system's text is too long"))
}

/// The SID of the user this process runs as.
pub struct UserSid {
    /// A `TOKEN_USER` and the SID it points to, in eight-byte words so that the structure is
    /// aligned.
    buffer: Vec<u64>,
}

impl UserSid {
    /// Reads the current process token's user.
    pub fn current() -> io::Result<UserSid> {
        // SAFETY: no argument; returns the pseudo handle of this process, which is not closed.
        let process = unsafe { GetCurrentProcess() };
        let mut handle: HANDLE = null_mut();
        // SAFETY: `process` is this process's pseudo handle and `handle` a valid place for the
        // new token handle.
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut handle) } == 0 {
            return Err(last_error());
        }
        let token = Token(handle);
        let mut needed = 0u32;
        // SAFETY: a null buffer of length 0 only asks for the size, which `needed` receives.
        let _ = unsafe { GetTokenInformation(token.0, TokenUser, null_mut(), 0, &mut needed) };
        if needed == 0 {
            return Err(last_error());
        }
        let words = usize::try_from(needed)
            .map_err(|_| io::Error::other("the token's user is too large"))?
            .div_ceil(8);
        let mut buffer = vec![0u64; words];
        // SAFETY: the buffer holds at least `needed` bytes (`words` eight-byte words).
        let read = unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                buffer.as_mut_ptr().cast::<c_void>(),
                needed,
                &mut needed,
            )
        };
        if read == 0 {
            return Err(last_error());
        }
        Ok(UserSid { buffer })
    }

    /// The SID, which lives as long as `self`.
    fn sid(&self) -> PSID {
        // SAFETY: the buffer starts with the TOKEN_USER the system wrote, and is aligned for it.
        let user = unsafe { self.buffer.as_ptr().cast::<TOKEN_USER>().read() };
        user.User.Sid
    }

    /// The SID as the text of SDDL (`S-1-5-21-...`).
    pub fn to_text(&self) -> io::Result<String> {
        let mut text: *mut u16 = null_mut();
        // SAFETY: the SID is valid for the life of `self` and `text` is a valid place for the
        // string the system allocates.
        if unsafe { ConvertSidToStringSidW(self.sid(), &mut text) } == 0 {
            return Err(last_error());
        }
        let text = Local(text.cast::<c_void>());
        text_of(text.0.cast::<u16>())
    }
}

/// A security descriptor made from SDDL text, freed when dropped.
pub struct Descriptor(Local);

impl Descriptor {
    pub fn from_sddl(sddl: &str) -> io::Result<Descriptor> {
        let mut wide: Vec<u16> = sddl.encode_utf16().collect();
        wide.push(0);
        let mut raw: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: `wide` is NUL-ended and `raw` a valid place for the descriptor the system
        // allocates; the size is not asked for.
        let made = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide.as_ptr(),
                SDDL_REVISION_1,
                &mut raw,
                null_mut(),
            )
        };
        if made == 0 {
            return Err(last_error());
        }
        Ok(Descriptor(Local(raw)))
    }

    /// The attributes that make an object with this descriptor, whose handle is not inherited by
    /// child processes.
    fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: u32::try_from(std::mem::size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(0),
            lpSecurityDescriptor: self.0.0,
            bInheritHandle: 0,
        }
    }
}

pub fn create_directory(name: &[u16], descriptor: &Descriptor) -> io::Result<()> {
    let attributes = descriptor.attributes();
    // SAFETY: `name` is NUL-ended (the caller's `wide`) and `attributes` points at a descriptor
    // that lives through the call.
    if unsafe { CreateDirectoryW(name.as_ptr(), &attributes) } == 0 {
        return Err(last_error());
    }
    Ok(())
}

pub fn create_file_new(name: &[u16], descriptor: &Descriptor) -> io::Result<File> {
    let attributes = descriptor.attributes();
    // SAFETY: `name` is NUL-ended and `attributes` points at a descriptor that lives through the
    // call. CREATE_NEW fails when anything is at the name; the share mode 0 lets nobody else open
    // the file while it is open; no template file.
    let handle = unsafe {
        CreateFileW(
            name.as_ptr(),
            GENERIC_WRITE,
            0,
            &attributes,
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(last_error());
    }
    // SAFETY: the handle is a new, open file handle that nothing else owns.
    Ok(unsafe { File::from_raw_handle(handle) })
}

pub fn move_without_replace(from: &[u16], to: &[u16]) -> io::Result<()> {
    // SAFETY: both names are NUL-ended. Without MOVEFILE_REPLACE_EXISTING the call fails when
    // `to` exists.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(last_error());
    }
    Ok(())
}

/// The owner and access list of the object behind `file`, read through its handle, and the
/// descriptor that holds them.
struct Security {
    owner: PSID,
    dacl: *mut ACL,
    /// Frees the descriptor, which the other two point into.
    descriptor: Local,
}

fn security_of(file: &File, what: u32) -> io::Result<Security> {
    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut raw: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY: the handle is open for the life of `file`; the out places are valid; the group and
    // the system access list are not asked for.
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            what,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut raw,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(
            i32::try_from(status).unwrap_or(i32::MAX),
        ));
    }
    Ok(Security {
        owner,
        dacl,
        descriptor: Local(raw),
    })
}

fn same_sid(one: PSID, other: PSID) -> bool {
    if one.is_null() || other.is_null() {
        return false;
    }
    // SAFETY: the SID pointer is not null and points into the system's data, which lives through
    // the call.
    let first = unsafe { IsValidSid(one) } != 0;
    // SAFETY: as above.
    let second = unsafe { IsValidSid(other) } != 0;
    if !first || !second {
        return false;
    }
    // SAFETY: both are valid SIDs (checked above).
    unsafe { EqualSid(one, other) != 0 }
}

pub fn is_private_to(file: &File, user: &UserSid) -> io::Result<bool> {
    let found = security_of(file, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION)?;
    let mut control = 0u16;
    let mut revision = 0u32;
    // SAFETY: the descriptor lives in `found`; the out places are valid.
    let read =
        unsafe { GetSecurityDescriptorControl(found.descriptor.0, &mut control, &mut revision) };
    if read == 0 {
        return Err(last_error());
    }
    // Inherits from the folder it is in: not private.
    if control & SE_DACL_PROTECTED == 0 {
        return Ok(false);
    }
    // No access list at all is "everyone may do anything".
    if found.dacl.is_null() || !same_sid(found.owner, user.sid()) {
        return Ok(false);
    }
    // SAFETY: the list is not null and lives in the descriptor.
    let count = unsafe { found.dacl.read() }.AceCount;
    if count != 1 {
        return Ok(false);
    }
    let mut entry: *mut c_void = null_mut();
    // SAFETY: the list lives in the descriptor and holds one entry, index 0; `entry` is a valid
    // place for the pointer to it.
    if unsafe { GetAce(found.dacl, 0, &mut entry) } == 0 {
        return Err(last_error());
    }
    // A call that reports success leaves a pointer to the entry; it is never read unchecked.
    if entry.is_null() {
        return Err(io::Error::other("the access list entry could not be read"));
    }
    // SAFETY: the entry is not null (checked above) and starts with the header of every entry;
    // read unaligned to ask nothing of the placement.
    let header = unsafe { entry.cast::<ACE_HEADER>().read_unaligned() };
    let long_enough = usize::from(header.AceSize) >= std::mem::size_of::<ACCESS_ALLOWED_ACE>();
    if header.AceType != ACCESS_ALLOWED
        || u32::from(header.AceFlags) & INHERITED_ACE != 0
        || !long_enough
    {
        return Ok(false);
    }
    // SAFETY: the entry is at least as long as an access-allowed entry (checked above), whose SID
    // starts at `SidStart`.
    let sid = unsafe {
        entry
            .cast::<u8>()
            .add(std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart))
    };
    Ok(same_sid(sid.cast::<c_void>(), user.sid()))
}

pub fn descriptor_text(file: &File) -> io::Result<String> {
    let found = security_of(file, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION)?;
    let mut text: *mut u16 = null_mut();
    // SAFETY: the descriptor lives in `found`; `text` is a valid place for the string the system
    // allocates; its size is not asked for.
    let made = unsafe {
        ConvertSecurityDescriptorToStringSecurityDescriptorW(
            found.descriptor.0,
            SDDL_REVISION_1,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut text,
            null_mut(),
        )
    };
    if made == 0 {
        return Err(last_error());
    }
    let text = Local(text.cast::<c_void>());
    text_of(text.0.cast::<u16>())
}
