//! LANE A2. Project files: atomic autosave, .bak, crash detection, migration.
//! Layout: <data>/projects/<id>/{project.json, project.json.bak, .session}
//!
//! The folder is the index (Phase 1 D1): the Projects screen is built from
//! each directory's own files by [`list_summaries`], which never writes.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::error::{Error, Result};
use crate::gc::mtime_ms;
use crate::model::{
    Aspect, DEFAULT_TEXT_WEIGHT, Fill, LayerKind, MAX_BLUR, MAX_FRAME_SIZE, MAX_SLIDES, MAX_STICKER_ID_CHARS,
    MIN_SLIDES, Mask, Project, SCHEMA_VERSION,
};
use crate::platform::{AppDirs, Clock, SystemClock};

const PROJECT_FILE: &str = "project.json";
const BACKUP_FILE: &str = "project.json.bak";
const TEMP_FILE: &str = "project.json.tmp";
const SESSION_FILE: &str = ".session";
const CORRUPT_PREFIX: &str = "project.json.corrupt-";

/// Longest project name, in characters (not bytes).
pub const MAX_NAME_CHARS: usize = 80;
/// Appended to the name of a duplicate.
const COPY_SUFFIX: &str = " copy";
/// Name used when a file has none, as in `migrate_v0_to_v1`.
const DEFAULT_NAME: &str = "Untitled";

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Recovery {
    /// `.session` was left behind: last run did not close cleanly.
    UncleanShutdown,
    /// project.json was unreadable; loaded .bak; broken file kept as `kept_as`.
    FromBackup { kept_as: String },
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProject {
    pub project: Project,
    pub recovery: Option<Recovery>,
}

/// One card on the Projects screen, read without opening the project.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub aspect: Aspect,
    pub slide_count: u32,
    pub layer_count: u32,
    /// Mtime of the file the summary was read from (for a damaged project,
    /// the newest project file). Also the project thumbnail's cache key.
    pub modified_ms: u64,
    /// `.session` was left behind: the last run did not close it cleanly.
    pub unclean_shutdown: bool,
    /// No project file parses; the other fields are best effort.
    pub damaged: bool,
}

/// Directory of project `id`, refusing ids that would escape `projects/`.
pub fn project_dir(dirs: &AppDirs, id: &str) -> Result<PathBuf> {
    check_id(id)?;
    Ok(dirs.projects().join(id))
}

/// Atomic: write .tmp, fsync, current → .bak, rename .tmp → project.json.
pub fn save_project(dirs: &AppDirs, project: &Project) -> Result<()> {
    validate(project)?;
    let dir = project_dir(dirs, &project.id)?;
    fs::create_dir_all(&dir)?;
    let json = serde_json::to_vec_pretty(project).map_err(|e| Error::InvalidProject(e.to_string()))?;

    let tmp = dir.join(TEMP_FILE);
    let mut f = fs::File::create(&tmp)?;
    f.write_all(&json)?;
    f.sync_all()?;
    drop(f);

    let current = dir.join(PROJECT_FILE);
    match fs::rename(&current, dir.join(BACKUP_FILE)) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    // A crash between these two renames leaves a complete, fsynced .tmp and no
    // project.json; `open_project` promotes the .tmp in that case.
    fs::rename(&tmp, &current)?;
    sync_dir(&dir);
    Ok(())
}

/// Load, falling back to .bak; reports recovery; writes `.session`.
///
/// When both apply, `FromBackup` wins over `UncleanShutdown`: it is the one
/// the user needs to hear about. `kept_as` is empty when project.json was
/// missing rather than broken.
///
/// A file from a newer app is not broken: [`Error::NewerSchema`] is returned
/// with every file left as it is (no `.corrupt-*`, no `.bak`, no `.session`).
pub fn open_project(dirs: &AppDirs, id: &str) -> Result<OpenedProject> {
    let dir = project_dir(dirs, id)?;
    if !dir.is_dir() {
        return Err(Error::InvalidProject(format!("no project {id}")));
    }
    let session = dir.join(SESSION_FILE);
    let mut recovery = session.exists().then_some(Recovery::UncleanShutdown);

    let current = dir.join(PROJECT_FILE);
    let tmp = dir.join(TEMP_FILE);
    if !current.exists() && tmp.exists() {
        match load(&tmp) {
            // Interrupted between the two renames of `save_project`.
            Ok(_) => fs::rename(&tmp, &current)?,
            Err(err @ Error::NewerSchema { .. }) => return Err(err),
            Err(_) => {}
        }
    }

    let project = match load(&current) {
        Ok(p) => p,
        Err(err @ Error::NewerSchema { .. }) => return Err(err),
        Err(err) => {
            let kept_as = if current.exists() {
                let name = format!("{CORRUPT_PREFIX}{}", SystemClock.now_ms());
                fs::rename(&current, dir.join(&name))?;
                log::warn!(target: "CarouselStudio", "project {id}: {err}; kept as {name}, loading backup");
                name
            } else {
                log::warn!(target: "CarouselStudio", "project {id}: project.json missing, loading backup");
                String::new()
            };
            let p = load(&dir.join(BACKUP_FILE)).map_err(|e| match e {
                Error::NewerSchema { .. } => e,
                e => Error::InvalidProject(format!("project {id}: {err}; backup unusable too: {e}")),
            })?;
            recovery = Some(Recovery::FromBackup { kept_as });
            p
        }
    };

    fs::write(&session, SystemClock.now_ms().to_string())?;
    Ok(OpenedProject { project, recovery })
}

/// Remove `.session` (clean close / app backgrounded after save).
pub fn close_project(dirs: &AppDirs, id: &str) -> Result<()> {
    match fs::remove_file(project_dir(dirs, id)?.join(SESSION_FILE)) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Project ids, most recently saved first (by project.json, else .bak, mtime).
pub fn list_projects(dirs: &AppDirs) -> Result<Vec<String>> {
    let entries = match fs::read_dir(dirs.projects()) {
        Ok(e) => e,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Ok(id) = entry.file_name().into_string() else { continue };
        if check_id(&id).is_err() || !entry.file_type()?.is_dir() {
            continue;
        }
        let dir = entry.path();
        let modified =
            [PROJECT_FILE, BACKUP_FILE].iter().find_map(|f| fs::metadata(dir.join(f)).and_then(|m| m.modified()).ok());
        if let Some(modified) = modified {
            found.push((modified, id));
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    Ok(found.into_iter().map(|(_, id)| id).collect())
}

/// Every project, most recently saved first (ties by id). Read-only: never
/// writes `.session`, never promotes a `.tmp` or keeps a corrupt copy. A
/// directory whose project files all fail to parse is listed as `damaged`.
pub fn list_summaries(dirs: &AppDirs) -> Result<Vec<ProjectSummary>> {
    let entries = match fs::read_dir(dirs.projects()) {
        Ok(e) => e,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Ok(id) = entry.file_name().into_string() else { continue };
        if check_id(&id).is_err() || !entry.file_type()?.is_dir() {
            continue;
        }
        if let Some(summary) = summarize(id, &entry.path())? {
            found.push(summary);
        }
    }
    found.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.id.cmp(&b.id)));
    Ok(found)
}

/// [`list_summaries`] for one project.
pub fn read_summary(dirs: &AppDirs, id: &str) -> Result<ProjectSummary> {
    summarize(id.to_owned(), &project_dir(dirs, id)?)?.ok_or_else(|| Error::InvalidProject(format!("no project {id}")))
}

/// Sets the name (trimmed, 1..=`MAX_NAME_CHARS` characters, no control
/// characters) with an ordinary atomic save.
///
/// Refused while project.json is broken: saving would turn the good `.bak`
/// into the broken file. Opening the project recovers it first.
pub fn rename_project(dirs: &AppDirs, id: &str, name: &str) -> Result<ProjectSummary> {
    let name = check_name(name)?;
    let dir = project_dir(dirs, id)?;
    let mut project = match read_on_disk(&dir)? {
        OnDisk::Readable { file: BACKUP_FILE, .. } if dir.join(PROJECT_FILE).exists() => {
            return Err(Error::InvalidProject(format!(
                "project {id}: project.json is damaged; open the project to recover it first"
            )));
        }
        OnDisk::Readable { project, .. } => project,
        OnDisk::Damaged { .. } => return Err(Error::InvalidProject(format!("project {id} is damaged"))),
        OnDisk::Missing => return Err(Error::InvalidProject(format!("no project {id}"))),
    };
    project.name = name.to_owned();
    save_project(dirs, &project)?;
    read_summary(dirs, id)
}

/// Saves a copy of `src_id` as `new_id`, named "<name> copy". Assets are
/// content-addressed, so both projects simply reference the same files.
pub fn duplicate_project(dirs: &AppDirs, src_id: &str, new_id: &str) -> Result<ProjectSummary> {
    let (mut project, _) = read_project(dirs, src_id)?;
    if project_dir(dirs, new_id)?.exists() {
        return Err(Error::InvalidProject(format!("project {new_id} already exists")));
    }
    project.id = new_id.to_owned();
    project.name = copy_name(&project.name);
    save_project(dirs, &project)?;
    read_summary(dirs, new_id)
}

/// The project as [`list_summaries`] sees it, and the mtime of its file.
/// Read-only; an error if no project file parses.
pub(crate) fn read_project(dirs: &AppDirs, id: &str) -> Result<(Project, u64)> {
    match read_on_disk(&project_dir(dirs, id)?)? {
        OnDisk::Readable { project, modified_ms, .. } => Ok((project, modified_ms)),
        OnDisk::Damaged { .. } => Err(Error::InvalidProject(format!("project {id} is damaged"))),
        OnDisk::Missing => Err(Error::InvalidProject(format!("no project {id}"))),
    }
}

/// Removes the whole project directory. Assets are left to `gc::sweep`.
pub fn delete_project(dirs: &AppDirs, id: &str) -> Result<()> {
    match fs::remove_dir_all(project_dir(dirs, id)?) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Parse + migrate any older schema_version to the current one.
pub fn parse_project(json: &str) -> Result<Project> {
    let mut value: Value = serde_json::from_str(json).map_err(|e| Error::InvalidProject(e.to_string()))?;
    let obj = value.as_object().ok_or_else(|| Error::InvalidProject("top level is not an object".into()))?;
    // Version 0 predates the field.
    let mut version = match obj.get("schemaVersion") {
        None => 0,
        Some(v) => v
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| Error::InvalidProject("schemaVersion is not a number".into()))?,
    };
    if version > SCHEMA_VERSION {
        return Err(Error::NewerSchema { found: version, supported: SCHEMA_VERSION });
    }
    while version < SCHEMA_VERSION {
        MIGRATIONS[version as usize](&mut value)?;
        version += 1;
        value["schemaVersion"] = Value::from(version);
    }
    let mut project: Project = serde_json::from_value(value).map_err(|e| Error::InvalidProject(e.to_string()))?;
    // Slides are JPEG, which has no alpha. Older builds could save a
    // translucent background; repair it here so such a file is not treated
    // as corrupt and replaced by its .bak.
    if project.background.a != 255 {
        log::warn!(
            target: "CarouselStudio",
            "project {}: background alpha {} repaired to 255",
            project.id,
            project.background.a
        );
        project.background.a = 255;
    }
    validate(&project)?;
    Ok(project)
}

/// `MIGRATIONS[n]` turns schema n into n + 1, on raw JSON so old shapes never
/// need Rust types. Bumping `model::SCHEMA_VERSION` means appending one here.
const MIGRATIONS: [fn(&mut Value) -> Result<()>; SCHEMA_VERSION as usize] =
    [migrate_v0_to_v1, migrate_v1_to_v2, migrate_v2_to_v3];

/// v0 (pre-release): no `schemaVersion`, no `name`.
fn migrate_v0_to_v1(value: &mut Value) -> Result<()> {
    let obj = value.as_object_mut().ok_or_else(|| Error::InvalidProject("top level is not an object".into()))?;
    obj.entry("name").or_insert_with(|| Value::from("Untitled"));
    Ok(())
}

/// v1 (Phase 0, Slice A): no `locked`/`hidden` on layers; text has no
/// `weight`, `outline` or `shadow`. Fields already present are kept, and a
/// malformed shape is left for serde to reject.
fn migrate_v1_to_v2(value: &mut Value) -> Result<()> {
    let Some(layers) = value.get_mut("layers").and_then(Value::as_array_mut) else { return Ok(()) };
    for layer in layers.iter_mut().filter_map(Value::as_object_mut) {
        layer.entry("locked").or_insert(Value::Bool(false));
        layer.entry("hidden").or_insert(Value::Bool(false));
        if let Some(kind) = layer.get_mut("kind").and_then(Value::as_object_mut)
            && kind.get("type").and_then(Value::as_str) == Some("text")
        {
            kind.entry("weight").or_insert_with(|| Value::from(DEFAULT_TEXT_WEIGHT));
            kind.entry("outline").or_insert(Value::Null);
            kind.entry("shadow").or_insert(Value::Null);
        }
    }
    Ok(())
}

/// v2 (Phase 1, Slice B): no `frame` on layers; image kinds have no
/// `adjust`. Fields already present are kept, and a malformed shape is left
/// for serde to reject. v2 had no sticker or fill kinds.
fn migrate_v2_to_v3(value: &mut Value) -> Result<()> {
    let Some(layers) = value.get_mut("layers").and_then(Value::as_array_mut) else { return Ok(()) };
    for layer in layers.iter_mut().filter_map(Value::as_object_mut) {
        layer.entry("frame").or_insert(Value::Null);
        if let Some(kind) = layer.get_mut("kind").and_then(Value::as_object_mut)
            && kind.get("type").and_then(Value::as_str) == Some("image")
        {
            kind.entry("adjust").or_insert(Value::Null);
        }
    }
    Ok(())
}

/// Shape checks serde cannot express. A file that fails is treated as corrupt.
pub fn validate(project: &Project) -> Result<()> {
    let bad = |msg: String| Err(Error::InvalidProject(msg));
    check_id(&project.id)?;
    if project.schema_version != SCHEMA_VERSION {
        return bad(format!("schemaVersion {} != {SCHEMA_VERSION}", project.schema_version));
    }
    if !(MIN_SLIDES..=MAX_SLIDES).contains(&project.slide_count) {
        return bad(format!("slideCount {} outside {MIN_SLIDES}..={MAX_SLIDES}", project.slide_count));
    }
    if project.background.a != 255 {
        return bad(format!("background alpha {} != 255", project.background.a));
    }
    for layer in &project.layers {
        let t = &layer.transform;
        if ![t.cx, t.cy, t.width, t.height, t.rotation_deg].iter().all(|v| v.is_finite()) {
            return bad(format!("layer {}: non-finite transform", layer.id));
        }
        if !(0.0..=1.0).contains(&layer.opacity) {
            return bad(format!("layer {}: opacity {} outside 0..=1", layer.id, layer.opacity));
        }
        match &layer.kind {
            LayerKind::Image { crop, .. } if ![crop.x, crop.y, crop.w, crop.h].iter().all(|v| v.is_finite()) => {
                return bad(format!("layer {}: non-finite crop", layer.id));
            }
            LayerKind::Text { font_size, line_height, .. } if !(font_size.is_finite() && line_height.is_finite()) => {
                return bad(format!("layer {}: non-finite text metrics", layer.id));
            }
            LayerKind::Text { weight, .. } if !(1..=1000).contains(weight) => {
                return bad(format!("layer {}: text weight {weight} outside 1..=1000", layer.id));
            }
            // Lenient on size: the renderer clamps the outline width.
            LayerKind::Text { outline: Some(o), .. } if !(o.width.is_finite() && o.width >= 0.0) => {
                return bad(format!("layer {}: text outline width {} is not finite and >= 0", layer.id, o.width));
            }
            LayerKind::Text { shadow: Some(sh), .. } if !(sh.dx.is_finite() && sh.dy.is_finite()) => {
                return bad(format!("layer {}: non-finite text shadow offset", layer.id));
            }
            LayerKind::Image { adjust: Some(a), .. } if !(0.0..=1.0).contains(&a.amount) => {
                return bad(format!("layer {}: filter amount {} outside 0..=1", layer.id, a.amount));
            }
            LayerKind::Image { adjust: Some(a), .. } if !(0.0..=MAX_BLUR).contains(&a.blur) => {
                return bad(format!("layer {}: blur {} outside 0..={MAX_BLUR}", layer.id, a.blur));
            }
            // An id that is well formed but not in the catalogue is not an
            // error here: it renders nothing (with a warning), so a file from
            // a build with more stickers still opens.
            LayerKind::Sticker { sticker, .. } if !is_sticker_id(sticker) => {
                return bad(format!(
                    "layer {}: sticker id {sticker:?} is not 1..={MAX_STICKER_ID_CHARS} of [a-z0-9-]",
                    layer.id
                ));
            }
            LayerKind::Fill { fill: Fill::Linear { angle_deg, .. } } if !angle_deg.is_finite() => {
                return bad(format!("layer {}: non-finite gradient angle", layer.id));
            }
            LayerKind::Fill { fill: Fill::Grain { amount, .. } } if !(0.0..=1.0).contains(amount) => {
                return bad(format!("layer {}: grain amount {amount} outside 0..=1", layer.id));
            }
            _ => {}
        }
        // A blob's variant is taken mod `BLOB_VARIANTS` where it is drawn, so any value is valid.
        if matches!(&layer.mask, Some(Mask::RoundedRect { radius }) if !radius.is_finite()) {
            return bad(format!("layer {}: non-finite mask radius", layer.id));
        }
        if let Some(f) = &layer.frame
            && !(0.0..=MAX_FRAME_SIZE).contains(&f.size)
        {
            return bad(format!("layer {}: frame size {} outside 0..={MAX_FRAME_SIZE}", layer.id, f.size));
        }
    }
    Ok(())
}

/// 1..=`MAX_STICKER_ID_CHARS` characters of `[a-z0-9-]`.
fn is_sticker_id(id: &str) -> bool {
    (1..=MAX_STICKER_ID_CHARS).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Ids are directory names: no separators, no `.`/`..`, not empty.
pub(crate) fn check_id(id: &str) -> Result<()> {
    let ok = !id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\', '\0']) && id.len() <= 128;
    if ok { Ok(()) } else { Err(Error::InvalidProject(format!("bad project id {id:?}"))) }
}

fn load(path: &Path) -> Result<Project> {
    parse_project(&fs::read_to_string(path)?)
}

/// What a project directory holds, read without changing anything.
enum OnDisk {
    /// Parsed from `file`, whose mtime is `modified_ms`.
    Readable { project: Project, file: &'static str, modified_ms: u64 },
    /// Project files exist but none parses (or one is from a newer app);
    /// `modified_ms` of the newest.
    Damaged { modified_ms: u64 },
    /// None of the project files exists: not a project directory.
    Missing,
}

/// Read-only twin of `open_project`'s choice of file: project.json, else
/// the .tmp when project.json is missing (a crash between the renames of
/// `save_project`), else .bak. A file from a newer app stops the search
/// (the project then reads as `Damaged`), as it stops `open_project`.
fn read_on_disk(dir: &Path) -> Result<OnDisk> {
    let tmp_counts = !dir.join(PROJECT_FILE).exists();
    let mut newest = None;
    for file in [PROJECT_FILE, TEMP_FILE, BACKUP_FILE] {
        if file == TEMP_FILE && !tmp_counts {
            continue;
        }
        let path = dir.join(file);
        let modified_ms = match fs::metadata(&path) {
            Ok(m) => mtime_ms(&m),
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        newest = newest.max(Some(modified_ms));
        match load(&path) {
            Ok(project) => return Ok(OnDisk::Readable { project, file, modified_ms }),
            // Like `open_project`: an older .bak does not stand in for a newer file.
            Err(e @ Error::NewerSchema { .. }) => {
                log::warn!(target: "CarouselStudio", "read {}: {e}", path.display());
                break;
            }
            Err(e) => log::warn!(target: "CarouselStudio", "read {}: {e}", path.display()),
        }
    }
    Ok(newest.map_or(OnDisk::Missing, |modified_ms| OnDisk::Damaged { modified_ms }))
}

/// `None` when `dir` holds no project files.
fn summarize(id: String, dir: &Path) -> Result<Option<ProjectSummary>> {
    let unclean_shutdown = dir.join(SESSION_FILE).exists();
    Ok(match read_on_disk(dir)? {
        OnDisk::Readable { project, modified_ms, .. } => Some(ProjectSummary {
            id,
            name: project.name,
            aspect: project.aspect,
            slide_count: project.slide_count,
            layer_count: project.layers.len() as u32,
            modified_ms,
            unclean_shutdown,
            damaged: false,
        }),
        OnDisk::Damaged { modified_ms } => Some(damaged_summary(id, dir, modified_ms, unclean_shutdown)),
        OnDisk::Missing => None,
    })
}

/// Whatever the first file that is still JSON says (a schema-invalid file
/// usually is; a truncated one is not), else defaults.
fn damaged_summary(id: String, dir: &Path, modified_ms: u64, unclean_shutdown: bool) -> ProjectSummary {
    let json = [PROJECT_FILE, TEMP_FILE, BACKUP_FILE]
        .iter()
        .find_map(|f| serde_json::from_str::<Value>(&fs::read_to_string(dir.join(f)).ok()?).ok())
        .unwrap_or(Value::Null);
    let count = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
    ProjectSummary {
        id,
        name: json["name"].as_str().unwrap_or(DEFAULT_NAME).to_owned(),
        aspect: serde_json::from_value(json["aspect"].clone()).unwrap_or(Aspect::Portrait4x5),
        slide_count: count(&json["slideCount"]).unwrap_or(0),
        layer_count: json["layers"].as_array().map_or(0, |l| l.len() as u32),
        modified_ms,
        unclean_shutdown,
        damaged: true,
    }
}

/// Trimmed name, or why it is refused.
fn check_name(name: &str) -> Result<&str> {
    let name = name.trim();
    let chars = name.chars().count();
    if !(1..=MAX_NAME_CHARS).contains(&chars) {
        return Err(Error::InvalidProject(format!("name must be 1 to {MAX_NAME_CHARS} characters, got {chars}")));
    }
    if name.chars().any(char::is_control) {
        return Err(Error::InvalidProject("name contains a control character".into()));
    }
    Ok(name)
}

/// "<name> copy", shortening `name` so the result fits `MAX_NAME_CHARS`.
fn copy_name(name: &str) -> String {
    let keep = MAX_NAME_CHARS - COPY_SUFFIX.chars().count();
    let base: String = name.trim().chars().take(keep).collect();
    let base = match base.trim_end() {
        "" => DEFAULT_NAME,
        b => b,
    };
    format!("{base}{COPY_SUFFIX}")
}

/// Make the renames themselves durable. Best effort: not every platform lets
/// a directory be opened and synced, and the data files are already synced.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Err(e) = fs::File::open(dir).and_then(|d| d.sync_all()) {
        log::debug!(target: "CarouselStudio", "fsync {}: {e}", dir.display());
    }
    #[cfg(not(unix))]
    let _ = dir;
}
