//! The desktop app's server preference and local discovery.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;
use std::{env, fs};

use serde::Deserialize;
use url::Url;

use crate::address;

pub struct Connection {
    file: PathBuf,
}

impl Connection {
    pub fn new(config_dir: &Path) -> Self {
        Self {
            file: config_dir.join("server-url"),
        }
    }

    pub fn load(&self) -> io::Result<Option<Url>> {
        match fs::read_to_string(&self.file) {
            Ok(value) => address::parse(&value)
                .map(Some)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn save(&self, url: Option<&Url>) -> io::Result<()> {
        let Some(url) = url else {
            return match fs::remove_file(&self.file) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                result => result,
            };
        };
        let dir = self
            .file
            .parent()
            .expect("the settings file has a directory");
        fs::create_dir_all(dir)?;
        let mut pending = tempfile::NamedTempFile::new_in(dir)?;
        writeln!(pending, "{url}")?;
        pending.as_file().sync_all()?;
        pending.persist(&self.file)?;
        Ok(())
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum Target {
    Local,
    Address(Url),
}

#[derive(Clone, PartialEq, Eq)]
pub struct LocalServer {
    pub url: Url,
    workspace: PathBuf,
}

#[derive(Clone, PartialEq, Eq)]
pub enum Phase {
    Waiting(Target),
    Local {
        server: LocalServer,
        replacement: Option<Url>,
    },
    Manual,
}

/// The bundled page owns initial navigation. After a local connection is open,
/// keep its verified workspace identity so a port change can be recovered.
pub struct ServerConnection {
    phase: Mutex<Phase>,
    http: reqwest::Client,
    loopback: reqwest::Client,
}

impl ServerConnection {
    pub fn new(target: Target) -> reqwest::Result<Self> {
        let client = || {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(3))
        };
        Ok(Self {
            phase: Mutex::new(Phase::Waiting(target)),
            http: client().build()?,
            loopback: client().no_proxy().build()?,
        })
    }

    pub fn phase(&self) -> Phase {
        self.phase.lock().expect("server connection lock").clone()
    }

    pub fn set_phase(&self, phase: Phase) {
        *self.phase.lock().expect("server connection lock") = phase;
    }

    pub async fn identify_local(&self, url: Url) -> Option<LocalServer> {
        #[derive(Deserialize)]
        struct Identity {
            root: PathBuf,
        }
        let url = loopback_origin(url.as_str())?;
        let mut response = self
            .loopback
            .get(url.join("/api/identity").ok()?)
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if body.len() + chunk.len() > 16_384 {
                return None;
            }
            body.extend(chunk);
        }
        let identity: Identity = serde_json::from_slice(&body).ok()?;
        identity.root.is_absolute().then_some(LocalServer {
            url,
            workspace: identity.root,
        })
    }

    pub async fn still_serving(&self, server: &LocalServer) -> bool {
        self.identify_local(server.url.clone())
            .await
            .is_some_and(|current| server.same_workspace(&current))
    }

    pub async fn responds(&self, url: &Url) -> bool {
        // Probe with the same method as a page navigation. Some servers serve
        // GET requests even when a proxy or route rejects HEAD.
        // Only the response headers matter here. The webview owns redirects,
        // authentication, cookies, and rendering.
        // A server on this computer is reached directly, so a configured proxy
        // cannot decide whether the app waits forever.
        let client = if is_loopback(url) {
            &self.loopback
        } else {
            &self.http
        };
        client
            .get(url.clone())
            .send()
            .await
            .is_ok_and(|response| !response.status().is_server_error())
    }
}

impl LocalServer {
    pub fn phase(self) -> Phase {
        Phase::Local {
            server: self,
            replacement: None,
        }
    }

    pub fn same_workspace(&self, other: &Self) -> bool {
        self.workspace == other.workspace
    }

    pub fn with_url(&self, url: Url) -> Self {
        Self {
            url,
            workspace: self.workspace.clone(),
        }
    }
}

/// The backend owns workspace selection and verifies the listener against the
/// record it wrote when the process bound its actual port.
pub fn discover_local() -> Option<Url> {
    let output = local_cli()
        .args(["backend", "workspace", "url"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    local_url(&output.stdout)
}

pub fn local_path() -> Option<std::ffi::OsString> {
    let inherited = env::var_os("PATH").unwrap_or_default();
    // Desktop launchers can omit the user's bin directory from PATH. Ignore
    // relative entries so opening the app in a workspace cannot select its code.
    let mut paths: Vec<_> = env::split_paths(&inherited)
        .filter(|path| path.is_absolute())
        .collect();
    if let Some(home) = env::home_dir() {
        paths.push(home.join(".local/bin"));
    }
    #[cfg(target_os = "macos")]
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    env::join_paths(paths).ok()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn has_local_cli() -> bool {
    use std::os::unix::fs::PermissionsExt;

    local_path().is_some_and(|path| {
        env::split_paths(&path).any(|directory| {
            directory
                .join("alpacawork")
                .metadata()
                .is_ok_and(|metadata| {
                    metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
                })
        })
    })
}

fn local_cli() -> Command {
    let mut command = Command::new("alpacawork");
    if let Some(path) = local_path() {
        command.env("PATH", path);
    } else {
        // A malformed PATH must not restore relative entries.
        command.env("PATH", "");
    }
    command
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceUrl {
    status: String,
    local_url: Option<String>,
}

pub fn local_url(output: &[u8]) -> Option<Url> {
    let result: WorkspaceUrl = serde_json::from_slice(output).ok()?;
    if result.status != "serving" {
        return None;
    }
    loopback_origin(&result.local_url?)
}

pub fn loopback_origin(input: &str) -> Option<Url> {
    let url = address::parse(input).ok()?;
    (url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

/// Whether the address names this computer, which is reached without a proxy.
fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain("localhost")) => true,
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    #[test]
    fn opens_a_server_that_serves_the_page_but_rejects_head()
    -> Result<(), Box<dyn std::error::Error>> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let url = Url::parse(&format!("http://{}/workspace", listener.local_addr()?))?;
        let server = std::thread::spawn(move || -> io::Result<()> {
            let (mut socket, _) = listener.accept()?;
            socket.set_read_timeout(Some(Duration::from_secs(3)))?;
            let mut lines = BufReader::new(&mut socket).lines();
            let request = lines.next().transpose()?.unwrap_or_default();
            for line in lines {
                if line?.is_empty() {
                    break;
                }
            }
            let status = if request.starts_with("GET /workspace ") {
                "200 OK"
            } else {
                "503 Service Unavailable"
            };
            write!(
                socket,
                "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
        });

        let connection = ServerConnection::new(Target::Address(url.clone()))?;
        let responds = tauri::async_runtime::block_on(connection.responds(&url));
        assert!(responds, "the server responds to a page request");
        server.join().expect("test server thread")?;
        Ok(())
    }

    #[test]
    fn clearing_a_saved_address_restores_automatic_discovery() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let config = dir.path().join("config");
        let connection = Connection::new(&config);
        assert_eq!(connection.load()?, None);

        let remote = address::parse("https://work.example/").expect("valid server URL");
        connection.save(Some(&remote))?;
        assert_eq!(Connection::new(&config).load()?, Some(remote));

        connection.save(None)?;
        assert_eq!(Connection::new(&config).load()?, None);
        connection.save(None)?;
        Ok(())
    }

    #[test]
    fn accepts_only_the_live_loopback_origin_reported_by_the_backend() {
        assert_eq!(
            local_url(
                br#"{"status":"serving","localUrl":"http://127.0.0.1:49152/","publicUrl":null}"#
            )
            .as_ref()
            .map(Url::as_str),
            Some("http://127.0.0.1:49152/")
        );
        for output in [
            r#"{"status":"unavailable","localUrl":null}"#,
            r#"{"status":"unverified","localUrl":"http://127.0.0.1:49152/"}"#,
            r#"{"status":"serving","localUrl":"http://work.example:49152/"}"#,
            r#"{"status":"serving","localUrl":"http://127.0.0.1:49152/other"}"#,
            "unexpected output",
        ] {
            assert_eq!(local_url(output.as_bytes()), None);
        }
    }
}
