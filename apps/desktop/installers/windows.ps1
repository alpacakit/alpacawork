# Desktop installer contract:
#   Usage: powershell.exe -File windows.ps1 <language> <installation-path>
#     The arguments, output, exit code and ALPACAWORK_DESKTOP_PACKAGE are those of unix.sh.
# Runs on the Windows PowerShell 5.1 that ships with Windows. Keep this file ASCII: 5.1 reads it in the PC's code page.
param([Parameter(Mandatory)][string]$Language, [Parameter(Mandatory)][string]$Config)
$ErrorActionPreference = 'Stop'
# The output of the commands below, and this script's own, is UTF-8.
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
# An app started from PowerShell 7 passes on its module path, which hides the modules of this version.
$env:PSModulePath = "$PSHOME\Modules"

function Write-Log([string]$Text) { [Console]::Error.WriteLine($Text) }

function Stop-WithCause([string]$Cause) {
    [Console]::Out.WriteLine("fail $Cause")
    exit 1
}

function Enter-Step([string]$Name) {
    [Console]::Out.WriteLine("step $Name")
    Write-Log "`n$Name"
}

# Sends a command's output to the log and returns its exit code. Standard output is for progress lines only.
function Invoke-Logged([string]$File, [string[]]$Arguments) {
    # Windows PowerShell turns each redirected stderr line into an error record, which must not stop the script.
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 1 # A command that can't start sets no exit code of its own.
    & $File @Arguments 2>&1 | ForEach-Object {
        if ($_ -is [Management.Automation.ErrorRecord]) { Write-Log $_.Exception.Message } else { Write-Log $_ }
    }
    $LASTEXITCODE
}

function Assert-Command([string]$File, [string[]]$Arguments) {
    $code = Invoke-Logged $File $Arguments
    if ($code -ne 0) { throw "$File exited with code $code" }
}

function Assert-Space([string]$Path) {
    # Allow room for the downloaded archive, extracted runtime and the npm install.
    $root = [IO.Path]::GetPathRoot($Path)
    if ($root -match '^[a-z]:' -and ([IO.DriveInfo]$root).AvailableFreeSpace -lt 512MB) { Stop-WithCause 'disk' }
}

# Returns the one line a finished step wrote, or nothing.
function Read-Mark([string]$Path) {
    if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path).TrimEnd() }
}

function Write-Mark([string]$Path, [string]$Value) {
    [IO.File]::WriteAllText("$Path.pending", "$Value`n")
    Move-Item -LiteralPath "$Path.pending" -Destination $Path -Force
}

$version = 'v24.24.0'
$archive = "node-$version-win-x64"
$sha256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$system = [Environment]::SystemDirectory
$share = if ($env:XDG_DATA_HOME) { $env:XDG_DATA_HOME } else { "$env:USERPROFILE\.local\share" }
$data = "$share\alpacawork\desktop-node"
$package = if ($env:ALPACAWORK_DESKTOP_PACKAGE) { $env:ALPACAWORK_DESKTOP_PACKAGE } else { 'alpacawork' }

# The recorded Node identifies an installation we can resume, even if setup stopped before writing our
# completion checkpoint. It keeps the Node version it was made with, so continue there when this app
# would download a newer one. Returns the folder of the Node to use, or ends the script when the
# installation was made from a terminal.
function Resolve-Node {
    if (!(Test-Path -LiteralPath $Config)) { return "$data\$archive" }
    $recorded = try { (Get-Content -Raw -Encoding UTF8 -LiteralPath $Config | ConvertFrom-Json).nodeExecutable } catch { Write-Log $_ }
    foreach ($owned in Get-ChildItem -Directory -Path "$data\node-*" -ErrorAction SilentlyContinue) {
        $node = $owned.FullName
        if ((Test-Path -LiteralPath "$node\.package") -and (Test-Path -LiteralPath "$node\node.exe") -and
            $recorded -eq (& "$node\node.exe" -p 'fs.realpathSync.native(process.execPath)')) { return $node }
    }
    Write-Log 'Waiting for an existing alpacawork installation.'
    exit 0
}

$node = Resolve-Node # Check before downloading a runtime for a terminal installation.
Write-Log "`nInstaller started: $(Get-Date -Format o)`nNode in $node"
New-Item -ItemType Directory -Force -Path $data | Out-Null
# A forced stop can leave staging behind. Publish only a verified extraction.
$staging = "$data\.download"
if (Test-Path -LiteralPath $staging) { Remove-Item -Recurse -Force -LiteralPath $staging }
if (!(Test-Path -LiteralPath "$node\node.exe")) {
    Enter-Step 'download'
    Assert-Space $data
    New-Item -ItemType Directory -Path $staging | Out-Null
    # curl.exe and tar.exe can't open a path with characters outside the PC's code page, so give them names in this folder.
    Push-Location -LiteralPath $staging
    try {
        $zip = "$archive.zip"
        $code = Invoke-Logged "$system\curl.exe" @('--fail', '--show-error', '--silent', '--location', '--proto', '=https', '--proto-redir', '=https',
            '--connect-timeout', '15', '--max-time', '300', "https://nodejs.org/dist/$version/$archive.zip", '-o', $zip)
        if ($code -in 5, 6, 7, 18, 22, 28, 35, 47, 51, 52, 55, 56, 60) { Stop-WithCause 'network' }
        if ($code -ne 0) { throw "curl exited with code $code" }
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $sha256) { throw "The downloaded $archive.zip does not match its checksum" }
        Assert-Command "$system\tar.exe" @('-xf', $zip)
        Move-Item -LiteralPath "$staging\$archive" -Destination $node
    } finally {
        Pop-Location
        Remove-Item -Recurse -Force -LiteralPath $staging
    }
}

if (!(Test-Path -LiteralPath "$node\alpacawork.cmd") -or (Read-Mark "$node\.package") -ne $package) {
    $node = Resolve-Node # A terminal setup may have finished during the download.
    Enter-Step 'install'
    Assert-Space $node
    Remove-Item -Force -LiteralPath "$node\.setup-complete" -ErrorAction SilentlyContinue
    $env:Path = "$node;$env:Path"
    Assert-Command "$node\node.exe" @("$node\node_modules\npm\bin\npm-cli.js", 'install', '-g', '--prefix', $node, '--', $package)
    Write-Mark "$node\.package" $package
}

# Check again before setup or start, since npm may have run while terminal setup finished.
$node = Resolve-Node
Enter-Step 'setup'
# The PATH now saved for the user finds AI command-line tools installed after the app was opened.
$env:Path = (@($node) + ('Machine', 'User' | ForEach-Object { [Environment]::GetEnvironmentVariable('Path', $_) }) | Where-Object { $_ }) -join ';'
if (!(Test-Path -LiteralPath $Config) -or (Read-Mark "$node\.setup-complete") -ne $Config) {
    Assert-Command "$node\alpacawork.cmd" @('setup', '--yes', '--lang', $Language, '--no-open')
    Write-Mark "$node\.setup-complete" $Config
} else {
    # Starting the configured service is the final preparation step, just like setup.
    Assert-Command "$node\alpacawork.cmd" @('start')
}
