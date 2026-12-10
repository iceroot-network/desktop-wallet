//! The secret buffer of `heartwood-memlock`, without the memory locking.
//!
//! The same public surface as the node's `SecretBuf` (`heartwood-memlock/src/lib.rs`): a byte
//! buffer of fixed capacity that never grows (so no earlier copy of the bytes is left behind by a
//! move to a larger allocation), wiped when dropped, with a `Debug` that shows nothing, and a
//! `Clone` that makes another buffer of its own. What it does not do is lock its pages out of the
//! paging file or keep them out of a crash dump: the node does that with `mmap`, `mlock` and
//! `madvise`, which Windows does not have, and this crate holds no unsafe code. `is_locked()` is
//! `false` and every buffer counts once in [`failure_count`], so a caller that logs the note
//! (`take_failure_note`) says so once.

use std::fmt;
use std::ops::{Deref, DerefMut};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use zeroize::Zeroize;

/// The buffer is full.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CapacityError;

impl fmt::Display for CapacityError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("the secret buffer is full")
    }
}

impl std::error::Error for CapacityError {}

static NOTE_TAKEN: AtomicBool = AtomicBool::new(false);
static FAILURES: AtomicUsize = AtomicUsize::new(0);

/// The reason the buffers are not locked, once: the first call after a buffer was made gives the
/// line, every later call gives `None`.
pub fn take_failure_note() -> Option<&'static str> {
    if FAILURES.load(Ordering::Relaxed) == 0 {
        return None;
    }
    match NOTE_TAKEN.swap(true, Ordering::Relaxed) {
        true => None,
        false => Some("secret memory is not locked out of the paging file on Windows"),
    }
}

/// How many buffers were made that could not be locked (all of them, on Windows).
pub fn failure_count() -> usize {
    FAILURES.load(Ordering::Relaxed)
}

/// A byte buffer of fixed capacity for a secret, wiped when dropped. See the module's text for
/// what it does not do.
pub struct SecretBuf {
    bytes: Vec<u8>,
    len: usize,
}

impl SecretBuf {
    /// An empty buffer that takes up to `capacity` bytes.
    pub fn with_capacity(capacity: usize) -> SecretBuf {
        if capacity > 0 {
            FAILURES.fetch_add(1, Ordering::Relaxed);
        }
        SecretBuf {
            bytes: vec![0u8; capacity],
            len: 0,
        }
    }

    /// A buffer holding a copy of `bytes`, whose capacity is their number.
    pub fn from_slice(bytes: &[u8]) -> SecretBuf {
        let mut buffer = SecretBuf::with_capacity(bytes.len());
        // The capacity is the length: this cannot be refused.
        let _ = buffer.extend_from_slice(bytes);
        buffer
    }

    /// A buffer holding `bytes`, which are overwritten: the vector's allocation is wiped, so the
    /// secret is left only in the buffer.
    pub fn from_vec(mut bytes: Vec<u8>) -> SecretBuf {
        let buffer = SecretBuf::from_slice(&bytes);
        bytes.zeroize();
        buffer
    }

    /// The most bytes the buffer takes.
    pub fn capacity(&self) -> usize {
        self.bytes.len()
    }

    /// The number of bytes held.
    pub fn len(&self) -> usize {
        self.len
    }

    /// Whether no byte is held.
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Whether the pages are locked in memory: never, here.
    pub fn is_locked(&self) -> bool {
        false
    }

    /// The bytes held.
    pub fn as_slice(&self) -> &[u8] {
        self.bytes.get(..self.len).unwrap_or(&[])
    }

    /// The bytes held, writable.
    pub fn as_mut_slice(&mut self) -> &mut [u8] {
        let len = self.len;
        self.bytes.get_mut(..len).unwrap_or(&mut [])
    }

    /// Append `byte`.
    pub fn push(&mut self, byte: u8) -> Result<(), CapacityError> {
        self.extend_from_slice(&[byte])
    }

    /// Append `bytes`; nothing is appended when they do not all fit.
    pub fn extend_from_slice(&mut self, bytes: &[u8]) -> Result<(), CapacityError> {
        let end = self
            .len
            .checked_add(bytes.len())
            .filter(|end| *end <= self.bytes.len())
            .ok_or(CapacityError)?;
        let from = self.len;
        if let Some(room) = self.bytes.get_mut(from..end) {
            room.copy_from_slice(bytes);
        }
        self.len = end;
        Ok(())
    }

    /// Take the last byte off; its place is overwritten.
    pub fn pop(&mut self) -> Option<u8> {
        let last = *self.as_slice().last()?;
        self.truncate(self.len.saturating_sub(1));
        Some(last)
    }

    /// Keep the first `len` bytes; the rest is overwritten.
    pub fn truncate(&mut self, len: usize) {
        if len < self.len {
            if let Some(tail) = self.bytes.get_mut(len..) {
                tail.zeroize();
            }
            self.len = len;
        }
    }

    /// Drop every byte held; all of it is overwritten.
    pub fn clear(&mut self) {
        self.truncate(0);
    }
}

impl Drop for SecretBuf {
    fn drop(&mut self) {
        self.bytes.zeroize();
        self.len = 0;
    }
}

impl Clone for SecretBuf {
    /// Another buffer with the same bytes and the same capacity.
    fn clone(&self) -> SecretBuf {
        let mut copy = SecretBuf::with_capacity(self.bytes.len());
        let _ = copy.extend_from_slice(self.as_slice());
        copy
    }
}

impl fmt::Debug for SecretBuf {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretBuf").finish_non_exhaustive()
    }
}

impl Deref for SecretBuf {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        self.as_slice()
    }
}

impl DerefMut for SecretBuf {
    fn deref_mut(&mut self) -> &mut [u8] {
        self.as_mut_slice()
    }
}

impl AsRef<[u8]> for SecretBuf {
    fn as_ref(&self) -> &[u8] {
        self.as_slice()
    }
}
