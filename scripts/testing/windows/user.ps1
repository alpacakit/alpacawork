param([string]$ExpectedSid, [string]$Data, [string]$Packages)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$env:ALPACAWORK_WINDOWS_TEST_SID = $ExpectedSid
$env:ALPACAWORK_WINDOWS_TEST_ROOT = $Data
$env:ALPACAWORK_WINDOWS_TEST_PACKAGES = $Packages
if ($identity.User.Value -ne $ExpectedSid -or ($identity.Groups.Value -contains 'S-1-5-32-544')) {
    throw 'The Windows platform tests require the temporary standard-user token'
}
$node = Join-Path $PSScriptRoot 'node.exe'
# cmd handles redirection without converting npm or TAP's UTF-8 output to UTF-16.
& cmd.exe /d /c "$node --test --test-timeout=45000 $PSScriptRoot\platform.test.mjs > $Data\tests.log 2>&1"
$code = $LASTEXITCODE
if ($code -ne 0) { exit $code }
& cmd.exe /d /c "$node --test --test-timeout=210000 $PSScriptRoot\standard-setup.test.mjs >> $Data\tests.log 2>&1"
$code = $LASTEXITCODE
if ($code -eq 0) { New-Item -ItemType File -Path "$Data\passed" | Out-Null }
exit $code
