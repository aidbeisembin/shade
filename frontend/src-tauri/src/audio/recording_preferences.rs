use log::{info, warn};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

use anyhow::Result;
#[cfg(target_os = "macos")]
use log::error;

#[cfg(target_os = "macos")]
use crate::audio::capture::AudioCaptureBackend;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RecordingPreferences {
    pub save_folder: PathBuf,
    pub auto_save: bool,
    pub file_format: String,
    #[serde(default)]
    pub preferred_mic_device: Option<String>,
    #[serde(default)]
    pub preferred_system_device: Option<String>,
    #[cfg(target_os = "macos")]
    #[serde(default)]
    pub system_audio_backend: Option<String>,
}

impl Default for RecordingPreferences {
    fn default() -> Self {
        Self {
            save_folder: get_default_recordings_folder(),
            auto_save: true,
            file_format: "mp4".to_string(),
            preferred_mic_device: None,
            preferred_system_device: None,
            #[cfg(target_os = "macos")]
            system_audio_backend: Some("coreaudio".to_string()),
        }
    }
}

/// Папка записей на время теста: настоящую `~/Movies/Shade` тесты не трогают.
#[cfg(test)]
pub(crate) static TEST_RECORDINGS_FOLDER: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// Get the default recordings folder based on platform
pub fn get_default_recordings_folder() -> PathBuf {
    #[cfg(test)]
    if let Some(folder) = TEST_RECORDINGS_FOLDER.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return folder;
    }

    #[cfg(target_os = "windows")]
    {
        // Windows: %USERPROFILE%\Music\<RECORDINGS_DIR_NAME>
        if let Some(music_dir) = dirs::audio_dir() {
            music_dir.join(crate::config::RECORDINGS_DIR_NAME)
        } else {
            // Fallback to Documents if Music folder is not available
            dirs::document_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(crate::config::RECORDINGS_DIR_NAME)
        }
    }

    #[cfg(target_os = "macos")]
    {
        // macOS: ~/Movies/<RECORDINGS_DIR_NAME>
        if let Some(movies_dir) = dirs::video_dir() {
            movies_dir.join(crate::config::RECORDINGS_DIR_NAME)
        } else {
            // Fallback to Documents if Movies folder is not available
            dirs::document_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(crate::config::RECORDINGS_DIR_NAME)
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        // Linux/Others: ~/Documents/<RECORDINGS_DIR_NAME>
        dirs::document_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(crate::config::RECORDINGS_DIR_NAME)
    }
}

/// Ensure the recordings directory exists
pub fn ensure_recordings_directory(path: &PathBuf) -> Result<()> {
    if !path.exists() {
        std::fs::create_dir_all(path)?;
        info!("Created recordings directory: {:?}", path);
    }
    Ok(())
}

/// Generate a unique filename for a recording
pub fn generate_recording_filename(format: &str) -> String {
    let now = chrono::Utc::now();
    let timestamp = now.format("%Y%m%d_%H%M%S");
    format!("recording_{}.{}", timestamp, format)
}

/// Load recording preferences from store
pub async fn load_recording_preferences<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<RecordingPreferences> {
    // Try to load from Tauri store
    let store = match app.store("recording_preferences.json") {
        Ok(store) => store,
        Err(e) => {
            warn!("Failed to access store: {}, using defaults", e);
            return Ok(RecordingPreferences::default());
        }
    };

    // Try to get the preferences from store
    let prefs = if let Some(value) = store.get("preferences") {
        match serde_json::from_value::<RecordingPreferences>(value.clone()) {
            Ok(mut p) => {
                info!("Loaded recording preferences from store");
                // Update macOS backend to current value if needed
                #[cfg(target_os = "macos")]
                {
                    let backend = crate::audio::capture::get_current_backend();
                    p.system_audio_backend = Some(backend.to_string());
                }
                p
            }
            Err(e) => {
                warn!("Failed to deserialize preferences: {}, using defaults", e);
                RecordingPreferences::default()
            }
        }
    } else {
        info!("No stored preferences found, using defaults");
        RecordingPreferences::default()
    };

    info!("Loaded recording preferences: save_folder={:?}, auto_save={}, format={}, mic={:?}, system={:?}",
          prefs.save_folder, prefs.auto_save, prefs.file_format,
          prefs.preferred_mic_device, prefs.preferred_system_device);
    Ok(prefs)
}

/// Save recording preferences to store
pub async fn save_recording_preferences<R: Runtime>(
    app: &AppHandle<R>,
    preferences: &RecordingPreferences,
) -> Result<()> {
    info!("Saving recording preferences: save_folder={:?}, auto_save={}, format={}, mic={:?}, system={:?}",
          preferences.save_folder, preferences.auto_save, preferences.file_format,
          preferences.preferred_mic_device, preferences.preferred_system_device);

    // Get or create store
    let store = app
        .store("recording_preferences.json")
        .map_err(|e| anyhow::anyhow!("Failed to access store: {}", e))?;

    // Serialize preferences to JSON value
    let prefs_value = serde_json::to_value(preferences)
        .map_err(|e| anyhow::anyhow!("Failed to serialize preferences: {}", e))?;

    // Save to store
    store.set("preferences", prefs_value);

    // Persist to disk
    store
        .save()
        .map_err(|e| anyhow::anyhow!("Failed to save store to disk: {}", e))?;

    info!("Successfully persisted recording preferences to disk");

    // Save backend preference to global config
    #[cfg(target_os = "macos")]
    if let Some(backend_str) = &preferences.system_audio_backend {
        if let Some(backend) = AudioCaptureBackend::from_string(backend_str) {
            info!("Setting audio capture backend to: {:?}", backend);
            crate::audio::capture::set_current_backend(backend);
        }
    }

    // Ensure the directory exists
    ensure_recordings_directory(&preferences.save_folder)?;

    // A folder picked in settings is not in the static fs:scope of tauri.conf.json
    allow_folder_in_fs_scope(app, &preferences.save_folder);

    Ok(())
}

/// Let the UI reach a recordings folder (recursively) through tauri-plugin-fs.
/// The UI moves recordings into a trash folder next to them
/// (frontend/src/shade/lib/recording-trash.ts), restores and erases them.
/// tauri.conf.json only covers the default folder.
/// Never opens the disk root, the home folder or anything above it (see `fs_scope_refusal`).
pub fn allow_folder_in_fs_scope<R: Runtime>(app: &AppHandle<R>, folder: &Path) {
    use tauri_plugin_fs::FsExt;

    let home = dirs::home_dir();
    if home.is_none() {
        warn!("fs scope: home folder is unknown, only the root check applies");
    }
    if let Some(reason) = fs_scope_refusal_resolved(folder, home.as_deref()) {
        warn!("fs scope: skipped recordings folder {:?}: {}", folder, reason);
        return;
    }
    match app.fs_scope().allow_directory(folder, true) {
        Ok(()) => info!("fs scope: allowed recordings folder {:?}", folder),
        Err(e) => warn!("fs scope: failed to allow recordings folder {:?}: {}", folder, e),
    }
}

/// Why `folder` must not be opened recursively to the UI, or `None` if it may be.
/// A recursive scope on the disk root, the home folder or a folder above home
/// (`/Users`, `C:\Users`) would expose every file of the user, so these are refused,
/// as are relative paths and paths with `..` (they could climb to such a folder).
pub(crate) fn fs_scope_refusal(folder: &Path, home: Option<&Path>) -> Option<&'static str> {
    use std::path::Component;

    if folder.as_os_str().is_empty() || !folder.is_absolute() {
        return Some("not an absolute path");
    }
    if folder.components().any(|c| matches!(c, Component::ParentDir)) {
        return Some("path contains '..'");
    }
    if folder.parent().is_none() {
        return Some("disk root");
    }
    if let Some(home) = home {
        if folder == home {
            return Some("home folder");
        }
        if home.starts_with(folder) {
            return Some("folder above the home folder");
        }
    }
    None
}

/// `fs_scope_refusal` for the path as written and, when it exists, for its real path
/// (a symlink to the home folder is refused like the home folder itself).
fn fs_scope_refusal_resolved(folder: &Path, home: Option<&Path>) -> Option<&'static str> {
    if let Some(reason) = fs_scope_refusal(folder, home) {
        return Some(reason);
    }
    let real_home = home.map(|h| h.canonicalize().unwrap_or_else(|_| h.to_path_buf()));
    match folder.canonicalize() {
        Ok(real) => fs_scope_refusal(&real, real_home.as_deref().or(home)),
        Err(_) => None,
    }
}

#[cfg(test)]
mod fs_scope_tests {
    use super::{fs_scope_refusal, fs_scope_refusal_resolved};
    use std::path::Path;

    #[cfg(unix)]
    #[test]
    fn refuses_root_home_and_above_home() {
        let home = Some(Path::new("/Users/someone"));
        assert_eq!(fs_scope_refusal(Path::new("/"), home), Some("disk root"));
        assert_eq!(fs_scope_refusal(Path::new("/Users/someone"), home), Some("home folder"));
        assert_eq!(fs_scope_refusal(Path::new("/Users/someone/"), home), Some("home folder"));
        assert_eq!(fs_scope_refusal(Path::new("/Users"), home), Some("folder above the home folder"));
        assert_eq!(fs_scope_refusal(Path::new("/Users/"), home), Some("folder above the home folder"));
        assert_eq!(
            fs_scope_refusal(Path::new("/Users/someone/Movies/.."), home),
            Some("path contains '..'")
        );
        assert_eq!(fs_scope_refusal(Path::new("recordings"), home), Some("not an absolute path"));
        assert_eq!(fs_scope_refusal(Path::new(""), home), Some("not an absolute path"));
        // Without a known home only the root and path checks apply
        assert_eq!(fs_scope_refusal(Path::new("/"), None), Some("disk root"));
    }

    #[cfg(unix)]
    #[test]
    fn allows_recordings_folders() {
        let home = Some(Path::new("/Users/someone"));
        for ok in [
            "/Users/someone/Movies/Shade",
            "/Users/someone/Movies",
            "/Users/someone/sn-test",
            "/Users/someoneelse/recordings",
            "/Volumes/Disk/recordings",
        ] {
            assert_eq!(fs_scope_refusal(Path::new(ok), home), None, "{ok}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn refuses_windows_root_home_and_above_home() {
        let home = Some(Path::new(r"C:\Users\someone"));
        assert_eq!(fs_scope_refusal(Path::new(r"C:\"), home), Some("disk root"));
        assert_eq!(fs_scope_refusal(Path::new(r"C:\Users\someone"), home), Some("home folder"));
        assert_eq!(fs_scope_refusal(Path::new(r"C:\Users"), home), Some("folder above the home folder"));
        assert_eq!(fs_scope_refusal(Path::new(r"C:\Users\someone\Videos\rec"), home), None);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_to_home() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir(&home).unwrap();
        std::fs::create_dir(home.join("rec")).unwrap();
        let link = dir.path().join("link-to-home");
        std::os::unix::fs::symlink(&home, &link).unwrap();
        assert_eq!(fs_scope_refusal_resolved(&link, Some(&home)), Some("home folder"));
        assert_eq!(fs_scope_refusal_resolved(&home.join("rec"), Some(&home)), None);
    }
}

/// On startup: the recordings folder from preferences and every folder that already
/// holds meeting recordings (the folder may have been changed since; the trash of an
/// older meeting lives next to its recording, so the parent folder is allowed).
pub async fn allow_recordings_in_fs_scope<R: Runtime>(app: &AppHandle<R>) {
    use std::collections::BTreeSet;
    use tauri::Manager;

    let mut folders: BTreeSet<PathBuf> = BTreeSet::new();
    match load_recording_preferences(app).await {
        Ok(prefs) => {
            folders.insert(prefs.save_folder);
        }
        Err(e) => warn!("fs scope: failed to load recording preferences: {}", e),
    }

    if let Some(state) = app.try_state::<crate::state::AppState>() {
        let rows: std::result::Result<Vec<String>, sqlx::Error> = sqlx::query_scalar(
            "SELECT DISTINCT folder_path FROM meetings WHERE folder_path IS NOT NULL AND folder_path != ''",
        )
        .fetch_all(state.db_manager.pool())
        .await;
        match rows {
            Ok(paths) => {
                for path in paths {
                    if let Some(parent) = Path::new(&path).parent() {
                        folders.insert(parent.to_path_buf());
                    }
                }
            }
            Err(e) => warn!("fs scope: failed to read meeting folders: {}", e),
        }
    }

    for folder in &folders {
        allow_folder_in_fs_scope(app, folder);
    }
}

/// Tauri commands for recording preferences
#[tauri::command]
pub async fn get_recording_preferences<R: Runtime>(
    app: AppHandle<R>,
) -> Result<RecordingPreferences, String> {
    load_recording_preferences(&app)
        .await
        .map_err(|e| format!("Failed to load recording preferences: {}", e))
}

#[tauri::command]
pub async fn set_recording_preferences<R: Runtime>(
    app: AppHandle<R>,
    preferences: RecordingPreferences,
) -> Result<(), String> {
    save_recording_preferences(&app, &preferences)
        .await
        .map_err(|e| format!("Failed to save recording preferences: {}", e))
}

#[tauri::command]
pub async fn get_default_recordings_folder_path() -> Result<String, String> {
    let path = get_default_recordings_folder();
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn open_recordings_folder<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let preferences = load_recording_preferences(&app)
        .await
        .map_err(|e| format!("Failed to load preferences: {}", e))?;

    // Ensure directory exists before trying to open it
    ensure_recordings_directory(&preferences.save_folder)
        .map_err(|e| format!("Failed to create directory: {}", e))?;

    let folder_path = preferences.save_folder.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    info!("Opened recordings folder: {}", folder_path);
    Ok(())
}

#[tauri::command]
pub async fn select_recording_folder<R: Runtime>(
    _app: AppHandle<R>,
) -> Result<Option<String>, String> {
    // Use Tauri's dialog to select folder
    // For now, return None - this would need to be implemented with tauri-plugin-dialog
    // when it's available in the Cargo.toml
    warn!("Folder selection not yet implemented - using dialog plugin");
    Ok(None)
}

// Backend selection commands

/// Get available audio capture backends for the current platform
#[tauri::command]
pub async fn get_available_audio_backends() -> Result<Vec<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let backends = crate::audio::capture::get_available_backends();
        Ok(backends.iter().map(|b| b.to_string()).collect())
    }

    #[cfg(not(target_os = "macos"))]
    {
        // Only ScreenCaptureKit available on non-macOS
        Ok(vec!["screencapturekit".to_string()])
    }
}

/// Get current audio capture backend
#[tauri::command]
pub async fn get_current_audio_backend() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let backend = crate::audio::capture::get_current_backend();
        Ok(backend.to_string())
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok("screencapturekit".to_string())
    }
}

/// Set audio capture backend
#[tauri::command]
pub async fn set_audio_backend(backend: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use crate::audio::capture::AudioCaptureBackend;
        use crate::audio::permissions::{
            check_screen_recording_permission, request_screen_recording_permission,
        };

        let backend_enum = AudioCaptureBackend::from_string(&backend)
            .ok_or_else(|| format!("Invalid backend: {}", backend))?;

        // If switching to Core Audio, log information about Audio Capture permission
        if backend_enum == AudioCaptureBackend::CoreAudio {
            info!("🔐 Core Audio backend requires Audio Capture permission (macOS 14.4+)");
            info!("📍 Permission dialog will appear automatically when recording starts");

            // Check if permission is already granted (this is informational only)
            if !check_screen_recording_permission() {
                warn!("⚠️  Audio Capture permission may not be granted");

                // Attempt to open System Settings (opens System Settings)
                if let Err(e) = request_screen_recording_permission() {
                    error!("Failed to open System Settings: {}", e);
                }

                return Err(
                    "Core Audio requires Audio Capture permission. \
                    The permission dialog will appear when you start recording. \
                    If already denied, enable it in System Settings → Privacy & Security → Audio Capture, \
                    then restart the app.".to_string()
                );
            }

            info!(
                "✅ Core Audio backend selected - permission check will occur at recording start"
            );
        }

        info!("Setting audio backend to: {:?}", backend_enum);
        crate::audio::capture::set_current_backend(backend_enum);
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        if backend != "screencapturekit" {
            return Err(format!(
                "Backend {} not available on this platform",
                backend
            ));
        }
        Ok(())
    }
}

/// Get backend information (name and description)
#[derive(Serialize)]
pub struct BackendInfo {
    pub id: String,
    pub name: String,
    pub description: String,
}

#[tauri::command]
pub async fn get_audio_backend_info() -> Result<Vec<BackendInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        use crate::audio::capture::AudioCaptureBackend;

        let backends = vec![
            BackendInfo {
                id: AudioCaptureBackend::ScreenCaptureKit.to_string(),
                name: AudioCaptureBackend::ScreenCaptureKit.name().to_string(),
                description: AudioCaptureBackend::ScreenCaptureKit
                    .description()
                    .to_string(),
            },
            BackendInfo {
                id: AudioCaptureBackend::CoreAudio.to_string(),
                name: AudioCaptureBackend::CoreAudio.name().to_string(),
                description: AudioCaptureBackend::CoreAudio.description().to_string(),
            },
        ];
        Ok(backends)
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(vec![BackendInfo {
            id: "screencapturekit".to_string(),
            name: "ScreenCaptureKit".to_string(),
            description: "Default system audio capture".to_string(),
        }])
    }
}

