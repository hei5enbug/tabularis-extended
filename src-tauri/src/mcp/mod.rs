use crate::ai_activity::{self, AiActivityEvent};
use crate::ai_approval::{self, PendingApproval, PollOutcome};
use crate::commands;
use crate::config::{
    self, AppConfig, DEFAULT_AI_AUDIT_ENABLED, DEFAULT_AI_AUDIT_MAX_ENTRIES,
    DEFAULT_AI_SESSION_GAP_MINUTES, DEFAULT_MCP_APPROVAL_TIMEOUT_SECONDS,
    DEFAULT_MCP_PREFLIGHT_EXPLAIN,
};
use crate::credential_cache;
use crate::drivers::driver_trait::{DatabaseDriver, SqlDialect};
use crate::drivers::registry as driver_registry;
#[cfg(test)]
use crate::drivers::{mysql, sqlite};
use crate::heartbeat;
use crate::keychain_utils;
use crate::models::{ConnectionParams, K8sConnection, SshConnection};
use crate::paths;
use crate::persistence;
use crate::plugins;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(crate) mod approval;
mod connection_access;
mod cooldown;
mod database_scope;
pub mod install;
mod keychain;
mod output;
pub mod preflight;
pub mod protocol;
mod result_pages;
pub mod service_adapter;
mod service_route;
pub(crate) mod termination;
use approval::{query_approval, QueryApproval};
use cooldown::{DISABLE_CHECK_COOLDOWN, RELOAD_COOLDOWN};
use database_scope::{reject_unsupported_database_override, select_listed_database};
use keychain::{read_stored_secret, StoredSecret};
use output::{OutputFormatError, ToolOutputFormat};
use protocol::*;
use result_pages::Paging;

#[cfg(test)]
mod connection_access_tests;
#[cfg(test)]
mod golden_tests;
#[cfg(test)]
mod keychain_tests;
#[cfg(test)]
mod output_tests;
#[cfg(test)]
mod read_only_tests;
#[cfg(test)]
mod tests;

const APPROVAL_POLL_INTERVAL_MS: u64 = 500;

/// Async-friendly mirror of the data we want to record on every tool call.
struct CallAudit {
    tool: String,
    connection_id: Option<String>,
    connection_name: Option<String>,
    database: Option<String>,
    query: Option<String>,
    query_kind: Option<String>,
    rows: Option<usize>,
    status: String,
    error: Option<String>,
    approval_id: Option<String>,
    /// Database and schema the call actually used, reported back to the
    /// caller when it chose either one.
    effective_database: Option<String>,
    effective_schema: Option<String>,
    preview_sql: Option<String>,
    preview_stale: Option<bool>,
}

impl CallAudit {
    fn for_tool(tool: &str) -> Self {
        Self {
            tool: tool.to_string(),
            connection_id: None,
            connection_name: None,
            database: None,
            query: None,
            query_kind: None,
            rows: None,
            status: "success".to_string(),
            error: None,
            approval_id: None,
            effective_database: None,
            effective_schema: None,
            preview_sql: None,
            preview_stale: None,
        }
    }
}

/// Profile directory the legacy tools read connections from.
#[cfg(test)]
pub(crate) static CONFIG_DIR_OVERRIDE: std::sync::Mutex<Option<std::path::PathBuf>> =
    std::sync::Mutex::new(None);
fn config_dir() -> std::path::PathBuf {
    #[cfg(test)]
    if let Some(dir) = CONFIG_DIR_OVERRIDE
        .lock()
        .ok()
        .and_then(|directory| directory.clone())
    {
        return dir;
    }
    paths::get_app_config_dir()
}

/// MCP-mode equivalent of `expand_ssh_connection_params` — no AppHandle needed.
/// Loads SSH credentials from the config file and keychain directly.
async fn hydrate_ssh_profile_for_mcp(ssh: &mut SshConnection) -> Result<(), JsonRpcError> {
    if ssh.auth_type.is_none() {
        ssh.auth_type = Some(
            if ssh
                .key_file
                .as_ref()
                .map_or(false, |k| !k.trim().is_empty())
            {
                "ssh_key".to_string()
            } else {
                "password".to_string()
            },
        );
    }

    if ssh.save_in_keychain.unwrap_or(false) {
        let id = ssh.id.clone();
        let (pwd_r, pass_r) = tokio::task::spawn_blocking(move || {
            let pwd = keychain_utils::find_ssh_password(&id);
            let pass = keychain_utils::find_ssh_key_passphrase(&id);
            (pwd, pass)
        })
        .await
        .map_err(|e| JsonRpcError {
            code: -32000,
            message: e.to_string(),
            data: None,
        })?;

        // Only password auth can't do without its secret. A key may not be
        // encrypted, so a failed passphrase read is left to the SSH layer.
        let owner = format!("SSH connection \"{}\"", ssh.name);
        let password_auth = ssh.auth_type.as_deref() == Some("password");
        if let Some(v) =
            read_stored_secret(pwd_r, StoredSecret::SshPassword, &owner, password_auth)?
        {
            if !v.trim().is_empty() {
                ssh.password = Some(v);
            }
        }
        if let Some(v) = read_stored_secret(pass_r, StoredSecret::SshKeyPassphrase, &owner, false)?
        {
            if !v.trim().is_empty() {
                ssh.key_passphrase = Some(v);
            }
        }
    }
    Ok(())
}

async fn expand_ssh_params_for_mcp(
    params: &ConnectionParams,
) -> Result<ConnectionParams, JsonRpcError> {
    expand_ssh_params_for_mcp_in(&config_dir(), params).await
}

pub(crate) async fn expand_ssh_params_for_mcp_in(
    profile: &std::path::Path,
    params: &ConnectionParams,
) -> Result<ConnectionParams, JsonRpcError> {
    let mut expanded = params.clone();

    if !params.ssh_enabled.unwrap_or(false) {
        return Ok(expanded);
    }

    let ssh_id = match &params.ssh_connection_id {
        Some(id) => id.clone(),
        None => return Ok(expanded), // legacy inline SSH fields already present
    };

    let ssh_path = profile.join("ssh_connections.json");
    if !ssh_path.exists() {
        return Err(JsonRpcError {
            code: -32000,
            message: format!("SSH connection {} not found", ssh_id),
            data: None,
        });
    }

    let content = tokio::task::spawn_blocking({
        let p = ssh_path.clone();
        move || std::fs::read_to_string(p).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e.to_string(),
        data: None,
    })?
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;

    let mut all_ssh = serde_json::from_str::<Vec<SshConnection>>(&content).unwrap_or_default();
    let target_index = all_ssh
        .iter()
        .position(|s| s.id == ssh_id)
        .ok_or_else(|| JsonRpcError {
            code: -32000,
            message: format!("SSH connection {} not found", ssh_id),
            data: None,
        })?;

    // Same rule as for a managed connection: a local connection tunnelling
    // through a shared SSH profile cannot get its secrets here either.
    if let Some(managed_by) = &all_ssh[target_index].managed_by {
        return Err(JsonRpcError {
            code: -32000,
            message: crate::managed::unavailable_outside_app_message(
                managed_by,
                &format!("SSH tunnel {}", all_ssh[target_index].name),
            ),
            data: None,
        });
    }

    hydrate_ssh_profile_for_mcp(&mut all_ssh[target_index]).await?;
    let jump_ids: Vec<String> = crate::application::tunnels::resolve_ssh_jump_chain(
        Some(&all_ssh[target_index].id),
        all_ssh[target_index].jump_host_id.as_deref(),
        &all_ssh,
    )
    .map_err(|message| JsonRpcError {
        code: -32000,
        message,
        data: None,
    })?
    .into_iter()
    .map(|hop| hop.id)
    .collect();

    for hop_id in &jump_ids {
        if let Some(hop_profile) = all_ssh.iter_mut().find(|s| &s.id == hop_id) {
            hydrate_ssh_profile_for_mcp(hop_profile).await?;
        }
    }

    let ssh = all_ssh[target_index].clone();
    expanded.ssh_jump_chain = crate::application::tunnels::resolve_ssh_jump_chain(
        Some(&ssh.id),
        ssh.jump_host_id.as_deref(),
        &all_ssh,
    )
    .map_err(|message| JsonRpcError {
        code: -32000,
        message,
        data: None,
    })?;
    // MCP runs headless without the desktop/web askpass UI bridge; disable UI
    // prompting so agent/unencrypted-key/saved-secret auth still proceeds.
    for hop in &mut expanded.ssh_jump_chain {
        hop.allow_passphrase_prompt = Some(false);
    }

    expanded.ssh_host = Some(ssh.host);
    expanded.ssh_port = Some(ssh.port);
    expanded.ssh_user = Some(crate::application::tunnels::resolve_ssh_user(
        expanded.ssh_user.as_deref(),
        &ssh.user,
    ));
    expanded.ssh_password = ssh.password;
    expanded.ssh_key_file = ssh.key_file;
    expanded.ssh_key_passphrase = ssh.key_passphrase;
    expanded.ssh_allow_passphrase_prompt = Some(false);

    Ok(expanded)
}

/// MCP-mode equivalent of K8s saved-connection expansion.
async fn expand_k8s_params_for_mcp(
    params: &ConnectionParams,
) -> Result<ConnectionParams, JsonRpcError> {
    expand_k8s_params_for_mcp_in(&config_dir(), params).await
}

pub(crate) async fn expand_k8s_params_for_mcp_in(
    profile: &std::path::Path,
    params: &ConnectionParams,
) -> Result<ConnectionParams, JsonRpcError> {
    let mut expanded = params.clone();

    if !params.k8s_enabled.unwrap_or(false) {
        return Ok(expanded);
    }

    let k8s_id = match &params.k8s_connection_id {
        Some(id) => id.clone(),
        None => return Ok(expanded),
    };

    let k8s_path = profile.join("k8s_connections.json");
    if !k8s_path.exists() {
        return Err(JsonRpcError {
            code: -32000,
            message: format!("K8s connection {} not found", k8s_id),
            data: None,
        });
    }

    let content = tokio::task::spawn_blocking({
        let p = k8s_path.clone();
        move || std::fs::read_to_string(p).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e.to_string(),
        data: None,
    })?
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;

    let k8s: K8sConnection = serde_json::from_str::<Vec<K8sConnection>>(&content)
        .unwrap_or_default()
        .into_iter()
        .find(|k| k.id == k8s_id)
        .ok_or_else(|| JsonRpcError {
            code: -32000,
            message: format!("K8s connection {} not found", k8s_id),
            data: None,
        })?;

    expanded.k8s_context = Some(k8s.context);
    expanded.k8s_namespace = Some(k8s.namespace);
    expanded.k8s_resource_type = Some(k8s.resource_type);
    expanded.k8s_resource_name = Some(k8s.resource_name);
    expanded.k8s_port = Some(k8s.port);
    expanded.k8s_kubectl_path = k8s.kubectl_path;
    expanded.k8s_kubeconfig_path = k8s.kubeconfig_path;

    Ok(expanded)
}

pub(super) fn connection_not_found_error(conn_id: &str) -> JsonRpcError {
    JsonRpcError {
        code: -32000,
        message: format!("Connection not found: {}", conn_id),
        data: None,
    }
}

fn find_connection(conn_id: &str) -> Result<crate::models::SavedConnection, JsonRpcError> {
    let config_path = paths::resolve_connections_path(&config_dir());
    let connections = persistence::load_connections(&config_path).map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;

    connections
        .into_iter()
        .find(|c| c.id == conn_id || c.name.eq_ignore_ascii_case(conn_id))
        .ok_or_else(|| connection_not_found_error(conn_id))
}

/// Process-local RDS IAM token cache for MCP requests. RDS IAM tokens expire
/// after 15 minutes; reusing them for 10 minutes avoids invoking the AWS CLI
/// on every sequential query while invalidating automatically whenever the
/// connection's host, port, username, region, or profile changes.
const MCP_IAM_TOKEN_TTL: std::time::Duration = std::time::Duration::from_secs(10 * 60);

struct CachedMcpIamToken {
    params: crate::rds_iam_auth::TokenCommandParams,
    token: String,
    issued_at: std::time::Instant,
}

fn mcp_iam_token_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, CachedMcpIamToken>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, CachedMcpIamToken>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

async fn get_or_generate_mcp_iam_token(
    conn_id: &str,
    cmd_params: crate::rds_iam_auth::TokenCommandParams,
) -> Result<String, JsonRpcError> {
    {
        let guard = mcp_iam_token_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.get(conn_id) {
            if entry.params == cmd_params && entry.issued_at.elapsed() < MCP_IAM_TOKEN_TTL {
                return Ok(entry.token.clone());
            }
        }
    }
    let params_for_cli = cmd_params.clone();
    let token = tokio::task::spawn_blocking(move || {
        crate::rds_iam_auth::generate_rds_auth_token(
            &params_for_cli,
            None,
            std::time::Duration::from_secs(30),
        )
    })
    .await
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e.to_string(),
        data: None,
    })?
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;
    mcp_iam_token_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            conn_id.to_string(),
            CachedMcpIamToken {
                params: cmd_params,
                token: token.clone(),
                issued_at: std::time::Instant::now(),
            },
        );
    Ok(token)
}

/// Full connection resolution for MCP: DB password + SSH expansion + tunnel setup.
/// `conn` is the connection as [`find_connection`] returned it for `conn_id`.
async fn resolve_db_params(
    mut conn: crate::models::SavedConnection,
    conn_id: &str,
    config: &AppConfig,
) -> Result<(crate::models::SavedConnection, ConnectionParams), JsonRpcError> {
    connection_access::ensure_connection_enabled(&conn, config, conn_id)?;

    // A managed connection (the team share) has no credentials in the
    // keychain or the file: its source lives in the app, which this process is
    // not. Say so, instead of failing authentication with a misleading error.
    if let Some(managed_by) = &conn.managed_by {
        return Err(JsonRpcError {
            code: -32000,
            message: crate::managed::unavailable_outside_app_message(managed_by, &conn.name),
            data: None,
        });
    }
    crate::application::read_only::prepare_params(&mut conn.params);

    // A shared credential profile owns the login. Resolve it before the
    // connection's own keychain entry so a missing profile or password fails
    // here instead of silently using the connection password.
    if conn.params.credential_profile_id.is_some() {
        let mut params = conn.params.clone();
        conn.params = tokio::task::spawn_blocking(move || {
            let config_path = paths::resolve_connections_path(&paths::get_app_config_dir());
            let file = persistence::load_connections_file(&config_path)?;
            crate::application::connections::resolve_credential_profile(
                &mut params,
                &file.credential_profiles,
                keychain_utils::find_credential_profile_db_password,
            )?;
            Ok::<_, String>(params)
        })
        .await
        .map_err(|e| JsonRpcError {
            code: -32000,
            message: e.to_string(),
            data: None,
        })?
        .map_err(|e| JsonRpcError {
            code: -32000,
            message: e,
            data: None,
        })?;
    }

    // Load DB password from keychain unless the connection uses IAM auth,
    // whose 15-min tokens must come from the `password` field on every
    // connect — never from the keychain, where a stale token would survive.
    let iam_auth = conn.params.use_iam_auth.unwrap_or(false);
    if !iam_auth
        && conn.params.save_in_keychain.unwrap_or(false)
        && conn.params.credential_profile_id.is_none()
    {
        let id = conn.id.clone();
        let pwd = tokio::task::spawn_blocking(move || keychain_utils::find_db_password(&id))
            .await
            .map_err(|e| JsonRpcError {
                code: -32000,
                message: e.to_string(),
                data: None,
            })?;

        // A missing entry keeps the password unset as before, but a keychain
        // failure must not reach the driver as an empty password.
        let owner = format!("connection \"{}\"", conn.name);
        if let Some(p) = read_stored_secret(pwd, StoredSecret::Password, &owner, true)? {
            if !p.trim().is_empty() {
                conn.params.password = Some(p);
            }
        }
    } else if iam_auth && crate::rds_iam_auth::is_auto_generate_enabled(&conn.params) {
        if conn.params.iam_prompt_mfa.unwrap_or(false) {
            return Err(JsonRpcError {
                code: -32000,
                message: "AWS RDS IAM connection requires an interactive MFA code and cannot be opened headlessly by MCP.".to_string(),
                data: None,
            });
        }
        let cmd_params = crate::rds_iam_auth::TokenCommandParams {
            host: conn.params.host.clone().unwrap_or_default(),
            port: conn.params.port.unwrap_or(3306),
            username: conn.params.username.clone().unwrap_or_default(),
            region: conn.params.iam_aws_region.clone(),
            profile: conn.params.iam_aws_profile.clone(),
        };
        let token = get_or_generate_mcp_iam_token(&conn.id, cmd_params).await?;
        conn.params.password = Some(token);
    } else if iam_auth && conn.params.save_in_keychain.unwrap_or(false) {
        log::warn!(
            "MCP: connection {} has use_iam_auth=true; ignoring any password stored in the keychain. A fresh RDS auth token must be supplied on every connect.",
            conn_id
        );
        conn.params.password = None;
    }

    // connections.json never holds the URI, so a passthrough connection that
    // works in the app would reach the driver without its endpoint and
    // credentials here unless it is restored the same way. Kept out of the
    // password branches above: the URI has its own keychain entry and its own
    // marker, so it must not depend on how the password happens to be stored.
    if conn.params.connection_uri_in_keychain.unwrap_or(false) {
        let id = conn.id.clone();
        let uri = tokio::task::spawn_blocking(move || keychain_utils::find_connection_uri(&id))
            .await
            .map_err(|e| JsonRpcError {
                code: -32000,
                message: e.to_string(),
                data: None,
            })?;
        let owner = format!("connection \"{}\"", conn.name);
        if let Some(value) = read_stored_secret(uri, StoredSecret::ConnectionUri, &owner, true)? {
            conn.params.connection_uri = Some(value);
        }
    }

    // Plugin-owned secrets live only in the keychain and must reach the
    // plugin driver through `params.extra`, exactly as in the app.
    if !conn.plugin_secret_keys.is_empty() {
        conn = tokio::task::spawn_blocking(move || {
            let cache = credential_cache::CredentialCache::default();
            crate::plugin_secrets::hydrate_connection(&cache, &mut conn);
            conn
        })
        .await
        .map_err(|e| JsonRpcError {
            code: -32000,
            message: e.to_string(),
            data: None,
        })?;
    }

    let expanded = expand_ssh_params_for_mcp(&conn.params).await?;
    let expanded = expand_k8s_params_for_mcp(&expanded).await?;
    let db_params = commands::resolve_connection_params(&expanded).map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;
    Ok((conn, db_params))
}

/// Populate the driver registry for the standalone MCP subprocess: the
/// built-in MySQL and SQLite drivers plus any installed plugin drivers,
/// honoring the user's `active_external_drivers` preference. Without this,
/// MCP can only reach mysql/sqlite connections — every other driver fails
/// with "Unsupported driver".
pub(crate) async fn register_drivers_for_mcp() {
    // Register driver manifests now but start a driver's process only when a
    // connection that uses it is first called: an agent session must not pay
    // for every installed driver's runtime.
    crate::plugins::manager::start_driver_processes_on_first_call();
    if let Err(error) = crate::runtime::bootstrap::bootstrap_application(
        crate::runtime::RuntimeContext::system(),
        crate::runtime::bootstrap::BootstrapOptions::default(),
    )
    .await
    {
        log::error!("Failed to bootstrap MCP application services: {error}");
    }
}

/// Resolve the saved connection, select the requested database, then bind the
/// driver to the actual target. Connection metadata may tighten its policy.
async fn resolve_db_driver(
    conn_id: &str,
    database: Option<&Value>,
    config: &AppConfig,
) -> Result<
    (
        crate::models::SavedConnection,
        ConnectionParams,
        Arc<dyn DatabaseDriver>,
    ),
    JsonRpcError,
> {
    resolve_loaded_db_driver(find_connection(conn_id)?, conn_id, database, config).await
}

/// [`resolve_db_driver`] for a connection that is already loaded.
async fn resolve_loaded_db_driver(
    conn: crate::models::SavedConnection,
    conn_id: &str,
    database: Option<&Value>,
    config: &AppConfig,
) -> Result<
    (
        crate::models::SavedConnection,
        ConnectionParams,
        Arc<dyn DatabaseDriver>,
    ),
    JsonRpcError,
> {
    let (conn, mut db_params) = resolve_db_params(conn, conn_id, config).await?;
    let driver = resolve_driver_for_params(
        &mut db_params,
        database,
        config.active_external_drivers.as_deref(),
    )
    .await?;
    Ok((conn, db_params, driver))
}

/// Refresh the registry if needed, then select the database override before
/// discovering connection metadata. File/folder/single-database constraints
/// are static manifest fields; connection metadata cannot change them.
async fn resolve_driver_for_params(
    db_params: &mut ConnectionParams,
    database: Option<&Value>,
    active_ids: Option<&[String]>,
) -> Result<Arc<dyn DatabaseDriver>, JsonRpcError> {
    let driver = registered_driver(&db_params.driver, active_ids).await?;
    reject_unsupported_database_override(
        database.and_then(Value::as_str),
        &driver.manifest().capabilities,
    )?;
    select_database(database, &driver, db_params).await?;
    bind_driver(driver, db_params).await
}

/// The registered driver `driver_id`, after refreshing the registry if needed.
async fn registered_driver(
    driver_id: &str,
    active_ids: Option<&[String]>,
) -> Result<Arc<dyn DatabaseDriver>, JsonRpcError> {
    // Reconcile even on a registry hit so a disabled/uninstalled driver stops
    // resolving. Keep the disable check and the rescan-on-miss throttles separate.
    if DISABLE_CHECK_COOLDOWN.elapsed() {
        driver_registry::reconcile_active_drivers(active_ids).await;
    }

    let mut driver = driver_registry::get_driver(driver_id).await;
    if driver.is_none() && RELOAD_COOLDOWN.elapsed() {
        // A long-lived MCP process can be older than the installed plugins.
        plugins::manager::reload_plugins_from_disk_config().await;
        driver = driver_registry::get_driver(driver_id).await;
    }
    driver.ok_or_else(|| JsonRpcError {
        code: -32000,
        message: format!("Unsupported driver: {driver_id}"),
        data: None,
    })
}

/// Bind `driver` to the target `db_params` names.
async fn bind_driver(
    driver: Arc<dyn DatabaseDriver>,
    db_params: &ConnectionParams,
) -> Result<Arc<dyn DatabaseDriver>, JsonRpcError> {
    // A failure in discovery is not a registry miss and should not be retried.
    driver
        .for_connection(db_params)
        .await
        .map(|bound| bound.unwrap_or(driver))
        .map_err(|message| JsonRpcError {
            code: -32000,
            message,
            data: None,
        })
}

/// Resolves the schema to pass to a metadata fetch, defaulting to `"public"`
/// on postgres-dialect drivers when the caller didn't supply one.
///
/// Capability-driven, not driver-id-driven (issue #614): checks the
/// resolved driver's declared `sql_dialect` rather than comparing
/// `driver == "postgres"` literally, so a postgres-compatible driver
/// registered under a different id (e.g. the standalone PostgreSQL plugin,
/// id `"postgresql"`) gets the same `"public"` default the builtin driver
/// always did. Any other dialect passes `requested_schema` through
/// unchanged.
fn resolve_default_schema<'a>(
    driver: &Arc<dyn DatabaseDriver>,
    requested_schema: Option<&'a str>,
) -> Option<&'a str> {
    if driver.manifest().capabilities.sql_dialect == Some(SqlDialect::Postgres) {
        Some(requested_schema.unwrap_or("public"))
    } else {
        requested_schema
    }
}

async fn handle_request(req: JsonRpcRequest) -> Option<JsonRpcResponse> {
    // Notifications (no id)
    if req.id.is_none() {
        if req.method == "notifications/initialized" {
            eprintln!("[MCP] Client initialized.");
        }
        return None;
    }

    let id = req.id.clone();
    let result = match req.method.as_str() {
        "initialize" => handle_initialize(req.params),
        "resources/list" => match config::load_trusted_config_from_disk() {
            Ok(cfg) => handle_list_resources(&cfg).await,
            Err(message) => Err(JsonRpcError {
                code: -32000,
                message,
                data: None,
            }),
        },
        "resources/read" => match config::load_trusted_config_from_disk() {
            Ok(cfg) => handle_read_resource(req.params, &cfg).await,
            Err(message) => Err(JsonRpcError {
                code: -32000,
                message,
                data: None,
            }),
        },
        "tools/list" => handle_list_tools(&config::load_config_from_disk())
            .map(service_route::advertise_timeout),
        "tools/call" => handle_call_tool(req.params).await,
        _ => Err(JsonRpcError {
            code: -32601,
            message: "Method not found".to_string(),
            data: None,
        }),
    };

    let (res, err) = match result {
        Ok(val) => (Some(val), None),
        Err(e) => (None, Some(e)),
    };

    Some(JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: res,
        error: err,
    })
}

/// Drops every paged result this process still holds when the server stops.
pub(crate) fn release_paged_results() {
    result_pages::release_all();
}

fn handle_initialize(params: Option<Value>) -> Result<Value, JsonRpcError> {
    // A new session starts without the handles of the one before it.
    result_pages::release_all();

    // Capture client name for the audit log session metadata. Best-effort:
    // if parsing fails we still complete the handshake.
    if let Some(p) = &params {
        if let Some(name) = p
            .get("clientInfo")
            .and_then(|c| c.get("name"))
            .and_then(|v| v.as_str())
        {
            ai_activity::set_client_hint(Some(name.to_string()));
        }
    }

    let result = InitializeResult {
        protocol_version: "2024-11-05".to_string(),
        capabilities: ServerCapabilities {
            resources: Some(json!({ "listChanged": false })),
            tools: Some(json!({ "listChanged": false })),
            prompts: None,
        },
        server_info: ServerInfo {
            name: "tabularis-mcp".to_string(),
            version: "0.1.0".to_string(),
        },
    };
    Ok(serde_json::to_value(result).unwrap())
}

async fn handle_list_resources(config: &AppConfig) -> Result<Value, JsonRpcError> {
    let config_path = paths::resolve_connections_path(&paths::get_app_config_dir());
    let connections = persistence::load_connections(&config_path).map_err(|e| JsonRpcError {
        code: -32000,
        message: format!("Failed to load connections: {}", e),
        data: None,
    })?;

    let resources = connection_access::build_resources(&connections, config);

    Ok(json!({
        "resources": resources
    }))
}

async fn handle_read_resource(
    params: Option<Value>,
    config: &AppConfig,
) -> Result<Value, JsonRpcError> {
    let params = params.ok_or(JsonRpcError {
        code: -32602,
        message: "Missing params".to_string(),
        data: None,
    })?;

    let uri = params["uri"].as_str().ok_or(JsonRpcError {
        code: -32602,
        message: "Missing uri".to_string(),
        data: None,
    })?;

    if uri == "tabularis://connections" {
        let config_path = paths::resolve_connections_path(&paths::get_app_config_dir());
        let connections =
            persistence::load_connections(&config_path).map_err(|e| JsonRpcError {
                code: -32000,
                message: e,
                data: None,
            })?;

        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mime_type": "application/json",
                "text": connection_access::connections_resource_json(&connections, config)
            }]
        }));
    }

    if uri.starts_with("tabularis://") && uri.ends_with("/schema") {
        let parts: Vec<&str> = uri.split('/').collect();
        // uri format: tabularis://{id}/schema -> ["tabularis:", "", "{id}", "schema"]
        if parts.len() < 4 {
            return Err(JsonRpcError {
                code: -32602,
                message: "Invalid URI format".to_string(),
                data: None,
            });
        }
        let conn_id = parts[2];

        // Resolve through the same path as the tools so keychain passwords and
        // SSH tunnels are applied — not just the raw saved params.
        let (_conn, params, driver) = resolve_db_driver(conn_id, None, config).await?;
        let schema = resolve_default_schema(&driver, None);
        let tables = driver
            .get_tables(&params, schema)
            .await
            .map_err(|e| JsonRpcError {
                code: -32000,
                message: e,
                data: None,
            })?;

        // Format as simplified DDL or JSON
        let schema_json = serde_json::to_string_pretty(&tables).unwrap();

        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mime_type": "application/json",
                "text": schema_json
            }]
        }));
    }

    Err(JsonRpcError {
        code: -32602,
        message: "Resource not found".to_string(),
        data: None,
    })
}

fn handle_list_tools(config: &AppConfig) -> Result<Value, JsonRpcError> {
    let default_output_format = ToolOutputFormat::from_config(config).as_str();
    let mut tools = vec![
        Tool {
            name: "list_connections".to_string(),
            description: Some("List all saved database connections".to_string()),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "output_format": output_format_schema(default_output_format)
                }
            }),
        },
        Tool {
            name: "list_databases".to_string(),
            description: Some("List all databases available for a connection".to_string()),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "connection_id": { "type": "string", "description": "The ID or name of the connection" },
                    "output_format": output_format_schema(default_output_format)
                },
                "required": ["connection_id"]
            }),
        },
        Tool {
            name: "list_tables".to_string(),
            description: Some("List all tables in a database connection".to_string()),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "connection_id": { "type": "string", "description": "The ID or name of the connection" },
                    "schema": { "type": "string", "description": "Schema name (optional, defaults to 'public' for PostgreSQL)" },
                    "database": database_schema(),
                    "output_format": output_format_schema(default_output_format)
                },
                "required": ["connection_id"]
            }),
        },
        Tool {
            name: "describe_table".to_string(),
            description: Some(
                "Get the full schema of a table: columns, indexes, and foreign keys".to_string(),
            ),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "connection_id": { "type": "string", "description": "The ID or name of the connection" },
                    "table_name": { "type": "string", "description": "The name of the table to describe" },
                    "schema": { "type": "string", "description": "Schema name (optional, defaults to 'public' for PostgreSQL)" },
                    "database": database_schema(),
                    "output_format": output_format_schema(default_output_format)
                },
                "required": ["connection_id", "table_name"]
            }),
        },
        Tool {
            name: "run_query".to_string(),
            description: Some("Execute a SQL query on a specific connection. If the query already contains a LIMIT clause, it will be respected.".to_string()),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "connection_id": { "type": "string", "description": "The ID or name of the connection" },
                    "query": { "type": "string", "description": "The SQL query to execute" },
                    "limit": { "type": "integer", "description": "Maximum number of rows to return (default: 100). If the query already contains a LIMIT clause smaller than this value, the query's LIMIT takes precedence." },
                    "database": database_schema(),
                    "schema": { "type": "string", "description": "Schema to run the query in (optional). The result then also reports the effective database and schema." },
                    "page_size": { "type": "integer", "minimum": 1, "maximum": result_pages::MAX_PAGE_ROWS, "description": format!("Return a read result in pages of this many rows (optional). The query runs once and keeps up to 'limit' rows (at most {}); if they don't fit on one page, the reply has a handle to read the others with {}.", result_pages::MAX_SNAPSHOT_ROWS, result_pages::FETCH_TOOL) },
                    "output_format": output_format_schema(default_output_format)
                },
                "required": ["connection_id", "query"]
            }),
        },
    ];
    tools.extend(result_pages::tools(default_output_format));

    Ok(json!({
        "tools": tools
    }))
}

async fn handle_call_tool(params: Option<Value>) -> Result<Value, JsonRpcError> {
    let start = std::time::Instant::now();
    let trusted_config = config::load_trusted_config_from_disk();
    let app_config = trusted_config.as_ref().cloned().unwrap_or_default();
    let audit_enabled = app_config
        .ai_audit_enabled
        .unwrap_or(DEFAULT_AI_AUDIT_ENABLED);
    let max_entries = app_config
        .ai_audit_max_entries
        .unwrap_or(DEFAULT_AI_AUDIT_MAX_ENTRIES) as usize;
    let gap_minutes = app_config
        .ai_session_gap_minutes
        .unwrap_or(DEFAULT_AI_SESSION_GAP_MINUTES);

    let session_id = ai_activity::compute_or_rotate_session_id(gap_minutes);
    let client_hint = ai_activity::get_client_hint();

    let params_value = match params {
        Some(p) => p,
        None => {
            let err = JsonRpcError {
                code: -32602,
                message: "Missing params".to_string(),
                data: None,
            };
            if audit_enabled {
                let mut audit = CallAudit::for_tool("unknown");
                audit.status = "error".to_string();
                audit.error = Some(err.message.clone());
                emit_audit(&session_id, &client_hint, &audit, start, max_entries);
            }
            return Err(err);
        }
    };
    let name = params_value["name"].as_str().unwrap_or("").to_string();
    let args = params_value
        .get("arguments")
        .and_then(|v| v.as_object())
        .cloned();

    let mut audit = CallAudit::for_tool(&name);
    let result = match trusted_config {
        Ok(ref cfg) => dispatch_tool(&name, args.as_ref(), cfg, &session_id, &mut audit).await,
        Err(message) => Err(JsonRpcError {
            code: -32000,
            message,
            data: None,
        }),
    };

    match &result {
        Ok(_) => {
            if audit.status == "success" {
                audit.status = "success".to_string();
            }
        }
        Err(e) => {
            // Inner code may have already set a more specific status (e.g.
            // blocked_readonly, denied, timeout). Only fall back to "error"
            // when nothing was set.
            if audit.status == "success" {
                audit.status = "error".to_string();
            }
            if audit.error.is_none() {
                audit.error = Some(e.message.clone());
            }
        }
    }

    if audit_enabled {
        emit_audit(&session_id, &client_hint, &audit, start, max_entries);
    }

    result
}

fn emit_audit(
    session_id: &str,
    client_hint: &Option<String>,
    audit: &CallAudit,
    start: std::time::Instant,
    max_entries: usize,
) {
    let event = AiActivityEvent {
        id: ai_activity::new_uuid(),
        session_id: session_id.to_string(),
        timestamp: ai_activity::now_iso8601(),
        tool: audit.tool.clone(),
        connection_id: audit.connection_id.clone(),
        connection_name: audit.connection_name.clone(),
        database: audit.database.clone(),
        query: audit.query.clone(),
        query_kind: audit.query_kind.clone(),
        duration_ms: start.elapsed().as_millis() as u64,
        status: audit.status.clone(),
        rows: audit.rows,
        error: audit.error.clone(),
        client_hint: client_hint.clone(),
        approval_id: audit.approval_id.clone(),
        preview_sql: audit.preview_sql.clone(),
        preview_stale: audit.preview_stale,
    };
    if let Err(e) = ai_activity::append_and_rotate(&event, max_entries) {
        eprintln!("[MCP] Failed to write audit log: {}", e);
    }
}

async fn dispatch_tool(
    name: &str,
    args: Option<&serde_json::Map<String, Value>>,
    config: &AppConfig,
    session_id: &str,
    audit: &mut CallAudit,
) -> Result<Value, JsonRpcError> {
    match name {
        "list_connections" => {
            let format = requested_output_format(args, config)?;
            tool_list_connections(config, audit, format).await
        }
        "list_databases" => {
            let args = require_args(args)?;
            let format = requested_output_format(Some(args), config)?;
            tool_list_databases(args, config, audit, format).await
        }
        "list_tables" => {
            let args = require_args(args)?;
            let format = requested_output_format(Some(args), config)?;
            tool_list_tables(args, config, audit, format).await
        }
        "describe_table" => {
            let args = require_args(args)?;
            let format = requested_output_format(Some(args), config)?;
            tool_describe_table(args, config, audit, format).await
        }
        "run_query" => {
            let args = require_args(args)?;
            let format = requested_output_format(Some(args), config)?;
            tool_run_query(args, config, session_id, audit, format).await
        }
        result_pages::FETCH_TOOL => {
            let args = require_args(args)?;
            let format = requested_output_format(Some(args), config)?;
            result_pages::tool_fetch_result_page(args, config, audit, format)
        }
        result_pages::CLOSE_TOOL => {
            let args = require_args(args)?;
            let format = requested_output_format(Some(args), config)?;
            result_pages::tool_close_result(args, audit, format)
        }
        _ => Err(JsonRpcError {
            code: -32601,
            message: "Tool not found".to_string(),
            data: None,
        }),
    }
}

fn require_args(
    args: Option<&serde_json::Map<String, Value>>,
) -> Result<&serde_json::Map<String, Value>, JsonRpcError> {
    args.ok_or(JsonRpcError {
        code: -32602,
        message: "Missing arguments".to_string(),
        data: None,
    })
}

fn output_format_schema(default: &str) -> Value {
    json!({
        "type": "string",
        "enum": ["json", "toon"],
        "default": default,
        "description": "Text output encoding. JSON is the backward-compatible default; TOON is optimized for LLM token usage."
    })
}

fn effective_database(params: &ConnectionParams) -> Option<String> {
    let primary = params.database.primary();
    (!primary.is_empty()).then(|| primary.to_string())
}

fn database_schema() -> Value {
    json!({
        "type": "string",
        "description": "Database to use for this call (optional). It must be one that list_databases reports for the connection. The result then also reports the effective database and schema."
    })
}

/// Applies a caller-chosen `database` to this call's parameters. The name
/// must be one the driver lists for the connection; the saved connection is
/// never changed. An absent or `null` argument keeps the saved selection.
async fn select_database(
    requested: Option<&Value>,
    driver: &Arc<dyn DatabaseDriver>,
    params: &mut ConnectionParams,
) -> Result<(), JsonRpcError> {
    let Some(requested) = requested.filter(|value| !value.is_null()) else {
        return Ok(());
    };
    let invalid = |message: &str| JsonRpcError {
        code: -32602,
        message: message.to_string(),
        data: None,
    };
    let database = requested
        .as_str()
        .filter(|name| !name.is_empty() && !name.chars().any(char::is_control))
        .ok_or_else(|| invalid("INVALID_ARGUMENT: database must be a non-empty string"))?;
    let listed = driver
        .get_databases(params)
        .await
        .map_err(|message| JsonRpcError {
            code: -32000,
            message,
            data: None,
        })?;
    select_listed_database(params, &listed, database)
}

/// A tool result whose payload also tells the effective database and schema
/// when the caller chose either one. Without them the payload is unchanged.
/// A payload that is not an object is kept under `wrapper_key`.
fn tool_result_reporting<T: Serialize>(
    value: &T,
    wrapper_key: &str,
    args: &serde_json::Map<String, Value>,
    audit: &CallAudit,
    format: ToolOutputFormat,
) -> Result<Value, JsonRpcError> {
    if !args.contains_key("database") && !args.contains_key("schema") {
        return tool_result(value, format);
    }
    let effective = json!({
        "database": audit.effective_database,
        "schema": audit.effective_schema,
    });
    let payload = serde_json::to_value(value).map_err(|error| JsonRpcError {
        code: -32603,
        message: format!("Failed to encode MCP tool output: {error}"),
        data: None,
    })?;
    let payload = match payload {
        Value::Object(mut object) => {
            object.insert("effective".to_string(), effective);
            Value::Object(object)
        }
        other => json!({ wrapper_key: other, "effective": effective }),
    };
    tool_result(&payload, format)
}

fn requested_output_format(
    args: Option<&serde_json::Map<String, Value>>,
    config: &AppConfig,
) -> Result<ToolOutputFormat, JsonRpcError> {
    ToolOutputFormat::from_arguments(args, ToolOutputFormat::from_config(config)).map_err(|_| {
        JsonRpcError {
            code: -32602,
            message: "Invalid output_format: expected 'json' or 'toon'".to_string(),
            data: None,
        }
    })
}

fn tool_result<T: Serialize>(value: &T, format: ToolOutputFormat) -> Result<Value, JsonRpcError> {
    let text = format.encode(value).map_err(|error| JsonRpcError {
        code: -32603,
        message: match error {
            OutputFormatError::Encoding(message) => {
                format!("Failed to encode MCP tool output: {message}")
            }
            OutputFormatError::InvalidArgument => "Failed to encode MCP tool output".to_string(),
        },
        data: None,
    })?;

    Ok(json!({
        "content": [{
            "type": "text",
            "text": text
        }]
    }))
}

async fn tool_list_connections(
    config: &AppConfig,
    _audit: &mut CallAudit,
    format: ToolOutputFormat,
) -> Result<Value, JsonRpcError> {
    let config_path = paths::resolve_connections_path(&config_dir());
    let connections = persistence::load_connections(&config_path).map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;

    connection_access::connections_tool_result(&connections, config, format)
}

/// The `database` argument of a tool call, if the caller named one.
fn database_arg(args: &serde_json::Map<String, Value>) -> Option<&str> {
    args.get("database")
        .and_then(|v| v.as_str())
        .filter(|d| !d.is_empty())
}

async fn tool_list_tables(
    args: &serde_json::Map<String, Value>,
    config: &AppConfig,
    audit: &mut CallAudit,
    format: ToolOutputFormat,
) -> Result<Value, JsonRpcError> {
    let conn_id = args
        .get("connection_id")
        .and_then(|v| v.as_str())
        .ok_or(JsonRpcError {
            code: -32602,
            message: "Missing connection_id".to_string(),
            data: None,
        })?;
    let schema = args.get("schema").and_then(|v| v.as_str());

    audit.connection_id = Some(conn_id.to_string());

    let database = database_arg(args);
    audit.database = database.map(str::to_string);
    let (conn, db_params, driver) =
        resolve_db_driver(conn_id, args.get("database"), config).await?;
    audit.connection_name = Some(conn.name.clone());

    let effective_schema = resolve_default_schema(&driver, schema);
    audit.effective_database = effective_database(&db_params);
    audit.effective_schema = effective_schema.map(str::to_owned);
    let tables = driver
        .get_tables(&db_params, effective_schema)
        .await
        .map_err(|e| JsonRpcError {
            code: -32000,
            message: e,
            data: None,
        })?;

    let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
    audit.rows = Some(names.len());
    tool_result_reporting(&json!(names), "tables", args, audit, format)
}

async fn tool_list_databases(
    args: &serde_json::Map<String, Value>,
    config: &AppConfig,
    audit: &mut CallAudit,
    format: ToolOutputFormat,
) -> Result<Value, JsonRpcError> {
    let conn_id = args
        .get("connection_id")
        .and_then(|v| v.as_str())
        .ok_or(JsonRpcError {
            code: -32602,
            message: "Missing connection_id".to_string(),
            data: None,
        })?;

    audit.connection_id = Some(conn_id.to_string());

    let (conn, db_params, driver) = resolve_db_driver(conn_id, None, config).await?;
    audit.connection_name = Some(conn.name.clone());

    let databases = driver
        .get_databases(&db_params)
        .await
        .map_err(|e| JsonRpcError {
            code: -32000,
            message: e,
            data: None,
        })?;

    audit.rows = Some(databases.len());
    tool_result(&json!(databases), format)
}

async fn tool_describe_table(
    args: &serde_json::Map<String, Value>,
    config: &AppConfig,
    audit: &mut CallAudit,
    format: ToolOutputFormat,
) -> Result<Value, JsonRpcError> {
    let conn_id = args
        .get("connection_id")
        .and_then(|v| v.as_str())
        .ok_or(JsonRpcError {
            code: -32602,
            message: "Missing connection_id".to_string(),
            data: None,
        })?;
    let table_name = args
        .get("table_name")
        .and_then(|v| v.as_str())
        .ok_or(JsonRpcError {
            code: -32602,
            message: "Missing table_name".to_string(),
            data: None,
        })?;
    let schema = args.get("schema").and_then(|v| v.as_str());

    audit.connection_id = Some(conn_id.to_string());

    let database = database_arg(args);
    audit.database = database.map(str::to_string);
    let (conn, db_params, driver) =
        resolve_db_driver(conn_id, args.get("database"), config).await?;
    audit.connection_name = Some(conn.name.clone());

    let effective_schema = resolve_default_schema(&driver, schema);
    audit.effective_database = effective_database(&db_params);
    audit.effective_schema = effective_schema.map(str::to_owned);
    // Run the three metadata fetches concurrently so a slow driver costs one
    // round-trip's worth of latency, not three (and at most one call timeout
    // rather than three sequential ones blocking the MCP request loop).
    let (columns, foreign_keys, indexes) = tokio::join!(
        driver.get_columns(&db_params, table_name, effective_schema),
        driver.get_foreign_keys(&db_params, table_name, effective_schema),
        driver.get_indexes(&db_params, table_name, effective_schema),
    );

    let result = json!({
        "table": table_name,
        "columns": columns.map_err(|e| JsonRpcError { code: -32000, message: e, data: None })?,
        "foreign_keys": foreign_keys.map_err(|e| JsonRpcError { code: -32000, message: e, data: None })?,
        "indexes": indexes.map_err(|e| JsonRpcError { code: -32000, message: e, data: None })?
    });

    tool_result_reporting(&result, "result", args, audit, format)
}

/// The read-only refusal for `subject` ("Query" or "Edited query"). A query
/// that only failed to prove itself a read is told how to make it provable,
/// not to enable writes.
fn readonly_refusal(subject: &str, kind: &str) -> String {
    if kind == "unknown" {
        return format!(
            "{subject} blocked by Tabularis read-only mode: it could not be proven a read. If it only reads, quote any identifier that is a SQL keyword, for example [BACKUP] or \"BACKUP\"."
        );
    }
    format!(
        "{subject} blocked by Tabularis read-only mode: this connection is read-only for MCP. {}",
        crate::services::error::READ_ONLY_SETTING_HINT
    )
}

async fn tool_run_query(
    args: &serde_json::Map<String, Value>,
    config: &AppConfig,
    session_id: &str,
    audit: &mut CallAudit,
    format: ToolOutputFormat,
) -> Result<Value, JsonRpcError> {
    let conn_id = args
        .get("connection_id")
        .and_then(|v| v.as_str())
        .ok_or(JsonRpcError {
            code: -32602,
            message: "Missing connection_id".to_string(),
            data: None,
        })?;
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .ok_or(JsonRpcError {
            code: -32602,
            message: "Missing query".to_string(),
            data: None,
        })?;

    let timeout_ms = service_route::timeout_ms(args)?;
    let requested_limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(100);
    let paging = Paging::from_arguments(args)?;
    let max_rows = match &paging {
        Some(paging) => paging.rows_to_read(),
        None => requested_limit as u32,
    };

    audit.connection_id = Some(conn_id.to_string());
    audit.query = Some(query.to_string());
    // Dialect-agnostic first, so the audit entry has a kind even when the
    // connection cannot be resolved; refined below once the driver is known.
    audit.query_kind = Some(ai_activity::classify_query_kind(query).to_string());

    let schema = args.get("schema").and_then(|v| v.as_str());
    let database = database_arg(args);
    audit.database = database.map(str::to_string);
    let conn = find_connection(conn_id)?;
    // Copied before resolving, which adds secrets to the saved settings, and
    // from the same load, so the pages are tied to the connection the query
    // runs on. An edit made from here on is noticed on the next fetch.
    let paging = paging.map(|paging| (paging, result_pages::Source::new(&conn, database, config)));
    let (conn, mut db_params) = resolve_db_params(conn, conn_id, config).await?;
    audit.connection_name = Some(conn.name.clone());
    let driver =
        registered_driver(&db_params.driver, config.active_external_drivers.as_deref()).await?;
    // File, folder and single-database drivers reject the name before any driver access.
    reject_unsupported_database_override(database, &driver.manifest().capabilities)?;

    let approval_for = |kind: &str| {
        query_approval(
            config.mcp_approval_mode.as_deref(),
            conn.params.mcp_approval_mode.flatten(),
            kind,
        )
    };
    // Only the "all" mode asks before a read. A paged read keeps its own rows
    // for the later pages, so it runs below.
    if paging.is_none() && approval_for("select") != QueryApproval::Required {
        audit.query_kind = Some(
            ai_activity::classify_query_kind_for_capabilities(
                query,
                Some(&driver.manifest().capabilities),
            )
            .to_string(),
        );
        let request = service_route::Request {
            connection: &conn.id,
            query,
            limit: requested_limit,
            timeout_ms,
            args,
        };
        match service_route::run(&request).await {
            Ok(Some(executed)) => {
                audit.effective_database =
                    executed.database.or_else(|| effective_database(&db_params));
                audit.effective_schema = schema.map(str::to_owned);
                audit.rows = Some(executed.result.rows.len());
                return tool_result_reporting(&executed.result, "result", args, audit, format);
            }
            Ok(None) => {}
            Err(failed) => {
                audit.status = failed.status.to_string();
                audit.error = Some(failed.error.message.clone());
                return Err(failed.error);
            }
        }
    }

    select_database(args.get("database"), &driver, &mut db_params).await?;
    let driver = bind_driver(driver, &db_params).await?;
    audit.effective_database = effective_database(&db_params);
    audit.effective_schema = schema.map(str::to_owned);
    let capabilities = driver.manifest().capabilities.clone();

    // Classified after the database override so a driver that classifies its
    // own language sees the same connection the query will run against. SQL
    // drivers are read here as before; see `application::read_only` for the
    // rest. The same verdict feeds the saved connection's read-only policy
    // below, the MCP read-only mode and the approval gate.
    let kind =
        crate::application::read_only::classify_query(driver.as_ref(), &db_params, query).await;
    audit.query_kind = Some(kind.to_string());

    // Read-only enforcement (fail-closed: unknown counts as write).
    // A temporary write grant belongs to one UI window. This tool never enters
    // that scope, so MCP and in-app AI tool calls stay on the saved policy.
    crate::application::read_only::validate_kind(&db_params, &capabilities, kind).map_err(
        |message| {
            audit.status = "blocked_readonly".to_string();
            audit.error = Some(message.clone());
            JsonRpcError {
                code: -32000,
                message,
                data: None,
            }
        },
    )?;
    if config::is_connection_readonly(config, &conn.id) && kind != "select" {
        audit.status = "blocked_readonly".to_string();
        let msg = readonly_refusal("Query", kind);
        audit.error = Some(msg.clone());
        return Err(JsonRpcError {
            code: -32000,
            message: msg,
            data: None,
        });
    }

    if let Some((paging, _)) = &paging {
        paging.ensure_read(kind)?;
    }

    let approval = approval_for(kind);

    // What will run, and what it was classified as. An edit made during
    // approval replaces both, so the two never describe different texts.
    let mut effective_query: String = query.to_string();
    let mut effective_kind = kind;

    // Tracks whether a freshly loaded on-disk config adds read-only restrictions
    // after a blocking approval wait. Never weakens the starting `config`.
    let mut reloaded_readonly = false;

    if approval == QueryApproval::Required {
        // Fail fast if the GUI is not running — otherwise we'd queue a
        // pending approval that nobody can approve and wait the full
        // `mcp_approval_timeout_seconds` (default 120s) for nothing.
        if !heartbeat::is_alive() {
            audit.status = "host_unavailable".to_string();
            let msg = "Tabularis app is not running — open it to approve writes".to_string();
            audit.error = Some(msg.clone());
            return Err(JsonRpcError {
                code: -32000,
                message: msg,
                data: None,
            });
        }

        let timeout_secs = config
            .mcp_approval_timeout_seconds
            .unwrap_or(DEFAULT_MCP_APPROVAL_TIMEOUT_SECONDS) as u64;
        let want_explain = config
            .mcp_preflight_explain
            .unwrap_or(DEFAULT_MCP_PREFLIGHT_EXPLAIN);

        // Pre-flight EXPLAIN — best effort, never blocks. It runs before the
        // user decides, so only a single explainable statement may reach the
        // driver: anything else could execute through the EXPLAIN prefix.
        let (explain_plan, explain_error) = if want_explain {
            match preflight::preflight_skip_reason(kind, query, &capabilities) {
                Some(reason) => (None, Some(reason)),
                None => {
                    let outcome =
                        preflight::preflight_explain(driver.as_ref(), &db_params, query, schema)
                            .await;
                    (outcome.plan, outcome.error)
                }
            }
        } else {
            (None, None)
        };

        let approval_id = ai_approval::new_approval_id();
        audit.approval_id = Some(approval_id.clone());

        let pending = PendingApproval {
            id: approval_id.clone(),
            created_at: ai_activity::now_iso8601(),
            session_id: session_id.to_string(),
            connection_id: conn.id.clone(),
            connection_name: conn.name.clone(),
            database: database.map(str::to_string),
            query: query.to_string(),
            query_kind: kind.to_string(),
            client_hint: ai_activity::get_client_hint(),
            explain_plan,
            explain_error,
            editable: true,
            service: None,
        };

        if let Err(e) = ai_approval::write_pending(&pending) {
            audit.status = "error".to_string();
            let msg = format!("Failed to enqueue approval request: {}", e);
            audit.error = Some(msg.clone());
            return Err(JsonRpcError {
                code: -32000,
                message: msg,
                data: None,
            });
        }

        match ai_approval::poll_decision_with_liveness(
            &approval_id,
            timeout_secs,
            APPROVAL_POLL_INTERVAL_MS,
            heartbeat::is_alive,
        )
        .await
        {
            Ok(PollOutcome::Decided(decision)) => {
                audit.preview_sql = decision.preview_sql;
                audit.preview_stale = decision.preview_stale;
                if decision.decision == "approve" {
                    // Re-verify policy from disk in case the connection was disabled
                    // or flipped read-only while the approval prompt was waiting.
                    // Keep the original `config` as well so re-checking can only
                    // add restrictions and cannot drop in-memory settings.
                    let reloaded_config =
                        config::load_trusted_config_from_disk().map_err(|message| {
                            audit.status = "error".to_string();
                            audit.error = Some(message.clone());
                            JsonRpcError {
                                code: -32000,
                                message,
                                data: None,
                            }
                        })?;
                    connection_access::ensure_connection_enabled(&conn, &reloaded_config, conn_id)
                        .map_err(|err| {
                            audit.status = "error".to_string();
                            audit.error = Some(err.message.clone());
                            err
                        })?;
                    reloaded_readonly = config::is_connection_readonly(&reloaded_config, &conn.id);
                    let is_readonly_after_approval =
                        config::is_connection_readonly(config, &conn.id) || reloaded_readonly;

                    if let Some(edited) = decision
                        .edited_query
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        // Re-classify and re-enforce read-only on the edited
                        // query. Without this, an approver can flip a benign
                        // SELECT into a DELETE/DROP (or a multi-statement
                        // payload) and slip past the gate that runs against
                        // the *original* query above.
                        effective_query = edited.to_string();
                        let new_kind = crate::application::read_only::classify_query(
                            driver.as_ref(),
                            &db_params,
                            &effective_query,
                        )
                        .await;
                        effective_kind = new_kind;
                        audit.query = Some(effective_query.clone());
                        audit.query_kind = Some(new_kind.to_string());

                        if is_readonly_after_approval && new_kind != "select" {
                            audit.status = "blocked_readonly".to_string();
                            let msg = readonly_refusal("Edited query", new_kind);
                            audit.error = Some(msg.clone());
                            return Err(JsonRpcError {
                                code: -32000,
                                message: msg,
                                data: None,
                            });
                        }
                    } else if is_readonly_after_approval && effective_kind != "select" {
                        audit.status = "blocked_readonly".to_string();
                        let msg = readonly_refusal("Query", effective_kind);
                        audit.error = Some(msg.clone());
                        return Err(JsonRpcError {
                            code: -32000,
                            message: msg,
                            data: None,
                        });
                    }
                } else {
                    let reason = decision
                        .reason
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|r| format!(": {}", r))
                        .unwrap_or_default();
                    audit.status = "denied".to_string();
                    let msg = format!("Query denied by user{}", reason);
                    audit.error = Some(msg.clone());
                    return Err(JsonRpcError {
                        code: -32000,
                        message: msg,
                        data: None,
                    });
                }
            }
            Ok(PollOutcome::TimedOut) => {
                audit.status = "timeout".to_string();
                let msg = format!(
                    "Approval timed out after {}s — open Tabularis to approve writes",
                    timeout_secs
                );
                audit.error = Some(msg.clone());
                return Err(JsonRpcError {
                    code: -32000,
                    message: msg,
                    data: None,
                });
            }
            Ok(PollOutcome::HostUnavailable) => {
                audit.status = "host_unavailable".to_string();
                let msg =
                    "Tabularis app closed during approval — open it to approve writes".to_string();
                audit.error = Some(msg.clone());
                return Err(JsonRpcError {
                    code: -32000,
                    message: msg,
                    data: None,
                });
            }
            Err(e) => {
                audit.status = "error".to_string();
                audit.error = Some(e.clone());
                return Err(JsonRpcError {
                    code: -32000,
                    message: e,
                    data: None,
                });
            }
        }
    }

    // Enforce the connection policy against the final text, including approval edits.
    crate::application::read_only::validate_kind(&db_params, &capabilities, effective_kind)
        .map_err(|message| {
            audit.status = "blocked_readonly".to_string();
            JsonRpcError {
                code: -32000,
                message,
                data: None,
            }
        })?;
    if let Some((paging, _)) = &paging {
        paging.ensure_read(effective_kind)?;
    }
    let skip_read_only_transaction = conn.params.driver == "mysql"
        && conn.params.mcp_skip_read_only_transaction.unwrap_or(false)
        && effective_kind == "select";
    let run_read_only =
        crate::application::read_only::connection_is_read_only(&db_params, &capabilities)
            || config::is_connection_readonly(config, &conn.id)
            || reloaded_readonly
            || (approval == QueryApproval::ProtectedRead && !skip_read_only_transaction);
    let execution = async {
        if run_read_only {
            driver
                .execute_read_only_query(&db_params, &effective_query, Some(max_rows), 1, schema)
                .await
        } else {
            // A write outside a service session can leave a transaction open
            // inside the plugin, so its process must never stop while idle.
            crate::plugins::idle_stop::keep_running(&conn.params.driver);
            driver
                .execute_query(&db_params, &effective_query, Some(max_rows), 1, schema)
                .await
        }
    };
    let result = match timeout_ms {
        Some(ms) => tokio::time::timeout(std::time::Duration::from_millis(ms), execution)
            .await
            .map_err(|_| {
                audit.status = "timeout".to_string();
                service_route::stopped_waiting(ms)
            })?,
        None => execution.await,
    }
    .map_err(|e| JsonRpcError {
        code: -32000,
        message: e,
        data: None,
    })?;

    if let Some((paging, source)) = paging {
        return paging.first_page(source, result, audit, format);
    }
    audit.rows = Some(result.rows.len());

    tool_result_reporting(&result, "result", args, audit, format)
}
