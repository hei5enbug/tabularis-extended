//! Migrations for already-persisted connection data — rewriting values on
//! disk that a previous version of the app saved incorrectly. Each migration
//! is path-based (no `AppHandle` dependency) so it can run from both the GUI
//! process's Tauri commands and the standalone `--mcp` server process, which
//! reads and (as of the SSL-mode migration below) writes the same
//! `connections.json` but has no Tauri context.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use crate::drivers::driver_trait::SqlDialect;
use crate::drivers::registry as driver_registry;
use crate::models::SavedConnection;
use crate::persistence;

/// The SSL mode dropdown used to branch on `driver === "postgres"` literally
/// (issue #614), so a postgres-dialect driver with a different id (e.g. the
/// standalone PostgreSQL plugin, id `"postgresql"`) offered MySQL-style
/// underscored `ssl_mode` values instead of Postgres-style hyphenated ones.
/// The plugin's own TLS check only recognizes the hyphenated spelling, so a
/// connection saved with the wrong-family value connects in cleartext with no
/// error. Fixing the dropdown only stops *new* saves from getting the wrong
/// value — this rewrites values already persisted before the fix shipped.
///
/// Maps a stale MySQL-style `ssl_mode` value to its Postgres-style
/// equivalent. Returns `None` for a value that isn't one of the stale
/// MySQL-style spellings (including values already correct, or driver-
/// specific values like ClickHouse's `"disable"`/`"require"`, which happen to
/// already be spelled correctly in both families and need no rewrite).
pub(crate) fn stale_postgres_ssl_mode_replacement(value: &str) -> Option<&'static str> {
    match value {
        "disabled" => Some("disable"),
        "preferred" => Some("prefer"),
        "required" => Some("require"),
        "verify_ca" => Some("verify-ca"),
        "verify_identity" => Some("verify-full"),
        _ => None,
    }
}

/// Rewrites `conn.params.ssl_mode` in place if `conn`'s driver resolves (via
/// `dialects`) to the postgres SQL dialect and its stored value is a stale
/// MySQL-style spelling. A driver whose manifest doesn't declare
/// `sql_dialect` (`None`, or absent from the map because it never resolved)
/// is treated as NOT postgres — deliberately not defaulted, unlike the
/// splitter's own historical postgres-default, because this migration must
/// distinguish "explicitly postgres" from "unspecified" to avoid rewriting a
/// driver's SSL value based on a guess.
/// Pure and synchronous so it can be exercised directly in tests without a
/// live driver registry. Returns whether a rewrite happened.
pub(crate) fn migrate_connection_ssl_mode_in_place(
    conn: &mut SavedConnection,
    dialects: &HashMap<String, Option<SqlDialect>>,
) -> bool {
    let is_postgres_dialect = dialects
        .get(&conn.params.driver)
        .copied()
        .flatten()
        .is_some_and(|d| d == SqlDialect::Postgres);
    if !is_postgres_dialect {
        return false;
    }
    let Some(stale) = conn.params.ssl_mode.as_deref() else {
        return false;
    };
    let Some(replacement) = stale_postgres_ssl_mode_replacement(stale) else {
        return false;
    };
    conn.params.ssl_mode = Some(replacement.to_string());
    true
}

/// Migrates already-persisted `ssl_mode` values on postgres-dialect
/// connections from the stale MySQL-style spelling to the Postgres-style
/// spelling the plugin actually understands. Idempotent — a no-op once
/// every affected connection has been rewritten.
///
/// Path-based, no `AppHandle` — callable from both the GUI process (wrapped
/// by `commands::migrate_postgres_ssl_mode_spelling`, which additionally
/// invalidates the connection cache) and the standalone `--mcp` server
/// process, which has no Tauri context and no cache to invalidate.
///
/// Returns `Ok(true)` only once the rewrite has actually been committed to
/// disk — `Ok(false)` covers both "nothing needed migrating" and "a
/// migration was computed but skipped because the file changed concurrently"
/// (see the concurrency note below).
///
/// # Concurrency
///
/// The GUI and the standalone `--mcp` process are independent writers of the
/// same file. The rewrite runs as a locked read-modify-write on the freshly
/// loaded file, so it never overwrites a concurrent edit; only the driver
/// dialect lookup, which is async, happens before the lock. A connection that
/// appeared in between and whose driver was not resolved is skipped and
/// picked up by the next run.
pub async fn migrate_postgres_ssl_mode_spelling_at_path(conn_path: &Path) -> Result<bool, String> {
    if !conn_path.exists() {
        return Ok(false); // Nothing to migrate
    }

    let content = fs::read_to_string(conn_path).map_err(|e| e.to_string())?;
    let observed = persistence::parse_connections_file(&content)?;

    // Resolve each distinct non-builtin driver id's dialect once, not once
    // per connection — the registry lookup is async and connections commonly
    // share a driver.
    let mut dialects: HashMap<String, Option<SqlDialect>> = HashMap::new();
    for conn in &observed.connections {
        let driver_id = &conn.params.driver;
        if dialects.contains_key(driver_id) {
            continue;
        }
        if let Some(driver) = driver_registry::get_driver(driver_id).await {
            dialects.insert(
                driver_id.clone(),
                driver.manifest().capabilities.sql_dialect,
            );
        }
    }

    persistence::update_connections_file(conn_path, |conn_file| {
        let mut migrated_count = 0usize;
        for conn in conn_file.connections.iter_mut() {
            if migrate_connection_ssl_mode_in_place(conn, &dialects) {
                migrated_count += 1;
            }
        }
        if migrated_count > 0 {
            eprintln!(
                "[Migration] Rewriting stale ssl_mode spelling on {} postgres-dialect connection(s)",
                migrated_count
            );
        }
        Ok(migrated_count > 0)
    })
}

/// The built-in driver id being removed and the plugin id that replaces it.
/// Once the built-in driver is deleted from the codebase, any saved
/// connection still on `"postgres"` can no longer open (`registry::get_driver`
/// returns `None`), so every such connection is force-flipped to
/// `"postgresql"` at launch — no dismissible nudge, no `undoMigration`, no
/// live fallback. This is the one-directional rewrite that makes removal safe.
///
/// The first pair whose plugin is ready wins, so the fork's own PostgreSQL Plus
/// takes these connections whenever it is installed.
const FORCE_MIGRATABLE_PAIRS: &[(&str, &str)] = &[
    ("postgres", crate::driver_remap::POSTGRESQL_PLUS),
    ("postgres", "postgresql"),
];

/// Rewrites `conn.params.driver` in place from a built-in id slated for
/// removal to its replacement plugin id. Pure and synchronous so it can be
/// exercised directly in tests without a live driver registry. Returns
/// whether a rewrite happened.
pub(crate) fn migrate_connection_driver_id_in_place(
    conn: &mut SavedConnection,
    pairs: &[(&str, &str)],
) -> bool {
    for &(from, to) in pairs {
        if conn.params.driver == from {
            conn.params.driver = to.to_string();
            return true;
        }
    }
    false
}

/// Force-migrates already-persisted `driver` ids on saved connections from a
/// built-in driver that is being removed to its replacement plugin. Unlike
/// the opt-in `useBuiltinDriverMigration` flow, this runs automatically at
/// launch (no user click, no dismissible banner). There is no
/// `undoMigration` — the built-in driver is gone, so flipping back is not
/// possible.
///
/// Path-based, no `AppHandle` — callable from both the GUI process (wrapped
/// by `commands::migrate_builtin_driver_ids`, which invalidates the
/// connection cache) and the standalone `--mcp` server process. Idempotent —
/// a no-op once every affected connection has been rewritten. Uses the same
/// locked read-modify-write as [`migrate_postgres_ssl_mode_spelling_at_path`].
///
/// Returns `Ok(true)` only once the rewrite has been committed to disk;
/// `Ok(false)` means nothing needed migrating.
pub async fn migrate_builtin_driver_ids_at_path(conn_path: &Path) -> Result<bool, String> {
    migrate_builtin_driver_ids_when(conn_path, |plugin| plugin == "postgresql").await
}

/// [`migrate_builtin_driver_ids_at_path`], moving a connection only when
/// `can_move` accepts the plugin id it would move to. A connection that stays
/// is left on its built-in id, so nothing is rewritten to a plugin that cannot
/// serve it yet; the move happens on a later launch once it can.
pub async fn migrate_builtin_driver_ids_when(
    conn_path: &Path,
    can_move: impl Fn(&str) -> bool,
) -> Result<bool, String> {
    if !conn_path.exists() {
        return Ok(false); // Nothing to migrate
    }

    let ready: Vec<(&str, &str)> = FORCE_MIGRATABLE_PAIRS
        .iter()
        .copied()
        .filter(|(_, to)| can_move(to))
        .collect();
    if ready.is_empty() {
        return Ok(false);
    }
    persistence::update_connections_file(conn_path, |conn_file| {
        let mut migrated_count = 0usize;
        for conn in conn_file.connections.iter_mut() {
            if migrate_connection_driver_id_in_place(conn, &ready) {
                migrated_count += 1;
            }
        }
        if migrated_count > 0 {
            eprintln!(
                "[Migration] Moving {migrated_count} connection(s) from the removed built-in postgres driver to its replacement plugin"
            );
        }
        Ok(migrated_count > 0)
    })
}
