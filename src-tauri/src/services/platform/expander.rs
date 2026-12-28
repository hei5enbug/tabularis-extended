use super::connections::ProfileConnections;
use crate::{
    models::ConnectionParams,
    service_registry_driver::ServiceConnectionResolver,
    services::{
        backend::SavedConnection,
        contracts::ErrorCode,
        error::{failure, refusal, ServiceResult, SHARED_OUTSIDE_APP},
    },
};
use async_trait::async_trait;
use std::{path::PathBuf, sync::Arc};

/// Where a saved connection's password and connection URI are kept.
pub trait SavedSecrets: Send + Sync {
    fn db_password(&self, connection_id: &str) -> Option<String>;
    /// `Err` when the keychain cannot be read.
    fn connection_uri(&self, connection_id: &str, in_keychain: bool) -> Result<Option<String>, ()>;
}

pub struct KeychainSecrets {
    cache: Option<Arc<crate::credential_cache::CredentialCache>>,
}
impl KeychainSecrets {
    pub fn new(cache: Option<Arc<crate::credential_cache::CredentialCache>>) -> Self {
        Self { cache }
    }
}
impl SavedSecrets for KeychainSecrets {
    fn db_password(&self, connection_id: &str) -> Option<String> {
        match &self.cache {
            Some(cache) => crate::credential_cache::get_db_password_cached(cache, connection_id),
            None => crate::keychain_utils::get_db_password(connection_id, ""),
        }
        .ok()
        .filter(|password| !password.trim().is_empty())
    }
    fn connection_uri(&self, connection_id: &str, in_keychain: bool) -> Result<Option<String>, ()> {
        match &self.cache {
            Some(cache) => crate::credential_cache::get_connection_uri_cached(
                cache,
                connection_id,
                in_keychain,
            )
            .map_err(|_| ()),
            None if in_keychain => crate::keychain_utils::get_connection_uri(connection_id)
                .map(Some)
                .map_err(|_| ()),
            None => Ok(None),
        }
    }
}

/// Fills in what the saved connection keeps outside `connections.json`, the
/// way the GUI connection test does: the keychain password (never for IAM
/// authentication, whose token must be entered each time) and the connection
/// URI.
pub async fn restore_saved_secrets(
    secrets: Arc<dyn SavedSecrets>,
    mut params: ConnectionParams,
    connection_id: &str,
) -> ServiceResult<ConnectionParams> {
    let id = connection_id.to_owned();
    tokio::task::spawn_blocking(move || {
        if params.use_iam_auth.unwrap_or(false) {
            return Err(failure(ErrorCode::AuthRequired));
        }
        if params.password.is_none()
            && params.save_in_keychain.unwrap_or(false)
            && params.credential_profile_id.is_none()
        {
            params.password = secrets.db_password(&id);
        }
        if params
            .connection_uri
            .as_deref()
            .is_none_or(|uri| uri.trim().is_empty())
        {
            let in_keychain = params.connection_uri_in_keychain.unwrap_or(false);
            match secrets.connection_uri(&id, in_keychain) {
                Ok(Some(uri)) => params.connection_uri = Some(uri),
                Ok(None) if in_keychain => return Err(failure(ErrorCode::AuthRequired)),
                Ok(None) => {}
                Err(()) => return Err(failure(ErrorCode::AuthRequired)),
            }
        }
        Ok(params)
    })
    .await
    .map_err(|_| failure(ErrorCode::ResourceLimit))?
}

#[async_trait]
pub trait ServiceParamExpander: Send + Sync {
    async fn expand(
        &self,
        params: &ConnectionParams,
        connection_id: &str,
    ) -> ServiceResult<ConnectionParams>;
}

pub struct NoopParamExpander;
#[async_trait]
impl ServiceParamExpander for NoopParamExpander {
    async fn expand(
        &self,
        params: &ConnectionParams,
        connection_id: &str,
    ) -> ServiceResult<ConnectionParams> {
        let mut params = params.clone();
        params.connection_id = Some(connection_id.into());
        Ok(params)
    }
}

pub struct HeadlessParamExpander {
    profile: PathBuf,
}
impl HeadlessParamExpander {
    pub fn new(profile: PathBuf) -> Self {
        Self { profile }
    }

    /// Only the app can unlock the source of a managed connection, so nothing
    /// here may try to connect without those credentials.
    async fn refuse_managed(&self, connection_id: &str) -> ServiceResult<()> {
        let path = self.profile.join("connections.json");
        let id = connection_id.to_owned();
        let managed = tokio::task::spawn_blocking(move || {
            crate::persistence::load_connections_file(&path)
                .map(|file| crate::managed::connection_manager(&file, &id).is_some())
        })
        .await
        .map_err(|_| failure(ErrorCode::ResourceLimit))?
        .map_err(|_| failure(ErrorCode::AuthRequired))?;
        if managed {
            return Err(refusal(ErrorCode::AuthRequired, SHARED_OUTSIDE_APP));
        }
        Ok(())
    }
}
#[async_trait]
impl ServiceParamExpander for HeadlessParamExpander {
    async fn expand(
        &self,
        params: &ConnectionParams,
        connection_id: &str,
    ) -> ServiceResult<ConnectionParams> {
        self.refuse_managed(connection_id).await?;
        let params = crate::mcp::expand_ssh_params_for_mcp_in(&self.profile, params)
            .await
            .map_err(|_| failure(ErrorCode::AuthRequired))?;
        let params = crate::mcp::expand_k8s_params_for_mcp_in(&self.profile, &params)
            .await
            .map_err(|_| failure(ErrorCode::AuthRequired))?;
        let params =
            restore_saved_secrets(Arc::new(KeychainSecrets::new(None)), params, connection_id)
                .await?;
        crate::commands::resolve_connection_params_with_id(&params, connection_id)
            .map_err(|_| failure(ErrorCode::AuthRequired))
    }
}

pub struct ProfileConnectionResolver {
    connections: Arc<ProfileConnections>,
    expander: Arc<dyn ServiceParamExpander>,
}
impl ProfileConnectionResolver {
    pub fn new(
        connections: Arc<ProfileConnections>,
        expander: Arc<dyn ServiceParamExpander>,
    ) -> Self {
        Self {
            connections,
            expander,
        }
    }

    /// Fills in the login of the shared credential profile a connection
    /// references. A missing profile or password is an error, so a stale
    /// inline login never takes over.
    async fn with_credential_profile(
        &self,
        mut params: ConnectionParams,
    ) -> ServiceResult<ConnectionParams> {
        if params.credential_profile_id.is_none() {
            return Ok(params);
        }
        let path = self.connections.path().to_owned();
        tokio::task::spawn_blocking(move || {
            let file = crate::persistence::load_connections_file(&path)
                .map_err(|_| failure(ErrorCode::AuthRequired))?;
            crate::application::connections::resolve_credential_profile(
                &mut params,
                &file.credential_profiles,
                crate::keychain_utils::find_credential_profile_db_password,
            )
            .map_err(|_| failure(ErrorCode::AuthRequired))?;
            Ok(params)
        })
        .await
        .map_err(|_| failure(ErrorCode::ResourceLimit))?
    }
}
#[async_trait]
impl ServiceConnectionResolver for ProfileConnectionResolver {
    async fn params(&self, connection: &SavedConnection) -> ServiceResult<ConnectionParams> {
        let raw = self
            .connections
            .private_params_at(&connection.id, connection.version)?;
        if raw.driver != connection.driver
            || raw
                .connection_id
                .as_deref()
                .is_some_and(|id| id != connection.id)
        {
            return Err(failure(ErrorCode::InvalidArgument));
        }
        let raw = self.with_credential_profile(raw).await?;
        let mut params = self.expander.expand(&raw, &connection.id).await?;
        if params.driver != connection.driver
            || params
                .connection_id
                .as_deref()
                .is_some_and(|id| id != connection.id)
        {
            return Err(failure(ErrorCode::InvalidArgument));
        }
        params.connection_id = Some(connection.id.clone());
        Ok(params)
    }
}
