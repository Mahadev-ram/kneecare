param([switch]$Upload, [switch]$Monitor, [string]$BusId)
$ErrorActionPreference = 'Stop'
if ($Monitor -and $Upload) { throw 'Run upload and monitoring separately so they never compete for the port.' }
$usb = 'C:\Program Files\usbipd-win\usbipd.exe'
if (!(Test-Path -LiteralPath $usb)) { throw "Missing $usb" }
$json = & $usb state
if ($LASTEXITCODE) { throw 'Cannot read USB sharing state.' }
$matchesFound = @((ConvertFrom-Json ($json -join [Environment]::NewLine)).Devices | Where-Object {
    $_.BusId -and $_.InstanceId -match '^USB\\VID_10C4&PID_EA60\\' -and (!$BusId -or $_.BusId -eq $BusId)
})
if ($matchesFound.Count -ne 1) { throw 'Expected one CP210x (10c4:ea60). Inspect usbipd list and specify -BusId if needed.' }
$device = $matchesFound[0]
$id = $device.BusId
Write-Host "CP210x at $id. Shared: $([bool]$device.PersistedGuid). Attached: $([bool]$device.ClientIPAddress)."
if (!$device.PersistedGuid) { throw "In Administrator PowerShell: & '$usb' bind --busid $id" }
$originalPath = $env:Path
$keeper = $null
try {
    $legacy = 'C: \Users\Mahadev\AppData\Local\Program\Python\Python312\Scripts'
    $env:Path = (($originalPath -split ';') | Where-Object { $_ -ne $legacy }) -join ';'
    $distros = ((& wsl.exe --list --verbose | Out-String) -replace '\x00','')
    if ($LASTEXITCODE -or $distros -notmatch '(?m)^\s*\*?\s*Ubuntu\s+\S+\s+2\s*$') {
        throw 'Ubuntu WSL 2 is unavailable from this Windows account.'
    }
    $keeper = Start-Process wsl.exe -ArgumentList '-d Ubuntu --exec sleep 300' -WindowStyle Hidden -PassThru
    & wsl.exe -d Ubuntu --exec true
    if ($LASTEXITCODE) { throw 'Could not start Ubuntu.' }
    $windowsTools = $PSScriptRoot.Replace([char]92, [char]47)
    $linuxTools = & wsl.exe -d Ubuntu --exec wslpath -a $windowsTools
    if ($LASTEXITCODE -or !$linuxTools) { throw 'Could not resolve the project tools directory in Ubuntu.' }
    if (!$device.ClientIPAddress) {
        & $usb attach --wsl Ubuntu --busid $id
        if ($LASTEXITCODE) { throw "Attach failed for $id. If busy, close the application using COM3 or detach the existing USB/IP session." }
    }
    $ports = @()
    for ($i=0; $i -lt 12 -and !$ports.Count; $i++) {
        $ports = @(& wsl.exe -d Ubuntu --exec bash "$linuxTools/esp32-probe.sh" | Where-Object { $_ -match '^/dev/tty(?:USB|ACM)\d+$' })
        if (!$ports.Count) { Start-Sleep -Milliseconds 500 }
    }
    if ($ports.Count -ne 1) { throw 'Expected one CP210x serial device in Ubuntu. Check usbipd list and lsusb.' }
    $port = $ports[0]
    & wsl.exe -d Ubuntu --exec test -r $port -a -w $port
    if ($LASTEXITCODE) { throw "No read/write access to $port. Check its group with ls -l. For dialout use sudo usermod -aG dialout followed by your Linux username, then reopen Ubuntu." }
    Write-Host "Verified $port with read/write access."
    if ($Upload) {
        & wsl.exe -d Ubuntu --exec bash "$linuxTools/esp32-flash.sh" $port
        if ($LASTEXITCODE) { throw 'Upload failed. If esptool stays at Connecting, hold BOOT and release when writing starts.' }
        Write-Host 'Firmware upload completed.'
    }
    if ($Monitor) {
        $linuxHome = & wsl.exe -d Ubuntu --exec printenv HOME
        if ($LASTEXITCODE -or !$linuxHome) { throw 'Cannot determine the Ubuntu home directory.' }
        & wsl.exe -d Ubuntu --exec "$linuxHome/.local/bin/arduino-cli" monitor --port $port --config baudrate=115200
        if ($LASTEXITCODE) { throw "Serial monitor could not use $port. Close any existing Linux monitor for that port." }
    } else {
        Write-Host "Monitor in Ubuntu: ~/.local/bin/arduino-cli monitor --port $port --config baudrate=115200"
    }
} finally {
    $env:Path = $originalPath
    if ($keeper) { $keeper.Dispose() }
}
