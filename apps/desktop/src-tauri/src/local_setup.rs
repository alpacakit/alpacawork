//! Bootstrap the local server without taking ownership of its installation.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read};
use std::os::unix::fs::{OpenOptionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use url::Url;

use crate::{connection, report_error};

const SERVER_ARCHIVE: &str = "desktop-server.tgz";
const NODE_ARCHIVE: &str = "desktop-node.tar.gz";
const BACKEND: &str = "bin/backend.mjs";

#[derive(Deserialize)]
struct NodeRuntime<'a> {
    version: &'a str,
    #[serde(borrow)]
    archives: HashMap<&'a str, &'a str>,
}

fn node_platform() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("darwin-arm64")
    } else if cfg!(all(
        target_os = "linux",
        target_arch = "x86_64",
        target_env = "gnu"
    )) {
        Some("linux-x64")
    } else {
        None
    }
}

#[derive(Clone)]
pub struct LocalSetup {
    home: PathBuf,
    installation: PathBuf,
    state: PathBuf,
    resources: Option<PathBuf>,
}

// Read only the paths needed to run the installed backend. The backend checks
// installation identity, workspace selection and service ownership.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallationLaunch {
    node_executable: PathBuf,
    releases: Option<PathBuf>,
}

struct Backend {
    node: PathBuf,
    entry: PathBuf,
}

impl LocalSetup {
    pub fn new(resource_dir: Option<&Path>) -> Option<Self> {
        let home = std::env::home_dir().filter(|path| path.is_absolute())?;
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|path| !path.is_empty())
            .map_or_else(|| home.join(".config"), PathBuf::from);
        Some(Self {
            installation: config.join("alpacawork/installation.json"),
            state: home.join(".local/share/alpacawork/desktop-setup"),
            home,
            resources: resource_dir.map(Path::to_path_buf),
        })
    }

    pub fn supported(&self) -> bool {
        node_platform().is_some()
            && (self.installation.is_file()
                || self.state.join("pending").is_dir()
                || self.resources.as_deref().is_some_and(|path| {
                    path.join(SERVER_ARCHIVE).is_file() && path.join(NODE_ARCHIVE).is_file()
                }))
    }

    fn installation(&self) -> io::Result<Option<InstallationLaunch>> {
        let file = match File::open(&self.installation) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut bytes = Vec::new();
        file.take(16_385).read_to_end(&mut bytes)?;
        if bytes.len() > 16_384 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "the installation record exceeds its size limit",
            ));
        }
        let launch: InstallationLaunch = serde_json::from_slice(&bytes)?;
        if !launch.node_executable.is_absolute()
            || launch
                .releases
                .as_ref()
                .is_some_and(|path| !path.is_absolute())
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "the installation record has relative executable paths",
            ));
        }
        Ok(Some(launch))
    }

    pub fn discover(&self) -> Option<Url> {
        self.installation()
            .ok()
            .flatten()
            .and_then(InstallationLaunch::backend)
            .and_then(|backend| backend.discover(&self.home))
            .or_else(connection::discover_local)
    }

    pub fn connect(&self, language: &str) -> Result<Url, &'static str> {
        if let Some(url) = self.discover() {
            return Ok(url);
        }
        let Some(platform) = node_platform() else {
            return Err("localUnavailable");
        };
        let lock = self.lock()?;
        if let Err(error) = lock.try_lock() {
            return Err(match error {
                TryLockError::WouldBlock => "setupBusy",
                TryLockError::Error(error) => fault("lock desktop setup", &error, "setupInstall"),
            });
        }
        // Recheck after taking the lock. A terminal setup may also be running.
        if let Some(url) = self.discover() {
            return Ok(url);
        }
        let installation = self
            .installation()
            .map_err(|error| fault("inspect local installation", &error, "setupStart"))?;
        let pending = self.state.join("pending");
        let backend = if pending.is_dir() {
            Backend {
                node: pending.join("node").canonicalize().map_err(|error| {
                    fault("find the saved setup Node.js", &error, "setupInstall")
                })?,
                entry: pending
                    .join("prefix/lib/node_modules/alpacawork")
                    .join(BACKEND),
            }
        } else if let Some(installation) = installation {
            return installation
                .backend()
                .ok_or("setupStart")?
                .start(&self.home);
        } else {
            let resources = self.resources.as_deref().ok_or("setupUnavailable")?;
            let server = resources.join(SERVER_ARCHIVE);
            let node_archive = resources.join(NODE_ARCHIVE);
            if !server.is_file() || !node_archive.is_file() {
                return Err("setupUnavailable");
            }
            let node = self.node(&node_archive, platform)?;
            self.stage_server(&server, &node, &pending)?;
            Backend {
                node,
                entry: pending
                    .join("prefix/lib/node_modules/alpacawork")
                    .join(BACKEND),
            }
        };
        let status =
            backend.read::<SetupStatus>(&self.home, &["desktop", "status"], "setupInstall")?;
        let url = match status.status {
            SetupState::New | SetupState::Resume => {
                let result = backend.read::<SetupResult>(
                    &self.home,
                    &["desktop", "setup", "--lang", language],
                    "setupInstall",
                )?;
                result
                    .url
                    .as_deref()
                    .filter(|_| result.installed)
                    .and_then(connection::loopback_origin)
                    .ok_or("setupInstall")?
            }
            SetupState::Installed => self
                .installation()
                .map_err(|error| fault("inspect local installation", &error, "setupStart"))?
                .and_then(InstallationLaunch::backend)
                .ok_or("setupStart")?
                .start(&self.home)?,
        };
        if let Err(error) = fs::remove_dir_all(&pending) {
            report_error("clear completed desktop setup staging", &error);
        }
        Ok(url)
    }

    fn lock(&self) -> Result<File, &'static str> {
        fs::create_dir_all(&self.state)
            .and_then(|()| {
                OpenOptions::new()
                    .create(true)
                    .read(true)
                    .write(true)
                    .truncate(false)
                    .mode(0o600)
                    .open(self.state.join("setup.lock"))
            })
            .map_err(|error| fault("open desktop setup lock", &error, "setupInstall"))
    }

    fn node(&self, archive: &Path, platform: &str) -> Result<PathBuf, &'static str> {
        let manifest: NodeRuntime<'_> =
            serde_json::from_str(include_str!("../../node-runtime.json"))
                .map_err(|error| fault("read Node.js manifest", &error, "setupRuntime"))?;
        let version = manifest.version;
        let digest = manifest.archives.get(platform).ok_or("setupRuntime")?;
        let runtime = self.state.join(format!("node-v{version}-{platform}"));
        let node = runtime.join("bin/node");
        if node.is_file() {
            return Ok(node);
        }
        let stage = tempfile::tempdir_in(&self.state)
            .map_err(|error| fault("prepare Node.js staging", &error, "setupRuntime"))?;
        check_digest(archive, digest)
            .map_err(|error| fault("verify Node.js archive", &error, "setupRuntime"))?;
        let unpacked = stage.path().join("runtime");
        fs::create_dir(&unpacked)
            .map_err(|error| fault("prepare Node.js directory", &error, "setupRuntime"))?;
        guard_command(
            Command::new("/usr/bin/tar")
                .args(["-xzf"])
                .arg(archive)
                .args(["--strip-components", "1", "-C"])
                .arg(&unpacked),
            "extract Node.js",
            "setupRuntime",
        )?;
        fs::rename(&unpacked, &runtime)
            .map_err(|error| fault("publish Node.js runtime", &error, "setupRuntime"))?;
        Ok(node)
    }

    fn stage_server(
        &self,
        archive: &Path,
        node: &Path,
        pending: &Path,
    ) -> Result<(), &'static str> {
        let stage = tempfile::tempdir_in(&self.state)
            .map_err(|error| fault("prepare server staging", &error, "setupInstall"))?;
        let node_dir = node.parent().and_then(Path::parent).ok_or("setupInstall")?;
        let npm = node_dir.join("lib/node_modules/npm/bin/npm-cli.js");
        let mut npm_install = node_command(node);
        npm_install.env_clear().env("HOME", &self.home);
        guard_command(
            npm_install
                .arg(npm)
                .args([
                    "install",
                    "--global",
                    "--offline",
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--userconfig=/dev/null",
                    "--globalconfig=/dev/null",
                    "--prefix",
                ])
                .arg(stage.path().join("prefix"))
                .arg("--cache")
                .arg(stage.path().join("cache"))
                .arg(archive)
                .current_dir(stage.path()),
            "stage bundled server",
            "setupInstall",
        )?;
        // Keep the exact input available if setup is interrupted or the app moves.
        fs::remove_dir_all(stage.path().join("cache"))
            .and_then(|()| symlink(node, stage.path().join("node")))
            .and_then(|()| fs::rename(stage.path(), pending))
            .map_err(|error| fault("preserve server setup inputs", &error, "setupInstall"))?;
        Ok(())
    }
}

impl InstallationLaunch {
    fn backend(self) -> Option<Backend> {
        let entry = self.releases?.join("current").join(BACKEND);
        entry.is_file().then_some(Backend {
            node: self.node_executable,
            entry,
        })
    }
}

fn node_command(node: &Path) -> Command {
    let mut command = Command::new(node);
    command.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
    command
}

impl Backend {
    fn command(&self, home: &Path) -> Command {
        let mut command = node_command(&self.node);
        command.arg(&self.entry).current_dir(home);
        if let Some(path) = connection::local_path() {
            command.env("PATH", path);
        }
        command
    }

    fn discover(&self, home: &Path) -> Option<Url> {
        let result = self
            .command(home)
            .args(["workspace", "url"])
            .output()
            .ok()?;
        result
            .status
            .success()
            .then(|| connection::local_url(&result.stdout))
            .flatten()
    }

    fn start(&self, home: &Path) -> Result<Url, &'static str> {
        guard_command(
            self.command(home).arg("start"),
            "start existing server",
            "setupStart",
        )?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(url) = self.discover(home) {
                return Ok(url);
            }
            if Instant::now() >= deadline {
                return Err("setupStart");
            }
            thread::sleep(Duration::from_millis(250));
        }
    }

    fn read<T: serde::de::DeserializeOwned>(
        &self,
        home: &Path,
        args: &[&str],
        issue: &'static str,
    ) -> Result<T, &'static str> {
        let result = guard_command(self.command(home).args(args), "prepare local server", issue)?;
        serde_json::from_slice(&result.stdout)
            .map_err(|error| fault("read local setup result", &error, issue))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum SetupState {
    New,
    Resume,
    Installed,
}

#[derive(Deserialize)]
struct SetupStatus {
    status: SetupState,
}

#[derive(Deserialize)]
struct SetupResult {
    installed: bool,
    url: Option<String>,
}

fn guard_command(
    command: &mut Command,
    action: &str,
    issue: &'static str,
) -> Result<Output, &'static str> {
    let result = command
        .stdin(Stdio::null())
        .stderr(Stdio::inherit())
        .output()
        .map_err(|error| fault(action, &error, issue))?;
    if !result.status.success() {
        return Err(fault(
            action,
            &io::Error::other(result.status.to_string()),
            issue,
        ));
    }
    Ok(result)
}

fn check_digest(file: &Path, expected: &str) -> io::Result<()> {
    let mut hash = Sha256::new();
    let mut file = File::open(file)?;
    let mut buffer = [0; 8192];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    let mut actual = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(actual, "{byte:02x}").expect("write to string");
    }
    if actual == expected {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "SHA-256 mismatch",
        ))
    }
}

fn fault(action: &str, error: &dyn std::error::Error, issue: &'static str) -> &'static str {
    report_error(action, error);
    issue
}
