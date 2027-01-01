param([Parameter(Mandatory)][string]$Packages)

$ErrorActionPreference = 'Stop'
$tag = 'awtest-' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$base = Join-Path "$env:SystemDrive\" $tag
# The fixtures stay beside the kit, so what they install can't find the kit's node_modules.
$kit = Join-Path $base 'kit'
$account = $null
$process = $null
$nodeSource = (Get-Command node.exe).Source

function Grant-Access([string]$path, [string]$permission) {
    & icacls.exe $path /grant:r "*${sid}:(OI)(CI)$permission" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Cannot grant access to $path" }
}

try {
    New-Item -ItemType Directory -Path $base | Out-Null
    # The system drive may grant all authenticated accounts write access below its root.
    & icacls.exe $base /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Cannot create a private fixture directory' }
    New-Item -ItemType Directory -Path $kit | Out-Null
    Copy-Item -Path packages/core/src, packages/core/tsconfig.json, packages/core/package.json, packages/core/vite.windows.config.ts -Destination $kit -Recurse
    Copy-Item -Path "$PSScriptRoot\*.mjs", "$PSScriptRoot\user.ps1" -Destination $kit
    Copy-Item -Path apps/desktop/installers/windows.ps1, apps/desktop/electron/installer.js, apps/desktop/electron/installer-hosts.js -Destination $kit
    & npm.cmd install --prefix $kit --no-audit --no-fund --no-package-lock typescript@5.9.3 @types/node@24.10.0 vite@8.3.3
    if ($LASTEXITCODE -ne 0) { throw 'Cannot install core build dependencies' }
    & $nodeSource "$kit\node_modules\typescript\bin\tsc" -p "$kit\tsconfig.json"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot build core' }
    Push-Location $kit
    try {
        & $nodeSource "$kit\node_modules\vite\bin\vite.js" build --config vite.windows.config.ts
        if ($LASTEXITCODE -ne 0) { throw 'Cannot build the service launcher' }
    } finally { Pop-Location }
    Copy-Item -Path apps/backend/dist -Destination "$kit\backend" -Recurse
    Copy-Item -LiteralPath $nodeSource -Destination "$kit\node.exe"
    Copy-Item -LiteralPath "$(Split-Path -Parent $nodeSource)\node_modules\npm" -Destination "$kit\node_modules\npm" -Recurse
    $userPackages = Join-Path $kit 'packages'
    New-Item -ItemType Directory -Path $userPackages | Out-Null
    $initial = Get-Content -Raw -LiteralPath "$Packages\0.0.1.json" | ConvertFrom-Json
    Copy-Item -LiteralPath "$Packages\0.0.1.json", "$Packages\$($initial.file)" -Destination $userPackages

    $password = ConvertTo-SecureString ('aA!9-' + [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
    $account = New-LocalUser -Name $tag -Password $password -Description 'Temporary Windows platform test user'
    $sid = $account.SID.Value
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if (-not (Get-LocalGroupMember -Group $users | Where-Object { $_.SID.Value -eq $sid })) {
        Add-LocalGroupMember -Group $users -Member $account
    }
    Grant-Access $base 'RX'
    $data = Join-Path $base 'fixtures'
    New-Item -ItemType Directory -Path $data | Out-Null
    Grant-Access $data 'M'
    $userArguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $kit\user.ps1 -ExpectedSid $sid -Data $data -Packages $userPackages"
    $credential = [pscredential]::new("$env:COMPUTERNAME\$tag", $password)
    $process = Start-Process -FilePath "$PSHOME\powershell.exe" -ArgumentList $userArguments -WorkingDirectory $kit `
        -Credential $credential -LoadUserProfile -PassThru
    if (!$process.WaitForExit(400000)) { throw 'Standard-user tests timed out' }
    if (!(Test-Path -LiteralPath "$data\passed")) {
        & quser.exe | Out-Host
        throw 'Windows standard-user tests failed'
    }
    $env:ALPACAWORK_WINDOWS_TEST_ROOT = Join-Path $base 'desktop-fixtures'
    New-Item -ItemType Directory -Path $env:ALPACAWORK_WINDOWS_TEST_ROOT | Out-Null
    & wevtutil.exe sl Microsoft-Windows-TaskScheduler/Operational /e:true
    if ($LASTEXITCODE -ne 0) { throw 'Cannot enable Task Scheduler history' }
    & "$kit\node.exe" --test --test-timeout=210000 "$kit\scheduled.test.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Windows platform tests failed' }
    $env:ALPACAWORK_WINDOWS_TEST_PACKAGES = $Packages
    & $nodeSource --test --test-timeout=540000 "$kit\installed.test.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Windows installed package tests failed' }
    & $nodeSource --test --test-timeout=420000 "$kit\desktop-installer.test.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Windows desktop installer tests failed' }
} finally {
    if ($process -and !$process.HasExited) { $process.Kill(); $null = $process.WaitForExit(5000) }
    if ($data -and (Test-Path -LiteralPath "$data\tests.log")) { Get-Content -Encoding UTF8 -LiteralPath "$data\tests.log" }
    if ($account) { Remove-LocalUser -Name $tag }
    if (Test-Path -LiteralPath $base) { Remove-Item -LiteralPath $base -Force -Recurse }
}
