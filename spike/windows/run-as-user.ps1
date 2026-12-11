$ErrorActionPreference = 'Stop'

Write-Host "============================================================================"
Write-Host "[DRIVER] Runner host environment (before creating standard user)"
Write-Host "============================================================================"
Write-Host ("Current user: " + (& whoami.exe))
Write-Host ("OS: " + [System.Environment]::OSVersion.VersionString)
Write-Host ("PSVersion: " + $PSVersionTable.PSVersion)
$nodeCmd = Get-Command node.exe
$nodePath = $nodeCmd.Source
$nodeDir = Split-Path -Parent $nodePath
Write-Host ("Node path: " + $nodePath)
Write-Host ("Node version: " + (& $nodePath -v))
Write-Host ("Session query:")
try { & query.exe session 2>&1 | Out-Host } catch { Write-Host ("query session failed: " + $_.Exception.Message) }

$seclogon = Get-Service seclogon -ErrorAction SilentlyContinue
Write-Host ("seclogon service status (initial): " + ($seclogon.Status) + " / StartType=" + ($seclogon.StartType))
if ($seclogon -and $seclogon.Status -ne 'Running') {
  try {
    if ($seclogon.StartType -eq 'Disabled') {
      Set-Service seclogon -StartupType Manual
    }
    Start-Service seclogon
    $seclogon = Get-Service seclogon
    Write-Host ("seclogon service status (after start): " + $seclogon.Status)
  } catch {
    Write-Host ("Failed to start seclogon: " + $_.Exception.Message)
  }
}

# Generate a random strong ephemeral password without ever echoing it
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 18
$rng.GetBytes($bytes)
$plainPass = "Sp!9" + [Convert]::ToBase64String($bytes).Replace('+', 'A').Replace('/', 'b').Replace('=', '9')
Write-Host "::add-mask::$plainPass"
$secPass = ConvertTo-SecureString $plainPass -AsPlainText -Force

$userName = "stdtester"
$cred = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$userName", $secPass)

# Clean any leftover user
& net.exe user $userName /delete 2>$null | Out-Null

try {
  Write-Host "`n[DRIVER] Creating standard local user '$userName'..."
  $addOut = & net.exe user $userName $plainPass /add /y 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw "net user /add failed with exit code $LASTEXITCODE : $addOut"
  }
  Write-Host "net user /add succeeded."
  Write-Host "Local group Users:"
  & net.exe localgroup Users | Out-Host
  Write-Host "Local group Administrators:"
  & net.exe localgroup Administrators | Out-Host

  $ntAccount = New-Object System.Security.Principal.NTAccount($env:COMPUTERNAME, $userName)
  $stdSid = $ntAccount.Translate([System.Security.Principal.SecurityIdentifier]).Value
  Write-Host "Standard user SID (resolved by driver): $stdSid"

  # Stage spike files in C:\spike-run so standard user has clean permissions
  $runDir = "C:\spike-run"
  $workDir = "C:\spike-work"
  $adminDir = "C:\spike-admin"
  foreach ($d in @($runDir, $workDir, $adminDir)) {
    if (Test-Path $d) { Remove-Item -Recurse -Force $d }
  }
  $sourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  Copy-Item -Recurse -Force $sourceDir $runDir
  New-Item -ItemType Directory -Path $workDir -Force | Out-Null
  New-Item -ItemType Directory -Path $adminDir -Force | Out-Null

  & icacls.exe $runDir /grant "${userName}:(OI)(CI)F" /T /Q | Out-Null
  & icacls.exe $workDir /grant "${userName}:(OI)(CI)F" /Q | Out-Null

  $stdOutFile = Join-Path $workDir "suite-stdout.log"
  $stdErrFile = Join-Path $workDir "suite-stderr.log"
  $stdJsonFile = Join-Path $workDir "results-std.json"
  $argString = "`"$runDir\run-suite.mjs`" --work-dir `"$workDir`" --node-dir `"$nodeDir`" --out-json `"$stdJsonFile`""

  Write-Host "`n[DRIVER] Launching Node suite as '$userName' via Start-Process -Credential -LoadUserProfile..."
  $proc = Start-Process -FilePath $nodePath `
    -ArgumentList $argString `
    -Credential $cred `
    -LoadUserProfile `
    -WorkingDirectory $runDir `
    -RedirectStandardOutput $stdOutFile `
    -RedirectStandardError $stdErrFile `
    -Wait `
    -PassThru
  Write-Host ("[DRIVER] Standard user suite completed with exit code: " + $proc.ExitCode)

  Write-Host "`n============================================================================"
  Write-Host "[DRIVER] STANDARD USER STDOUT ($stdOutFile)"
  Write-Host "============================================================================"
  if (Test-Path $stdOutFile) { Get-Content -Raw -Encoding utf8 $stdOutFile | Out-Host } else { Write-Host "(no stdout file)" }

  Write-Host "`n============================================================================"
  Write-Host "[DRIVER] STANDARD USER STDERR ($stdErrFile)"
  Write-Host "============================================================================"
  if (Test-Path $stdErrFile) {
    $errText = Get-Content -Raw -Encoding utf8 $stdErrFile
    if ($errText) { $errText | Out-Host } else { Write-Host "(empty)" }
  } else {
    Write-Host "(no stderr file)"
  }

  # Verify Item 4 HKCU write actually landed in C:\Users\stdtester\NTUSER.DAT (or live HKU\<SID>)
  Write-Host "`n============================================================================"
  Write-Host "[DRIVER] ITEM 4 HIVE VERIFICATION (stdtester own hive vs runneradmin)"
  Write-Host "============================================================================"
  $stdNtUser = "C:\Users\$userName\NTUSER.DAT"
  Write-Host ("Test-Path C:\Users\$userName\NTUSER.DAT: " + (Test-Path $stdNtUser))
  $hkuDirect = & reg.exe query "HKU\$stdSid\Software\Microsoft\Windows\CurrentVersion\Run" /v AlpacaworkSpikeHiveCheck 2>&1
  if ($LASTEXITCODE -eq 0) {
    Write-Host "Found directly in loaded HKU\$stdSid :"
    $hkuDirect | Out-Host
    & reg.exe delete "HKU\$stdSid\Software\Microsoft\Windows\CurrentVersion\Run" /v AlpacaworkSpikeHiveCheck /f 2>&1 | Out-Null
  } elseif (Test-Path $stdNtUser) {
    Write-Host "HKU\$stdSid unloaded on process exit (expected); loading $stdNtUser to inspect..."
    $loadOut = & reg.exe load "HKU\SpikeVerifyStd" $stdNtUser 2>&1
    Write-Host ("reg load exit=$LASTEXITCODE : " + ($loadOut -join " "))
    if ($LASTEXITCODE -eq 0) {
      $qOut = & reg.exe query "HKU\SpikeVerifyStd\Software\Microsoft\Windows\CurrentVersion\Run" /v AlpacaworkSpikeHiveCheck 2>&1
      Write-Host ("reg query inside C:\Users\$userName\NTUSER.DAT exit=$LASTEXITCODE :")
      $qOut | Out-Host
      & reg.exe delete "HKU\SpikeVerifyStd\Software\Microsoft\Windows\CurrentVersion\Run" /v AlpacaworkSpikeHiveCheck /f 2>&1 | Out-Null
      & reg.exe unload "HKU\SpikeVerifyStd" 2>&1 | Out-Null
    }
  }
  $adminLeakCheck = & reg.exe query "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v AlpacaworkSpikeHiveCheck 2>&1
  Write-Host ("Check runneradmin HKCU for leak (expect exit=1 / not found): exit=$LASTEXITCODE " + ($adminLeakCheck -join " "))

  # Extra Item 7B check: temporarily disable Developer Mode (AllowDevelopmentWithoutDevLicense=0) to match normal Windows PC default
  Write-Host "`n============================================================================"
  Write-Host "[DRIVER] ITEM 7B EXTRA CHECK: Standard user junction vs dir/file symlink with Developer Mode OFF (0)"
  Write-Host "============================================================================"
  $unlockKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
  $origDevMode = (Get-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
  Write-Host "Original AllowDevelopmentWithoutDevLicense: $origDevMode"
  try {
    Set-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -Value 0 -Type DWord
    $devOffOut = Join-Path $workDir "symlink-devoff-stdout.log"
    $devOffErr = Join-Path $workDir "symlink-devoff-stderr.log"
    $probeProc = Start-Process -FilePath $nodePath `
      -ArgumentList "`"$runDir\workers\symlink-probe.mjs`" `"$workDir`"" `
      -Credential $cred `
      -LoadUserProfile `
      -WorkingDirectory $runDir `
      -RedirectStandardOutput $devOffOut `
      -RedirectStandardError $devOffErr `
      -Wait `
      -PassThru
    Write-Host ("symlink-probe exit code: " + $probeProc.ExitCode)
    if (Test-Path $devOffOut) { Get-Content -Raw -Encoding utf8 $devOffOut | Out-Host }
    if (Test-Path $devOffErr) {
      $e = Get-Content -Raw -Encoding utf8 $devOffErr
      if ($e) { Write-Host "stderr:"; $e | Out-Host }
    }
  } finally {
    if ($null -ne $origDevMode) {
      Set-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -Value $origDevMode -Type DWord
      Write-Host "Restored AllowDevelopmentWithoutDevLicense to: $origDevMode"
    }
  }

  # Run admin fallbacks (Item 3 and Item 5B if skipped in standard-user run)
  Write-Host "`n[DRIVER] Running admin fallbacks..."
  & $nodePath "$runDir\run-admin-fallbacks.mjs" $stdJsonFile $adminDir
} finally {
  Write-Host "`n[DRIVER] Cleaning up temporary standard user '$userName'..."
  & net.exe user $userName /delete 2>$null | Out-Null
}
