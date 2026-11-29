//! What the plugin holds for each webview: its ID chain keys, the node links, drafts and signed
//! transactions made with them.
//!
//! Every value is held for the webview that made it and is reachable only from that webview,
//! through an opaque number. When the webview loads a page (a navigation or a reload) or its
//! window is destroyed, everything it held is dropped, which wipes its keys: a key never outlives
//! the page that opened it. A command that was still working when its page went away finds a new
//! page and drops what it made instead of handing it over ([`Page`]).
//!
//! A window usually has one webview with the window's label. A window with several webviews
//! (Tauri's multi-webview windows) has webviews with labels of their own: each webview's values
//! record the window it was in when it last held one, and a destroyed window drops the values of
//! every webview recorded in it. Tauri reports no event when one webview of such a window closes
//! on its own, so its page should release its keys first. The window is recorded only by a
//! command that holds a value, so a webview moved to another window goes with its old window
//! until it next holds one.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use iceroot_sdk::phrase::Mnemonic;
use iceroot_sdk_bindings::id::build::{Draft, Signed};
use iceroot_sdk_bindings::id::chain::IdChainHandle;
use iceroot_sdk_bindings::id::keys::IdKey;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::link::Link;

/// The most drafts, signed transactions and links one page holds at once: a page that asks for
/// more has to release some first.
const MOST_HELD: usize = 32;

/// The most new phrases one page holds at once (a new wallet needs one, and a screen that shows
/// decoy words another).
const MOST_PHRASES: usize = 4;

/// A transaction built and shown, waiting for the holder's confirmation: the draft, the key that
/// will sign it, and the preview the holder was shown.
pub(crate) struct HeldDraft {
    pub(crate) draft: Draft,
    pub(crate) key: u64,
    pub(crate) chain: IdChainHandle,
    pub(crate) link: u64,
    pub(crate) preview: Value,
}

/// A new recovery phrase made here, not yet sealed in a keystore: its words are shown once.
pub(crate) struct HeldPhrase {
    pub(crate) mnemonic: Mnemonic,
    pub(crate) shown: bool,
}

/// A transaction signed here and not yet accepted by the node.
pub(crate) struct HeldSigned {
    pub(crate) signed: Signed,
    pub(crate) link: u64,
}

/// The page a command was called from: the webview's label and the number of the page it showed
/// when the command started. Values are held only for the page that is still there.
#[derive(Debug, Clone)]
pub(crate) struct Page {
    pub(crate) label: String,
    number: u64,
    /// The lock generation of the webview when the command started: a key, draft or signed
    /// transaction made after a lock that ran meanwhile is dropped, never handed over.
    lock: u64,
}

/// The values one page of a webview holds.
#[derive(Default)]
pub(crate) struct Handles {
    /// The page's number, never used for another page in this process.
    page: u64,
    /// How many times the wallets of this page were locked ([`Iceroot::lock_wallets`]).
    lock: u64,
    /// The label of the window the webview was in when it last asked to hold a value.
    window: Option<String>,
    pub(crate) id_keys: HashMap<u64, IdKey>,
    pub(crate) phrases: HashMap<u64, HeldPhrase>,
    pub(crate) links: HashMap<u64, Link>,
    pub(crate) drafts: HashMap<u64, HeldDraft>,
    pub(crate) signed: HashMap<u64, HeldSigned>,
}

/// The plugin's state: the handles of every webview.
#[derive(Default)]
pub struct Iceroot {
    next: AtomicU64,
    webviews: Mutex<HashMap<String, Handles>>,
    /// Where the application's profiles come from, when it registered a source: the profile of a
    /// command is then named by id, and its relays, indexer and pin are the application's saved
    /// values, never ones the page sends.
    source: Option<Box<dyn crate::ProfileSource>>,
}

impl Iceroot {
    /// State whose commands resolve a profile id with `source`, when there is one.
    pub fn new(source: Option<Box<dyn crate::ProfileSource>>) -> Iceroot {
        Iceroot {
            source,
            ..Iceroot::default()
        }
    }

    /// The profile a command names. Without a registered source `named` is the profile's JSON;
    /// with one it is a profile id the source resolves (an unknown id is refused), so the page
    /// cannot point the plugin at a relay or a pin of its own.
    pub(crate) fn resolve(
        &self,
        data_dir: Option<&std::path::Path>,
        named: &str,
    ) -> Result<iceroot_sdk::Profile> {
        let json = match &self.source {
            None => named.to_owned(),
            Some(source) => source.profile(data_dir, named).ok_or_else(|| {
                Error::coded("InvalidProfile", "the profile is not one this wallet saved")
            })?,
        };
        Ok(iceroot_sdk_bindings::profile::from_json(&json)?)
    }

    /// A new number for a handle, never used before in this process.
    pub(crate) fn next_id(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed).saturating_add(1)
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Handles>> {
        // A panic while the lock was held leaves the maps consistent: every change is one
        // insertion or removal.
        self.webviews.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Runs `f` with the handles of the webview `label`.
    pub(crate) fn with<T>(&self, label: &str, f: impl FnOnce(&mut Handles) -> T) -> T {
        let mut webviews = self.lock();
        let handles = webviews.entry(label.to_owned()).or_insert_with(|| Handles {
            page: self.next_id(),
            ..Handles::default()
        });
        f(handles)
    }

    /// The page the webview `label`, in the window `window`, shows now, for a command that holds
    /// a value when it is done. The window is recorded, so that destroying it drops the values.
    pub(crate) fn page(&self, label: &str, window: &str) -> Page {
        let (number, lock) = self.with(label, |handles| {
            if handles.window.as_deref() != Some(window) {
                handles.window = Some(window.to_owned());
            }
            (handles.page, handles.lock)
        });
        Page {
            label: label.to_owned(),
            number,
            lock,
        }
    }

    /// Whether the webview still shows `page` and no lock has run since the command started.
    pub(crate) fn is_current(&self, page: &Page) -> bool {
        self.with(&page.label, |handles| {
            handles.page == page.number && handles.lock == page.lock
        })
    }

    /// Whether the signed transaction `signed` is still held by `page` (no lock has run since the
    /// command started).
    pub(crate) fn signed_is_current(&self, page: &Page, signed: u64) -> bool {
        self.with(&page.label, |handles| {
            handles.page == page.number
                && handles.lock == page.lock
                && handles.signed.contains_key(&signed)
        })
    }

    /// Runs `insert` with the handles of `page` if the webview still shows it, and returns a new
    /// number for the value; otherwise the value is dropped (a key is wiped) and the refusal is
    /// `gone`.
    fn hold<T>(
        &self,
        page: &Page,
        value: T,
        insert: impl FnOnce(&mut Handles, u64, T),
        gone: impl FnOnce() -> Error,
    ) -> Result<u64> {
        let id = self.next_id();
        let held = self.with(&page.label, |handles| {
            // A lock that ran since the command started leaves no key, draft or signed
            // transaction behind: the value of a command that started before it is dropped.
            if handles.page == page.number && handles.lock == page.lock {
                insert(handles, id, value);
                None
            } else {
                Some(value)
            }
        });
        match held {
            None => Ok(id),
            Some(value) => {
                drop(value);
                Err(gone())
            }
        }
    }

    /// Locks the wallets of the webview `label`: every key, draft and signed transaction it holds is
    /// dropped (the keys are wiped) before this returns, and the lock generation moves on, so what
    /// a command that is still working makes afterwards is dropped too. Links stay: they hold no
    /// secret. Returns the new generation.
    pub(crate) fn lock_wallets(&self, label: &str) -> u64 {
        let (keys, drafts, signed, lock) = self.with(label, |handles| {
            handles.lock = handles.lock.saturating_add(1);
            drop(std::mem::take(&mut handles.phrases));
            (
                std::mem::take(&mut handles.id_keys),
                std::mem::take(&mut handles.drafts),
                std::mem::take(&mut handles.signed),
                handles.lock,
            )
        });
        drop((keys, drafts, signed));
        lock
    }

    /// Drops everything the webview `label` holds; its keys are wiped.
    pub(crate) fn clear(&self, label: &str) {
        let removed = self.lock().remove(label);
        drop(removed);
    }

    /// Drops everything the webviews of the destroyed window `window` hold: the webview with the
    /// window's label and every webview recorded in it. Their keys are wiped.
    pub(crate) fn clear_window(&self, window: &str) {
        let mut webviews = self.lock();
        let gone: Vec<String> = webviews
            .iter()
            .filter(|(label, handles)| {
                label.as_str() == window || handles.window.as_deref() == Some(window)
            })
            .map(|(label, _)| label.clone())
            .collect();
        let removed: Vec<Handles> = gone
            .iter()
            .filter_map(|label| webviews.remove(label))
            .collect();
        drop(webviews);
        drop(removed);
    }

    /// Holds an ID chain key for `page` and returns its number; a page that has gone gets
    /// `KeyReleased`, and the key is wiped.
    pub(crate) fn add_id_key(&self, page: &Page, key: IdKey) -> Result<u64> {
        self.hold(
            page,
            key,
            |handles, id, key| drop(handles.id_keys.insert(id, key)),
            Error::key_released,
        )
    }

    /// Runs `f` with the ID chain key `id` of the webview `label`; `KeyReleased` when it has none.
    pub(crate) fn with_id_key<T>(
        &self,
        label: &str,
        id: u64,
        f: impl FnOnce(&IdKey) -> Result<T>,
    ) -> Result<T> {
        self.with(label, |handles| match handles.id_keys.get(&id) {
            Some(key) => f(key),
            None => Err(Error::key_released()),
        })
    }

    /// Drops the ID chain key `id` of the webview `label`, which wipes it, and with it every
    /// draft made for it: a draft cannot outlive the key that will sign it.
    pub(crate) fn release_id_key(&self, label: &str, id: u64) {
        let removed = self.with(label, |handles| {
            let key = handles.id_keys.remove(&id);
            handles.drafts.retain(|_, held| held.key != id);
            key
        });
        drop(removed);
    }

    /// Holds a new phrase for `page`.
    pub(crate) fn add_phrase(&self, page: &Page, mnemonic: Mnemonic) -> Result<u64> {
        let full = self.with(&page.label, |handles| handles.phrases.len() >= MOST_PHRASES);
        if full {
            return Err(Error::too_many("new phrases"));
        }
        self.hold(
            page,
            HeldPhrase {
                mnemonic,
                shown: false,
            },
            |handles, id, phrase| drop(handles.phrases.insert(id, phrase)),
            Error::key_released,
        )
    }

    /// The words of the held phrase `id`, once.
    pub(crate) fn show_phrase(&self, label: &str, id: u64) -> Result<crate::codec::SecretText> {
        self.with(label, |handles| {
            let held = handles
                .phrases
                .get_mut(&id)
                .ok_or_else(Error::key_released)?;
            if held.shown {
                return Err(Error::coded(
                    "AlreadyShown",
                    "the words of this phrase were shown once, and are not shown again",
                ));
            }
            held.shown = true;
            Ok(crate::codec::SecretText(zeroize::Zeroizing::new(
                held.mnemonic.phrase().to_owned(),
            )))
        })
    }

    /// A copy of the held phrase `id` (wiped when dropped).
    pub(crate) fn copy_phrase(&self, label: &str, id: u64) -> Result<Mnemonic> {
        self.with(label, |handles| {
            let held = handles.phrases.get(&id).ok_or_else(Error::key_released)?;
            Ok(Mnemonic::from_entropy(held.mnemonic.entropy())?)
        })
    }

    /// Drops the held phrase `id`, which wipes it.
    pub(crate) fn drop_phrase(&self, label: &str, id: u64) {
        let removed = self.with(label, |handles| handles.phrases.remove(&id));
        drop(removed);
    }

    /// Holds a node link for `page`.
    pub(crate) fn add_link(&self, page: &Page, link: Link) -> Result<u64> {
        let full = self.with(&page.label, |handles| handles.links.len() >= MOST_HELD);
        if full {
            return Err(Error::too_many("links"));
        }
        self.hold(
            page,
            link,
            |handles, id, link| drop(handles.links.insert(id, link)),
            Error::key_released,
        )
    }

    /// A copy of the link `id` of the webview `label`; `KeyReleased` when it has none.
    pub(crate) fn link(&self, label: &str, id: u64) -> Result<Link> {
        self.with(label, |handles| {
            handles
                .links
                .get(&id)
                .cloned()
                .ok_or_else(Error::key_released)
        })
    }

    /// Drops the link `id` of the webview `label`, and the drafts and signed transactions that
    /// belong to it.
    pub(crate) fn release_link(&self, label: &str, id: u64) {
        let removed = self.with(label, |handles| {
            handles.drafts.retain(|_, held| held.link != id);
            handles.signed.retain(|_, held| held.link != id);
            handles.links.remove(&id)
        });
        drop(removed);
    }

    /// Holds a draft for `page`.
    pub(crate) fn add_draft(&self, page: &Page, draft: HeldDraft) -> Result<u64> {
        let full = self.with(&page.label, |handles| handles.drafts.len() >= MOST_HELD);
        if full {
            return Err(Error::too_many("drafts"));
        }
        self.hold(
            page,
            draft,
            |handles, id, draft| drop(handles.drafts.insert(id, draft)),
            Error::key_released,
        )
    }

    /// Holds a signed transaction for `page`.
    pub(crate) fn add_signed(&self, page: &Page, signed: HeldSigned) -> Result<u64> {
        let full = self.with(&page.label, |handles| handles.signed.len() >= MOST_HELD);
        if full {
            return Err(Error::too_many("signed transactions"));
        }
        self.hold(
            page,
            signed,
            |handles, id, signed| drop(handles.signed.insert(id, signed)),
            Error::key_released,
        )
    }

    /// Drops the draft `id` of the webview `label`.
    pub(crate) fn release_draft(&self, label: &str, id: u64) {
        let removed = self.with(label, |handles| handles.drafts.remove(&id));
        drop(removed);
    }

    /// Drops the signed transaction `id` of the webview `label`.
    pub(crate) fn release_signed(&self, label: &str, id: u64) {
        let removed = self.with(label, |handles| handles.signed.remove(&id));
        drop(removed);
    }
}

impl std::fmt::Debug for Iceroot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never shows key material: only how many values each webview holds.
        let webviews = self.lock();
        let mut out = f.debug_map();
        for (label, handles) in webviews.iter() {
            let proofs = 0;
            out.entry(
                label,
                &(
                    proofs,
                    handles.id_keys.len(),
                    handles.links.len(),
                    handles.drafts.len(),
                    handles.signed.len(),
                ),
            );
        }
        out.finish()
    }
}
