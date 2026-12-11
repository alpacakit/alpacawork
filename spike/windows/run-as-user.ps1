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

  Write-Host "Permissions on Node dir ($nodeDir):"
  & icacls.exe $nodeDir | Out-Host

  $stdOutFile = Join-Path $workDir "suite-stdout.log"
  $stdErrFile = Join-Path $workDir "suite-stderr.log"
  $stdJsonFile = Join-Path $workDir "results-std.json"
  $argString = "`"$runDir\run-suite.mjs`" --work-dir `"$workDir`" --node-dir `"$nodeDir`" --out-json `"$stdJsonFile`""

  Write-Host "`n[DRIVER] Launching Node suite as '$userName' via Start-Process -Credential -LoadUserProfile..."
  $launchedOk = $false
  $exitCode = -1
  try {
    $proc = Start-Process -FilePath $nodePath `
      -ArgumentList $argString `
      -Credential $cred `
      -LoadUserProfile `
      -WorkingDirectory $runDir `
      -RedirectStandardOutput $stdOutFile `
      -RedirectStandardError $stdErrFile `
      -Wait `
      -PassThru
    $exitCode = $proc.ExitCode
    $launchedOk = $true
    Write-Host "[DRIVER] Method A (Start-Process -Credential -LoadUserProfile) completed with exit code: $exitCode"
  } catch {
    Write-Host ("[DRIVER] Method A failed: " + $_.Exception.ToString())
  }

  if (-not $launchedOk) {
    Write-Host "`n[DRIVER] Trying Method B (LogonUserW + LoadUserProfileW + CreateProcessWithTokenW)..."
    Add-Type -TypeDefinition @"
using System;
using System.IO;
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

    public static int Run(string user, string domain, string pass, string exe, string args, string workDir, string outPath, string errPath) {
        IntPtr token;
        if (!LogonUser(user, domain, pass, 2, 0, out token)) {
            throw new Exception("LogonUser failed: " + Marshal.GetLastWin32Error());
        }
        PROFILEINFO pi = new PROFILEINFO();
        pi.dwSize = Marshal.SizeOf(pi);
        pi.lpUserName = user;
        bool profileLoaded = LoadUserProfile(token, ref pi);
        IntPtr env = IntPtr.Zero;
        CreateEnvironmentBlock(out env, token, false);
        try {
            // Wrap via cmd redirection so handles need not be inheritable across token boundary
            string cmdLine = "cmd.exe /d /s /c \"\"" + exe + "\" " + args + " > \"" + outPath + "\" 2> \"" + errPath + "\"\"";
            STARTUPINFO si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(si);
            PROCESS_INFORMATION procInfo;
            int CREATE_UNICODE_ENVIRONMENT = 0x00000400;
            int CREATE_NO_WINDOW = 0x08000000;
            if (!CreateProcessWithTokenW(token, 1, null, cmdLine, CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, env, workDir, ref si, out procInfo)) {
                throw new Exception("CreateProcessWithTokenW failed: " + Marshal.GetLastWin32Error());
            }
            WaitForSingleObject(procInfo.hProcess, 300000);
            uint code;
            GetExitCodeProcess(procInfo.hProcess, out code);
            CloseHandle(procInfo.hThread);
            CloseHandle(procInfo.hProcess);
            return (int)code;
        } finally {
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            if (profileLoaded) UnloadUserProfile(token, pi.hProfile);
            CloseHandle(token);
        }
    }
}
"@
    $exitCode = [UserLauncher]::Run($userName, $env:COMPUTERNAME, $plainPass, $nodePath, $argString, $runDir, $stdOutFile, $stdErrFile)
    $launchedOk = $true
    Write-Host "[DRIVER] Method B completed with exit code: $exitCode"
  }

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

  # Run admin verification (HKU\<SID> hive check) and any Task Scheduler fallbacks
  Write-Host "`n[DRIVER] Running admin verification & fallbacks..."
  & $nodePath "$runDir\run-admin-fallbacks.mjs" $stdJsonFile $adminDir

  if (-not $launchedOk) {
    throw "Failed to launch suite as standard user."
  }
} finally {
  Write-Host "`n[DRIVER] Cleaning up temporary standard user '$userName'..."
  & net.exe user $userName /delete 2>$null | Out-Null
}
