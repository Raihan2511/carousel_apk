//! The app's implementations of carousel-core's platform traits (plan §1, §6),
//! plus the per-platform halves of `pick_images` and `device_info`.
//!
//! Mobile goes through the `android-media` Kotlin plugin; desktop uses the
//! dialog plugin and plain std.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use carousel_core::platform::{HeifDecoder, MediaSink};
use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_android_media::AndroidMediaExt as _;
pub use tauri_plugin_android_media::{MadeReel, PickedFile};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub platform: String,
    pub model: String,
    pub os_version: String,
    pub total_ram_mb: u64,
}

pub fn heif_decoder(app: &AppHandle) -> Option<Arc<dyn HeifDecoder>> {
    #[cfg(target_os = "android")]
    {
        Some(Arc::new(mobile::PluginMedia(app.android_media().clone())))
    }
    #[cfg(not(target_os = "android"))]
    {
        // Phase 0 has no desktop HEIC decoder (ImageIO comes with the Mac app).
        let _ = app;
        None
    }
}

pub fn media_sink(app: &AppHandle) -> Arc<dyn MediaSink> {
    #[cfg(mobile)]
    {
        Arc::new(mobile::PluginMedia(app.android_media().clone()))
    }
    #[cfg(desktop)]
    {
        use tauri::Manager;
        Arc::new(desktop::DesktopMedia {
            pictures: app.path().picture_dir().ok(),
        })
    }
}

pub async fn pick_images(app: &AppHandle, max: u32) -> Result<Vec<PickedFile>, String> {
    #[cfg(mobile)]
    {
        app.android_media()
            .pick_images(max)
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(desktop)]
    {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || desktop::pick_images(&app, max))
            .await
            .map_err(|e| format!("file dialog failed: {e}"))?
    }
}

/// Reels need Android's encoder; the plugin answers "only available on
/// Android" everywhere else. All three block.
pub fn make_reel(
    app: &AppHandle,
    files: &[PathBuf],
    out: &Path,
    seconds: u32,
) -> Result<MadeReel, String> {
    app.android_media().make_reel(files, out, seconds).map_err(|e| e.to_string())
}

pub fn reel_progress(app: &AppHandle) -> Result<f64, String> {
    app.android_media().reel_progress().map_err(|e| e.to_string())
}

pub fn cancel_reel(app: &AppHandle) -> Result<(), String> {
    app.android_media().cancel_reel().map_err(|e| e.to_string())
}

/// Blocking.
pub fn device_info(app: &AppHandle) -> Result<DeviceInfo, String> {
    #[cfg(mobile)]
    {
        let info = app
            .android_media()
            .device_info()
            .map_err(|e| e.to_string())?;
        Ok(DeviceInfo {
            platform: std::env::consts::OS.to_string(),
            model: info.model,
            os_version: info.os_version,
            total_ram_mb: info.total_ram_mb,
        })
    }
    #[cfg(desktop)]
    {
        let _ = app;
        Ok(desktop::device_info())
    }
}

#[cfg(mobile)]
mod mobile {
    use std::path::{Path, PathBuf};

    use carousel_core::platform::{DecodedImage, HeifDecoder, MediaSink};
    use carousel_core::{Error, Result};
    use tauri::Wry;
    use tauri_plugin_android_media::AndroidMedia;

    /// Every call blocks on the Kotlin plugin, so callers must be off the
    /// main thread (the commands run them on the blocking pool).
    pub struct PluginMedia(pub AndroidMedia<Wry>);

    fn platform_err(e: tauri_plugin_android_media::Error) -> Error {
        Error::Platform(e.to_string())
    }

    impl HeifDecoder for PluginMedia {
        fn decode(&self, path: &Path, max_long_edge: Option<u32>) -> Result<DecodedImage> {
            let out = self
                .0
                .decode_heif(path, max_long_edge)
                .map_err(platform_err)?;
            // Read, then always delete the temp file, even if the read failed.
            let read = std::fs::read(&out.path);
            let _ = std::fs::remove_file(&out.path);
            let rgba = read?;
            let expected = out.width as usize * out.height as usize * 4;
            if rgba.len() != expected {
                return Err(Error::Decode(format!(
                    "HEIC: got {} bytes for {}x{} RGBA",
                    rgba.len(),
                    out.width,
                    out.height
                )));
            }
            Ok(DecodedImage {
                width: out.width,
                height: out.height,
                rgba,
                icc: None,
                // ImageDecoder was asked for sRGB and applies irot/imir/EXIF itself.
                already_srgb: true,
                already_oriented: true,
            })
        }
    }

    impl MediaSink for PluginMedia {
        fn save_to_gallery(&self, files: &[PathBuf]) -> Result<Vec<String>> {
            self.0.save_to_gallery(files).map_err(platform_err)
        }

        fn share(&self, files: &[PathBuf]) -> Result<()> {
            self.0.share_slides(files).map_err(platform_err)
        }
    }
}

#[cfg(desktop)]
mod desktop {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use carousel_core::platform::MediaSink;
    use carousel_core::{Error, Result};
    use tauri::AppHandle;
    use tauri_plugin_dialog::DialogExt;

    use super::{DeviceInfo, PickedFile};

    const MIB: u64 = 1024 * 1024;

    pub fn pick_images(app: &AppHandle, max: u32) -> std::result::Result<Vec<PickedFile>, String> {
        let picked = app
            .dialog()
            .file()
            .add_filter("Images", &["jpg", "jpeg", "png", "heic", "heif", "webp"])
            .blocking_pick_files()
            .unwrap_or_default();
        picked
            .into_iter()
            .take(max as usize)
            .map(|f| {
                let path = f.into_path().map_err(|e| e.to_string())?;
                Ok(PickedFile {
                    mime: mime_for(&path).to_string(),
                    path: path.to_string_lossy().into_owned(),
                })
            })
            .collect()
    }

    /// The UI only needs a hint; import sniffs the real format from the bytes.
    fn mime_for(path: &Path) -> &'static str {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        match ext.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "heic" => "image/heic",
            "heif" => "image/heif",
            "webp" => "image/webp",
            _ => "application/octet-stream",
        }
    }

    pub struct DesktopMedia {
        pub pictures: Option<PathBuf>,
    }

    impl MediaSink for DesktopMedia {
        /// Copies into `~/Pictures/Carousel Studio`, keeping the ordered names.
        fn save_to_gallery(&self, files: &[PathBuf]) -> Result<Vec<String>> {
            let dir = self
                .pictures
                .as_ref()
                .ok_or_else(|| Error::Platform("no Pictures folder on this system".into()))?
                .join("Carousel Studio");
            std::fs::create_dir_all(&dir)?;
            files
                .iter()
                .map(|f| {
                    let name = f
                        .file_name()
                        .ok_or_else(|| Error::Platform(format!("not a file: {}", f.display())))?;
                    let dst = dir.join(name);
                    std::fs::copy(f, &dst)?;
                    Ok(dst.to_string_lossy().into_owned())
                })
                .collect()
        }

        /// No share sheet on desktop in Phase 0: reveal the export folder.
        fn share(&self, files: &[PathBuf]) -> Result<()> {
            let first = files
                .first()
                .ok_or_else(|| Error::Platform("no files to share".into()))?;
            reveal(first)?;
            Ok(())
        }
    }

    fn reveal(path: &Path) -> std::io::Result<()> {
        #[cfg(target_os = "macos")]
        Command::new("open").arg("-R").arg(path).status()?;
        #[cfg(target_os = "windows")]
        Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .status()?;
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        Command::new("xdg-open")
            .arg(path.parent().unwrap_or(path))
            .status()?;
        Ok(())
    }

    /// Best effort: unknown values come back empty or 0.
    pub fn device_info() -> DeviceInfo {
        #[cfg(target_os = "macos")]
        let (model, os_version, total_ram_mb) = (
            command_output("sysctl", &["-n", "hw.model"]).unwrap_or_default(),
            command_output("sw_vers", &["-productVersion"])
                .map(|v| format!("macOS {v}"))
                .unwrap_or_default(),
            command_output("sysctl", &["-n", "hw.memsize"])
                .and_then(|s| s.parse::<u64>().ok())
                .map_or(0, |bytes| bytes / MIB),
        );
        #[cfg(not(target_os = "macos"))]
        let (model, os_version, total_ram_mb) = (
            String::new(),
            String::new(),
            std::fs::read_to_string("/proc/meminfo")
                .ok()
                .and_then(|m| {
                    let kb = m
                        .lines()
                        .find(|l| l.starts_with("MemTotal:"))?
                        .split_whitespace()
                        .nth(1)?;
                    kb.parse::<u64>().ok()
                })
                .map_or(0, |kb| kb * 1024 / MIB),
        );
        DeviceInfo {
            platform: std::env::consts::OS.to_string(),
            model,
            os_version,
            total_ram_mb,
        }
    }

    #[cfg(target_os = "macos")]
    fn command_output(program: &str, args: &[&str]) -> Option<String> {
        let out = Command::new(program).args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }
}
