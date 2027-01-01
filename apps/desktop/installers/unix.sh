#!/bin/sh
# Desktop installer contract:
#   Usage: /bin/sh unix.sh <language> <installation-path> <node-folder>
#     <language>          Language passed to `alpacawork setup`.
#     <installation-path> Path to the alpacawork installation record (installation.json).
#     <node-folder>       Folder to keep Node.js and the alpacawork package in.
#   Stdout: progress and error lines only (`step download`, `step install`, `step setup`;
#     `fail network`, `fail disk` when the cause is known).
#   Stderr: diagnostics and command output.
#   Exit code: 0 on success, non-zero on failure (including after printing `fail ...`).
#     An existing installation owned by another installer is left untouched and exits 0.
#   Env: ALPACAWORK_DESKTOP_PACKAGE overrides the `alpacawork` npm package (for tests).
#   Output: do not print a server URL; the caller reads the connection from <installation-path>.
set -eu
umask 077
lang=$1
config=$2
data=$3
exec 3>&1
exec >&2

fail() {
    printf 'fail %s\n' "$1" >&3
    exit 1
}

step() {
    printf 'step %s\n' "$1" >&3
    printf '\n%s\n' "$1"
}

check_space() {
    # Allow room for the downloaded archive, extracted runtime and the npm install.
    available=$(df -Pk "$1" | awk 'NR == 2 { print $4 }')
    if [ -n "$available" ] && [ "$available" -lt 524288 ]; then
        fail disk
    fi
}

version=v24.24.0
case "$(uname -s):$(uname -m)" in
    Darwin:arm64)
        platform=darwin-arm64
        sha256=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
        ;;
    Linux:x86_64)
        platform=linux-x64
        sha256=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937
        ;;
    *)
        echo "No Node.js download for $(uname -s) $(uname -m)"
        exit 1
        ;;
esac

archive=node-${version}-${platform}
node=$data/$archive
package=${ALPACAWORK_DESKTOP_PACKAGE:-alpacawork}

# The recorded Node identifies an installation we can resume, even if setup
# stopped before writing our completion checkpoint. It keeps the Node version it
# was made with, so continue there when this app would download a newer one.
resume_or_leave_installation() {
    if [ ! -e "$config" ] && [ ! -L "$config" ]; then
        return 0
    fi
    for owned in "$data"/node-*; do
        if [ -f "$config" ] && [ -f "$owned/.package" ] && [ -x "$owned/bin/node" ] &&
            "$owned/bin/node" -e '
                const { readFileSync, realpathSync } = require("node:fs");
                const [record, executable] = process.argv.slice(1);
                const { nodeExecutable } = JSON.parse(readFileSync(record, "utf8"));
                process.exitCode = nodeExecutable === realpathSync(executable) ? 0 : 1;
            ' "$config" "$owned/bin/node" 3>&-; then
            node=$owned
            return 0
        fi
    done
    printf '%s\n' 'Waiting for an existing alpacawork installation.'
    exit 0
}

resume_or_leave_installation # Check before downloading a runtime for a terminal installation.
printf '\nInstaller started: %s\nNode in %s\n' "$(date)" "$node"
mkdir -p "$data"
# A forced stop can leave staging behind. Publish only a verified extraction.
staging=$data/.download
if [ -d "$staging" ]; then
    rm -r -- "$staging"
fi
if [ ! -x "$node/bin/node" ]; then
    step download
    check_space "$data"
    mkdir "$staging"
    # Clean up staging on an ordinary failure or a shell exit.
    trap 'rm -r -- "$staging"' EXIT
    trap 'exit 1' HUP INT TERM
    if curl --fail --show-error --silent --location --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 300 \
        "https://nodejs.org/dist/$version/$archive.tar.gz" -o "$staging/$archive.tar.gz" 3>&-; then
        :
    else
        case "$?" in
            5|6|7|18|22|28|35|47|51|52|55|56|60) fail network ;;
            *) exit 1 ;;
        esac
    fi
    # shasum ships with macOS, sha256sum with Linux.
    (
        cd "$staging"
        if [ "$platform" = darwin-arm64 ]; then
            printf '%s  %s\n' "$sha256" "$archive.tar.gz" | shasum -a 256 -c
        else
            printf '%s  %s\n' "$sha256" "$archive.tar.gz" | sha256sum -c
        fi
        tar -xzf "$archive.tar.gz"
        mv "$archive" "$node"
    )
    rm -r -- "$staging"
    trap - EXIT HUP INT TERM
fi

if [ ! -x "$node/bin/alpacawork" ] || [ "$(cat "$node/.package" 2>/dev/null || :)" != "$package" ]; then
    resume_or_leave_installation # A terminal setup may have finished during the download.
    step install
    check_space "$node"
    rm -f -- "$node/.setup-complete"
    PATH="$node/bin:$PATH" "$node/bin/npm" install -g --prefix "$node" -- "$package" 3>&-
    printf '%s\n' "$package" > "$node/.package.pending"
    mv "$node/.package.pending" "$node/.package"
fi

# Check again before setup or start, since npm may have run while terminal setup finished.
resume_or_leave_installation
if [ ! -e "$config" ] || [ "$(cat "$node/.setup-complete" 2>/dev/null || :)" != "$config" ]; then
    step setup
    # Setup uses the login shell's PATH to find the user's AI command-line tools.
    login_path=$("${SHELL:-/bin/sh}" -lc 'printf "%s\n" "$PATH" >&4' 4>&1 >&2 3>&-) || login_path=
    PATH="$node/bin:${login_path:-$PATH}" "$node/bin/alpacawork" setup --yes --lang "$lang" --no-open 3>&-
    printf '%s\n' "$config" > "$node/.setup-complete.pending"
    mv "$node/.setup-complete.pending" "$node/.setup-complete"
else
    # Starting the configured service is the final preparation step, just like setup.
    step setup
    PATH="$node/bin:$PATH" "$node/bin/alpacawork" start 3>&-
fi
