//! LANE A2. Project files: atomic autosave, .bak, crash detection, migration.
//! Layout: <data>/projects/<id>/{project.json, project.json.bak, .session}

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::error::{Error, Result};
use crate::model::{LayerKind, MAX_SLIDES, MIN_SLIDES, Mask, Project, SCHEMA_VERSION};
use crate::platform::{AppDirs, Clock, SystemClock};

const PROJECT_FILE: &str = "project.json";
const BACKUP_FILE: &str = "project.json.bak";
const TEMP_FILE: &str = "project.json.tmp";
const SESSION_FILE: &str = ".session";
const CORRUPT_PREFIX: &str = "project.json.corrupt-";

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
pub fn open_project(dirs: &AppDirs, id: &str) -> Result<OpenedProject> {
    let dir = project_dir(dirs, id)?;
    if !dir.is_dir() {
        return Err(Error::InvalidProject(format!("no project {id}")));
    }
    let session = dir.join(SESSION_FILE);
    let mut recovery = session.exists().then_some(Recovery::UncleanShutdown);

    let current = dir.join(PROJECT_FILE);
    let tmp = dir.join(TEMP_FILE);
    if !current.exists() && tmp.exists() && load(&tmp).is_ok() {
        // Interrupted between the two renames of `save_project`.
        fs::rename(&tmp, &current)?;
    }

    let project = match load(&current) {
        Ok(p) => p,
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
            let p = load(&dir.join(BACKUP_FILE))
                .map_err(|e| Error::InvalidProject(format!("project {id}: {err}; backup unusable too: {e}")))?;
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
        return Err(Error::InvalidProject(format!(
            "schemaVersion {version} is newer than this app ({SCHEMA_VERSION})"
        )));
    }
    while version < SCHEMA_VERSION {
        MIGRATIONS[version as usize](&mut value)?;
        version += 1;
        value["schemaVersion"] = Value::from(version);
    }
    let project: Project = serde_json::from_value(value).map_err(|e| Error::InvalidProject(e.to_string()))?;
    validate(&project)?;
    Ok(project)
}

/// `MIGRATIONS[n]` turns schema n into n + 1, on raw JSON so old shapes never
/// need Rust types. Bumping `model::SCHEMA_VERSION` means appending one here.
const MIGRATIONS: [fn(&mut Value) -> Result<()>; SCHEMA_VERSION as usize] = [migrate_v0_to_v1];

/// v0 (pre-release): no `schemaVersion`, no `name`.
fn migrate_v0_to_v1(value: &mut Value) -> Result<()> {
    let obj = value.as_object_mut().ok_or_else(|| Error::InvalidProject("top level is not an object".into()))?;
    obj.entry("name").or_insert_with(|| Value::from("Untitled"));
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
            _ => {}
        }
        if matches!(&layer.mask, Some(Mask::RoundedRect { radius }) if !radius.is_finite()) {
            return bad(format!("layer {}: non-finite mask radius", layer.id));
        }
    }
    Ok(())
}

/// Ids are directory names: no separators, no `.`/`..`, not empty.
fn check_id(id: &str) -> Result<()> {
    let ok = !id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\', '\0']) && id.len() <= 128;
    if ok { Ok(()) } else { Err(Error::InvalidProject(format!("bad project id {id:?}"))) }
}

fn load(path: &Path) -> Result<Project> {
    parse_project(&fs::read_to_string(path)?)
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
