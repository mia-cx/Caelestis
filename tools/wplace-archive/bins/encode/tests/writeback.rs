//! Run with `cargo test -p wpa-encode --test writeback -- --ignored`.
#![cfg(target_os = "linux")]

use std::fs;
use std::os::unix::process::ExitStatusExt;
use std::process::Command;

use tempfile::tempdir;
use wpa_encode::Batch;

fn publish(root: &std::path::Path) -> anyhow::Result<()> {
    let batch = Batch::open(root)?;
    batch.stage("pages/nested/page".into(), b"data")?;
    batch.stage("manifest.json".into(), b"new")?;
    batch.publish()
}

/// Exercise the real Linux writeback boundaries without a faulting block device.
#[test]
#[ignore = "requires Linux >= 5.8, a non-OverlayFS tempdir and strace with ptrace permission"]
fn interrupted_publish() {
    const CHILD: &str = "WPA_PUBLISH_TEST_ROOT";
    if let Some(dir) = std::env::var_os(CHILD) {
        let error = publish(dir.as_ref()).unwrap_err();
        let io = error.downcast_ref::<std::io::Error>().unwrap();
        assert_eq!(
            io.raw_os_error(),
            Some(rustix::io::Errno::IO.raw_os_error()),
            "{error:#}"
        );
        return;
    }

    // Before the list, redo. Once the list exists, finish. A failed barrier must never
    // expose the next step, even before reopening the directory.
    for (fault, pending, page, committed) in [
        ("syncfs:error=EIO:when=1", false, false, false), // staged files
        ("fdatasync:error=EIO:when=1", false, false, false), // pending bytes
        ("?rename,renameat:error=EIO:when=1", false, false, false), // list rename fails
        ("fsync:error=EIO:when=2", true, false, false),   // list renamed, writer returns an error
        ("fsync:error=EIO:signal=SIGKILL:when=2", true, false, false), // list rename
        ("syncfs:error=EIO:when=2", true, true, false),   // page renames
        ("fsync:error=EIO:when=3", true, true, true),     // manifest rename
        (
            "?unlink,unlinkat:error=EIO:signal=SIGKILL:when=1",
            true,
            true,
            true,
        ), // before cleanup
        ("fsync:error=EIO:when=4", false, true, true),    // list removal
    ] {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let manifest = root.join("manifest.json");
        fs::write(&manifest, b"old").unwrap();
        let result = Command::new("strace")
            .args(["-f", "-o", "/dev/null", "-e", &format!("inject={fault}")])
            .arg(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "interrupted_publish"])
            .env(CHILD, root)
            .output()
            .unwrap();
        if fault.contains("SIGKILL") {
            assert_eq!(result.status.signal(), Some(9), "{fault}: {result:?}");
        } else {
            assert!(result.status.success(), "{fault}: {result:?}");
        }
        let list = root.join(".encode-pending.json");
        assert_eq!(list.exists(), pending, "{fault}");
        assert_eq!(root.join("pages/nested/page").exists(), page, "{fault}");
        let expected = if committed { b"new" } else { b"old" };
        assert_eq!(fs::read(&manifest).unwrap(), expected, "{fault}");
        if !pending && !committed {
            for path in [
                "pages/nested/page.encode-tmp",
                "manifest.json.encode-tmp",
                ".encode-pending.json.encode-tmp",
            ] {
                assert!(!root.join(path).exists(), "{fault} leaked {path}");
            }
        }

        drop(Batch::open(root).unwrap());
        if !pending && !committed {
            publish(root).unwrap();
        }
        assert_eq!(fs::read(root.join("pages/nested/page")).unwrap(), b"data");
        assert_eq!(fs::read(&manifest).unwrap(), b"new");
        assert!(!list.exists());
    }
}
