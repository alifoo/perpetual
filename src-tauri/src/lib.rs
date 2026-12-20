use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

/// Um arquivo do cofre, com o texto quando é nota (para links, tags, propriedades e busca).
#[derive(Serialize)]
struct VaultFile {
    path: String,
    rel: String,
    size: u64,
    mtime: u64,
    ctime: u64,
    content: Option<String>,
}

/// Pastas que só atrapalham na árvore e no cofre.
const SKIP: &[&str] = &["node_modules", "target", "dist"];
const MAX_FILES: usize = 20_000;
const MAX_NOTE_BYTES: u64 = 2 * 1024 * 1024;

fn hidden(name: &str) -> bool {
    name.starts_with('.') || SKIP.contains(&name)
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Não consegui abrir {path}: {e}"))
}

#[tauri::command]
fn write_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents).map_err(|e| format!("Não consegui salvar {path}: {e}"))
}

/// Cria um arquivo novo sem sobrescrever um que já exista.
#[tauri::command]
fn create_file(path: String, contents: String) -> Result<(), String> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .and_then(|mut f| std::io::Write::write_all(&mut f, contents.as_bytes()))
        .map_err(|e| format!("Não consegui criar {path}: {e}"))
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| format!("Não consegui criar a pasta {path}: {e}"))
}

/// Renomeia ou move, sem sobrescrever o que já existe no destino.
#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err(format!("Já existe {to}"));
    }
    fs::rename(&from, &to).map_err(|e| format!("Não consegui renomear {from}: {e}"))
}

#[tauri::command]
fn exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// Conteúdo de uma pasta para a árvore: pastas primeiro, depois arquivos, em ordem alfabética.
#[tauri::command]
fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let read = fs::read_dir(&path).map_err(|e| format!("Não consegui ler {path}: {e}"))?;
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

/// Todos os arquivos do cofre (sem pastas ocultas), com o texto das notas.
#[tauri::command]
async fn scan_vault(root: String) -> Vec<VaultFile> {
    let root = PathBuf::from(root);
    let mut out = Vec::new();
    walk(&root, &root, &mut out);
    out
}

/// Pasta do cofre do Obsidian que contém o arquivo (a primeira acima com `.obsidian`).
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

/// Arquivo passado na linha de comando (`folha notas.md`), usado ao abrir o app.
#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args().skip(1).find(|a| !a.starts_with('-'))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            create_file,
            create_dir,
            rename_path,
            exists,
            list_dir,
            scan_vault,
            vault_root,
            initial_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
