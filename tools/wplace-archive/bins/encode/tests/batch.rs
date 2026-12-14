use std::fs;

use tempfile::tempdir;
use wpa_encode::Batch;

#[test]
fn an_interrupted_install_keeps_the_old_manifest_until_every_page_is_in_place() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let manifest = root.join("manifest.json");
    fs::write(&manifest, b"old").unwrap();
    let batch = Batch::open(root).unwrap();
    batch.stage("a/page".into(), b"first").unwrap();
    batch.stage("b/page".into(), b"second").unwrap();
    batch.stage("manifest.json".into(), b"new").unwrap();

    // One rename has landed and another can't. Even a second interruption during
    // recovery must leave enough on disk to complete the same batch.
    fs::rename(batch.staged_path("a/page"), root.join("a/page")).unwrap();
    fs::create_dir(root.join("b/page")).unwrap();
    assert!(batch.publish().is_err());
    assert!(Batch::open(root).is_err());
    assert_eq!(fs::read(&manifest).unwrap(), b"old");
    fs::remove_dir(root.join("b/page")).unwrap();
    drop(Batch::open(root).unwrap());
    assert_eq!(fs::read(root.join("a/page")).unwrap(), b"first");
    assert_eq!(fs::read(root.join("b/page")).unwrap(), b"second");
    assert_eq!(fs::read(&manifest).unwrap(), b"new");
}

/// A batch whose install failed part-way, then lost a staged file (a power loss), is not
/// finished with the older file still in that file's place: opening the directory fails
/// rather than treat the old bytes as installed.
#[test]
fn finishing_a_batch_refuses_an_older_file_in_place_of_a_lost_one() {
    let root = tempdir().unwrap();
    let batch = Batch::open(root.path()).unwrap();
    batch.stage("x".into(), b"old").unwrap();
    batch.publish().unwrap();

    // Something in the way of the first file stops the install before it reaches `x`.
    fs::create_dir_all(root.path().join("a/y/in-the-way")).unwrap();
    let batch = Batch::open(root.path()).unwrap();
    batch.stage("a/y".into(), b"new").unwrap();
    batch.stage("x".into(), b"new").unwrap();
    let lost = batch.staged_path("x");
    assert!(batch.publish().is_err());
    fs::remove_file(lost).unwrap();
    fs::remove_dir_all(root.path().join("a/y")).unwrap();

    let error = Batch::open(root.path())
        .err()
        .expect("an older x isn't installed");
    assert!(format!("{error:#}").contains("older"), "{error:#}");
}
