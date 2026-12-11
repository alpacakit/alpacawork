//! Resolve the installed workspace and verify the loopback listener it published.

use std::io;

use serde::{Deserialize, Serialize};
use url::Url;
use uuid::Uuid;

use crate::address;
use crate::connection::{Identity, IdentityError, LocalServer, ServerConnection};

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum LocalDiscovery {
    NotInstalled,
    Stopped,
    Serving {
        #[serde(skip)]
        server: LocalServer,
    },
}

#[derive(Debug, PartialEq, Eq)]
struct LocalRecord {
    server: LocalServer,
    generation: String,
}

impl LocalRecord {
    fn matches(&self, identity: &Identity) -> bool {
        identity.generation == self.generation
            && identity.root.as_deref() == Some(self.server.workspace.as_str())
    }
}

pub async fn discover(connection: &ServerConnection) -> LocalDiscovery {
    discover_with(read_local_record, |url| async move {
        connection.local_identity(&url).await
    })
    .await
}

async fn discover_with<Read, Probe>(
    read: impl Fn() -> Read,
    identify: impl FnOnce(Url) -> Probe,
) -> LocalDiscovery
where
    Read: Future<Output = Result<LocalRecord, LocalDiscovery>>,
    Probe: Future<Output = Result<Identity, IdentityError>>,
{
    let record = match read().await {
        Ok(record) => record,
        Err(state) => return state,
    };
    let live = identify(record.server.url.clone()).await;
    // Even a matching response is stale if serve republished the record during the request.
    if live.is_ok_and(|identity| record.matches(&identity))
        && read()
            .await
            .as_ref()
            .is_ok_and(|current| *current == record)
    {
        LocalDiscovery::Serving {
            server: record.server,
        }
    } else {
        LocalDiscovery::Stopped
    }
}

async fn read_local_record() -> Result<LocalRecord, LocalDiscovery> {
    read_record(files::installation().await, files::connection).await
}

async fn read_record(
    installation: io::Result<Vec<u8>>,
    connection_file: impl AsyncFnOnce(&str) -> io::Result<Vec<u8>>,
) -> Result<LocalRecord, LocalDiscovery> {
    #[derive(Deserialize)]
    struct Installation {
        workspace: String,
    }
    #[derive(Deserialize)]
    struct ConnectionFile {
        url: String,
        generation: String,
    }
    let installation = installation.map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            LocalDiscovery::NotInstalled
        } else {
            LocalDiscovery::Stopped
        }
    })?;
    let Installation { workspace } =
        serde_json::from_slice(&installation).map_err(|_| LocalDiscovery::Stopped)?;
    // The backend writes a POSIX path, including for installations under WSL.
    if !workspace.starts_with('/') || workspace.contains('\0') {
        return Err(LocalDiscovery::Stopped);
    }
    let bytes = connection_file(&workspace)
        .await
        .map_err(|_| LocalDiscovery::Stopped)?;
    let ConnectionFile { url, generation } =
        serde_json::from_slice(&bytes).map_err(|_| LocalDiscovery::Stopped)?;
    let url = address::parse(&url).map_err(|_| LocalDiscovery::Stopped)?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || generation.len() != 36
        || Uuid::try_parse(&generation).is_err()
    {
        return Err(LocalDiscovery::Stopped);
    }
    Ok(LocalRecord {
        server: LocalServer { url, workspace },
        generation,
    })
}

#[cfg(not(target_os = "windows"))]
mod files {
    use std::path::Path;
    use std::{env, io};

    pub async fn installation() -> io::Result<Vec<u8>> {
        let config = env::var_os("XDG_CONFIG_HOME")
            .filter(|path| !path.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| env::home_dir().map(|home| home.join(".config")))
            .ok_or(io::ErrorKind::NotFound)?;
        tokio::fs::read(config.join("alpacawork/installation.json")).await
    }

    pub async fn connection(workspace: &str) -> io::Result<Vec<u8>> {
        tokio::fs::read(Path::new(workspace).join(".alpacawork/connection.json")).await
    }
}

#[cfg(target_os = "windows")]
mod files {
    use std::path::PathBuf;
    use std::time::Duration;
    use std::{env, io};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub async fn installation() -> io::Result<Vec<u8>> {
        read(&[
            "sh",
            "-c",
            r#"cat -- "${XDG_CONFIG_HOME:-$HOME/.config}/alpacawork/installation.json""#,
        ])
        .await
    }

    pub async fn connection(workspace: &str) -> io::Result<Vec<u8>> {
        read(&[
            "cat",
            "--",
            &format!("{workspace}/.alpacawork/connection.json"),
        ])
        .await
    }

    async fn read(args: &[&str]) -> io::Result<Vec<u8>> {
        let system = env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?;
        let wsl = PathBuf::from(system).join("System32/wsl.exe");
        let mut command = tokio::process::Command::new(wsl);
        command
            .arg("-e")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .kill_on_drop(true);
        let output = tokio::time::timeout(Duration::from_secs(4), command.output())
            .await
            .ok()
            .and_then(Result::ok)
            .filter(|output| output.status.success())
            .ok_or(io::ErrorKind::NotFound)?;
        Ok(output.stdout)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const ROOT: &str = "/home/test/work space";
    const GENERATION: &str = "c4ddde91-3e2b-4fcf-9351-ff18f3d85557";
    const URL: &str = "http://127.0.0.1:48123/";

    async fn record(url: &str, generation: &str) -> Result<LocalRecord, LocalDiscovery> {
        read_record(
            Ok(serde_json::json!({"workspace": ROOT, "service": null})
                .to_string()
                .into_bytes()),
            async |workspace| {
                assert_eq!(workspace, ROOT);
                Ok(
                    serde_json::json!({"url": url, "generation": generation, "publicUrl": null})
                        .to_string()
                        .into_bytes(),
                )
            },
        )
        .await
    }

    #[test]
    fn reads_only_the_installed_workspace_and_a_valid_loopback_record() {
        tauri::async_runtime::block_on(async {
            let current = record(URL, GENERATION)
                .await
                .expect("valid connection record");
            assert_eq!(current.server.workspace, ROOT);
            assert_eq!(current.server.url.as_str(), URL);
            for url in [
                "http://localhost:48123/",
                "https://127.0.0.1:48123/",
                "http://127.0.0.2:48123/",
                "http://127.0.0.1:48123/path",
                "http://127.0.0.1:48123/?query",
                "http://user@127.0.0.1:48123/",
            ] {
                assert!(
                    matches!(record(url, GENERATION).await, Err(LocalDiscovery::Stopped)),
                    "{url}"
                );
            }
            assert!(matches!(
                record(URL, "unknown").await,
                Err(LocalDiscovery::Stopped)
            ));
        });
    }

    #[test]
    fn identity_must_match_both_the_workspace_and_generation() {
        tauri::async_runtime::block_on(async {
            let current = record(URL, GENERATION)
                .await
                .expect("valid connection record");
            let mut identity = Identity {
                generation: GENERATION.into(),
                root: Some(ROOT.into()),
            };
            assert!(current.matches(&identity));
            identity.root = Some("/home/test/other workspace".into());
            assert!(!current.matches(&identity));
            identity.root = Some(ROOT.into());
            identity.generation = "23b87343-cc46-449d-97e2-a16f4639c336".into();
            assert!(!current.matches(&identity));
        });
    }

    #[test]
    fn reports_missing_stopped_and_verified_serving_installations() {
        tauri::async_runtime::block_on(async {
            let unavailable = async |_: Url| Err(IdentityError::Unreachable);
            let live = async |_: Url| {
                Ok(Identity {
                    generation: GENERATION.into(),
                    root: Some(ROOT.into()),
                })
            };
            let installed = async || record(URL, GENERATION).await;
            let missing = discover_with(
                async || {
                    read_record(Err(io::ErrorKind::NotFound.into()), async |_| {
                        panic!("no workspace selected")
                    })
                    .await
                },
                unavailable,
            )
            .await;
            assert!(matches!(missing, LocalDiscovery::NotInstalled));
            let stopped = discover_with(installed, unavailable).await;
            assert!(matches!(stopped, LocalDiscovery::Stopped));
            let serving = discover_with(installed, live).await;
            assert_eq!(
                serde_json::to_value(&serving).expect("serializable status"),
                serde_json::json!({"state": "serving"})
            );
            assert!(
                matches!(serving, LocalDiscovery::Serving { server } if server.url.as_str() == URL)
            );

            let first = Cell::new(true);
            let changed = async || {
                let url = if first.replace(false) {
                    URL
                } else {
                    "http://127.0.0.1:48124/"
                };
                record(url, GENERATION).await
            };
            assert!(matches!(
                discover_with(changed, live).await,
                LocalDiscovery::Stopped
            ));
        });
    }
}
