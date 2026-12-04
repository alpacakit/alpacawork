//! Bootstrap the local server without taking ownership of its installation.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read, Write};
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
const LAST_ERROR: &str = "last-error.log";
const RUN_CLI: &str = include_str!("run-cli.sh");
const LEGACY_DISCOVERY: &str = include_str!("legacy-discovery.mjs");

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
    workspace: PathBuf,
}

struct Backend {
    node: PathBuf,
    entry: PathBuf,
    workspace: Option<PathBuf>,
    error_log: PathBuf,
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
            && (self.has_installation_attempt()
                || self.resources.as_deref().is_some_and(|path| {
                    path.join(SERVER_ARCHIVE).is_file() && path.join(NODE_ARCHIVE).is_file()
                }))
    }

    pub fn has_installation_attempt(&self) -> bool {
        self.installation.is_file() || self.state.join("pending").is_dir()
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
            || !launch.workspace.is_absolute()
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
        let resume = self
            .pending_backend()
            .ok()
            .flatten()
            .is_some_and(|backend| {
                matches!(backend.read_status(&self.home), Ok(SetupState::Resume))
            });
        if resume {
            // A listener can be up before the first installation commits.
            // Leave the setup form available until its journal is complete.
            return None;
        }
        self.find_running()
    }

    fn find_running(&self) -> Option<Url> {
        self.installation()
            .ok()
            .flatten()
            .and_then(|launch| launch.backend(self.state.join(LAST_ERROR)))
            .and_then(|backend| backend.discover(&self.home))
            .or_else(connection::discover_local)
    }

    pub fn connect(&self, language: &str) -> Result<Url, &'static str> {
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
        let pending = self.state.join("pending");
        let (backend, status) = if let Some(backend) = self.pending_backend()? {
            let status = backend.status(&self.home)?;
            (backend, status)
        } else {
            if let Some(url) = self.find_running() {
                return Ok(url);
            }
            if let Some(installation) = self.read_launch()? {
                return installation.start(&self.home);
            }
            let resources = self.resources.as_deref().ok_or("setupUnavailable")?;
            let server = resources.join(SERVER_ARCHIVE);
            let node_archive = resources.join(NODE_ARCHIVE);
            if !server.is_file() || !node_archive.is_file() {
                return Err("setupUnavailable");
            }
            let node = self.node(&node_archive, platform)?;
            self.stage_server(&server, &node, &pending)?;
            let backend = self.pending_backend()?.ok_or("setupInstall")?;
            let status = backend.status(&self.home)?;
            (backend, status)
        };
        let url = match status {
            SetupState::New => match self.find_running() {
                Some(url) => url,
                None => backend.install(&self.home, language)?,
            },
            SetupState::Resume => backend.install(&self.home, language)?,
            SetupState::Installed => match self.find_running() {
                Some(url) => url,
                None => self.read_launch()?.ok_or("setupStart")?.start(&self.home)?,
            },
        };
        if let Err(error) = fs::remove_dir_all(&pending) {
            report_error("clear completed desktop setup staging", &error);
        }
        Ok(url)
    }

    fn read_launch(&self) -> Result<Option<Backend>, &'static str> {
        self.installation()
            .map_err(|error| {
                write_failure(
                    &self.state.join(LAST_ERROR),
                    "Read the local installation record",
                    error.to_string().as_bytes(),
                    "setupStart",
                )
            })?
            .map(|launch| {
                let log = self.state.join(LAST_ERROR);
                launch.backend(log.clone()).ok_or_else(|| write_failure(
                    &log, "Read the installed server",
                    b"The installation record does not identify a readable release. Review the installation in a terminal or use a server URL.",
                    "setupStart",
                ))
            })
            .transpose()
    }

    fn pending_backend(&self) -> Result<Option<Backend>, &'static str> {
        let pending = self.state.join("pending");
        if !pending.is_dir() {
            return Ok(None);
        }
        let node = pending
            .join("node")
            .canonicalize()
            .map_err(|error| fault("find the saved setup Node.js", &error, "setupInstall"))?;
        let entry = pending
            .join("prefix/lib/node_modules/alpacawork")
            .join(BACKEND);
        Ok(Some(Backend {
            node,
            entry,
            workspace: None,
            error_log: self.state.join(LAST_ERROR),
        }))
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
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o755)
            .open(unpacked.join("bin/alpacawork"))
            .and_then(|mut file| file.write_all(RUN_CLI.as_bytes()))
            .map_err(|error| {
                fault(
                    "install CLI beside the bundled Node.js",
                    &error,
                    "setupRuntime",
                )
            })?;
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
        let user_config = stage.path().join("user.npmrc");
        let global_config = stage.path().join("global.npmrc");
        File::create(&user_config)
            .and_then(|_| File::create(&global_config))
            .map_err(|error| fault("isolate npm configuration", &error, "setupInstall"))?;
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
                    "--no-update-notifier",
                    "--userconfig",
                ])
                .arg(user_config)
                .arg("--globalconfig")
                .arg(global_config)
                .arg("--prefix")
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
    fn backend(self, error_log: PathBuf) -> Option<Backend> {
        let entry = self.releases?.join("current").join(BACKEND);
        entry.is_file().then_some(Backend {
            node: self.node_executable,
            entry,
            workspace: Some(self.workspace),
            error_log,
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
        if result.status.success() {
            return connection::local_url(&result.stdout);
        }
        // The published server already reports its identity over loopback, but
        // can predate the command that verifies that identity for local callers.
        let error: serde_json::Value = serde_json::from_slice(&result.stderr).ok()?;
        if error.pointer("/error/code")?.as_str()? != "unknown_command" {
            return None;
        }
        let workspace = self.workspace.as_ref()?;
        let output = node_command(&self.node)
            .current_dir(home)
            .args(["--input-type=module", "-e", LEGACY_DISCOVERY, "--"])
            .arg(workspace)
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| connection::loopback_origin(std::str::from_utf8(&output.stdout).ok()?.trim()))
            .flatten()
    }

    fn start(&self, home: &Path) -> Result<Url, &'static str> {
        checked_output(self.command(home).arg("start")).map_err(|detail| {
            write_failure(
                &self.error_log,
                "Start the existing server",
                detail.as_bytes(),
                "setupStart",
            )
        })?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(url) = self.discover(home) {
                return Ok(url);
            }
            if Instant::now() >= deadline {
                return Err(write_failure(
                    &self.error_log, "Connect to the started server",
                    b"No verified local listener was found. Check the server service logs or use its URL.",
                    "setupStart",
                ));
            }
            thread::sleep(Duration::from_millis(250));
        }
    }

    fn status(&self, home: &Path) -> Result<SetupState, &'static str> {
        self.read_status(home).map_err(|detail| {
            write_failure(
                &self.error_log,
                "Read the desktop setup state",
                detail.as_bytes(),
                "setupInstall",
            )
        })
    }

    fn read_status(&self, home: &Path) -> Result<SetupState, String> {
        let result = checked_output(self.command(home).args(["desktop", "status"]))?;
        serde_json::from_slice::<SetupStatus>(&result.stdout)
            .map(|result| result.status)
            .map_err(|error| error.to_string())
    }

    fn install(&self, home: &Path, language: &str) -> Result<Url, &'static str> {
        let result = self
            .command(home)
            .args(["desktop", "setup", "--lang", language])
            .stdin(Stdio::null())
            .output()
            .map_err(|error| fault("run local setup", &error, "setupInstall"))?;
        let payload: SetupResult = serde_json::from_slice(&result.stdout).map_err(|error| {
            let detail = format!("{error}\n{}", String::from_utf8_lossy(&result.stderr));
            write_failure(
                &self.error_log,
                "Read the server setup result",
                detail.as_bytes(),
                "setupInstall",
            )
        })?;
        if !result.status.success() || !payload.installed {
            return Err(match payload.reason.as_deref() {
                Some("existing_skills") => "setupSkills",
                _ => write_failure(
                    &self.error_log,
                    "Set up the local server",
                    &result.stderr,
                    "setupInstall",
                ),
            });
        }
        payload
            .url
            .as_deref()
            .and_then(connection::loopback_origin)
            .ok_or("setupInstall")
    }
}

fn checked_output(command: &mut Command) -> Result<Output, String> {
    let result = command
        .stdin(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    if result.status.success() {
        Ok(result)
    } else {
        Err(format!(
            "{}\n{}\n{}",
            result.status,
            String::from_utf8_lossy(&result.stderr).trim(),
            String::from_utf8_lossy(&result.stdout).trim()
        ))
    }
}

fn write_failure(path: &Path, action: &str, detail: &[u8], issue: &'static str) -> &'static str {
    let result = (|| {
        let mut log = tempfile::NamedTempFile::new_in(path.parent().expect("log has a parent"))?;
        writeln!(log, "{action}")?;
        log.write_all(detail)?;
        log.persist(path).map_err(io::Error::from)?;
        Ok::<(), io::Error>(())
    })();
    match result {
        Ok(()) => "setupBackend",
        Err(error) => fault(action, &error, issue),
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
    reason: Option<String>,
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
