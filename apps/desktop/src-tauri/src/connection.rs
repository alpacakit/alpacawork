//! The desktop app's server preference and HTTP connection.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use reqwest::StatusCode;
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalServer {
    pub url: Url,
    pub workspace: String,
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
                .timeout(Duration::from_secs(5))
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

    pub async fn local_identity(&self, url: &Url) -> Result<Identity, IdentityError> {
        fetch_identity(&self.loopback, url, Duration::from_millis(1500)).await
    }

    pub async fn verify_address(&self, input: &str) -> Result<Url, &'static str> {
        let candidates = address::connection_candidates(input).map_err(|_| "invalid")?;
        let mut failure = IdentityError::Unreachable;
        for url in candidates {
            match fetch_identity(self.client(&url), &url, Duration::from_secs(5)).await {
                Ok(_) => return Ok(url),
                Err(IdentityError::NotAlpacawork) => failure = IdentityError::NotAlpacawork,
                Err(IdentityError::Unreachable) => {}
            }
        }
        Err(failure.code())
    }

    fn client(&self, url: &Url) -> &reqwest::Client {
        if is_loopback(url) {
            &self.loopback
        } else {
            &self.http
        }
    }

    pub async fn responds(&self, url: &Url) -> bool {
        // Probe with the same method as a page navigation. Some servers serve
        // GET requests even when a proxy or route rejects HEAD.
        // Only the response headers matter here. The webview owns redirects,
        // authentication, cookies, and rendering.
        // A server on this computer is reached directly, so a configured proxy
        // cannot decide whether the app waits forever.
        self.client(url)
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

#[derive(Debug, PartialEq, Eq)]
pub enum IdentityError {
    Unreachable,
    NotAlpacawork,
}

impl IdentityError {
    fn code(&self) -> &'static str {
        match self {
            Self::Unreachable => "unreachable",
            Self::NotAlpacawork => "notAlpacawork",
        }
    }
}

#[derive(Debug)]
pub struct Identity {
    pub generation: String,
    pub root: Option<String>,
}

async fn fetch_identity(
    client: &reqwest::Client,
    url: &Url,
    timeout: Duration,
) -> Result<Identity, IdentityError> {
    let mut response = client
        .get(
            url.join("/api/identity")
                .expect("an HTTP URL supports relative paths"),
        )
        .timeout(timeout)
        .send()
        .await
        .map_err(|_| IdentityError::Unreachable)?;
    if response.status() != StatusCode::OK {
        return Err(IdentityError::NotAlpacawork);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| IdentityError::Unreachable)?
    {
        if body.len() + chunk.len() > 16_384 {
            return Err(IdentityError::NotAlpacawork);
        }
        body.extend(chunk);
    }
    let body: serde_json::Value =
        serde_json::from_slice(&body).map_err(|_| IdentityError::NotAlpacawork)?;
    let generation = body
        .get("generation")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or(IdentityError::NotAlpacawork)?;
    Ok(Identity {
        generation: generation.to_owned(),
        root: body
            .get("root")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned),
    })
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

    fn reply(listener: &TcpListener, status: &str, body: &str) -> io::Result<()> {
        let (mut socket, _) = listener.accept()?;
        socket.set_read_timeout(Some(Duration::from_secs(3)))?;
        let mut lines = BufReader::new(&mut socket).lines();
        let request = lines.next().transpose()?.unwrap_or_default();
        assert_eq!(request, "GET /api/identity HTTP/1.1");
        for line in lines {
            if line?.is_empty() {
                break;
            }
        }
        write!(
            socket,
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[test]
    fn verifies_a_bare_address_with_http_fallback_and_keeps_the_page_path()
    -> Result<(), Box<dyn std::error::Error>> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let address = listener.local_addr()?;
        let server = std::thread::spawn(move || {
            // The first connection tries HTTPS. This listener only speaks HTTP.
            let (socket, _) = listener.accept()?;
            drop(socket);
            reply(&listener, "200 OK", r#"{"generation":"alive"}"#)
        });
        let connection = ServerConnection::new(Target::Local)?;
        let url = tauri::async_runtime::block_on(
            connection.verify_address(&format!("{address}/tasks?view=1")),
        );
        assert_eq!(
            url.as_ref().map(Url::as_str),
            Ok(format!("http://{address}/tasks?view=1").as_str())
        );
        server.join().expect("test server thread")?;
        Ok(())
    }

    #[test]
    fn distinguishes_invalid_unreachable_and_non_alpacawork_addresses()
    -> Result<(), Box<dyn std::error::Error>> {
        let connection = ServerConnection::new(Target::Local)?;
        let verify = |input: &str| tauri::async_runtime::block_on(connection.verify_address(input));
        assert_eq!(verify("https://user:password@example.test"), Err("invalid"));
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let address = listener.local_addr()?;
        drop(listener);
        assert_eq!(verify(&format!("http://{address}/")), Err("unreachable"));
        for (status, body) in [
            ("404 Not Found", r#"{"generation":"alive"}"#),
            ("200 OK", "hello"),
            ("200 OK", "{}"),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0")?;
            let address = listener.local_addr()?;
            let server = std::thread::spawn(move || reply(&listener, status, body));
            assert_eq!(verify(&format!("http://{address}/")), Err("notAlpacawork"));
            server.join().expect("test server thread")?;
        }
        Ok(())
    }
}
