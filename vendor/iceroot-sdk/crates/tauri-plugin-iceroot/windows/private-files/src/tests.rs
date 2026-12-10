use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use super::*;

static NEXT: AtomicU32 = AtomicU32::new(0);

/// A folder name of the test's own under the system's temporary folder; whatever is there is
/// removed at the end.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Scratch {
        Scratch(std::env::temp_dir().join(format!(
            "iceroot-private-files-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        )))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sid() -> String {
    UserSid::current().unwrap().to_text().unwrap()
}

fn write_private(path: &Path, bytes: &[u8]) {
    let mut file = create_private_file_new(path).unwrap();
    file.write_all(bytes).unwrap();
    file.sync_all().unwrap();
}

/// `icacls` of `path`, without the path: the entries and the closing line.
fn icacls(path: &Path) -> Vec<String> {
    let output = std::process::Command::new("icacls")
        .arg(path)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    println!("icacls {}:\n{text}", path.display());
    text.replace(path.to_string_lossy().as_ref(), "")
        .lines()
        .map(|line| line.trim().to_owned())
        .filter(|line| !line.is_empty() && !line.starts_with("Successfully processed"))
        .collect()
}

#[test]
fn the_user_sid_is_the_sid_of_this_process() {
    let text = sid();
    assert!(text.starts_with("S-1-5-"), "{text}");
}

#[test]
fn a_private_folder_has_one_protected_entry_for_the_user() {
    let scratch = Scratch::new();
    create_private_dir(&scratch.0).unwrap();
    let folder = open_folder(&scratch.0).unwrap();
    let text = describe(&folder).unwrap();
    println!("folder: {text}");
    let me = sid();
    assert!(
        text.starts_with(&format!("O:{me}D:P(A;OICI;FA;;;{me})")),
        "{text}"
    );
    assert!(is_private(&folder).unwrap());
    // Making it again does not change it: it is already there.
    let again = create_private_dir(&scratch.0).unwrap_err();
    assert_eq!(again.kind(), ErrorKind::AlreadyExists);
    assert!(is_private(&open_folder(&scratch.0).unwrap()).unwrap());
    let entries = icacls(&scratch.0);
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert!(!entries[0].contains("(I)"), "{entries:?}");
}

#[test]
fn a_private_file_has_one_protected_entry_for_the_user_and_reads_back() {
    let scratch = Scratch::new();
    create_private_dir(&scratch.0).unwrap();
    let path = scratch.0.join("a.key");
    write_private(&path, b"sealed bytes");
    let mut file = open_no_follow(&path).unwrap();
    let text = describe(&file).unwrap();
    println!("file: {text}");
    let me = sid();
    assert_eq!(text, format!("O:{me}D:P(A;;FA;;;{me})"));
    assert!(is_private(&file).unwrap());
    let mut read = Vec::new();
    file.read_to_end(&mut read).unwrap();
    assert_eq!(read, b"sealed bytes");
    let entries = icacls(&path);
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert!(entries[0].ends_with(":(F)"), "{entries:?}");
    assert!(!entries[0].contains("(I)"), "{entries:?}");
}

#[test]
fn a_file_made_the_ordinary_way_is_not_private() {
    let scratch = Scratch::new();
    fs::create_dir_all(&scratch.0).unwrap();
    let path = scratch.0.join("ordinary.key");
    fs::write(&path, b"x").unwrap();
    let file = open_no_follow(&path).unwrap();
    println!("ordinary: {}", describe(&file).unwrap());
    assert!(!is_private(&file).unwrap(), "it inherits the folder's list");
}

#[test]
fn a_file_is_never_created_over_another_and_the_first_is_untouched() {
    let scratch = Scratch::new();
    create_private_dir(&scratch.0).unwrap();
    let path = scratch.0.join("a.key");
    write_private(&path, b"first");
    let error = create_private_file_new(&path).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&path).unwrap(), b"first");
}

#[test]
fn a_move_never_replaces_and_keeps_the_list() {
    let scratch = Scratch::new();
    create_private_dir(&scratch.0).unwrap();
    let (temporary, target) = (scratch.0.join(".a.key.tmp"), scratch.0.join("a.key"));
    write_private(&temporary, b"new");
    write_private(&target, b"old");
    let error = move_new(&temporary, &target).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::AlreadyExists, "{error}");
    assert_eq!(fs::read(&target).unwrap(), b"old");
    assert_eq!(fs::read(&temporary).unwrap(), b"new");
    fs::remove_file(&target).unwrap();
    move_new(&temporary, &target).unwrap();
    assert!(!temporary.exists());
    assert_eq!(fs::read(&target).unwrap(), b"new");
    assert!(is_private(&open_no_follow(&target).unwrap()).unwrap());
}

#[test]
fn a_link_is_not_followed_and_nothing_is_made_over_one() {
    let scratch = Scratch::new();
    create_private_dir(&scratch.0).unwrap();
    let real = scratch.0.join("real.key");
    write_private(&real, b"real");
    let link = scratch.0.join("link.key");
    if std::os::windows::fs::symlink_file(&real, &link).is_err() {
        println!("no right to make a symbolic link here: the link checks are not run");
        return;
    }
    assert_eq!(
        open_no_follow(&link).unwrap_err().kind(),
        ErrorKind::InvalidInput
    );
    assert_eq!(
        create_private_file_new(&link).unwrap_err().kind(),
        ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read(&real).unwrap(), b"real");
}

#[test]
fn a_name_with_a_nul_is_refused() {
    let error = create_private_file_new(Path::new("a\0b")).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::InvalidInput);
}
