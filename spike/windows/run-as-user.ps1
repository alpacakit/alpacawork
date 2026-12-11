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

$userName = "stdtester"

# Clean any leftover user
& net.exe user $userName /delete 2>$null | Out-Null

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class UserLauncher {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct PROFILEINFO {
        public int dwSize;
        public int dwFlags;
        public string lpUserName;
        public string lpProfilePath;
        public string lpDefaultPath;
        public string lpServerName;
        public string lpPolicyPath;
        public IntPtr hProfile;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool LogonUser(string lpszUsername, string lpszDomain, string lpszPassword, int dwLogonType, int dwLogonProvider, out IntPtr phToken);

    [DllImport("userenv.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool LoadUserProfile(IntPtr hToken, ref PROFILEINFO lpProfileInfo);

    [DllImport("userenv.dll", SetLastError = true)]
    static extern bool UnloadUserProfile(IntPtr hToken, IntPtr hProfile);

    [DllImport("userenv.dll", SetLastError = true)]
    static extern bool CreateEnvironmentBlock(out IntPtr lpEnvironment, IntPtr hToken, bool bInherit);

    [DllImport("userenv.dll", SetLastError = true)]
    static extern bool DestroyEnvironmentBlock(IntPtr lpEnvironment);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessWithTokenW(IntPtr hToken, int dwLogonFlags, string lpApplicationName, string lpCommandLine, int dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    public static int RunBatch(string user, string domain, string pass, string batchPath, string workDir, Action afterExitWhileProfileLoaded) {
        IntPtr token;
        if (!LogonUser(user, domain, pass, 2 /* LOGON32_LOGON_INTERACTIVE */, 0, out token)) {
            throw new Exception("LogonUser failed: " + Marshal.GetLastWin32Error());
        }
        PROFILEINFO pi = new PROFILEINFO();
        pi.dwSize = Marshal.SizeOf(pi);
        pi.lpUserName = user;
        bool profileLoaded = LoadUserProfile(token, ref pi);
        if (!profileLoaded) {
            int err = Marshal.GetLastWin32Error();
            CloseHandle(token);
            throw new Exception("LoadUserProfile failed: " + err);
        }
        IntPtr env = IntPtr.Zero;
        if (!CreateEnvironmentBlock(out env, token, false)) {
            int err = Marshal.GetLastWin32Error();
            UnloadUserProfile(token, pi.hProfile);
            CloseHandle(token);
            throw new Exception("CreateEnvironmentBlock failed: " + err);
        }
        try {
            string cmdLine = "cmd.exe /d /c \"" + batchPath + "\"";
            STARTUPINFO si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(si);
            PROCESS_INFORMATION procInfo;
            int CREATE_UNICODE_ENVIRONMENT = 0x00000400;
            int CREATE_NO_WINDOW = 0x08000000;
            if (!CreateProcessWithTokenW(token, 1 /* LOGON_WITH_PROFILE */, null, cmdLine, CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, env, workDir, ref si, out procInfo)) {
                throw new Exception("CreateProcessWithTokenW failed: " + Marshal.GetLastWin32Error());
            }
            WaitForSingleObject(procInfo.hProcess, 300000);
            uint code;
            GetExitCodeProcess(procInfo.hProcess, out code);
            CloseHandle(procInfo.hThread);
            CloseHandle(procInfo.hProcess);
            if (afterExitWhileProfileLoaded != null) {
                afterExitWhileProfileLoaded();
            }
            return (int)code;
        } finally {
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            if (profileLoaded) UnloadUserProfile(token, pi.hProfile);
            CloseHandle(token);
        }
    }
}
"@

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

  $invokeBatch = Join-Path $runDir "invoke-suite.cmd"
  $batchContent = @"
@echo off
"$nodePath" "$runDir\run-suite.mjs" --work-dir "$workDir" --node-dir "$nodeDir" --out-json "$stdJsonFile" > "$stdOutFile" 2> "$stdErrFile"
exit /b %ERRORLEVEL%
"@
  Set-Content -Path $invokeBatch -Value $batchContent -Encoding ascii

  Write-Host "`n[DRIVER] Launching Node suite as '$userName' via LogonUserW + LoadUserProfileW + CreateEnvironmentBlock + CreateProcessWithTokenW..."
  $hiveVerifyResult = $null
  $afterCallback = [System.Action]{
    $hkuKey = "HKU\$stdSid\Software\Microsoft\Windows\CurrentVersion\Run"
    $qOut = & reg.exe query $hkuKey /v AlpacaworkSpikeHiveCheck 2>&1
    $qCode = $LASTEXITCODE
    $script:hiveVerifyResult = "exit=$qCode`n" + ($qOut -join "`n")
    if ($qCode -eq 0) {
      & reg.exe delete $hkuKey /v AlpacaworkSpikeHiveCheck /f 2>&1 | Out-Null
    }
  }

  $exitCode = [UserLauncher]::RunBatch($userName, $env:COMPUTERNAME, $plainPass, $invokeBatch, $runDir, $afterCallback)
  Write-Host "[DRIVER] Standard user suite completed with exit code: $exitCode"
  Write-Host "`n[DRIVER] Live HKU\<stdtester-SID>\...\Run\AlpacaworkSpikeHiveCheck verification (while profile loaded):"
  Write-Host $hiveVerifyResult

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

  # Extra Item 7B check: temporarily disable Developer Mode (AllowDevelopmentWithoutDevLicense=0) to match normal Windows PC default
  Write-Host "`n============================================================================"
  Write-Host "[DRIVER] ITEM 7B EXTRA CHECK: Standard user junction vs dir/file symlink with Developer Mode OFF (0)"
  Write-Host "============================================================================"
  $unlockKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
  $origDevMode = (Get-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
  Write-Host "Original AllowDevelopmentWithoutDevLicense: $origDevMode"
  try {
    Set-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -Value 0 -Type DWord
    $devOffBatch = Join-Path $runDir "invoke-symlink-probe.cmd"
    $devOffOut = Join-Path $workDir "symlink-devoff.log"
    Set-Content -Path $devOffBatch -Value "@echo off`r`n`"$nodePath`" `"$runDir\workers\symlink-probe.mjs`" `"$workDir`" > `"$devOffOut`" 2>&1`r`nexit /b %ERRORLEVEL%" -Encoding ascii
    $probeCode = [UserLauncher]::RunBatch($userName, $env:COMPUTERNAME, $plainPass, $devOffBatch, $runDir, $null)
    Write-Host "symlink-probe exit code: $probeCode"
    if (Test-Path $devOffOut) { Get-Content -Raw -Encoding utf8 $devOffOut | Out-Host }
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
