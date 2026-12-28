use crate::models::{
    ConnectionGroup, ConnectionParams, ConnectionsFile, K8sConnection, SavedConnection,
    SshConnection,
};
use crate::services::{
    contracts::{ErrorCode, Outcome},
    error::{failure, ServiceResult},
    security::digest,
};
use fs2::FileExt;
use once_cell::sync::Lazy;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

/// Number of writes this process made to each of `connections.json`,
/// `ssh_connections.json` and `k8s_connections.json`, by path. Bumped while the
/// file's lock is held, so a reader holding the same lock can tell whether the
/// file changed since it last looked (the team share does, before writing a
/// sync result back; the connection cache does, before serving an entry).
static FILE_GENERATIONS: Lazy<Mutex<HashMap<PathBuf, u64>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// Writes made so far to the connection file at `path`.
pub fn file_generation(path: &Path) -> u64 {
    FILE_GENERATIONS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(path)
        .copied()
        .unwrap_or(0)
}

fn bump_file_generation(path: &Path) {
    *FILE_GENERATIONS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .entry(path.to_path_buf())
        .or_insert(0) += 1;
}

/// Holds the profile lock of the connections file at `path` for the whole
/// `operation`, so recovery inside it cannot overwrite a concurrent edit. The
/// lock is not reentrant: use [`read_connections_file`] and
/// [`write_connections_file`] inside.
pub(crate) fn with_connections_file_exclusive<R>(
    path: &Path,
    operation: impl FnOnce() -> Result<R, String>,
) -> Result<R, String> {
    let _lock = connections_lock(path).map_err(legacy_error)?;
    operation()
}

const MAX_CONNECTION_BYTES: u64 = 16 * 1024 * 1024;

/// Parses connections file content already read from disk. Supports both
/// the old format (a bare array of connections) and the new format (an
/// object with groups/tags). Split out from `load_connections_file` so a
/// caller that already has the file's content in hand (e.g. to compare
/// against a later read, as `connection_migrations` does) can parse it
/// without triggering a second `fs::read_to_string`.
pub fn parse_connections_file(content: &str) -> Result<ConnectionsFile, String> {
    // Try parsing as the new format first
    if let Ok(mut file) = serde_json::from_str::<ConnectionsFile>(content) {
        file.source_revision = Some(digest(content.as_bytes()));
        return Ok(file);
    }

    // Fall back to old format (array of connections)
    let connections: Vec<SavedConnection> = serde_json::from_str(content)
        .map_err(|_| "Failed to parse connections file".to_string())?;

    Ok(ConnectionsFile {
        source_revision: Some(digest(content.as_bytes())),
        groups: Vec::new(),
        connections,
        tags: Vec::new(),
        credential_profiles: Vec::new(),
    })
}

/// Load connections file (raw, no keychain reads).
/// Supports both old format (array of connections) and new format (with groups).
/// Use `load_connections` or `load_connections_with_passwords` when passwords are needed.
pub fn load_connections_file(path: &Path) -> Result<ConnectionsFile, String> {
    let _lock = service_lock_file(&path.with_file_name(format!(
            "{}.lock",
            path.file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| "Invalid connections path".to_owned())?
        )))
    .map_err(legacy_error)?;
    read_connections_locked(path)
        .map(|(file, _)| file)
        .map_err(legacy_error)
}

/// Reads `connections.json` without acquiring the profile lock. Call only
/// inside [`with_connections_file_exclusive`].
pub(crate) fn read_connections_file(path: &Path) -> Result<ConnectionsFile, String> {
    read_connections_locked(path)
        .map(|(file, _)| file)
        .map_err(legacy_error)
}

/// Writes `connections.json` without acquiring the profile lock. Call only
/// inside [`with_connections_file_exclusive`]. A replacement whose only
/// failure is the final directory sync has already taken effect and counts as
/// success.
pub(crate) fn write_connections_file(path: &Path, file: &ConnectionsFile) -> Result<(), String> {
    let (current, raw) = read_connections_locked(path).map_err(legacy_error)?;
    match publish_connections(path, file, &raw, &current) {
        Err(error) if error.outcome != Outcome::Applied => Err(legacy_error(error)),
        _ => Ok(()),
    }
}

/// Load connections list (raw, no keychain reads) — for listing UI.
pub fn load_connections(path: &Path) -> Result<Vec<SavedConnection>, String> {
    let file = load_connections_file(path)?;
    Ok(file.connections)
}

/// Whole-file replacement guarded by the digest of the content the caller
/// read. Production writers use [`update_connections_file`], which holds the
/// profile lock across the whole read-modify-write instead of rejecting a
/// concurrent change.
#[cfg(test)]
pub(crate) fn save_connections_file(path: &Path, file: &ConnectionsFile) -> Result<(), String> {
    let result = (|| {
        let _lock = connections_lock(path)?;
        let (current, raw) = read_connections_locked(path)?;
        // A file built in memory has no revision: it seeds the profile.
        if file.source_revision.is_some() && current.source_revision != file.source_revision {
            return Err(failure(ErrorCode::VersionConflict));
        }
        publish_connections(path, file, &raw, &current)
    })();
    result.map_err(legacy_error)
}

/// Error text a stale per-connection revision produces on the GUI path.
pub const CONNECTION_CONFLICT: &str = "CONNECTION_CONFLICT";

/// Locked read-modify-write of `connections.json`. The profile lock is held
/// from the read to the atomic replacement, so no concurrent writer's change
/// is lost and the mutation always sees the current content.
pub fn update_connections_file<T>(
    path: &Path,
    mutation: impl FnOnce(&mut ConnectionsFile) -> Result<T, String>,
) -> Result<T, String> {
    update_connections_file_guarded(path, mutation, |error| error)
}

/// [`update_connections_file`] with a compensation step. `on_failure` runs,
/// still under the lock, when the mutation fails or the file cannot be
/// replaced, and returns the error to report. A replacement whose only failure
/// is the final directory sync has already taken effect and counts as success.
pub(crate) fn update_connections_file_guarded<T>(
    path: &Path,
    mutation: impl FnOnce(&mut ConnectionsFile) -> Result<T, String>,
    on_failure: impl FnOnce(String) -> String,
) -> Result<T, String> {
    let _lock = connections_lock(path).map_err(legacy_error)?;
    let (mut file, raw) = read_connections_locked(path).map_err(legacy_error)?;
    let previous = file.clone();
    let result = match mutation(&mut file) {
        Ok(result) => result,
        Err(error) => return Err(on_failure(error)),
    };
    let changed = serde_json::to_value(&file).map_err(|error| error.to_string())?
        != serde_json::to_value(&previous).map_err(|error| error.to_string())?;
    if changed {
        match publish_connections(path, &file, &raw, &previous) {
            Ok(()) => {}
            Err(error) if error.outcome == Outcome::Applied => {
                eprintln!("[Connections] replaced, but the directory sync was not confirmed");
            }
            Err(error) => return Err(on_failure(legacy_error(error))),
        }
    }
    Ok(result)
}

/// Raises the revision of every connection whose content differs from its
/// previous state. A writer that already raised it keeps its value; a stale or
/// unchanged copy never lowers it.
pub(crate) fn advance_changed_revisions(previous: &ConnectionsFile, file: &mut ConnectionsFile) {
    let comparable = |connection: &SavedConnection| {
        let mut connection = connection.clone();
        connection.revision = crate::models::INITIAL_REVISION;
        serde_json::to_value(connection).ok()
    };
    for connection in &mut file.connections {
        let Some(old) = previous
            .connections
            .iter()
            .find(|candidate| candidate.id == connection.id)
        else {
            continue;
        };
        let changed = comparable(old) != comparable(connection);
        connection.revision = match (changed, old.next_revision()) {
            (true, Some(next)) => connection.revision.max(next),
            _ => connection.revision.max(old.revision),
        };
    }
}

fn legacy_error(error: crate::services::contracts::ServiceError) -> String {
    if error.code == ErrorCode::VersionConflict {
        "VERSION_CONFLICT".into()
    } else if error.outcome == Outcome::Applied {
        format!("{} (applied)", error.message)
    } else {
        error.message
    }
}

fn connections_lock(path: &Path) -> ServiceResult<File> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| failure(ErrorCode::InvalidArgument))?;
    service_lock_file(&path.with_file_name(format!("{name}.lock")))
}

fn guard_path(path: &Path, private: bool, directory: bool) -> ServiceResult<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(failure(ErrorCode::PermissionDenied)),
    };
    if metadata.file_type().is_symlink()
        || (directory && !metadata.is_dir())
        || (!directory && !metadata.is_file())
    {
        return Err(failure(ErrorCode::PermissionDenied));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } || (private && metadata.mode() & 0o077 != 0)
        {
            return Err(failure(ErrorCode::PermissionDenied));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(failure(ErrorCode::PermissionDenied));
        }
    }
    Ok(())
}

fn secure_parent(path: &Path) -> ServiceResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| failure(ErrorCode::InvalidArgument))?;
    guard_path(parent, false, true)?;
    fs::create_dir_all(parent).map_err(|_| failure(ErrorCode::ResourceLimit))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
            .map_err(|_| failure(ErrorCode::PermissionDenied))?;
    }
    #[cfg(windows)]
    {
        crate::services::storage::protect_windows_path(parent, true)?;
    }
    Ok(())
}

fn open_guarded(path: &Path, write: bool, create: bool) -> ServiceResult<File> {
    guard_path(path, false, false)?;
    let mut options = OpenOptions::new();
    options.read(true).write(write).create_new(create);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000);
    }
    let file = options
        .open(path)
        .map_err(|_| failure(ErrorCode::PermissionDenied))?;
    if !file
        .metadata()
        .map_err(|_| failure(ErrorCode::PermissionDenied))?
        .is_file()
    {
        return Err(failure(ErrorCode::PermissionDenied));
    }
    #[cfg(windows)]
    {
        crate::services::storage::protect_windows_path(path, false)?;
    }
    Ok(file)
}

pub(crate) fn service_lock_file(path: &Path) -> ServiceResult<File> {
    secure_parent(path)?;
    let file = match open_guarded(path, true, true) {
        Ok(file) => file,
        Err(_) => open_guarded(path, true, false)?,
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| failure(ErrorCode::PermissionDenied))?;
    }
    file.lock_exclusive()
        .map_err(|_| failure(ErrorCode::ResourceLimit))?;
    Ok(file)
}

pub(crate) fn service_read_file(
    path: &Path,
    max_bytes: u64,
    private: bool,
) -> ServiceResult<Option<Vec<u8>>> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(failure(ErrorCode::PermissionDenied)),
        Ok(_) => {}
    }
    guard_path(path, private, false)?;
    let mut file = open_guarded(path, false, false)?;
    if file
        .metadata()
        .map_err(|_| failure(ErrorCode::ResourceLimit))?
        .len()
        > max_bytes
    {
        return Err(failure(ErrorCode::ResourceLimit));
    }
    let mut bytes = Vec::new();
    Read::by_ref(&mut file)
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| failure(ErrorCode::ResourceLimit))?;
    if bytes.len() as u64 > max_bytes {
        return Err(failure(ErrorCode::ResourceLimit));
    }
    Ok(Some(bytes))
}

pub(crate) fn service_write_atomic(path: &Path, bytes: &[u8]) -> ServiceResult<()> {
    secure_parent(path)?;
    guard_path(path, false, false)?;
    let parent = path
        .parent()
        .ok_or_else(|| failure(ErrorCode::InvalidArgument))?;
    let temporary = parent.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = open_guarded(&temporary, true, true)?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| failure(ErrorCode::ResourceLimit))?;
        #[cfg(not(windows))]
        fs::rename(&temporary, path).map_err(|_| failure(ErrorCode::ResourceLimit))?;
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            extern "system" {
                fn MoveFileExW(existing: *const u16, replacement: *const u16, flags: u32) -> i32;
            }
            let source: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
            let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), 3) } == 0 {
                return Err(failure(ErrorCode::ResourceLimit));
            }
        }
        #[cfg(unix)]
        {
            File::open(parent)
                .and_then(|directory| directory.sync_all())
                .map_err(|_| {
                    let mut error = failure(ErrorCode::ResourceLimit);
                    error.outcome = Outcome::Applied;
                    error
                })?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

fn read_connections_locked(path: &Path) -> ServiceResult<(ConnectionsFile, Value)> {
    let Some(bytes) = service_read_file(path, MAX_CONNECTION_BYTES, false)? else {
        let file = ConnectionsFile::default();
        let raw = serde_json::to_value(&file).map_err(|_| failure(ErrorCode::InvalidArgument))?;
        return Ok((file, raw));
    };
    let content = std::str::from_utf8(&bytes).map_err(|_| failure(ErrorCode::InvalidArgument))?;
    let file = parse_connections_file(content).map_err(|_| failure(ErrorCode::InvalidArgument))?;
    let raw = serde_json::from_slice(&bytes).map_err(|_| failure(ErrorCode::InvalidArgument))?;
    Ok((file, raw))
}

#[cfg(test)]
thread_local! {
    pub(crate) static FAIL_NEXT_PUBLISH: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn publish_connections(
    path: &Path,
    file: &ConnectionsFile,
    raw: &Value,
    previous: &ConnectionsFile,
) -> ServiceResult<()> {
    #[cfg(test)]
    if FAIL_NEXT_PUBLISH.with(|flag| flag.replace(false)) {
        return Err(failure(ErrorCode::ResourceLimit));
    }
    let mut sanitized = file.clone();
    advance_changed_revisions(previous, &mut sanitized);
    for connection in &mut sanitized.connections {
        connection.params.normalize_saved_approval();
        for key in &connection.plugin_secret_keys {
            connection.params.extra.remove(key);
        }
        if connection.is_managed() {
            crate::managed::strip_connection_secrets(&mut connection.params);
        }
        let in_keychain = connection.params.save_in_keychain.unwrap_or(false);
        if in_keychain || connection.params.credential_profile_id.is_some() {
            connection.params.password = None;
        }
        if in_keychain {
            connection.params.ssh_password = None;
        }
    }
    let mut next =
        serde_json::to_value(&sanitized).map_err(|_| failure(ErrorCode::InvalidArgument))?;
    preserve_unknown_fields(raw, previous, &mut next);
    let bytes =
        serde_json::to_vec_pretty(&next).map_err(|_| failure(ErrorCode::InvalidArgument))?;
    if bytes.len() as u64 > MAX_CONNECTION_BYTES {
        return Err(failure(ErrorCode::ResourceLimit));
    }
    service_write_atomic(path, &bytes)?;
    bump_file_generation(path);
    Ok(())
}

pub fn transact_connections<T>(
    path: &Path,
    mutation: impl FnOnce(&mut ConnectionsFile, &mut Value) -> ServiceResult<T>,
) -> ServiceResult<T> {
    let _lock = connections_lock(path)?;
    let (mut file, mut raw) = read_connections_locked(path)?;
    let previous = file.clone();
    let previous_raw = raw.clone();
    let result = mutation(&mut file, &mut raw)?;
    if serde_json::to_value(&file).map_err(|_| failure(ErrorCode::InvalidArgument))?
        != serde_json::to_value(&previous).map_err(|_| failure(ErrorCode::InvalidArgument))?
        || raw != previous_raw
    {
        publish_connections(path, &file, &raw, &previous)?;
    }
    Ok(result)
}

/// Load `ssh_connections.json`. A missing file is an empty list; an
/// unparseable one is an error, so a caller never writes an empty list over
/// profiles it could not read.
pub fn load_ssh_connections_file(path: &Path) -> Result<Vec<SshConnection>, String> {
    load_json_list(path)
}

/// Write `ssh_connections.json`, keeping the secrets of managed profiles out
/// of it: those belong to their source (see [`crate::managed`]). Call with
/// `application::tunnels::with_ssh_profiles_exclusive` held.
pub fn write_ssh_connections_file(path: &Path, profiles: &[SshConnection]) -> Result<(), String> {
    let to_save: Vec<SshConnection> = profiles
        .iter()
        .map(|profile| {
            let mut copy = profile.clone();
            if copy.is_managed() {
                crate::managed::strip_ssh_secrets(&mut copy);
            }
            copy
        })
        .collect();
    write_json_list(path, &to_save)?;
    bump_file_generation(path);
    Ok(())
}

/// Load `k8s_connections.json`, with the same rules as
/// [`load_ssh_connections_file`].
pub fn load_k8s_connections_file(path: &Path) -> Result<Vec<K8sConnection>, String> {
    load_json_list(path)
}

/// Write `k8s_connections.json`. Call with
/// `application::tunnels::with_k8s_profiles_exclusive` held.
pub fn write_k8s_connections_file(path: &Path, profiles: &[K8sConnection]) -> Result<(), String> {
    write_json_list(path, profiles)?;
    bump_file_generation(path);
    Ok(())
}

fn load_json_list<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content = fs::read_to_string(path).map_err(|error| error.to_string())?;
    serde_json::from_str(&content).map_err(|error| error.to_string())
}

fn write_json_list(path: &Path, values: &[impl serde::Serialize]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let content = serde_json::to_string_pretty(values).map_err(|error| error.to_string())?;
    write_private_file(path, content)
}

/// Writes `contents` so that, on Unix, the file is readable and writable only
/// by the current user (`0o600`). An existing file is tightened to that mode
/// as well. Other platforms fall back to a normal write.
pub fn write_private_file(path: &Path, contents: impl AsRef<[u8]>) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

        // `mode` only applies when the file is created, so tighten an existing
        // file before the new contents land in it.
        if path.exists() {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))
                .map_err(|e| e.to_string())?;
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| e.to_string())?;
        file.write_all(contents.as_ref()).map_err(|e| e.to_string())
    }
    #[cfg(not(unix))]
    {
        fs::write(path, contents).map_err(|e| e.to_string())
    }
}

/// Keeps connection secrets out of the config file after a successful keychain
/// write. When the keychain is unavailable, the secrets stay on `params` and
/// `save_in_keychain` is cleared so the file is the source of truth and the
/// save can still succeed.
pub fn apply_secret_persistence(params: &mut ConnectionParams, keychain_stored: bool) {
    if params.credential_profile_id.is_some() {
        params.password = None;
    }
    if !params.save_in_keychain.unwrap_or(false) {
        return;
    }
    if keychain_stored {
        params.password = None;
        params.ssh_password = None;
        params.ssh_key_passphrase = None;
    } else {
        params.save_in_keychain = Some(false);
    }
}

/// Fields of `raw` the current binary's structs do not know: anything present
/// on disk but absent from the round-trip of the typed parse, which is exactly
/// what a save would have dropped. Aliases resolve to their renamed spelling
/// during the round-trip, so they never register as unknown.
fn unknown_fields<'a>(
    raw: &'a Map<String, Value>,
    roundtripped: &Value,
    aliases: &[&str],
) -> Vec<(&'a str, &'a Value)> {
    let Some(known) = roundtripped.as_object() else {
        return Vec::new();
    };
    raw.iter()
        .filter(|(key, _)| !known.contains_key(key.as_str()) && !aliases.contains(&key.as_str()))
        .map(|(key, value)| (key.as_str(), value))
        .collect()
}

/// Copies fields the current binary's structs do not know from the previous
/// on-disk content into the value about to be written, so a save no longer
/// silently drops them (#668: the GUI and an older `--mcp` binary are
/// independent writers of the same file). Matching is by connection id and
/// covers the top level, each connection, and each connection's params. Known
/// fields keep their in-memory value: something this save deliberately
/// dropped (an optional cleared, a connection deleted) is not resurrected.
/// The caller supplies the raw and typed values read under the publication lock.
fn preserve_unknown_fields(prev_raw: &Value, prev_typed: &ConnectionsFile, next: &mut Value) {
    let Ok(prev_roundtrip) = serde_json::to_value(prev_typed) else {
        return;
    };

    // Connections to compare against: the new format stores them under
    // "connections", the old format is the bare array itself. The round-trip
    // of a typed parse is always the new format.
    let prev_conns_raw: &[Value] = match prev_raw {
        Value::Array(a) => a,
        Value::Object(o) => o
            .get("connections")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]),
        _ => &[],
    };
    let prev_rt_conns: &[Value] = prev_roundtrip
        .get("connections")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let raw_conn_by_id: HashMap<&str, &Value> = prev_conns_raw
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(|id| (id, c)))
        .collect();
    let rt_conn_by_id: HashMap<&str, &Value> = prev_rt_conns
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(|id| (id, c)))
        .collect();

    let Some(next_root) = next.as_object_mut() else {
        return;
    };

    if let Value::Object(prev_root) = prev_raw {
        for (key, val) in unknown_fields(prev_root, &prev_roundtrip, &[]) {
            if !next_root.contains_key(key) {
                next_root.insert(key.to_string(), val.clone());
            }
        }
    }

    let Some(next_conns) = next_root
        .get_mut("connections")
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    for conn in next_conns.iter_mut() {
        let Some(obj) = conn.as_object_mut() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(raw_conn) = raw_conn_by_id.get(id) else {
            continue;
        };
        let current_roundtrip = Value::Object(obj.clone());
        let rt_conn = rt_conn_by_id.get(id).copied().unwrap_or(&current_roundtrip);
        let Some(raw_conn) = raw_conn.as_object() else {
            continue;
        };
        for (key, val) in unknown_fields(raw_conn, rt_conn, &[]) {
            if !obj.contains_key(key) {
                obj.insert(key.to_string(), val.clone());
            }
        }
        if let (Some(raw_params), Some(next_params), Some(rt_params)) = (
            raw_conn.get("params").and_then(Value::as_object),
            obj.get_mut("params").and_then(Value::as_object_mut),
            rt_conn.get("params"),
        ) {
            for (key, val) in unknown_fields(
                raw_params,
                rt_params,
                &["connectionUri", "connectionUriInKeychain"],
            ) {
                if !next_params.contains_key(key) {
                    next_params.insert(key.to_string(), val.clone());
                }
            }
        }
    }
}

/// Legacy function for backward compatibility - saves using new format
pub fn save_connections(path: &Path, connections: &[SavedConnection]) -> Result<(), String> {
    update_connections_file(path, |file| {
        file.connections = connections.to_vec();
        Ok(())
    })
}

pub fn load_groups(path: &Path) -> Result<Vec<ConnectionGroup>, String> {
    let file = load_connections_file(path)?;
    Ok(file.groups)
}

pub fn save_groups(path: &Path, groups: &[ConnectionGroup]) -> Result<(), String> {
    update_connections_file(path, |file| {
        file.groups = groups.to_vec();
        Ok(())
    })
}

#[cfg(test)]
#[path = "persistence/service_platform_tests.rs"]
mod service_platform_tests;

#[cfg(test)]
fn atomic_private_write(path: &Path, contents: &[u8]) -> Result<(), String> {
    service_write_atomic(path, contents).map_err(legacy_error)
}

#[cfg(test)]
#[path = "persistence_atomic_tests.rs"]
mod tests;
