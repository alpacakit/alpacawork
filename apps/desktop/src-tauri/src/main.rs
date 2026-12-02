// Keeps a console window from opening next to the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    match alpacawork_desktop_lib::run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            #[expect(
                clippy::print_stderr,
                reason = "the app failed before a window could show the error"
            )]
            {
                eprintln!("alpacawork-desktop: {error}");
            }
            ExitCode::FAILURE
        }
    }
}
