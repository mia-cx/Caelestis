use std::fs;

use tempfile::tempdir;
use wpa_encode::Batch;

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
