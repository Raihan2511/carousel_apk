// No commands are exposed to the webview: the app's own commands call this
// plugin from Rust, so the ACL grants the UI nothing here.
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
