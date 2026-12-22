//! Sync through git: the vault is a git repository and a GitHub repository (or any git remote)
//! keeps the copies in step. One sync commits what changed here, merges what changed elsewhere
//! and pushes. When the same file changed on both sides, the local version stays and the other
//! side's version is saved next to it as a conflict copy, so nothing is lost and nobody has to
//! read merge markers.
//!
//! Git runs with the person's own setup (credential helper, SSH keys, `gh auth`) and never asks
//! anything on a terminal: a missing credential is an error message, not a hang.

use serde::Serialize;
use std::path::Path;
use std::process::{Command, Output};

const IGNORE: &str = ".DS_Store\n.trash/\n.obsidian/workspace.json\n.obsidian/workspace-mobile.json\n";

#[derive(Serialize)]
pub struct SyncInfo {
    /// git is installed.
    git: bool,
    /// The vault is a git repository.
    repo: bool,
    /// The `origin` remote, when there is one.
    remote: Option<String>,
    branch: Option<String>,
    /// Files changed here and not yet synced.
    pending: usize,
    /// The `gh` command is installed and signed in, so a repository can be created from the app.
    gh: bool,
}

#[derive(Serialize)]
pub struct SyncResult {
    /// Files that came from the other side.
    received: usize,
    /// A commit was made from local changes.
    committed: bool,
    pushed: bool,
    /// Conflict copies written, relative to the vault.
    conflicts: Vec<String>,
}

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A command that runs unseen: on Windows each one would open a console window over the app.
fn command(name: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(name);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

fn git(root: &Path, args: &[&str]) -> Result<Output, String> {
    command("git")
        // The notes stay byte for byte: git for Windows changes line endings by default.
        .args(["-c", "core.autocrlf=false"])
        .args(args)
        .current_dir(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .env("LC_ALL", "C")
        .output()
        .map_err(|e| format!("Could not run git: {e}"))
}

/// Runs git and returns stdout, or the error git printed.
fn run(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = git(root, args)?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        let msg = if err.trim().is_empty() { String::from_utf8_lossy(&out.stdout).to_string() } else { err.to_string() };
        Err(format!("git {}: {}", args.first().unwrap_or(&""), msg.trim()))
    }
}

fn ok(root: &Path, args: &[&str]) -> bool {
    git(root, args).map(|o| o.status.success()).unwrap_or(false)
}

fn gh_ready() -> bool {
    command("gh").args(["auth", "status"]).output().map(|o| o.status.success()).unwrap_or(false)
}

fn info(root: &Path) -> SyncInfo {
    let git_ok = command("git").arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    let repo = git_ok && run(root, &["rev-parse", "--show-toplevel"]).map(|top| Path::new(&top) == root).unwrap_or(false);
    let remote = if repo { run(root, &["remote", "get-url", "origin"]).ok() } else { None };
    let branch = if repo { run(root, &["symbolic-ref", "--short", "HEAD"]).ok() } else { None };
    let pending = if repo { run(root, &["status", "--porcelain"]).map(|s| s.lines().count()).unwrap_or(0) } else { 0 };
    SyncInfo { git: git_ok, repo, remote, branch, pending, gh: gh_ready() }
}

#[tauri::command]
pub async fn sync_info(root: String) -> SyncInfo {
    tokio::task::spawn_blocking(move || info(Path::new(&root))).await.unwrap_or(SyncInfo {
        git: false,
        repo: false,
        remote: None,
        branch: None,
        pending: 0,
        gh: false,
    })
}

/// Makes the vault a repository (when it is not one) and points `origin` at `remote`.
fn prepare(root: &Path, remote: &str) -> Result<(), String> {
    if !ok(root, &["rev-parse", "--git-dir"]) || run(root, &["rev-parse", "--show-toplevel"]).map(|t| Path::new(&t) != root).unwrap_or(true) {
        run(root, &["init", "-b", "main"])?;
    }
    let ignore = root.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(&ignore, IGNORE).map_err(|e| e.to_string())?;
    }
    if !remote.is_empty() {
        match run(root, &["remote", "get-url", "origin"]) {
            Ok(url) if url == remote => {}
            Ok(_) => {
                run(root, &["remote", "set-url", "origin", remote])?;
            }
            Err(_) => {
                run(root, &["remote", "add", "origin", remote])?;
            }
        }
    }
    // A commit needs a name and an e-mail; a fresh machine may have neither.
    if run(root, &["config", "user.name"]).map(|s| s.is_empty()).unwrap_or(true) {
        run(root, &["config", "user.name", "Perpetual"])?;
    }
    if run(root, &["config", "user.email"]).map(|s| s.is_empty()).unwrap_or(true) {
        run(root, &["config", "user.email", "perpetual@localhost"])?;
    }
    Ok(())
}

/// "Notes/Idea.md" -> "Notes/Idea (conflict 2026-12-20 2215).md"
fn conflict_name(rel: &str, stamp: &str) -> String {
    let p = Path::new(rel);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let name = match p.extension() {
        Some(ext) => format!("{stem} (conflict {stamp}).{}", ext.to_string_lossy()),
        None => format!("{stem} (conflict {stamp})"),
    };
    match p.parent().filter(|d| !d.as_os_str().is_empty()) {
        Some(dir) => format!("{}/{name}", dir.to_string_lossy()),
        None => name,
    }
}

fn sync(root: &Path, remote: &str, message: &str, stamp: &str) -> Result<SyncResult, String> {
    prepare(root, remote)?;
    run(root, &["add", "-A"])?;
    let committed = !ok(root, &["diff", "--cached", "--quiet"]);
    if committed {
        run(root, &["commit", "-q", "-m", message])?;
    }
    let mut result = SyncResult { received: 0, committed, pushed: false, conflicts: vec![] };
    if run(root, &["remote", "get-url", "origin"]).is_err() {
        return Ok(result);
    }
    let branch = run(root, &["symbolic-ref", "--short", "HEAD"])?;
    run(root, &["fetch", "-q", "origin"])?;
    let upstream = format!("origin/{branch}");
    let has_upstream = ok(root, &["rev-parse", "--verify", "-q", &upstream]);
    let has_head = ok(root, &["rev-parse", "--verify", "-q", "HEAD"]);
    if has_upstream && !has_head {
        // A new, empty copy of a vault that already lives on the remote: take it as it is.
        run(root, &["reset", "-q", "--hard", &upstream])?;
        result.received = run(root, &["ls-files"])?.lines().count();
    } else if has_upstream {
        let before = run(root, &["rev-parse", "HEAD"])?;
        let merge = git(root, &["merge", "--no-edit", "-q", "--allow-unrelated-histories", &upstream])?;
        if !merge.status.success() {
            let conflicted = run(root, &["diff", "--name-only", "--diff-filter=U"])?;
            if conflicted.is_empty() {
                let _ = git(root, &["merge", "--abort"]);
                return Err(format!("git merge: {}", String::from_utf8_lossy(&merge.stderr).trim()));
            }
            for rel in conflicted.lines() {
                let theirs = git(root, &["show", &format!(":3:{rel}")])?;
                if theirs.status.success() {
                    let copy = conflict_name(rel, stamp);
                    let path = root.join(&copy);
                    if let Some(dir) = path.parent() {
                        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                    }
                    std::fs::write(&path, &theirs.stdout).map_err(|e| e.to_string())?;
                    result.conflicts.push(copy);
                }
                // Keep the local version (deleted here, kept deleted; deleted there, kept here).
                if ok(root, &["show", &format!(":2:{rel}")]) {
                    run(root, &["checkout", "--ours", "--", rel])?;
                    run(root, &["add", "--", rel])?;
                } else {
                    run(root, &["rm", "-q", "--cached", "--ignore-unmatch", "--", rel])?;
                }
            }
            run(root, &["add", "-A"])?;
            run(root, &["commit", "-q", "--no-edit"])?;
        }
        result.received = run(root, &["diff", "--name-only", &before, "HEAD"])?.lines().filter(|l| !l.is_empty()).count();
    }
    if ok(root, &["rev-parse", "--verify", "-q", "HEAD"]) {
        run(root, &["push", "-q", "-u", "origin", &branch])?;
        result.pushed = true;
    }
    Ok(result)
}

#[tauri::command]
pub async fn sync_now(root: String, remote: String, message: String, stamp: String) -> Result<SyncResult, String> {
    tokio::task::spawn_blocking(move || sync(Path::new(&root), remote.trim(), &message, &stamp))
        .await
        .map_err(|e| e.to_string())?
}

/// Creates a private GitHub repository with `gh` and returns its URL.
#[tauri::command]
pub async fn sync_create_github(name: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let out = command("gh")
            .args(["repo", "create", &name, "--private", "--description", "Notes synced by Perpetual"])
            .output()
            .map_err(|e| format!("Could not run gh: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(if url.ends_with(".git") { url } else { format!("{url}.git") })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("perpetual-sync-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn two_vaults_meet_through_a_remote() {
        let remote = tmp("remote");
        run(&remote, &["init", "-q", "--bare", "-b", "main"]).unwrap();
        let url = remote.to_string_lossy().to_string();
        let a = tmp("a");
        let b = tmp("b");

        // A vault with notes, synced for the first time.
        fs::write(a.join("Idea.md"), "first line\n").unwrap();
        fs::create_dir_all(a.join("Notes")).unwrap();
        fs::write(a.join("Notes/Raft.md"), "raft\n").unwrap();
        let r = sync(&a, &url, "from a", "t1").unwrap();
        assert!(r.committed && r.pushed);

        // An empty folder on another computer receives the whole vault.
        // Its git changes line endings, as git for Windows does: the notes must not change.
        run(&b, &["init", "-q", "-b", "main"]).unwrap();
        run(&b, &["config", "core.autocrlf", "true"]).unwrap();
        let r = sync(&b, &url, "from b", "t2").unwrap();
        assert_eq!(fs::read_to_string(b.join("Notes/Raft.md")).unwrap(), "raft\n");
        assert!(r.received >= 2, "received {}", r.received);

        // Different files change on each side: both arrive.
        fs::write(a.join("A only.md"), "a\n").unwrap();
        fs::write(b.join("B only.md"), "b\n").unwrap();
        sync(&a, &url, "a2", "t3").unwrap();
        sync(&b, &url, "b2", "t4").unwrap();
        sync(&a, &url, "a3", "t5").unwrap();
        assert!(a.join("B only.md").exists() && b.join("A only.md").exists());

        // The same file changes on both sides: local stays, the other side becomes a copy.
        fs::write(a.join("Idea.md"), "edited on a\n").unwrap();
        fs::write(b.join("Idea.md"), "edited on b\n").unwrap();
        sync(&a, &url, "a4", "t6").unwrap();
        let r = sync(&b, &url, "b4", "2026-12-20 2215").unwrap();
        assert_eq!(r.conflicts, vec!["Idea (conflict 2026-12-20 2215).md".to_string()]);
        assert_eq!(fs::read_to_string(b.join("Idea.md")).unwrap(), "edited on b\n");
        assert_eq!(fs::read_to_string(b.join("Idea (conflict 2026-12-20 2215).md")).unwrap(), "edited on a\n");
        sync(&a, &url, "a5", "t7").unwrap();
        assert_eq!(fs::read_to_string(a.join("Idea.md")).unwrap(), "edited on b\n");
        assert!(a.join("Idea (conflict 2026-12-20 2215).md").exists());

        // Edits in different parts of one note merge without a copy.
        fs::write(a.join("Notes/Raft.md"), "top from a\nraft\n").unwrap();
        sync(&a, &url, "a6", "t8").unwrap();
        fs::write(b.join("Notes/Raft.md"), "raft\nbottom from b\n").unwrap();
        let r = sync(&b, &url, "b6", "t9").unwrap();
        assert!(r.conflicts.is_empty());
        assert_eq!(fs::read_to_string(b.join("Notes/Raft.md")).unwrap(), "top from a\nraft\nbottom from b\n");

        for d in [remote, a, b] {
            let _ = fs::remove_dir_all(d);
        }
    }
}
