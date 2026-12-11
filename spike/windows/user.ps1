param(
    [Parameter(Mandatory)][string]$Data,
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$ExpectedSid,
    [switch]$AdminFallback
)

$ErrorActionPreference = 'Stop'
$Kit = $PSScriptRoot
$NodeExe = Join-Path $Kit 'node.exe'
$TreeScript = Join-Path $Kit 'tree.cjs'
. (Join-Path $Kit 'tasks.ps1')

function Test-RegistryRun {
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $hive = "Registry::HKEY_USERS\$ExpectedSid\Software\Microsoft\Windows\CurrentVersion\Run"
    $value = "$Tag-registry"
    $fixture = '"{0}" -e "process.exit(0)"' -f $NodeExe
    Write-Host "BEGIN 4.HKCU sid=$ExpectedSid"
    try {
        if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key | Out-Null }
        New-ItemProperty -LiteralPath $key -Name $value -PropertyType String -Value $fixture | Out-Null
        $read = Get-ItemPropertyValue -LiteralPath $key -Name $value
        $ownerHive = Get-ItemPropertyValue -LiteralPath $hive -Name $value
        Write-Host "4.registered value=$value hkcuMatches=$($read -ceq $fixture) ownSidHiveMatches=$($ownerHive -ceq $fixture)"
    } catch {
        Show-Exception $_
    } finally {
        if (Get-ItemProperty -LiteralPath $key -Name $value -ErrorAction SilentlyContinue) {
            Remove-ItemProperty -LiteralPath $key -Name $value
        }
        $present = [bool](Get-ItemProperty -LiteralPath $key -Name $value -ErrorAction SilentlyContinue)
        Write-Host "4.remainsAfterDelete=$present"
    }
}

Start-Transcript -Path (Join-Path $Data 'user.log') | Out-Null
try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $Account = $identity.Name
    $admin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $adminSid = [bool]($identity.Groups | Where-Object Value -eq 'S-1-5-32-544')
    Write-Host "1.identity name=$Account SID=$($identity.User.Value) adminRole=$admin administratorsGroup=$adminSid session=$((Get-Process -Id $PID).SessionId) profile=$env:USERPROFILE"
    & whoami.exe /groups /fo csv /nh | Select-String 'S-1-5-32-544|S-1-5-32-545|S-1-16-' |
        ForEach-Object { Write-Host $_.Line }
    if ($identity.User.Value -ne $ExpectedSid -or (-not $AdminFallback -and ($admin -or $adminSid))) {
        throw 'Unexpected identity: cannot label these measurements as the requested account'
    }
    New-Item -Path (Join-Path $Data 'identity-verified') -ItemType File | Out-Null

    try { Test-RegistryRun } catch { Show-Exception $_ }
    $developerMode = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' -Name AllowDevelopmentWithoutDevLicense -ErrorAction SilentlyContinue
    Write-Host "7.developerMode registry=$developerMode"
    & whoami.exe /priv /fo csv /nh | Select-String 'SeCreateSymbolicLinkPrivilege' |
        ForEach-Object { Write-Host $_.Line }
    & {
        $ErrorActionPreference = 'Continue'
        & $NodeExe (Join-Path $Kit 'probe.cjs') run $Data 2>&1 | ForEach-Object { Write-Host ([string]$_) }
        Write-Host "PROBE exit=$LASTEXITCODE"
    }
    foreach ($kind in 'schtasks', 'schtasks-xml', 'powershell') { Test-LogonTask $kind }
    foreach ($mode in 'terminate', 'close', 'close-control') { Measure-Tree $mode 'direct' }
    foreach ($mode in 'plain', 'detached', 'terminate', 'close') { Measure-Tree $mode 's4u' }
    New-Item -Path (Join-Path $Data 'finished') -ItemType File | Out-Null
} catch {
    Show-Exception $_
    exit 1
} finally {
    Stop-Transcript | Out-Null
}
