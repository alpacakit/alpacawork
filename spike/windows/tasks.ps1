function Show-Exception([System.Management.Automation.ErrorRecord]$Failure) {
    $message = ($Failure | Format-List * -Force | Out-String -Width 400) + $Failure.Exception.ToString()
    foreach ($sensitive in @($secret, $Password)) {
        if ($sensitive) { $message = $message.Replace($sensitive, '[redacted]') }
    }
    Write-Host $message
}

function Invoke-SchedulerCli([string[]]$Arguments) {
    $ErrorActionPreference = 'Continue'
    $output = & schtasks.exe @Arguments 2>&1
    $status = $LASTEXITCODE
    Write-Host "SCHTASKS $($Arguments -join ' ') => $status"
    foreach ($line in $output) { Write-Host ([string]$line) }
    return $status
}

function Show-TaskState([string]$Name) {
    try {
        $task = Get-ScheduledTask -TaskName $Name -ErrorAction Stop
        $info = Get-ScheduledTaskInfo -TaskName $Name -ErrorAction Stop
        Write-Host ('TASK {0} state={1} logonType={2} user={3} lastResult=0x{4:X8} lastRun={5:o}' -f
            $Name, $task.State, $task.Principal.LogonType, $task.Principal.UserId,
            $info.LastTaskResult, $info.LastRunTime)
        foreach ($trigger in $task.Triggers) {
            Write-Host "TRIGGER class=$($trigger.CimClass.CimClassName) user=$($trigger.UserId)"
        }
    } catch {
        Show-Exception $_
    }
}

function New-NodeTaskAction([string]$Directory, [string]$Mode) {
    New-ScheduledTaskAction -Execute $NodeExe -Argument ('"{0}" "{1}" {2}' -f $TreeScript, $Directory, $Mode) -WorkingDirectory $Kit
}

function Write-LogonTaskXml([string]$File, $Action) {
    @"
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>$ExpectedSid</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="OwnUser">
      <UserId>$ExpectedSid</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings><AllowStartOnDemand>true</AllowStartOnDemand></Settings>
  <Actions Context="OwnUser">
    <Exec><Command>$($Action.Execute)</Command><Arguments>$($Action.Arguments)</Arguments><WorkingDirectory>$Kit</WorkingDirectory></Exec>
  </Actions>
</Task>
"@ | Set-Content -LiteralPath $File -Encoding UTF8
}

function Test-LogonTask([string]$Kind) {
    $name = "$Tag-logon-$Kind"
    $dir = Join-Path $Data "logon-$Kind"
    New-Item -ItemType Directory -Path $dir | Out-Null
    $action = New-NodeTaskAction $dir 'plain'
    $usesCli = $Kind -like 'schtasks*'
    Write-Host "BEGIN 2.$Kind account=$Account"
    try {
        if ($Kind -eq 'schtasks') {
            # Runner paths have no spaces, allowing the native command's /TR to be one argument.
            $command = "$($action.Execute) $TreeScript $dir plain"
            $status = Invoke-SchedulerCli @('/Create', '/TN', $name, '/TR', $command,
                '/SC', 'ONLOGON', '/RU', $Account, '/IT', '/RL', 'LIMITED')
            if ($status -ne 0) { return }
        } elseif ($Kind -eq 'schtasks-xml') {
            $xml = Join-Path $dir 'task.xml'
            Write-LogonTaskXml $xml $action
            $status = Invoke-SchedulerCli @('/Create', '/TN', $name, '/XML', $xml)
            if ($status -ne 0) { return }
        } else {
            $trigger = New-ScheduledTaskTrigger -AtLogOn -User $Account
            $principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType Interactive -RunLevel Limited
            Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal |
                Out-Null
            Write-Host "REGISTER successful $name"
        }
        Show-TaskState $name
        if ($usesCli) {
            $null = Invoke-SchedulerCli @('/Run', '/TN', $name)
        } else {
            try {
                Start-ScheduledTask -TaskName $name
                Write-Host "START request accepted $name"
            } catch { Show-Exception $_ }
        }
        $ready = Join-Path $dir 'parent.json'
        for ($i = 0; $i -lt 16 -and -not (Test-Path -LiteralPath $ready); $i++) {
            Start-Sleep -Milliseconds 250
        }
        Write-Host "LOGON task-as-requested actualNodeStart=$(Test-Path -LiteralPath $ready)"
        if (Test-Path -LiteralPath $ready) { Write-Host (Get-Content -LiteralPath $ready -Raw) }
        Show-TaskState $name
        if ($usesCli) {
            $null = Invoke-SchedulerCli @('/End', '/TN', $name)
        } else {
            try {
                Stop-ScheduledTask -TaskName $name
                Write-Host "STOP request accepted $name"
            } catch { Show-Exception $_ }
        }
    } catch {
        Show-Exception $_
    } finally {
        if ($usesCli) {
            $null = Invoke-SchedulerCli @('/Delete', '/TN', $name, '/F')
        } else {
            try {
                Unregister-ScheduledTask -TaskName $name -Confirm:$false
                Write-Host "UNREGISTER successful $name"
            } catch { Show-Exception $_ }
        }
        Write-Host "END 2.$Kind"
    }
}

function Get-LiveTree([string]$Directory) {
    $roles = @('parent', 'child', 'grandchild')
    $limit = (Get-Date).AddSeconds(12)
    do {
        $records = @()
        foreach ($role in $roles) {
            $file = Join-Path $Directory "$role.json"
            if (Test-Path -LiteralPath $file) {
                try { $records += Get-Content -LiteralPath $file -Raw | ConvertFrom-Json }
                catch { break } # A record may currently be getting written.
            }
        }
        if ($records.Count -eq $roles.Count) {
            foreach ($record in $records) {
                $process = Get-Process -Id $record.pid -ErrorAction Stop
                if ($process.Path -ne $NodeExe) { throw "Unexpected process for $($record.role): $($process.Path)" }
                $null = $process.Handle
                [pscustomobject]@{ Process = $process; Record = $record }
            }
            return
        }
        Start-Sleep -Milliseconds 150
    } while ((Get-Date) -lt $limit)
    throw "No complete live process tree at $Directory"
}

function Measure-Tree([string]$Mode, [string]$Launch, [string]$Password) {
    $name = "$Tag-tree-$Launch-$Mode"
    $dir = Join-Path $Data "tree-$Launch-$Mode"
    $entries = @()
    $launcher = $null
    $registered = $false
    $payloadSid = $ExpectedSid
    $payloadAccount = $Account
    if ($Launch -eq 'system') {
        $payloadSid = 'S-1-5-18'
        $payloadAccount = 'SYSTEM'
    }
    Write-Host "BEGIN TREE mode=$Mode launch=$Launch account=$payloadAccount controller=$([Security.Principal.WindowsIdentity]::GetCurrent().Name)"
    New-Item -ItemType Directory -Path $dir | Out-Null
    try {
        $action = New-NodeTaskAction $dir $Mode
        if ($Launch -eq 'direct') {
            $launcher = Start-Process -FilePath $NodeExe -ArgumentList $action.Arguments -WorkingDirectory $Kit -PassThru
        } else {
            $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
            if ($Launch -eq 'password') {
                $registration = @{ TaskName = $name; Action = $action; User = $Account; Password = $Password; RunLevel = 'Limited'; Settings = $settings }
                Register-ScheduledTask @registration | Out-Null
            } else {
                $logonType = if ($Launch -eq 'system') { 'ServiceAccount' } else { 'S4U' }
                $principal = New-ScheduledTaskPrincipal -UserId $payloadAccount -LogonType $logonType -RunLevel Limited
                Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
            }
            $registered = $true
            if ((Invoke-SchedulerCli @('/Run', '/TN', $name)) -ne 0) { throw 'schtasks /Run failed' }
            Show-TaskState $name
        }
        $entries = @(Get-LiveTree $dir)
        if ($entries[0].Record.identity -notmatch [regex]::Escape($payloadSid)) {
            throw "Child Node SID did not match expected SID $payloadSid"
        }
        foreach ($entry in $entries) {
            if ($entry.Process.HasExited) { throw "$($entry.Record.role) exited before the requested operation" }
            Write-Host "BEFORE $($entry.Record | ConvertTo-Json -Compress)"
        }
        if ($Mode -in 'plain', 'detached') {
            if ((Invoke-SchedulerCli @('/End', '/TN', $name)) -ne 0) { throw 'schtasks /End failed' }
        } elseif ($Mode -in 'close', 'close-control') {
            $entries[0].Process.Kill()
            Write-Host "OPERATION parent forced exit pid=$($entries[0].Process.Id)"
        } else {
            New-Item -Path (Join-Path $dir 'terminate') -ItemType File | Out-Null
        }

        Start-Sleep -Seconds 2
        $codes = @()
        foreach ($entry in $entries) {
            $exited = $entry.Process.HasExited
            $exitCode = if ($exited) { $entry.Process.ExitCode } else { $null }
            $codes += $exitCode
            Write-Host "AFTER mode=$Mode launch=$Launch role=$($entry.Record.role) pid=$($entry.Process.Id) exited=$exited exitCode=$exitCode"
        }
        if ($Mode -eq 'terminate' -and @($codes -ne 73).Count -ne 0) {
            Write-Host 'OBSERVATION TerminateJobObject exit code was not observed for every process'
        }
        if ($registered) { Show-TaskState $name }
        New-Item -Path (Join-Path $Data "measured-$Launch-$Mode") -ItemType File | Out-Null
    } catch {
        Show-Exception $_
        if ($registered) { Show-TaskState $name }
    } finally {
        $treeLog = Join-Path $dir 'tree.log'
        if (Test-Path -LiteralPath $treeLog) {
            Get-Content -LiteralPath $treeLog | ForEach-Object { Write-Host "TREE $_" }
        }
        foreach ($entry in $entries) {
            if (-not $entry.Process.HasExited) {
                try { $entry.Process.Kill() } catch { Show-Exception $_ }
            }
            $entry.Process.Dispose()
        }
        if ($launcher -and -not $launcher.HasExited) {
            try { $launcher.Kill() } catch { Show-Exception $_ }
        }
        if ($registered) {
            try { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
            catch { Show-Exception $_ }
        }
        Write-Host "END TREE mode=$Mode launch=$Launch"
    }
}
