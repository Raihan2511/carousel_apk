use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("unsupported image format: {0}")]
    UnsupportedFormat(String),
    #[error("decode failed: {0}")]
    Decode(String),
    #[error("encode failed: {0}")]
    Encode(String),
    #[error("colour management: {0}")]
    Color(String),
    #[error("project file invalid: {0}")]
    InvalidProject(String),
    /// Saved by a newer app. Not corrupt: never replaced by its backup.
    #[error("project file is from a newer app (schemaVersion {found}, this app reads up to {supported})")]
    NewerSchema { found: u32, supported: u32 },
    #[error("asset missing: {0}")]
    MissingAsset(String),
    #[error("render failed: {0}")]
    Render(String),
    #[error("platform: {0}")]
    Platform(String),
    /// A caller passed something the call cannot use (e.g. a layout that
    /// runs past the last slide).
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
}

pub type Result<T> = std::result::Result<T, Error>;
