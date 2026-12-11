$ErrorActionPreference = 'Stop'

$repoDir = (Get-Location).Path
$nodePath = (Get-Command node.exe).Source
$pwshPath = (Get-Command pwsh.exe -ErrorAction SilentlyContinue)?.Source
if (-not $pwshPath) { $pwshPath = (Get-Command powershell.exe).Source }

Write-Host "[WIN-TEST] Host user: $(& whoami.exe)"
Write-Host "[WIN-TEST] Repo: $repoDir"
Write-Host "[WIN-TEST] Node: $nodePath ($(& $nodePath -v))"

# Ensure Secondary Logon service is running so Start-Process -Credential works.
$seclogon = Get-Service seclogon -ErrorAction SilentlyContinue
if ($seclogon -and $seclogon.Status -ne 'Running') {
  if ($seclogon.StartType -eq 'Disabled') { Set-Service seclogon -StartupType Manual }
  Start-Service seclogon
}

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 18
$rng.GetBytes($bytes)
$plainPass = "Aw!9" + [Convert]::ToBase64String($bytes).Replace('+', 'A').Replace('/', 'b').Replace('=', '9')
Write-Host "::add-mask::$plainPass"
$secPass = ConvertTo-SecureString $plainPass -AsPlainText -Force

$userName = "awstdtest"
$cred = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$userName", $secPass)
$workDir = "C:\aw-win-std-work"

& net.exe user $userName /delete 2>$null | Out-Null

$unlockKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
$origDevMode = (Get-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense

try {
  Write-Host "[WIN-TEST] Creating standard local user '$userName'..."
  $addOut = & net.exe user $userName $plainPass /add /y 2>&1
  if ($LASTEXITCODE -ne 0) { throw "net user /add failed ($LASTEXITCODE): $addOut" }

  if (Test-Path $workDir) { Remove-Item -Recurse -Force $workDir }
  New-Item -ItemType Directory -Path (Join-Path $workDir "tmp") -Force | Out-Null
  & icacls.exe $workDir /grant "${userName}:(OI)(CI)F" /Q | Out-Null
  # Allow standard user read/execute access to the checked-out repository.
  $repoParent = Split-Path -Parent $repoDir
  if ($repoParent) { & icacls.exe $repoParent /grant "${userName}:(RX)" /Q | Out-Null }
  & icacls.exe $repoDir /grant "${userName}:(OI)(CI)RX" /Q | Out-Null

  # Disable Developer Mode during standard-user run so junction tests match normal Windows PCs.
  if ($null -ne $origDevMode) {
    Set-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -Value 0 -Type DWord
    Write-Host "[WIN-TEST] Temporarily set AllowDevelopmentWithoutDevLicense = 0 (was $origDevMode)"
  }

  $innerScript = Join-Path $workDir "run-std.ps1"
  $stdOutFile = Join-Path $workDir "std-stdout.log"
  $stdErrFile = Join-Path $workDir "std-stderr.log"

  @"
`$ErrorActionPreference = 'Stop'
`$env:USERPROFILE = "C:\Users\$userName"
`$env:USERNAME = "$userName"
`$env:APPDATA = "C:\Users\$userName\AppData\Roaming"
`$env:LOCALAPPDATA = "C:\Users\$userName\AppData\Local"
`$env:TEMP = "$workDir\tmp"
`$env:TMP = "$workDir\tmp"
`$env:ALPACAWORK_WIN_EXPECT_STANDARD_USER = "1"
Remove-Item Env:HOME -ErrorAction SilentlyContinue
Write-Host "[STD] whoami: `$(& whoami.exe)"
Set-Location "$repoDir"
& "$nodePath" --test tests/platform-windows-unit.test.ts tests/platform-windows.test.ts
exit `$LASTEXITCODE
"@ | Set-Content -Path $innerScript -Encoding utf8

  Write-Host "[WIN-TEST] Running Windows platform tests as standard user '$userName'..."
  $proc = Start-Process -FilePath $pwshPath `
    -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $innerScript) `
    -Credential $cred `
    -LoadUserProfile `
    -WorkingDirectory $workDir `
    -RedirectStandardOutput $stdOutFile `
    -RedirectStandardError $stdErrFile `
    -Wait `
    -PassThru

  Write-Host "=== Standard user stdout ==="
  if (Test-Path $stdOutFile) { Get-Content -Raw -Encoding utf8 $stdOutFile | Out-Host }
  Write-Host "=== Standard user stderr ==="
  if (Test-Path $stdErrFile) {
    $errText = Get-Content -Raw -Encoding utf8 $stdErrFile
    if ($errText) { $errText | Out-Host }
  }
  if ($proc.ExitCode -ne 0) {
    throw "Standard-user Windows platform test suite failed with exit code $($proc.ExitCode)"
  }

  # Run interactive Task Scheduler lifecycle & zero-window check as runneradmin (interactive session).
  Write-Host "[WIN-TEST] Running interactive Task Scheduler test as current session user..."
  $env:ALPACAWORK_WIN_INTERACTIVE_TASK_TEST = "1"
  & $nodePath --test --test-name-pattern "interactive Task Scheduler" tests/platform-windows.test.ts
  if ($LASTEXITCODE -ne 0) {
    throw "Interactive Task Scheduler test failed with exit code $LASTEXITCODE"
  }
} finally {
  if ($null -ne $origDevMode) {
    Set-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -Value $origDevMode -Type DWord
  }
  & net.exe user $userName /delete 2>$null | Out-Null
  if (Test-Path $workDir) { Remove-Item -Recurse -Force $workDir -ErrorAction SilentlyContinue }
}
