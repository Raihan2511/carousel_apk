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
    #[error("asset missing: {0}")]
    MissingAsset(String),
    #[error("render failed: {0}")]
    Render(String),
    #[error("platform: {0}")]
    Platform(String),
}

pub type Result<T> = std::result::Result<T, Error>;
