//! The desktop app's saved server address.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use url::Url;

use crate::address;

const DEFAULT_SERVER_URL: &str = "http://127.0.0.1:5499/";

pub struct Connection {
    file: PathBuf,
}

impl Connection {
    pub fn new(config_dir: &Path) -> Self {
        Self {
            file: config_dir.join("server-url"),
        }
    }

    pub fn default_url() -> Url {
        Url::parse(DEFAULT_SERVER_URL).expect("the default server URL is valid")
    }

    pub fn load(&self) -> io::Result<Url> {
        match fs::read_to_string(&self.file) {
            Ok(value) => address::parse(&value)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default_url()),
            Err(error) => Err(error),
        }
    }

    pub fn save(&self, url: &Url) -> io::Result<()> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_loopback_until_a_server_address_is_saved() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let config = dir.path().join("config");
        let connection = Connection::new(&config);
        assert_eq!(connection.load()?.as_str(), DEFAULT_SERVER_URL);

        let remote = address::parse("https://work.example/").expect("valid server URL");
        connection.save(&remote)?;
        assert_eq!(Connection::new(&config).load()?, remote);

        connection.save(&Connection::default_url())?;
        assert_eq!(
            Connection::new(&config).load()?.as_str(),
            DEFAULT_SERVER_URL
        );
        Ok(())
    }
}
