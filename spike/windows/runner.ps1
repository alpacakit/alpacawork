$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Runner administrator rights are required to provision the temporary local user'
}

$os = Get-CimInstance Win32_OperatingSystem
Write-Host "RUNNER os=$($os.Caption) build=$($os.BuildNumber) image=$env:ImageOS/$env:ImageVersion sha=$env:GITHUB_SHA"
$Tag = 'awsol-' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$Kit = Join-Path ("$env:SystemDrive\") $Tag
$NodeExe = Join-Path $Kit 'node.exe'
$TreeScript = Join-Path $Kit 'tree.cjs'
$windowsPowerShell = Join-Path $PSHOME 'powershell.exe'
$nodeSource = (Get-Command node.exe).Source
$nodeHome = Split-Path -Parent $nodeSource
$userScript = Join-Path $Kit 'user.ps1'
$localUser = $null
$secret = $null
$grantedBatch = $false
$eventLog = 'Microsoft-Windows-TaskScheduler/Operational'
$eventStart = Get-Date
$eventConfig = Get-WinEvent -ListLog $eventLog
. (Join-Path $PSScriptRoot 'tasks.ps1')

function Grant-AccountAccess([string]$Path, [string]$Sid, [string]$Permission) {
    & icacls.exe $Path /grant:r "*${Sid}:(OI)(CI)$Permission" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Could not grant $Permission at $Path" }
}

function Wait-ForUserSuite([System.Diagnostics.Process]$Process, [string]$Task, [string]$Directory) {
    $deadline = (Get-Date).AddSeconds(130)
    $log = Join-Path $Directory 'user.log'
    do {
        if ($Process -and $Process.WaitForExit(500)) { break }
        if ($Task -and (Get-ScheduledTask -TaskName $Task).State -ne 'Running') { break }
        if ($Task) { Start-Sleep -Milliseconds 500 }
    } while ((Get-Date) -lt $deadline)
    if ($Process -and $Process.HasExited) { Write-Host "USER processExit=$($Process.ExitCode)" }
    if ($Task) { Show-TaskState $Task }
    if (Test-Path -LiteralPath $log) {
        Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ }
    }
    if ($Process -and -not $Process.HasExited) {
        Write-Host "USER suite timeout pid=$($Process.Id)"
        $Process.Kill()
        $null = $Process.WaitForExit(5000)
    }
    if ($Task -and (Get-ScheduledTask -TaskName $Task).State -eq 'Running') {
        Stop-ScheduledTask -TaskName $Task
    }
    return (Test-Path -LiteralPath (Join-Path $Directory 'finished'))
}

try {
    if (-not $eventConfig.IsEnabled) {
        & wevtutil.exe sl $eventLog /e:true
        if ($LASTEXITCODE -ne 0) { throw 'Unable to enable Task Scheduler diagnostics' }
    }
    New-Item -Path $Kit -ItemType Directory | Out-Null
    Copy-Item -Path (Join-Path $PSScriptRoot '*.ps1'), (Join-Path $PSScriptRoot '*.cjs') -Destination $Kit
    Copy-Item -LiteralPath $nodeSource -Destination $NodeExe
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'node_modules') -Destination $Kit -Recurse
    Copy-Item -LiteralPath (Join-Path $nodeHome 'node_modules\npm') -Destination (Join-Path $Kit 'node_modules') -Recurse
    & $NodeExe --version
    & $NodeExe (Join-Path $Kit 'node_modules\npm\bin\npm-cli.js') --version

    $secret = 'aA!9-' + [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
    $securePassword = ConvertTo-SecureString -String $secret -AsPlainText -Force
    $localUser = New-LocalUser -Name $Tag -Password $securePassword -Description 'Temporary Windows host spike'
    $ExpectedSid = $localUser.SID.Value
    $Account = "$env:COMPUTERNAME\$Tag"
    $usersGroup = Get-LocalGroup -SID 'S-1-5-32-545'
    $members = Get-LocalGroupMember -Group $usersGroup
    if (-not ($members | Where-Object { $_.SID.Value -eq $ExpectedSid })) {
        Add-LocalGroupMember -Group $usersGroup -Member $localUser
    }
    $adminsGroup = Get-LocalGroup -SID 'S-1-5-32-544'
    $isDirectAdmin = [bool](Get-LocalGroupMember -Group $adminsGroup | Where-Object { $_.SID.Value -eq $ExpectedSid })
    Write-Host "1.provision user=$Account sid=$ExpectedSid directAdministratorMember=$isDirectAdmin"
    Grant-AccountAccess $Kit $ExpectedSid 'RX'
    $Data = Join-Path $Kit 'credential'
    New-Item -Path $Data -ItemType Directory | Out-Null
    Grant-AccountAccess $Data $ExpectedSid 'M'

    $finished = $false
    $psArgs = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $userScript -Data $Data -Tag $Tag -ExpectedSid $ExpectedSid"
    try {
        Write-Host 'USER launch=Start-Process Credential LoadUserProfile'
        $credential = [pscredential]::new($Account, $securePassword)
        $process = Start-Process -FilePath $windowsPowerShell -ArgumentList $psArgs -WorkingDirectory $Kit -Credential $credential -LoadUserProfile -PassThru
        Write-Host "USER pid=$($process.Id)"
        $finished = Wait-ForUserSuite $process '' $Data
    } catch {
        Show-Exception $_
    }

    if (-not $finished) {
        $Data = Join-Path $Kit 'batch'
        New-Item -Path $Data -ItemType Directory | Out-Null
        Grant-AccountAccess $Data $ExpectedSid 'M'
        $bootstrap = "$Tag-bootstrap"
        $psArgs = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $userScript -Data $Data -Tag $Tag -ExpectedSid $ExpectedSid"
        try {
            Write-Host 'USER launch=administrator-registered Password scheduled task'
            $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
            $action = New-ScheduledTaskAction -Execute $windowsPowerShell -Argument $psArgs -WorkingDirectory $Kit
            $registration = @{ TaskName = $bootstrap; Action = $action; User = $Account; Password = $secret; RunLevel = 'Limited'; Settings = $settings }
            Register-ScheduledTask @registration | Out-Null
            Start-ScheduledTask -TaskName $bootstrap
            Start-Sleep -Seconds 1
            $finished = Wait-ForUserSuite $null $bootstrap $Data
        } catch {
            Show-Exception $_
        }
    }

    if ($finished) {
        $tryPassword = $true
        try {
            # Only the disposable user's batch logon right changes. The unmodified
            # account has already run the self-registration trials above.
            . (Join-Path $PSScriptRoot 'batch-right.ps1')
            [SpikeBatchRight]::Set($ExpectedSid, $true)
            $grantedBatch = $true
            Write-Host "BATCH SeBatchLogonRight granted by administrator to $ExpectedSid"
        } catch {
            Show-Exception $_
        }
        foreach ($mode in 'plain', 'detached', 'terminate', 'close', 'close-control') {
            if ($mode -eq 'close-control') {
                if (Test-Path -LiteralPath (Join-Path $Data 'measured-password-close')) {
                    Measure-Tree $mode 'password' $secret
                } elseif (Test-Path -LiteralPath (Join-Path $Data 'measured-system-close')) {
                    Measure-Tree $mode 'system'
                }
                continue
            }
            if (Test-Path -LiteralPath (Join-Path $Data "measured-s4u-$mode")) { continue }
            if ($tryPassword) {
                Write-Host "FALLBACK mode=$mode controller=administrator payload=$Account"
                Measure-Tree $mode 'password' $secret
                if (Test-Path -LiteralPath (Join-Path $Data "measured-password-$mode")) { continue }
                $tryPassword = $false
            }
            Write-Host "FALLBACK mode=$mode controller=administrator payload=SYSTEM"
            Measure-Tree $mode 'system'
        }
    } else {
        Write-Host 'FALLBACK no complete standard-user suite, running an elevated suite'
        $Data = Join-Path $Kit 'elevated'
        New-Item -Path $Data -ItemType Directory | Out-Null
        & $windowsPowerShell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $userScript -Data $Data -Tag $Tag -ExpectedSid $identity.User.Value -AdminFallback
        Get-Content -LiteralPath (Join-Path $Data 'user.log') | ForEach-Object { Write-Host $_ }
        if ($LASTEXITCODE -ne 0) { throw 'Both standard-user and fallback suites stopped early' }
    }
    Write-Host "MEASUREMENT COMPLETE standardUserSuite=$finished"
} finally {
    Get-WinEvent -FilterHashtable @{ LogName = $eventLog; StartTime = $eventStart } -ErrorAction SilentlyContinue |
        Where-Object { $_.Message -like "*$Tag-*" } |
        Sort-Object TimeCreated | ForEach-Object {
            Write-Host ("SCHEDULER EVENT {0} {1:o} {2}" -f $_.Id, $_.TimeCreated, ($_.Message -replace '\s+', ' '))
        }
    if (-not $eventConfig.IsEnabled) { & wevtutil.exe sl $eventLog /e:false }
    Get-ScheduledTask | Where-Object { $_.TaskName -like "$Tag-*" } | ForEach-Object {
        Stop-ScheduledTask -InputObject $_ -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -InputObject $_ -Confirm:$false -ErrorAction Continue
    }
    if ($grantedBatch) {
        try {
            [SpikeBatchRight]::Set($ExpectedSid, $false)
            Write-Host "BATCH SeBatchLogonRight revoked for $ExpectedSid"
        } catch {
            Show-Exception $_
        }
    }
    if ($localUser) {
        Get-CimInstance -ClassName Win32_UserProfile -Filter "SID='$($localUser.SID.Value)'" |
            Remove-CimInstance -ErrorAction Continue
        Remove-LocalUser -SID $localUser.SID -ErrorAction Continue
    }
    if (Test-Path -LiteralPath $Kit) {
        & $nodeSource -e "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 3 })" $Kit
        if ($LASTEXITCODE -ne 0) { Write-Warning "Temporary directory cleanup failed at $Kit" }
    }
}
