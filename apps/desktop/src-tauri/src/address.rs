//! Which web addresses the window may show.

use std::error::Error;
use std::ffi::OsString;
use std::fmt;

use url::Url;

/// Why an address cannot be shown.
#[derive(Debug, PartialEq, Eq)]
pub enum AddressError {
    Empty,
    Invalid(String),
    UnsupportedScheme(String),
    Credentials,
    NotUnicode,
    TooManyArguments,
}

impl fmt::Display for AddressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("enter a web address"),
            Self::Invalid(input) => {
                write!(
                    f,
                    "not a web address: {input} (example: http://127.0.0.1:5173/)"
                )
            }
            Self::UnsupportedScheme(input) => write!(
                f,
                "only addresses that start with http:// or https:// can be opened: {input}"
            ),
            Self::Credentials => f.write_str("enter an address without a username or password"),
            Self::NotUnicode => f.write_str("the address is not valid text"),
            Self::TooManyArguments => f.write_str("give at most one web address"),
        }
    }
}

impl Error for AddressError {}

/// Parses a web address the window may show: an absolute `http` or `https` URL.
///
/// # Errors
///
/// Returns an error for blank input, input that is not a URL, and other schemes such as
/// `file:` or `javascript:`.
pub fn parse(input: &str) -> Result<Url, AddressError> {
    let input = input.trim();
    if input.is_empty() {
        return Err(AddressError::Empty);
    }
    let url = Url::parse(input).map_err(|_| AddressError::Invalid(input.to_owned()))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AddressError::Credentials);
    }
    match url.scheme() {
        "http" | "https" if url.has_host() => Ok(url),
        "http" | "https" => Err(AddressError::Invalid(input.to_owned())),
        _ => Err(AddressError::UnsupportedScheme(input.to_owned())),
    }
}

/// Explicit schemes are authoritative. A bare address tries HTTPS first.
pub fn connection_candidates(input: &str) -> Result<Vec<Url>, AddressError> {
    let input = input.trim();
    if input.is_empty() {
        return Err(AddressError::Empty);
    }
    if input
        .split_once("://")
        .is_some_and(|(prefix, _)| !prefix.contains(['/', '?', '#']))
    {
        return parse(input).map(|url| vec![url]);
    }
    ["https", "http"]
        .into_iter()
        .map(|scheme| parse(&format!("{scheme}://{input}")))
        .collect()
}

/// Reads the optional start address from the command-line arguments after the program name.
///
/// Arguments starting with `-` are options, not addresses, and are skipped: the app takes no
/// options yet, and some systems add their own (macOS can pass `-psn_…`).
///
/// # Errors
///
/// Returns an error when more than one address is given or the address is not usable.
pub fn from_args(args: impl IntoIterator<Item = OsString>) -> Result<Option<Url>, AddressError> {
    let mut args = args
        .into_iter()
        .filter(|arg| !arg.to_string_lossy().starts_with('-'));
    let Some(first) = args.next() else {
        return Ok(None);
    };
    if args.next().is_some() {
        return Err(AddressError::TooManyArguments);
    }
    let first = first.into_string().map_err(|_| AddressError::NotUnicode)?;
    parse(&first).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn accepts_http_and_https_addresses() {
        for input in [
            "http://127.0.0.1:5499/",
            "https://example.com/tasks?id=1",
            "  https://example.com  ",
        ] {
            assert!(parse(input).is_ok(), "{input}");
        }
    }

    #[test]
    fn rejects_addresses_that_are_not_web_pages() {
        assert_eq!(
            parse("https://user:password@example.com/"),
            Err(AddressError::Credentials)
        );
        assert_eq!(parse(" "), Err(AddressError::Empty));
        assert_eq!(
            parse("example.com"),
            Err(AddressError::Invalid("example.com".into()))
        );
        assert_eq!(
            parse("http://"),
            Err(AddressError::Invalid("http://".into()))
        );
        assert_eq!(
            parse("file:///etc/passwd"),
            Err(AddressError::UnsupportedScheme("file:///etc/passwd".into()))
        );
        assert_eq!(
            parse("javascript:alert(1)"),
            Err(AddressError::UnsupportedScheme(
                "javascript:alert(1)".into()
            ))
        );
    }

    #[test]
    fn connection_candidates_prefer_https_only_for_bare_addresses() -> Result<(), AddressError> {
        let candidates = |input| {
            connection_candidates(input)
                .map(|urls| urls.into_iter().map(String::from).collect::<Vec<_>>())
        };
        assert_eq!(
            candidates(" example.test:5499/tasks ")?,
            [
                "https://example.test:5499/tasks",
                "http://example.test:5499/tasks"
            ]
        );
        assert_eq!(
            candidates("http://example.test:5499/")?,
            ["http://example.test:5499/"]
        );
        for input in [
            "",
            "not a host",
            "u:p@example.test",
            "https://u:p@example.test",
            "file:///tmp/x",
        ] {
            assert!(connection_candidates(input).is_err(), "{input}");
        }
        Ok(())
    }

    #[test]
    fn start_address_is_optional_and_single() {
        assert_eq!(from_args(args(&[])), Ok(None));
        assert_eq!(
            from_args(args(&["http://localhost:5499/"])).map(|url| url.map(String::from)),
            Ok(Some("http://localhost:5499/".to_owned()))
        );
        assert_eq!(
            from_args(args(&["-psn_0_12345", "http://localhost:5499/"])).map(|url| url.is_some()),
            Ok(true)
        );
        assert_eq!(
            from_args(args(&["http://a/", "http://b/"])),
            Err(AddressError::TooManyArguments)
        );
    }
}
