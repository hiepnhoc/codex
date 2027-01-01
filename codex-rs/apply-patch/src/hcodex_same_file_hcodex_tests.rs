use crate::ApplyPatchFileChange;
use crate::MaybeApplyPatchVerified;
use crate::apply_patch;
use crate::maybe_parse_apply_patch_verified;
use codex_exec_server::LOCAL_FS;
use codex_utils_path_uri::PathUri;
use pretty_assertions::assert_eq;
use std::fs;
use std::path::Path;
use tempfile::tempdir;

fn uri(dir: &Path) -> PathUri {
    PathUri::from_host_native_path(dir).expect("absolute test path")
}

/// What the tool does first: nothing is written here.
async fn verify(dir: &Path, patch: &str) -> MaybeApplyPatchVerified {
    maybe_parse_apply_patch_verified(
        &["apply_patch".to_string(), patch.to_string()],
        &uri(dir),
        LOCAL_FS.as_ref(),
        /*sandbox*/ None,
    )
    .await
}

/// Applies `patch` without verifying it first; the error is the text of the failure.
async fn apply(dir: &Path, patch: &str) -> Result<(), String> {
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    apply_patch(
        patch,
        &uri(dir),
        &mut stdout,
        &mut stderr,
        LOCAL_FS.as_ref(),
        /*sandbox*/ None,
    )
    .await
    .map(|_| ())
    .map_err(|failure| failure.to_string())
}

/// A patch that changes `x = 1` to `x = 2` in `from` and moves the file to `to`.
fn change_and_move(from: &str, to: &str) -> String {
    format!(
        "*** Begin Patch\n*** Update File: {from}\n*** Move to: {to}\n@@\n-x = 1\n+x = 2\n*** End Patch"
    )
}

/// The names in `dir`, sorted.
fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read the directory")
        .map(|entry| {
            entry
                .expect("directory entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

fn text(path: &Path) -> String {
    fs::read_to_string(path).expect("read the file")
}

#[tokio::test]
async fn a_move_to_the_file_itself_is_an_edit_in_place() {
    // Each of these once ended with `a.py` removed and the answer "Success".
    for spelling in ["a.py", "./a.py", "sub/../a.py"] {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("a.py");
        fs::write(&file, "x = 1\n").expect("write");
        let patch = change_and_move("a.py", spelling);

        let MaybeApplyPatchVerified::Body(action) = verify(dir.path(), &patch).await else {
            panic!("`{spelling}` is a patch that applies");
        };
        let changes: Vec<&ApplyPatchFileChange> = action.changes().values().collect();
        assert!(
            matches!(
                changes.as_slice(),
                [ApplyPatchFileChange::Update {
                    move_path: None,
                    ..
                }]
            ),
            "`{spelling}`: {changes:?}"
        );

        apply(dir.path(), &patch).await.expect("applies");
        assert_eq!(text(&file), "x = 2\n", "`{spelling}`");
        assert_eq!(names(dir.path()), ["a.py"], "`{spelling}`");
    }
}

#[tokio::test]
async fn a_move_to_the_same_letters_in_another_case_never_loses_the_file() {
    let dir = tempdir().expect("tempdir");
    fs::write(dir.path().join("Readme.md"), "x = 1\n").expect("write");
    // Windows, and macOS as it comes, have one file for both names. Linux has two.
    let one_file = dir.path().join("README.md").exists();
    let patch = change_and_move("Readme.md", "README.md");

    let verified = verify(dir.path(), &patch).await;
    let applied = apply(dir.path(), &patch).await;

    if one_file {
        let MaybeApplyPatchVerified::CorrectnessError(error) = verified else {
            panic!("the move is refused: {verified:?}");
        };
        let error = error.to_string();
        assert!(
            error.starts_with("invalid patch: `README.md` is another name of"),
            "{error}"
        );
        assert!(error.contains("no `*** Move to:` line"), "{error}");
        // Also when the patch is applied without having been verified.
        let error = applied.expect_err("the move is refused");
        assert!(error.contains("is another name of"), "{error}");
        assert_eq!(names(dir.path()), ["Readme.md"]);
        assert_eq!(text(&dir.path().join("Readme.md")), "x = 1\n");
    } else {
        assert!(
            matches!(verified, MaybeApplyPatchVerified::Body(_)),
            "{verified:?}"
        );
        applied.expect("two names are two files here: an ordinary move");
        assert_eq!(names(dir.path()), ["README.md"]);
        assert_eq!(text(&dir.path().join("README.md")), "x = 2\n");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_move_onto_a_link_to_the_file_is_refused() {
    let dir = tempdir().expect("tempdir");
    let file = dir.path().join("a.py");
    fs::write(&file, "x = 1\n").expect("write");
    std::os::unix::fs::symlink(&file, dir.path().join("link.py")).expect("symlink");
    let patch = change_and_move("a.py", "link.py");

    // Writing through the link and then removing `a.py` would leave a link to nothing.
    let verified = verify(dir.path(), &patch).await;
    assert!(
        matches!(verified, MaybeApplyPatchVerified::CorrectnessError(_)),
        "{verified:?}"
    );
    let error = apply(dir.path(), &patch)
        .await
        .expect_err("the move is refused");
    assert!(error.contains("is another name of"), "{error}");
    assert_eq!(text(&file), "x = 1\n");
    assert_eq!(names(dir.path()), ["a.py", "link.py"]);
}

#[tokio::test]
async fn a_move_to_another_file_still_moves() {
    // To a name that is free, and onto a file that is there: it is replaced, as before.
    for there_before in [None, Some("y = 0\n")] {
        let dir = tempdir().expect("tempdir");
        fs::write(dir.path().join("a.py"), "x = 1\n").expect("write");
        if let Some(other) = there_before {
            fs::write(dir.path().join("b.py"), other).expect("write");
        }
        let patch = change_and_move("a.py", "b.py");

        let MaybeApplyPatchVerified::Body(action) = verify(dir.path(), &patch).await else {
            panic!("a move to another file applies");
        };
        let changes: Vec<&ApplyPatchFileChange> = action.changes().values().collect();
        assert!(
            matches!(
                changes.as_slice(),
                [ApplyPatchFileChange::Update {
                    move_path: Some(_),
                    ..
                }]
            ),
            "{changes:?}"
        );

        apply(dir.path(), &patch).await.expect("applies");
        assert_eq!(names(dir.path()), ["b.py"], "{there_before:?}");
        assert_eq!(
            text(&dir.path().join("b.py")),
            "x = 2\n",
            "{there_before:?}"
        );
    }
}
