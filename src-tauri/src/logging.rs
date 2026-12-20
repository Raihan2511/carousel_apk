//! Routes `log` records to logcat (Android) or stderr (desktop).
//!
//! Timing lines use the target [`TAG`]; they are logged at info, everything
//! else only from warn up. On Android every line carries the logcat tag
//! `CarouselStudio`, so `adb logcat -s CarouselStudio` shows the core's import
//! and export timings (docs/IPC.md) next to the Kotlin plugin's.

/// Log target and logcat tag shared with carousel-core and the Kotlin plugin.
pub const TAG: &str = "CarouselStudio";

#[cfg(target_os = "android")]
pub fn init() {
    use android_logger::{Config, FilterBuilder};

    android_logger::init_once(
        Config::default()
            .with_tag(TAG)
            .with_max_level(log::LevelFilter::Info)
            .with_filter(
                FilterBuilder::new()
                    .parse("warn,CarouselStudio=info")
                    .build(),
            ),
    );
}

#[cfg(not(target_os = "android"))]
pub fn init() {
    // Ignore the error: a logger is already installed (e.g. a test harness).
    if log::set_logger(&StderrLogger).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

#[cfg(not(target_os = "android"))]
struct StderrLogger;

#[cfg(not(target_os = "android"))]
impl log::Log for StderrLogger {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Warn || metadata.target() == TAG
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            eprintln!("[{TAG}] {} {}", record.level(), record.args());
        }
    }

    fn flush(&self) {}
}
