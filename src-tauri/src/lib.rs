mod decode;
mod htr;
mod ink;
mod sync;
mod update;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

/// A vault file, with its text when it is a note (for links, tags, properties and search).
#[derive(Serialize)]
struct VaultFile {
    path: String,
    rel: String,
    size: u64,
    mtime: u64,
    ctime: u64,
    content: Option<String>,
}

/// Folders that only get in the way in the tree and the vault.
const SKIP: &[&str] = &["node_modules", "target", "dist"];
const MAX_FILES: usize = 20_000;
const MAX_NOTE_BYTES: u64 = 2 * 1024 * 1024;

fn hidden(name: &str) -> bool {
    name.starts_with('.') || SKIP.contains(&name)
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Could not open {path}: {e}"))
}

#[tauri::command]
fn write_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents).map_err(|e| format!("Could not save {path}: {e}"))
}

/// Creates a new file without overwriting an existing one.
#[tauri::command]
fn create_file(path: String, contents: String) -> Result<(), String> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .and_then(|mut f| std::io::Write::write_all(&mut f, contents.as_bytes()))
        .map_err(|e| format!("Could not create {path}: {e}"))
}

/// Removes the file of a drawing whose last stroke was erased. Refuses any file the ink page did not
/// make, which its mark tells.
#[tauri::command]
fn remove_drawing(path: String) -> Result<(), String> {
    let svg = read_file(path.clone())?;
    if !path.to_lowercase().ends_with(".svg") || !svg.contains("data-perpetual-ink=\"1\"") {
        return Err(format!("{path} is not a drawing made here"));
    }
    fs::remove_file(&path).map_err(|e| format!("Could not remove {path}: {e}"))
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| format!("Could not create the folder {path}: {e}"))
}

/// Renames or moves, without overwriting what already exists at the destination.
#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err(format!("{to} already exists"));
    }
    fs::rename(&from, &to).map_err(|e| format!("Could not rename {from}: {e}"))
}

/// The folder of the notes on a tablet or phone, which has no folder to choose: the app's own.
/// On a computer the person chooses it, so there is none.
#[tauri::command]
fn notes_home(app: tauri::AppHandle) -> Result<Option<String>, String> {
    if cfg!(desktop) {
        return Ok(None);
    }
    let dir = app.path().document_dir().map_err(|e| e.to_string())?.join("Notes");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(Some(dir.to_string_lossy().into_owned()))
}

#[tauri::command]
fn exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// A folder's entries for the tree: folders first, then files, alphabetically.
#[tauri::command]
fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let read = fs::read_dir(&path).map_err(|e| format!("Could not read {path}: {e}"))?;
    let mut entries: Vec<Entry> = read
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if hidden(&name) {
                return None;
            }
            let is_dir = e.file_type().ok()?.is_dir();
            Some(Entry { path: e.path().to_string_lossy().into_owned(), name, is_dir })
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

fn millis(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<VaultFile>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for e in read.filter_map(Result::ok) {
        if out.len() >= MAX_FILES {
            return;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if hidden(&name) {
            continue;
        }
        let path = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            walk(root, &path, out);
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let is_note = path.extension().is_some_and(|x| x.eq_ignore_ascii_case("md"));
        let content = if is_note && meta.len() <= MAX_NOTE_BYTES {
            fs::read_to_string(&path).ok()
        } else {
            None
        };
        out.push(VaultFile {
            path: path.to_string_lossy().into_owned(),
            rel,
            size: meta.len(),
            mtime: millis(meta.modified()),
            ctime: millis(meta.created()),
            content,
        });
    }
}

/// Every vault file (hidden folders skipped), with the text of the notes.
#[tauri::command]
async fn scan_vault(root: String) -> Vec<VaultFile> {
    let root = PathBuf::from(root);
    let mut out = Vec::new();
    walk(&root, &root, &mut out);
    out
}

/// The vault folder holding the file: the first folder above it with a `.obsidian` settings folder.
#[tauri::command]
fn vault_root(path: String) -> Option<String> {
    let mut dir = Path::new(&path).parent();
    while let Some(d) = dir {
        if d.join(".obsidian").is_dir() {
            return Some(d.to_string_lossy().into_owned());
        }
        dir = d.parent();
    }
    None
}

/// Files the system asked the app to open (Finder's "Open With", a double click), waiting for the
/// page to take them. On macOS they arrive as an event, even at launch, before the page exists.
struct OpenedFiles(Mutex<Vec<String>>);

/// File opened at launch: one from the system, or the one given on the command line
/// (`perpetual notes.md`).
#[tauri::command]
fn initial_file(opened: tauri::State<OpenedFiles>) -> Option<String> {
    let first = opened.0.lock().ok().and_then(|mut v| if v.is_empty() { None } else { Some(v.remove(0)) });
    first.or_else(|| std::env::args().skip(1).find(|a| !a.starts_with('-')))
}

/// Files the system asked to open since the last call, oldest first.
#[tauri::command]
fn take_opened_files(opened: tauri::State<OpenedFiles>) -> Vec<String> {
    opened.0.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default()
}

/// Where the knowledge index of a vault lives: the app's data folder, never inside the vault.
/// The app was called folha, with the identifier `dev.alifoo.folha`, before it became Perpetual.
const OLD_IDENTIFIER: &str = "dev.alifoo.folha";

/// The name of a vault's files in the app's own folder. An iPhone gives the app's folder a new path
/// with every update, so there, where the vault is only one, the path can't be part of the name.
fn vault_name(root: &str) -> String {
    if cfg!(target_os = "ios") {
        return "Notes".into();
    }
    root.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect()
}

fn knowledge_file(app: &tauri::AppHandle, root: &str) -> Result<PathBuf, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = data.join("knowledge");
    if !dir.exists() {
        // Carries over what the old app learned, so the ecosystems are not lost with the new name.
        if let Some(old) = data.parent().map(|p| p.join(OLD_IDENTIFIER).join("knowledge")) {
            if old.is_dir() {
                fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
                for entry in fs::read_dir(&old).map_err(|e| e.to_string())?.flatten() {
                    let _ = fs::copy(entry.path(), dir.join(entry.file_name()));
                }
            }
        }
    }
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir.join(format!("{}.json", vault_name(root))))
}

#[tauri::command]
fn knowledge_load(app: tauri::AppHandle, root: String) -> Result<Option<String>, String> {
    let file = knowledge_file(&app, &root)?;
    Ok(fs::read_to_string(file).ok())
}

#[tauri::command]
fn knowledge_save(app: tauri::AppHandle, root: String, data: String) -> Result<(), String> {
    let file = knowledge_file(&app, &root)?;
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, data).map_err(|e| format!("Could not save the knowledge index: {e}"))?;
    fs::rename(&tmp, &file).map_err(|e| format!("Could not save the knowledge index: {e}"))
}

/// The handwriting of a vault (strokes and what they became in the notes), beside the knowledge index.
fn ink_file(app: &tauri::AppHandle, root: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ink");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir.join(format!("{}.json", vault_name(root))))
}

#[tauri::command]
fn ink_load(app: tauri::AppHandle, root: String) -> Result<Option<String>, String> {
    Ok(fs::read_to_string(ink_file(&app, &root)?).ok())
}

#[tauri::command]
fn ink_save(app: tauri::AppHandle, root: String, data: String) -> Result<(), String> {
    let file = ink_file(&app, &root)?;
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, data).map_err(|e| format!("Could not save the handwriting: {e}"))?;
    fs::rename(&tmp, &file).map_err(|e| format!("Could not save the handwriting: {e}"))
}

/// One line of handwriting copied from a prompt on the ink page, with its text: what measures
/// and trains the handwriting model on this person's hand. One JSON object a line.
#[tauri::command]
fn ink_sample_add(app: tauri::AppHandle, line: String) -> Result<(), String> {
    use std::io::Write;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ink");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("samples.jsonl"))
        .map_err(|e| format!("Could not save the sample: {e}"))?;
    writeln!(f, "{}", line.replace('\n', " ")).map_err(|e| format!("Could not save the sample: {e}"))
}

/// The person's handwriting, learned on the ink page: one file for every vault.
fn hand_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ink");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir.join("hand.json"))
}

#[tauri::command]
fn hand_load(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(fs::read_to_string(hand_file(&app)?).ok())
}

#[tauri::command]
fn hand_save(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let file = hand_file(&app)?;
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, data).map_err(|e| format!("Could not save the handwriting: {e}"))?;
    fs::rename(&tmp, &file).map_err(|e| format!("Could not save the handwriting: {e}"))
}

#[derive(Deserialize)]
struct ClaudeRequest {
    system: String,
    prompt: String,
    schema: String,
    model: String,
    cli: Option<String>,
}

/// The `claude` binary: the path from settings, else the usual install places, else PATH.
fn claude_bin(custom: Option<String>) -> PathBuf {
    if let Some(p) = custom.filter(|p| !p.trim().is_empty()) {
        return PathBuf::from(p.trim());
    }
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
    [
        #[cfg(windows)]
        format!("{home}\\.local\\bin\\claude.exe"),
        #[cfg(windows)]
        format!("{home}\\AppData\\Roaming\\npm\\claude.cmd"),
        format!("{home}/.local/bin/claude"),
        format!("{home}/.claude/local/claude"),
        "/opt/homebrew/bin/claude".to_string(),
        "/usr/local/bin/claude".to_string(),
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|p| p.is_file())
    .unwrap_or_else(|| PathBuf::from("claude"))
}

const CLAUDE_TIMEOUT_SECS: u64 = 180;

/// Runs one prompt through the local Claude Code CLI, with no tools, no settings, no MCP and no
/// saved session, and returns the JSON that matches `schema`.
#[tauri::command]
async fn ai_claude(app: tauri::AppHandle, req: ClaudeRequest) -> Result<serde_json::Value, String> {
    use tokio::io::AsyncWriteExt;
    let cwd = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("ai");
    fs::create_dir_all(&cwd).map_err(|e| e.to_string())?;
    let bin = claude_bin(req.cli);
    let mut command = tokio::process::Command::new(&bin);
    #[cfg(windows)]
    command.creation_flags(sync::CREATE_NO_WINDOW);
    let mut child = command
        .args(["-p", "--output-format", "json", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"])
        .args(["--model", &req.model, "--system-prompt", &req.system, "--json-schema", &req.schema])
        .current_dir(&cwd)
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Could not start Claude Code ({}): {e}", bin.display()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(req.prompt.as_bytes()).await.map_err(|e| e.to_string())?;
    }
    let out = tokio::time::timeout(std::time::Duration::from_secs(CLAUDE_TIMEOUT_SECS), child.wait_with_output())
        .await
        .map_err(|_| format!("Claude Code took more than {CLAUDE_TIMEOUT_SECS}s"))?
        .map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: serde_json::Value = serde_json::from_str(stdout.trim()).map_err(|_| {
        let err = String::from_utf8_lossy(&out.stderr);
        format!("Claude Code failed: {}", if err.trim().is_empty() { stdout.trim() } else { err.trim() })
    })?;
    if parsed["is_error"].as_bool().unwrap_or(false) {
        return Err(format!("Claude Code: {}", parsed["result"].as_str().unwrap_or("unknown error")));
    }
    if !parsed["structured_output"].is_null() {
        return Ok(parsed["structured_output"].clone());
    }
    let text = parsed["result"].as_str().unwrap_or_default();
    serde_json::from_str(text).map_err(|_| format!("Claude Code did not answer in JSON: {}", &text[..text.len().min(200)]))
}

/// The class in main.mm that watches the touches.
#[cfg(target_os = "ios")]
fn touches() -> Option<&'static objc2::runtime::AnyClass> {
    objc2::runtime::AnyClass::get(c"PerpetualTouches")
}

/// The last strokes as the iPhone felt them: x, y and milliseconds of each point.
#[cfg(target_os = "ios")]
#[tauri::command]
fn ink_touches() -> Vec<Vec<f64>> {
    use objc2::{msg_send, rc::Retained, runtime::NSObject};
    let Some(class) = touches() else { return Vec::new() };
    let json = unsafe {
        let text: Option<Retained<NSObject>> = msg_send![class, strokes];
        let Some(text) = text else { return Vec::new() };
        let bytes: *const std::ffi::c_char = msg_send![&*text, UTF8String];
        std::ffi::CStr::from_ptr(bytes).to_string_lossy().into_owned()
    };
    serde_json::from_str(&json).unwrap_or_default()
}

/// The page leaves room for the clock and the bottom bar by itself. Without this the iPhone leaves
/// it too, and the page ends before the screen does.
#[cfg(target_os = "ios")]
fn page_on_iphone(app: &tauri::App) -> tauri::Result<()> {
    use objc2::{msg_send, runtime::AnyObject};
    use tauri::Manager;
    const NEVER: isize = 2;
    let Some(window) = app.get_webview_window("main") else { return Ok(()) };
    window.with_webview(|view| unsafe {
        let view = view.inner() as *mut AnyObject;
        let scroll: *mut AnyObject = msg_send![view, scrollView];
        let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: NEVER];
        if let Some(class) = touches() {
            let _: () = msg_send![class, watch: view];
        }
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(OpenedFiles(Mutex::new(Vec::new())))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(desktop)]
            {
                app.manage(update::Waiting::default());
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            #[cfg(target_os = "android")]
            app.handle().plugin(update::plugin())?;
            #[cfg(target_os = "ios")]
            page_on_iphone(app)?;
            #[cfg(desktop)]
            if let Some(file) = std::env::args().find_map(|a| a.strip_prefix("--read=").map(PathBuf::from)) {
                let read = htr::read_rows(app.handle(), &file);
                if let Err(e) = &read {
                    eprintln!("{e}");
                }
                std::process::exit(read.is_err() as i32);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            create_file,
            remove_drawing,
            create_dir,
            rename_path,
            exists,
            list_dir,
            scan_vault,
            vault_root,
            initial_file,
            notes_home,
            take_opened_files,
            knowledge_load,
            knowledge_save,
            ai_claude,
            ink::ink_recognize,
            htr::ink_read,
            htr::ink_read_warm,
            htr::ink_words,
            #[cfg(target_os = "ios")]
            ink_touches,
            ink_load,
            ink_save,
            ink_sample_add,
            hand_load,
            hand_save,
            sync::sync_info,
            sync::sync_now,
            sync::sync_create_github,
            update::update_check,
            update::update_restart,
            update::update_forget
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::Exit = event {
                update::on_quit(app);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let files: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                if files.is_empty() {
                    return;
                }
                if let Ok(mut pending) = app.state::<OpenedFiles>().0.lock() {
                    pending.extend(files);
                }
                let _ = app.emit("files-opened", ());
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.set_focus();
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::remove_drawing;
    use std::fs;

    #[test]
    fn only_drawings_made_here_are_removed() {
        let dir = std::env::temp_dir().join(format!("perpetual-drawing-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = |name: &str| dir.join(name).to_string_lossy().into_owned();
        fs::write(path("mine.svg"), "<svg data-perpetual-ink=\"1\"></svg>").unwrap();
        fs::write(path("other.svg"), "<svg></svg>").unwrap();
        fs::write(path("note.md"), "about data-perpetual-ink=\"1\"").unwrap();
        assert!(remove_drawing(path("mine.svg")).is_ok());
        assert!(remove_drawing(path("other.svg")).is_err());
        assert!(remove_drawing(path("note.md")).is_err());
        assert!(!dir.join("mine.svg").exists() && dir.join("other.svg").exists() && dir.join("note.md").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
