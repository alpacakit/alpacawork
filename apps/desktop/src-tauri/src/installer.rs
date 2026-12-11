//! Installer adapters describe commands. One process runner owns their lifetime and protocol.

use std::sync::Mutex;

use serde::Serialize;
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Adapter {
    MacOs,
    Linux,
    Windows,
    Unsupported,
}

impl Adapter {
    pub fn for_os(os: &str) -> Self {
        match os {
            "macos" => Self::MacOs,
            "linux" => Self::Linux,
            "windows" => Self::Windows,
            _ => Self::Unsupported,
        }
    }

    pub fn script(self) -> Option<&'static str> {
        match self {
            Self::MacOs | Self::Linux => Some("installers/unix.sh"),
            Self::Windows | Self::Unsupported => None,
        }
    }

    fn command(
        self,
        script: &std::path::Path,
        lang: &str,
        log: &std::path::Path,
    ) -> Option<tokio::process::Command> {
        match self {
            Self::MacOs | Self::Linux => {
                let mut command = tokio::process::Command::new("/bin/sh");
                command.arg(script).arg(lang).arg(log);
                Some(command)
            }
            Self::Windows | Self::Unsupported => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Download,
    Install,
    Setup,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Done,
    Cancelled,
    Restart,
    Network,
    Disk,
    Unsupported,
    Other,
}

enum Line {
    Step(Step),
    Final(Outcome),
    Other,
}

impl Line {
    fn parse(line: &str) -> Self {
        match line {
            "step download" => Self::Step(Step::Download),
            "step install" => Self::Step(Step::Install),
            "step setup" => Self::Step(Step::Setup),
            "restart" => Self::Final(Outcome::Restart),
            "fail network" => Self::Final(Outcome::Network),
            "fail disk" => Self::Final(Outcome::Disk),
            "fail unsupported" => Self::Final(Outcome::Unsupported),
            _ => Self::Other,
        }
    }
}

#[derive(Default)]
pub struct Installer {
    active: Mutex<Option<watch::Sender<bool>>>,
}

impl Installer {
    pub fn begin(&self) -> Option<Installation<'_>> {
        let mut active = self.active.lock().expect("installer lock");
        if active.is_some() {
            return None;
        }
        let (sender, cancel) = watch::channel(false);
        *active = Some(sender);
        Some(Installation {
            owner: self,
            cancel,
        })
    }

    pub fn cancel(&self) -> bool {
        self.active
            .lock()
            .expect("installer lock")
            .as_ref()
            .is_some_and(|sender| {
                sender.send_replace(true);
                true
            })
    }
}

pub struct Installation<'a> {
    owner: &'a Installer,
    cancel: watch::Receiver<bool>,
}

impl Drop for Installation<'_> {
    fn drop(&mut self) {
        *self.owner.active.lock().expect("installer lock") = None;
    }
}

impl Installation<'_> {
    pub fn is_cancelled(&self) -> bool {
        *self.cancel.borrow()
    }

    pub async fn run(
        &mut self,
        adapter: Adapter,
        script: &std::path::Path,
        lang: &str,
        log: &std::path::Path,
        progress: impl Fn(Step),
    ) -> std::io::Result<Outcome> {
        use std::io::{BufWriter, Write};
        use std::process::Stdio;
        use tokio::io::{AsyncBufReadExt, BufReader};

        let Some(mut command) = adapter.command(script, lang, log) else {
            return Ok(Outcome::Unsupported);
        };
        if self.is_cancelled() {
            return Ok(Outcome::Cancelled);
        }
        let mut file = open_log(log)?;
        let child_log = file.try_clone()?;
        writeln!(file, "\nLaunching {}", script.display())?;
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(child_log)
            .kill_on_drop(true)
            .spawn()?;
        #[cfg(unix)]
        let mut group = ProcessGroup(
            child
                .id()
                .and_then(|id| i32::try_from(id).ok())
                .and_then(rustix::process::Pid::from_raw),
        );
        let stdout = child.stdout.take().expect("installer stdout pipe");
        let mut stdout = BufReader::new(stdout);
        let mut output = BufWriter::new(file);
        let mut line = Vec::new();
        let mut terminal = None;
        let outcome = loop {
            let bytes = tokio::select! {
                biased;
                _ = self.cancel.wait_for(|cancelled| *cancelled) => break Outcome::Cancelled,
                result = stdout.read_until(b'\n', &mut line) => result?,
            };
            if bytes == 0 {
                let status = tokio::select! {
                    biased;
                    _ = self.cancel.wait_for(|cancelled| *cancelled) => break Outcome::Cancelled,
                    status = child.wait() => status?,
                };
                #[cfg(unix)]
                {
                    group.0 = None;
                }
                break terminal.unwrap_or(if status.success() {
                    Outcome::Done
                } else {
                    Outcome::Other
                });
            }
            match Line::parse(String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n'])) {
                Line::Step(step) => {
                    terminal = None;
                    progress(step);
                }
                Line::Final(outcome) => terminal = Some(outcome),
                Line::Other => output.write_all(&line)?,
            }
            line.clear();
        };
        if outcome == Outcome::Cancelled {
            #[cfg(unix)]
            group.stop();
            child.wait().await?;
        }
        writeln!(output, "Installer result: {outcome:?}")?;
        output.flush()?;
        Ok(outcome)
    }
}

pub fn open_log(log: &std::path::Path) -> std::io::Result<std::fs::File> {
    let parent = log.parent().expect("installer log directory");
    std::fs::create_dir_all(parent)?;
    let mut options = std::fs::OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(log)?;
    // A second app process must not install into the same data directory concurrently.
    file.try_lock().map_err(std::io::Error::from)?;
    Ok(file)
}

#[cfg(unix)]
struct ProcessGroup(Option<rustix::process::Pid>);

#[cfg(unix)]
impl ProcessGroup {
    fn stop(&mut self) {
        use rustix::process::{Signal, kill_process_group};
        if let Some(pid) = self.0.take() {
            let _ = kill_process_group(pid, Signal::KILL);
        }
    }
}

#[cfg(unix)]
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_the_installer_for_each_os() {
        assert_eq!(Adapter::for_os("macos"), Adapter::MacOs);
        assert_eq!(Adapter::for_os("linux"), Adapter::Linux);
        assert_eq!(Adapter::for_os("windows"), Adapter::Windows);
        assert!(Adapter::for_os("windows").script().is_none());
        assert!(Adapter::for_os("freebsd").script().is_none());
    }

    #[test]
    fn recognises_progress_and_explicit_outcomes() {
        assert!(matches!(
            Line::parse("step install"),
            Line::Step(Step::Install)
        ));
        for (line, expected) in [
            ("restart", Outcome::Restart),
            ("fail network", Outcome::Network),
            ("fail disk", Outcome::Disk),
            ("fail unsupported", Outcome::Unsupported),
        ] {
            assert!(matches!(Line::parse(line), Line::Final(outcome) if outcome == expected));
        }
        assert!(matches!(Line::parse("npm error: unsupported"), Line::Other));
    }
}
