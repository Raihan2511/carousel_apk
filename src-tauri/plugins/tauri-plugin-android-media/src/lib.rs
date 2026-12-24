//! Carousel Studio's Android glue (plan §6), as a Tauri 2 mobile plugin.
//!
//! The Kotlin side (`android/`, class `AndroidMediaPlugin`) does the work that
//! needs the Android framework: Photo Picker, HEIC decoding with
//! `ImageDecoder`, reels with `MediaCodec`, MediaStore saves and the multi-image share intent. This
//! crate only gives the app typed Rust calls into it. Nothing here is exposed
//! to the webview; the app's commands are the only IPC surface.
//!
//! On every other platform the plugin registers nothing and each call returns
//! [`Error::Unsupported`].

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.raihan2511.carouselstudio.media";

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("android-media is only available on Android")]
    Unsupported,
    #[cfg(target_os = "android")]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
}

pub type Result<T> = std::result::Result<T, Error>;

/// One picked image, already copied into `<cache>/picked/`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PickedFile {
    pub path: String,
    pub mime: String,
}

/// Raw straight-alpha RGBA8, sRGB, already oriented, written by Kotlin to a
/// temporary file the caller reads and deletes.
#[derive(Clone, Debug, Deserialize)]
pub struct DecodedHeif {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidDeviceInfo {
    pub model: String,
    pub os_version: String,
    pub total_ram_mb: u64,
}

/// What `make_reel` wrote.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MadeReel {
    pub width: u32,
    pub height: u32,
    pub total_ms: u64,
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct PickedFiles {
    files: Vec<PickedFile>,
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct SavedUris {
    uris: Vec<String>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DecodeHeifArgs<'a> {
    path: &'a Path,
    max_long_edge: Option<u32>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct FilesArgs<'a> {
    files: &'a [PathBuf],
}

/// Handle to the Kotlin plugin, managed as app state.
pub struct AndroidMedia<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for AndroidMedia<R> {
    fn clone(&self) -> Self {
        Self {
            #[cfg(target_os = "android")]
            handle: self.handle.clone(),
            #[cfg(not(target_os = "android"))]
            _marker: std::marker::PhantomData,
        }
    }
}

impl<R: Runtime> AndroidMedia<R> {
    /// Photo Picker (images only, up to `max`), copies in pick order.
    /// Empty when the user cancels.
    pub async fn pick_images(&self, max: u32) -> Result<Vec<PickedFile>> {
        #[cfg(target_os = "android")]
        {
            #[derive(Serialize)]
            struct Args {
                max: u32,
            }
            let out: PickedFiles = self
                .handle
                .run_mobile_plugin_async("pickImages", Args { max })
                .await?;
            Ok(out.files)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = max;
            Err(Error::Unsupported)
        }
    }

    /// Blocks until Kotlin has decoded; never call it on the main thread.
    pub fn decode_heif(&self, path: &Path, max_long_edge: Option<u32>) -> Result<DecodedHeif> {
        #[cfg(target_os = "android")]
        {
            Ok(self.handle.run_mobile_plugin(
                "decodeHeif",
                DecodeHeifArgs {
                    path,
                    max_long_edge,
                },
            )?)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (path, max_long_edge);
            Err(Error::Unsupported)
        }
    }

    /// MediaStore `Pictures/Carousel Studio`, in order. Returns content URIs.
    /// Blocking.
    pub fn save_to_gallery(&self, files: &[PathBuf]) -> Result<Vec<String>> {
        #[cfg(target_os = "android")]
        {
            let out: SavedUris = self
                .handle
                .run_mobile_plugin("saveToGallery", FilesArgs { files })?;
            Ok(out.uris)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = files;
            Err(Error::Unsupported)
        }
    }

    /// One `ACTION_SEND_MULTIPLE` with every file in order. Files must live
    /// under `<cache>/exports/` (the only FileProvider root). Blocking.
    pub fn share_slides(&self, files: &[PathBuf]) -> Result<()> {
        #[cfg(target_os = "android")]
        {
            let _: Option<()> = self
                .handle
                .run_mobile_plugin("shareSlides", FilesArgs { files })?;
            Ok(())
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = files;
            Err(Error::Unsupported)
        }
    }

    /// Pans over exported slides (JPEG, in order, one size) for `seconds` and
    /// writes a silent 9:16 MP4 to `out`. Blocks until done; an error, or
    /// `cancel_reel` from another thread, leaves no file.
    pub fn make_reel(&self, files: &[PathBuf], out: &Path, seconds: u32) -> Result<MadeReel> {
        #[cfg(target_os = "android")]
        {
            #[derive(Serialize)]
            struct Args<'a> {
                files: &'a [PathBuf],
                out: &'a Path,
                seconds: u32,
            }
            let args = Args { files, out, seconds };
            Ok(self.handle.run_mobile_plugin("makeReel", args)?)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (files, out, seconds);
            Err(Error::Unsupported)
        }
    }

    /// How much of the reel being made is done, 0 to 1. Blocking, but quick.
    pub fn reel_progress(&self) -> Result<f64> {
        #[cfg(target_os = "android")]
        {
            #[derive(Deserialize)]
            struct Progress {
                done: f64,
            }
            let out: Progress = self.handle.run_mobile_plugin("reelProgress", ())?;
            Ok(out.done)
        }
        #[cfg(not(target_os = "android"))]
        {
            Err(Error::Unsupported)
        }
    }

    /// Stops the reel being made; its `make_reel` then fails with "cancelled".
    pub fn cancel_reel(&self) -> Result<()> {
        #[cfg(target_os = "android")]
        {
            let _: Option<()> = self.handle.run_mobile_plugin("cancelReel", ())?;
            Ok(())
        }
        #[cfg(not(target_os = "android"))]
        {
            Err(Error::Unsupported)
        }
    }

    /// Blocking.
    pub fn device_info(&self) -> Result<AndroidDeviceInfo> {
        #[cfg(target_os = "android")]
        {
            Ok(self.handle.run_mobile_plugin("deviceInfo", ())?)
        }
        #[cfg(not(target_os = "android"))]
        {
            Err(Error::Unsupported)
        }
    }
}

pub trait AndroidMediaExt<R: Runtime> {
    fn android_media(&self) -> &AndroidMedia<R>;
}

impl<R: Runtime, T: Manager<R>> AndroidMediaExt<R> for T {
    fn android_media(&self) -> &AndroidMedia<R> {
        self.state::<AndroidMedia<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("android-media")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let media = AndroidMedia::<R> {
                handle: api.register_android_plugin(PLUGIN_IDENTIFIER, "AndroidMediaPlugin")?,
            };
            #[cfg(not(target_os = "android"))]
            let media = {
                let _ = api;
                AndroidMedia::<R> {
                    _marker: std::marker::PhantomData,
                }
            };
            app.manage(media);
            Ok(())
        })
        .build()
}
