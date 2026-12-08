//! `iceroot-keystore`: the IceRoot keystore format, as pure functions.
//!
//! A keystore is a recovery seed encrypted under a password: the key comes from the password by
//! Argon2id, and the seed is sealed with XChaCha20-Poly1305. Its header (the format version, the
//! key derivation function and its parameters, the salt, the nonce and the payload's kind and
//! length) is readable without the password and authenticated with the seed, so changing any
//! byte of it makes decryption fail. The layout is in [`format`](mod@format) and in
//! `docs/keystore-format.md` of the repository.
//!
//! The crate stores nothing. An app keeps the keystore's bytes (or their text form, [`armor`])
//! where its platform keeps secrets best, and never stores the password.
//!
//! ```
//! use iceroot_keystore::{Params, Payload};
//!
//! # fn main() -> Result<(), iceroot_keystore::Error> {
//! // The 32 bytes of entropy of a 24-word recovery phrase.
//! let entropy = [0x5a; 32];
//! let payload = Payload::bip39_entropy(&entropy)?;
//! // An app passes its platform's preset, such as `Preset::Mobile`. This example uses the lowest
//! // parameters the format accepts, to run quickly.
//! let params = Params::new(19 * 1024, 2, 1);
//! let keystore = iceroot_keystore::encrypt(&payload, "correct horse", params)?;
//!
//! let header = iceroot_keystore::inspect(&keystore)?;
//! assert_eq!(header.payload_len(), 32);
//!
//! let opened = iceroot_keystore::decrypt(&keystore, "correct horse")?;
//! assert_eq!(opened.secret_bytes(), entropy);
//! assert!(iceroot_keystore::decrypt(&keystore, "wrong horse").is_err());
//! # Ok(())
//! # }
//! ```
//!
//! What goes in: the entropy of a BIP39 recovery phrase of 18, 21 or 24 words
//! ([`PayloadKind::Bip39Entropy`]); the ML-DSA-65 seed of IceRoot's post-quantum keys has its kind
//! reserved ([`PayloadKind::MlDsa65Seed`]) and arrives in a later release. Never the text of a
//! phrase, never a derived key.
//!
//! Rules for the whole crate: no unsafe code, no panics on untrusted input, no I/O, and no secret
//! in any `Debug` output or error. The password, the derived key, Argon2's memory and the payload
//! are wiped after use. Salts and nonces come from the operating system's generator only
//! (`crypto.getRandomValues` in WebAssembly); nothing in a normal build lets a caller choose them.

#![forbid(unsafe_code)]
#![warn(missing_docs)]
#![cfg_attr(
    not(test),
    deny(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )
)]

mod armor;
mod crypto;
pub mod error;
pub mod format;
mod params;
mod payload;

use zeroize::Zeroizing;

pub use crate::armor::{ARMOR_PREFIX, armor, dearmor};
pub use crate::crypto::MAX_PASSWORD_BYTES;
pub use crate::error::{Error, Malformed, Param, PasswordProblem};
pub use crate::format::{HEADER_LEN, Header, Kdf, NONCE_LEN, SALT_LEN, TAG_LEN};
pub use crate::params::{Bounds, Params, Preset};
pub use crate::payload::{MAX_PAYLOAD_LEN, Payload, PayloadKind};

/// Encrypt `payload` under `password` with `params` (a [`Preset`] or explicit [`Params`]), a
/// fresh salt and a fresh nonce from the operating system's generator (`crypto.getRandomValues`
/// in WebAssembly).
///
/// The parameters must lie within [`Bounds::STANDARD`], else [`Error::ParamsOutOfRange`]. The
/// password is Unicode text, normalized to NFKD; it must not be empty and may have at most
/// [`MAX_PASSWORD_BYTES`] bytes of UTF-8 ([`Error::InvalidPassword`]). A failing generator gives
/// [`Error::RandomnessUnavailable`].
pub fn encrypt(
    payload: &Payload,
    password: &str,
    params: impl Into<Params>,
) -> Result<Vec<u8>, Error> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::fill(&mut salt).map_err(|_| Error::RandomnessUnavailable)?;
    getrandom::fill(&mut nonce).map_err(|_| Error::RandomnessUnavailable)?;
    seal(
        payload,
        password,
        &params.into(),
        salt,
        nonce,
        &Bounds::STANDARD,
    )
}

/// Tests only (feature `testing`): encrypt with the caller's salt and nonce, checking the
/// parameters against `bounds`, for vectors. A salt or nonce must never be reused; [`encrypt`],
/// which draws both fresh, is the only way a normal build writes a keystore.
#[cfg(feature = "testing")]
pub fn encrypt_with_salt_and_nonce(
    payload: &Payload,
    password: &str,
    params: impl Into<Params>,
    salt: &[u8; SALT_LEN],
    nonce: &[u8; NONCE_LEN],
    bounds: &Bounds,
) -> Result<Vec<u8>, Error> {
    seal(payload, password, &params.into(), *salt, *nonce, bounds)
}

fn seal(
    payload: &Payload,
    password: &str,
    params: &Params,
    salt: [u8; SALT_LEN],
    nonce: [u8; NONCE_LEN],
    bounds: &Bounds,
) -> Result<Vec<u8>, Error> {
    let kind = payload.kind();
    if !kind.is_supported() {
        return Err(Error::UnsupportedPayload { kind: kind.code() });
    }
    let secret = payload.secret_bytes();
    let length = u8::try_from(secret.len()).map_err(|_| Error::InvalidPayload {
        kind,
        length: secret.len(),
    })?;
    bounds.check(params)?;
    let password = crypto::password_bytes(password)?;
    let header = Header::new(*params, salt, nonce, kind, length);
    let aad = header.to_bytes();
    let key = crypto::derive_key(&password, &salt, params)?;
    drop(password);

    // The plaintext is written into the output and encrypted where it lies, so no other copy of
    // it is made.
    let mut out = Zeroizing::new(Vec::with_capacity(header.keystore_len()));
    out.extend_from_slice(&aad);
    out.extend_from_slice(secret);
    let body = out.get_mut(HEADER_LEN..).ok_or(Error::InvalidPayload {
        kind,
        length: secret.len(),
    })?;
    let tag = crypto::seal(&key, &nonce, &aad, body)?;
    out.extend_from_slice(&tag);
    Ok(std::mem::take(&mut *out))
}

/// Decrypt a keystore with `password`, under [`Bounds::STANDARD`].
///
/// The checks run in this order, and the first failure is reported: the layout
/// ([`Error::Malformed`], [`Error::UnsupportedVersion`], [`Error::UnsupportedKdf`],
/// [`Error::UnsupportedPayload`], as [`inspect`] makes them), whether this release decrypts the
/// payload kind ([`Error::UnsupportedPayload`]), the parameters ([`Error::ParamsOutOfRange`]),
/// the password's form ([`Error::InvalidPassword`]), and then the key derivation and the tag:
/// a wrong password and every change to the header, ciphertext or tag give the one error
/// [`Error::WrongPasswordOrCorrupt`].
pub fn decrypt(bytes: &[u8], password: &str) -> Result<Payload, Error> {
    decrypt_with_bounds(bytes, password, &Bounds::STANDARD)
}

/// [`decrypt`] under other bounds: [`Bounds::STANDARD`] with a lower memory ceiling
/// ([`Bounds::with_memory_ceiling_kib`]) on a platform that cannot spare more memory.
pub fn decrypt_with_bounds(
    bytes: &[u8],
    password: &str,
    bounds: &Bounds,
) -> Result<Payload, Error> {
    let parsed = format::parse(bytes)?;
    let header = parsed.header;
    let kind = header.payload_kind();
    if !kind.is_supported() {
        return Err(Error::UnsupportedPayload { kind: kind.code() });
    }
    let params = header.params();
    bounds.check(&params)?;
    let password = crypto::password_bytes(password)?;
    let key = crypto::derive_key(&password, header.salt(), &params)?;
    drop(password);

    // The ciphertext is decrypted where the payload keeps it, so no other copy of the plaintext
    // is made. The tag is checked before anything is decrypted; on a failure the payload, still
    // holding the ciphertext, is wiped as it is dropped.
    let mut payload = Payload::from_parts(kind, parsed.ciphertext)?;
    crypto::open(
        &key,
        header.nonce(),
        parsed.aad,
        payload.secret_bytes_mut(),
        parsed.tag,
    )?;
    Ok(payload)
}

/// The header of a keystore, read without the password. The layout is checked as [`decrypt`]
/// checks it; the parameters are reported as they are, in or out of bounds.
pub fn inspect(bytes: &[u8]) -> Result<Header, Error> {
    format::parse(bytes).map(|parsed| parsed.header)
}

/// Decrypt a keystore with `old_password` and encrypt its payload again under `new_password`,
/// with `params`, a fresh salt and a fresh nonce. The new password and parameters are checked
/// before the old password, so a refusal costs no key derivation.
pub fn change_password(
    bytes: &[u8],
    old_password: &str,
    new_password: &str,
    params: impl Into<Params>,
) -> Result<Vec<u8>, Error> {
    change_password_with_bounds(bytes, old_password, new_password, params, &Bounds::STANDARD)
}

/// [`change_password`] under other bounds: [`Bounds::STANDARD`] with a lower memory ceiling
/// ([`Bounds::with_memory_ceiling_kib`]) on a platform that cannot spare more memory. The old
/// keystore is opened, and the new parameters are checked, under the same bounds, so a keystore
/// that asks for more memory than the platform allows is refused before any key derivation.
pub fn change_password_with_bounds(
    bytes: &[u8],
    old_password: &str,
    new_password: &str,
    params: impl Into<Params>,
    bounds: &Bounds,
) -> Result<Vec<u8>, Error> {
    let params = params.into();
    Bounds::STANDARD.check(&params)?;
    bounds.check(&params)?;
    crypto::password_bytes(new_password)?;
    let payload = decrypt_with_bounds(bytes, old_password, bounds)?;
    encrypt(&payload, new_password, params)
}

/// Encrypt a keystore's payload again under the same password with new `params`, a fresh salt
/// and a fresh nonce: for moving a keystore to a newer preset after an unlock (see
/// [`Params::is_weaker_than`]).
pub fn reencrypt(
    bytes: &[u8],
    password: &str,
    params: impl Into<Params>,
) -> Result<Vec<u8>, Error> {
    change_password(bytes, password, password, params)
}

/// [`reencrypt`] under other bounds, as [`change_password_with_bounds`].
pub fn reencrypt_with_bounds(
    bytes: &[u8],
    password: &str,
    params: impl Into<Params>,
    bounds: &Bounds,
) -> Result<Vec<u8>, Error> {
    change_password_with_bounds(bytes, password, password, params, bounds)
}

/// Authenticated binary envelope for profile vaults, reusing the keystore's Argon2id +
/// XChaCha20-Poly1305 primitives with a 77-byte header and caller-supplied context binding.
pub mod vault {
    use std::fmt;

    use zeroize::Zeroizing;

    use crate::crypto;
    use crate::error::{Error, Malformed};
    use crate::format::{NONCE_LEN, TAG_LEN};
    use crate::params::{Bounds, Params, Preset};

    /// Magic prefix and format version byte of a profile vault envelope (`IRVAULT\x01`).
    pub const VAULT_MAGIC: [u8; 8] = *b"IRVAULT\x01";
    /// KDF identifier for Argon2id v0x13.
    pub const VAULT_KDF_ARGON2ID: u8 = 1;
    /// Length of a profile vault salt, in bytes.
    pub const VAULT_SALT_LEN: usize = 32;
    /// Length of the authenticated profile vault header, in bytes.
    pub const VAULT_HEADER_LEN: usize = 8 + 1 + 4 + 4 + 4 + VAULT_SALT_LEN + NONCE_LEN;
    /// Highest Argon2id memory accepted when opening a profile vault envelope (256 MiB).
    const VAULT_MAX_MEMORY_KIB: u32 = 262_144;

    /// Derived encryption key and KDF metadata kept in memory for an unlocked profile vault.
    ///
    /// The derived key bytes are wiped on drop. `Debug` never prints key or salt material.
    #[derive(Clone)]
    pub struct VaultKey {
        key: Zeroizing<[u8; 32]>,
        salt: [u8; VAULT_SALT_LEN],
        memory_kib: u32,
        iterations: u32,
        parallelism: u32,
    }

    impl VaultKey {
        /// The Argon2id cost parameters associated with this vault key.
        pub const fn params(&self) -> Params {
            Params::new(self.memory_kib, self.iterations, self.parallelism)
        }
    }

    impl fmt::Debug for VaultKey {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("VaultKey(..)")
        }
    }

    struct ParsedHeader<'a> {
        raw: &'a [u8],
        params: Params,
        salt: [u8; VAULT_SALT_LEN],
        nonce: [u8; NONCE_LEN],
        ciphertext: &'a [u8],
        tag: &'a [u8],
    }

    fn vault_bounds() -> Bounds {
        Bounds::STANDARD.with_memory_ceiling_kib(VAULT_MAX_MEMORY_KIB)
    }

    fn encode_header(
        params: &Params,
        salt: &[u8; VAULT_SALT_LEN],
        nonce: &[u8; NONCE_LEN],
    ) -> [u8; VAULT_HEADER_LEN] {
        let mut header = [0u8; VAULT_HEADER_LEN];
        let mut cursor = 0usize;
        let write = |buf: &mut [u8; VAULT_HEADER_LEN], pos: &mut usize, src: &[u8]| {
            if let Some(dst) = buf.get_mut(*pos..*pos + src.len()) {
                dst.copy_from_slice(src);
            }
            *pos += src.len();
        };
        write(&mut header, &mut cursor, &VAULT_MAGIC);
        write(&mut header, &mut cursor, &[VAULT_KDF_ARGON2ID]);
        write(&mut header, &mut cursor, &params.memory_kib().to_le_bytes());
        write(&mut header, &mut cursor, &params.iterations().to_le_bytes());
        write(
            &mut header,
            &mut cursor,
            &params.parallelism().to_le_bytes(),
        );
        write(&mut header, &mut cursor, salt);
        write(&mut header, &mut cursor, nonce);
        header
    }

    fn build_aad(header: &[u8], context: &[u8]) -> Vec<u8> {
        let mut aad = Vec::with_capacity(header.len() + 1 + context.len());
        aad.extend_from_slice(header);
        aad.push(b'|');
        aad.extend_from_slice(context);
        aad
    }

    fn parse_envelope(envelope: &[u8]) -> Result<ParsedHeader<'_>, Error> {
        if envelope.len() < VAULT_HEADER_LEN + TAG_LEN {
            return Err(Error::Malformed {
                problem: Malformed::Truncated,
            });
        }
        let header = envelope.get(..VAULT_HEADER_LEN).ok_or(Error::Malformed {
            problem: Malformed::Truncated,
        })?;
        let magic = header.get(..8).ok_or(Error::Malformed {
            problem: Malformed::Truncated,
        })?;
        if magic != VAULT_MAGIC {
            if magic.get(..7) == VAULT_MAGIC.get(..7)
                && let Some(&version) = magic.get(7)
            {
                return Err(Error::UnsupportedVersion { version });
            }
            return Err(Error::Malformed {
                problem: Malformed::Magic,
            });
        }
        let &kdf = header.get(8).ok_or(Error::Malformed {
            problem: Malformed::Truncated,
        })?;
        if kdf != VAULT_KDF_ARGON2ID {
            return Err(Error::UnsupportedKdf { kdf });
        }
        let read_u32 = |range: std::ops::Range<usize>| -> Result<u32, Error> {
            let slice = header.get(range).ok_or(Error::Malformed {
                problem: Malformed::Truncated,
            })?;
            let bytes: [u8; 4] = slice.try_into().map_err(|_| Error::Malformed {
                problem: Malformed::Truncated,
            })?;
            Ok(u32::from_le_bytes(bytes))
        };
        let memory_kib = read_u32(9..13)?;
        let iterations = read_u32(13..17)?;
        let parallelism = read_u32(17..21)?;
        let params = Params::new(memory_kib, iterations, parallelism);
        vault_bounds().check(&params)?;

        let salt: [u8; VAULT_SALT_LEN] = header
            .get(21..53)
            .ok_or(Error::Malformed {
                problem: Malformed::Truncated,
            })?
            .try_into()
            .map_err(|_| Error::Malformed {
                problem: Malformed::Truncated,
            })?;
        let nonce: [u8; NONCE_LEN] = header
            .get(53..77)
            .ok_or(Error::Malformed {
                problem: Malformed::Truncated,
            })?
            .try_into()
            .map_err(|_| Error::Malformed {
                problem: Malformed::Truncated,
            })?;
        let tag_start = envelope.len() - TAG_LEN;
        let ciphertext = envelope
            .get(VAULT_HEADER_LEN..tag_start)
            .ok_or(Error::Malformed {
                problem: Malformed::Truncated,
            })?;
        let tag = envelope.get(tag_start..).ok_or(Error::Malformed {
            problem: Malformed::Truncated,
        })?;
        Ok(ParsedHeader {
            raw: header,
            params,
            salt,
            nonce,
            ciphertext,
            tag,
        })
    }

    /// Seal `plaintext` under `password` with [`Preset::Desktop`] Argon2id parameters, a fresh
    /// 32-byte OS random salt, a fresh 24-byte OS random nonce, and `context` bound into the AAD.
    pub fn seal_vault(
        password: &str,
        context: &[u8],
        plaintext: &[u8],
    ) -> Result<(Vec<u8>, VaultKey), Error> {
        let params = Preset::Desktop.params();
        vault_bounds().check(&params)?;
        let password_bytes = crypto::password_bytes(password)?;
        let mut salt = [0u8; VAULT_SALT_LEN];
        getrandom::fill(&mut salt).map_err(|_| Error::RandomnessUnavailable)?;
        let key = crypto::derive_key(&password_bytes, &salt, &params)?;
        drop(password_bytes);
        let vault_key = VaultKey {
            key,
            salt,
            memory_kib: params.memory_kib(),
            iterations: params.iterations(),
            parallelism: params.parallelism(),
        };
        let envelope = reseal_vault(&vault_key, context, plaintext)?;
        Ok((envelope, vault_key))
    }

    /// Open `envelope` with `password` and `context`, checking the header and KDF bounds before
    /// running Argon2id. Returns the zeroized plaintext and the cached [`VaultKey`].
    pub fn open_vault(
        password: &str,
        context: &[u8],
        envelope: &[u8],
    ) -> Result<(Zeroizing<Vec<u8>>, VaultKey), Error> {
        let parsed = parse_envelope(envelope)?;
        let password_bytes = crypto::password_bytes(password)?;
        let key = crypto::derive_key(&password_bytes, &parsed.salt, &parsed.params)?;
        drop(password_bytes);
        let aad = build_aad(parsed.raw, context);
        let mut plaintext = Zeroizing::new(parsed.ciphertext.to_vec());
        crypto::open(&key, &parsed.nonce, &aad, &mut plaintext, parsed.tag)?;
        let vault_key = VaultKey {
            key,
            salt: parsed.salt,
            memory_kib: parsed.params.memory_kib(),
            iterations: parsed.params.iterations(),
            parallelism: parsed.params.parallelism(),
        };
        Ok((plaintext, vault_key))
    }

    /// Seal `plaintext` using a cached [`VaultKey`] and a fresh 24-byte OS random nonce.
    pub fn reseal_vault(
        vault_key: &VaultKey,
        context: &[u8],
        plaintext: &[u8],
    ) -> Result<Vec<u8>, Error> {
        let params = vault_key.params();
        vault_bounds().check(&params)?;
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).map_err(|_| Error::RandomnessUnavailable)?;
        let header = encode_header(&params, &vault_key.salt, &nonce);
        let aad = build_aad(&header, context);

        let mut out = Zeroizing::new(Vec::with_capacity(
            VAULT_HEADER_LEN + plaintext.len() + TAG_LEN,
        ));
        out.extend_from_slice(&header);
        out.extend_from_slice(plaintext);
        let body = out.get_mut(VAULT_HEADER_LEN..).ok_or(Error::Malformed {
            problem: Malformed::Truncated,
        })?;
        let tag = crypto::seal(&vault_key.key, &nonce, &aad, body)?;
        out.extend_from_slice(&tag);
        Ok(std::mem::take(&mut *out))
    }

    /// Open `envelope` using a cached [`VaultKey`] without running Argon2id again.
    pub fn open_vault_with_key(
        vault_key: &VaultKey,
        context: &[u8],
        envelope: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        let parsed = parse_envelope(envelope)?;
        if parsed.salt != vault_key.salt || parsed.params != vault_key.params() {
            return Err(Error::WrongPasswordOrCorrupt);
        }
        let aad = build_aad(parsed.raw, context);
        let mut plaintext = Zeroizing::new(parsed.ciphertext.to_vec());
        crypto::open(
            &vault_key.key,
            &parsed.nonce,
            &aad,
            &mut plaintext,
            parsed.tag,
        )?;
        Ok(plaintext)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::error::Param;

        #[test]
        fn vault_round_trip_and_fresh_nonce_on_reseal() {
            let context = b"profile-1";
            let plaintext = br#"{"hello":"vault"}"#;
            let (first, key) = seal_vault("correct horse battery", context, plaintext).unwrap();
            assert_eq!(format!("{key:?}"), "VaultKey(..)");
            assert_eq!(first.len(), VAULT_HEADER_LEN + plaintext.len() + TAG_LEN);
            assert_eq!(&first[..8], &VAULT_MAGIC);
            assert_eq!(first[8], VAULT_KDF_ARGON2ID);
            assert_eq!(key.params(), Preset::Desktop.params());

            let (opened, opened_key) =
                open_vault("correct horse battery", context, &first).unwrap();
            assert_eq!(opened.as_slice(), plaintext);
            assert_eq!(opened_key.params(), Preset::Desktop.params());

            let updated = br#"{"hello":"updated-vault"}"#;
            let second = reseal_vault(&opened_key, context, updated).unwrap();
            // Same salt and params, strictly fresh nonce.
            assert_eq!(&first[21..53], &second[21..53]);
            assert_ne!(&first[53..77], &second[53..77]);

            let (reopened, _) = open_vault("correct horse battery", context, &second).unwrap();
            assert_eq!(reopened.as_slice(), updated);
            let reopened_fast = open_vault_with_key(&opened_key, context, &second).unwrap();
            assert_eq!(reopened_fast.as_slice(), updated);
        }

        #[test]
        fn vault_rejects_wrong_password_and_tampered_context_or_header() {
            let context = b"profile-a";
            let (envelope, key) = seal_vault("a strong password 2026", context, b"secret").unwrap();

            assert_eq!(
                open_vault("wrong password 2026!", context, &envelope).unwrap_err(),
                Error::WrongPasswordOrCorrupt
            );
            assert_eq!(
                open_vault("a strong password 2026", b"profile-b", &envelope).unwrap_err(),
                Error::WrongPasswordOrCorrupt
            );
            assert_eq!(
                open_vault_with_key(&key, b"profile-b", &envelope).unwrap_err(),
                Error::WrongPasswordOrCorrupt
            );

            // Tamper nonce byte (within header, authenticated via AAD and nonce).
            let mut tampered_nonce = envelope.clone();
            tampered_nonce[60] ^= 0x01;
            assert_eq!(
                open_vault_with_key(&key, context, &tampered_nonce).unwrap_err(),
                Error::WrongPasswordOrCorrupt
            );

            // Tamper ciphertext byte.
            let mut tampered_body = envelope.clone();
            tampered_body[VAULT_HEADER_LEN] ^= 0x80;
            assert_eq!(
                open_vault_with_key(&key, context, &tampered_body).unwrap_err(),
                Error::WrongPasswordOrCorrupt
            );

            // Tamper tag byte.
            let mut tampered_tag = envelope.clone();
            let last = tampered_tag.len() - 1;
            tampered_tag[last] ^= 0x01;
            assert_eq!(
                open_vault_with_key(&key, context, &tampered_tag).unwrap_err(),
                Error::WrongPasswordOrCorrupt
            );
        }

        #[test]
        fn vault_rejects_bad_headers_and_oversized_params_before_kdf() {
            // Too short.
            assert_eq!(
                open_vault("pw", b"p", &[0u8; VAULT_HEADER_LEN + TAG_LEN - 1]).unwrap_err(),
                Error::Malformed {
                    problem: Malformed::Truncated
                }
            );

            // Bad magic.
            let mut bad_magic = vec![0u8; VAULT_HEADER_LEN + TAG_LEN];
            bad_magic[..8].copy_from_slice(b"NOPE0001");
            assert_eq!(
                open_vault("pw", b"p", &bad_magic).unwrap_err(),
                Error::Malformed {
                    problem: Malformed::Magic
                }
            );

            // Unsupported future version.
            let mut future = vec![0u8; VAULT_HEADER_LEN + TAG_LEN];
            future[..8].copy_from_slice(b"IRVAULT\x02");
            assert_eq!(
                open_vault("pw", b"p", &future).unwrap_err(),
                Error::UnsupportedVersion { version: 2 }
            );

            // Unsupported KDF id.
            let mut bad_kdf = vec![0u8; VAULT_HEADER_LEN + TAG_LEN];
            bad_kdf[..8].copy_from_slice(&VAULT_MAGIC);
            bad_kdf[8] = 9;
            assert_eq!(
                open_vault("pw", b"p", &bad_kdf).unwrap_err(),
                Error::UnsupportedKdf { kdf: 9 }
            );

            // Oversized memory (> 256 MiB ceiling) rejected immediately before Argon2id,
            // even with an empty password (proving header check runs before password/KDF).
            let mut huge_mem = vec![0u8; VAULT_HEADER_LEN + TAG_LEN];
            let header = encode_header(&Params::new(512 * 1024, 3, 4), &[1; 32], &[2; 24]);
            huge_mem[..VAULT_HEADER_LEN].copy_from_slice(&header);
            assert!(matches!(
                open_vault("", b"p", &huge_mem).unwrap_err(),
                Error::ParamsOutOfRange {
                    param: Param::Memory,
                    ..
                }
            ));

            // Below-floor weak memory rejected before KDF.
            let mut weak_mem = vec![0u8; VAULT_HEADER_LEN + TAG_LEN];
            let header = encode_header(&Params::new(1024, 3, 4), &[1; 32], &[2; 24]);
            weak_mem[..VAULT_HEADER_LEN].copy_from_slice(&header);
            assert!(matches!(
                open_vault("", b"p", &weak_mem).unwrap_err(),
                Error::ParamsOutOfRange {
                    param: Param::Memory,
                    ..
                }
            ));

            // Oversized iterations rejected before KDF.
            let mut huge_iter = vec![0u8; VAULT_HEADER_LEN + TAG_LEN];
            let header = encode_header(&Params::new(64 * 1024, 99, 4), &[1; 32], &[2; 24]);
            huge_iter[..VAULT_HEADER_LEN].copy_from_slice(&header);
            assert!(matches!(
                open_vault("", b"p", &huge_iter).unwrap_err(),
                Error::ParamsOutOfRange {
                    param: Param::Iterations,
                    ..
                }
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    use super::*;

    /// All 60 bytes of the header are the associated data: with the right key and nonce, a
    /// change to any one of them, including the ones that do not feed the key derivation, fails
    /// the tag.
    #[test]
    fn every_header_byte_is_authenticated() {
        let params = Params::new(8, 1, 1);
        let salt = [3; SALT_LEN];
        let nonce = [4; NONCE_LEN];
        let payload = Payload::bip39_entropy(&[5; 24]).unwrap();
        let keystore =
            encrypt_with_salt_and_nonce(&payload, "pw", params, &salt, &nonce, &Bounds::TEST)
                .unwrap();
        let key = crypto::derive_key(b"pw", &salt, &params).unwrap();
        let (aad, rest) = keystore.split_at(HEADER_LEN);
        let (ciphertext, tag) = rest.split_at(24);
        let mut buffer = ciphertext.to_vec();
        crypto::open(&key, &nonce, aad, &mut buffer, tag).unwrap();
        assert_eq!(buffer, [5; 24]);
        for index in 0..HEADER_LEN {
            let mut changed = aad.to_vec();
            changed[index] ^= 0x01;
            let mut buffer = ciphertext.to_vec();
            assert_eq!(
                crypto::open(&key, &nonce, &changed, &mut buffer, tag),
                Err(Error::WrongPasswordOrCorrupt),
                "header byte {index}"
            );
            assert_eq!(buffer, ciphertext, "nothing is decrypted without the tag");
        }
    }
}
