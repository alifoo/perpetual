//! The app updates itself. It asks GitHub for the newest release, downloads it while the person
//! works, and puts it in place when the app quits, or at once when they ask to restart. The
//! updater refuses any file not signed with the key whose public half is in `tauri.conf.json`.

use serde::Serialize;

/// A version already downloaded.
#[derive(Serialize)]
pub struct Ready {
    version: String,
    /// Whether it goes in by itself when the app quits. Where the system asks for a password
    /// (a .deb, an app folder of another user) it waits for a click.
    on_quit: bool,
}

#[cfg(desktop)]
mod desktop {
    use super::Ready;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use tauri::utils::config::BundleType;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_updater::{Update, UpdaterExt};

    struct Downloaded {
        update: Update,
        bytes: Vec<u8>,
        on_quit: bool,
    }

    #[derive(Default)]
    pub struct Waiting(Mutex<Option<Downloaded>>);

    fn waiting(app: &AppHandle) -> std::sync::MutexGuard<'_, Option<Downloaded>> {
        app.state::<Waiting>().inner().0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn can_write(dir: &Path) -> bool {
        let probe = dir.join(format!(".perpetual-{}", std::process::id()));
        std::fs::File::create(&probe).and_then(|_| std::fs::remove_file(&probe)).is_ok()
    }

    /// Whether the app can be replaced without asking for anything, or why it cannot be at all.
    fn replaceable() -> Result<bool, String> {
        let exe = tauri::utils::platform::current_exe().map_err(|e| e.to_string())?;
        if cfg!(target_os = "macos") {
            // Opened from the disk image, or from Downloads, macOS runs a read-only copy.
            let path = exe.to_string_lossy();
            if path.contains("/AppTranslocation/") || path.starts_with("/Volumes/") {
                return Err("Move Perpetual to the Applications folder and open it from there, so it can update itself.".into());
            }
            // Perpetual.app and the folder it is in.
            return Ok(exe.ancestors().skip(3).take(2).all(can_write));
        }
        match tauri::utils::platform::bundle_type() {
            Some(BundleType::Deb | BundleType::Rpm) => Ok(false),
            Some(BundleType::AppImage) => {
                let file = std::env::var_os("APPIMAGE").map(PathBuf::from);
                if file.as_deref().and_then(Path::parent).is_some_and(can_write) {
                    Ok(true)
                } else {
                    Err("Perpetual can't write to the folder its AppImage is in, so it can't update itself there.".into())
                }
            }
            Some(_) => Ok(true),
            None => Err("This copy of Perpetual was built from source and doesn't update itself.".into()),
        }
    }

    /// Looks for a newer version and downloads it.
    #[tauri::command]
    pub async fn update_check(app: AppHandle) -> Result<Option<Ready>, String> {
        if cfg!(debug_assertions) {
            return Err("This copy of Perpetual was built from source and doesn't update itself.".into());
        }
        let on_quit = replaceable()?;
        let found = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
        let had = waiting(&app).as_ref().map(|d| d.update.version.clone());
        if let Some(update) = found.filter(|u| had.as_ref() != Some(&u.version)) {
            let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
            *waiting(&app) = Some(Downloaded { update, bytes, on_quit });
        }
        Ok(waiting(&app).as_ref().map(|d| Ready { version: d.update.version.clone(), on_quit: d.on_quit }))
    }

    /// Puts the downloaded version in place and opens it.
    #[tauri::command]
    pub async fn update_restart(app: AppHandle) -> Result<(), String> {
        let Some(new) = waiting(&app).take() else { return Ok(()) };
        // On Windows the installer closes this app and opens the new one.
        if let Err(e) = new.update.install(&new.bytes) {
            *waiting(&app) = Some(new);
            return Err(e.to_string());
        }
        app.restart()
    }

    /// Lets go of the downloaded version: updates were turned off.
    #[tauri::command]
    pub fn update_forget(app: AppHandle) {
        waiting(&app).take();
    }

    /// The app is closing: the downloaded version goes in, for the next time it opens.
    pub fn on_quit(app: &AppHandle) {
        let Some(new) = waiting(app).take().filter(|d| d.on_quit) else { return };
        if let Err(e) = new.update.restart_after_install(false).install(&new.bytes) {
            eprintln!("Could not update: {e}");
        }
    }
}
#[cfg(desktop)]
pub use desktop::*;

/// On a phone or tablet the system installs apps, so there is nothing for the app to replace.
#[cfg(mobile)]
mod mobile {
    use super::Ready;

    #[tauri::command]
    pub async fn update_check() -> Result<Option<Ready>, String> {
        Ok(None)
    }

    #[tauri::command]
    pub async fn update_restart() -> Result<(), String> {
        Ok(())
    }

    #[tauri::command]
    pub fn update_forget() {}
}
#[cfg(mobile)]
pub use mobile::*;
