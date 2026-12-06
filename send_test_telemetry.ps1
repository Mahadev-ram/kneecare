param(
    [string]$Url = "http://127.0.0.1:8018/api/telemetry",
    [int]$Count = 1
)
$ErrorActionPreference = "Stop"
$headers = @{}
if ($env:KNEECARE_TELEMETRY_TOKEN) {
    $headers["X-KneeCare-Token"] = $env:KNEECARE_TELEMETRY_TOKEN
}
$bootId = [guid]::NewGuid().ToString("N")
Write-Host "Sending schema-only test packets. These do not affect hardware status."
for ($sequence = 1; $sequence -le $Count; $sequence++) {
    $packet = @{
        device_id = "kneecare-contract-test"
        boot_id = $bootId
        firmware_version = "fixture"
        sequence = $sequence
        timestamp = [DateTime]::UtcNow.ToString("o")
        source = "HARDWARE"
        test = $true
        imu_thigh = @{ connected = $false }
        imu_shin = @{ connected = $false }
        fsr = @{
            heel = @{ status = "missing" }
            medial_forefoot = @{ status = "missing" }
            lateral_forefoot = @{ status = "missing" }
            toe = @{ status = "missing" }
        }
    }
    $response = Invoke-RestMethod -Uri $Url -Method Post -ContentType "application/json" -Headers $headers -Body ($packet | ConvertTo-Json -Depth 8)
    if (!$response.accepted -or !$response.test) { throw "Expected a schema-only test acknowledgement" }
    Write-Host "Test packet $sequence accepted"
}
