# ESP32 commissioning

The root workspace has no prior Arduino sketch. This firmware targets the DOIT ESP32 DEVKIT V1 with an ESP32-WROOM-32. The duplicate KneeCare workspace was left intact. The original `HTTP -1` cannot be attributed without the original sketch, serial output, and a live board. The previous loopback-only backend launch cannot serve an ESP32 over Wi-Fi. Backend startup now requires a fresh packet before restoring connected status.

## Configure and connect

1. Use `ipconfig` and find the IPv4 address of the Windows adapter on the ESP32's Wi-Fi network. Use a trusted private network without guest/client isolation.
2. From the root, start the frontend and backend in separate PowerShell terminals. For LAN access run:

```powershell
npm.cmd run dev
```

```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 0.0.0.0 --port 8018
```

3. From another device on the same Wi-Fi, open `http://<PC-LAN-IP>:8018/api/health`. A local health response does not establish LAN reachability. If needed, use an elevated PowerShell window to add this scoped rule. Confirm the adapter uses the Private profile first.

```powershell
New-NetFirewallRule -DisplayName "KneeCare ESP32 private LAN" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8018 -RemoteAddress LocalSubnet -Profile Private
```

4. Create the ignored configuration file from the template:

```powershell
Copy-Item firmware/KneeCare/config.example.h firmware/KneeCare/config.local.h
```

Set `ssid`, `password`, `url` (full `http://<PC-LAN-IP>:8018/api/telemetry` URL), `token` (matching `KNEECARE_TELEMETRY_TOKEN` if set), stable `device`, and `adc`. Use `adsAddress` only for ADS1115 wiring. Leave `vibration` false until the driver is verified. Start with the illustrated sign settings, verify the orientation on a bench, and adjust `thighSign`, `shinSign`, and `flexionSign` as necessary. The firmware uses SNTP before sending. Its default time servers are pool.ntp.org and time.nist.gov. The ESP32 never needs the browser admin token.

5. Open `firmware/KneeCare/KneeCare.ino` in Arduino IDE, select **DOIT ESP32 DEVKIT V1** and the actual serial port, then upload. Open Serial Monitor at **115200**. The CLI build target is `esp32:esp32:esp32doit-devkit-v1`.

6. Open the [local dashboard](http://localhost:5173), select **Device & Calibration → HARDWARE**, and check ID, sequence, sample age, and last receipt. Serial should show an IPv4 address, then HTTP 202. Unplug power or leave Wi-Fi and wait roughly five seconds. The page should become stale and clear live sensor values. Reconnect. An accepted fresh packet should restore connected status. A newly started backend also waits for its own first accepted packet.

## Wiring branches

Trace the physical divider outputs before selecting either mode. The repository documents ADS1115 while the supplied history also mentions ADC1 wiring. The actual topology was not observable from the workspace.

| Connection | Configuration |
|---|---|
| Shared I²C | SDA GPIO 21, SCL GPIO 22, common GND and 3.3 V-compatible pullups. Thigh MPU6050 at 0x68 with AD0 low. Shin MPU6050 at 0x69 with AD0 high. |
| Direct ADC1 | Set `adc = direct`. Heel GPIO 32, medial forefoot 33, lateral forefoot 34, toe 35. The input range depends on device calibration and attenuation. Verify voltages with a meter and keep them within pin limits. |
| ADS1115 | Set `adc = ads1115`. Heel AIN0, medial AIN1, lateral AIN2, toe AIN3. Verify the ADDR strap and set `adsAddress`. Firmware uses single-ended conversions with a ±4.096 V PGA scale. The ADC input still must stay within the ADC supply rails. |
| Motor | GPIO 25 drives the verified transistor stage only. Check common ground and flyback protection before enabling. |

For positive loading polarity, connect each FSR from 3.3 V to the divider node and its 10 kΩ resistor from the node to ground. Voltage rises as FSR resistance falls. Use `loadingPolarity = -1` for the inverted divider. A disconnected FSR can resemble an unloaded channel with this circuit. The firmware identifies I²C loss and rail-like saturation where observable, while the operator must verify each divider responds to a known applied load.

## Calibration and thresholds

- Mount both IMUs rigidly in the same sagittal convention, with the local Y axes along the flexion hinge and X/Z in the flexion plane. With both IMUs detected, hold a straight, stationary reference position and send **z**. The sketch collects 60 valid samples and rejects unstable or insufficient data. Use a goniometer on the bench across multiple poses and speeds to check zero, direction, repeatability, and motion errors.
- With all FSRs unloaded and the intended ADC selected, send **f**. The sketch collects 60 four-channel samples and rejects any channel whose window spans more than 0.06 V. Verify each channel responds independently under a repeatable reference load.
- Progress and success or failure appear in Serial Monitor and the live Device page. Calibration is RAM-only. Repeat after boot or remounting. The legacy estimator takes the absolute difference between the current gravity-vector separation and its straight reference. Its sensitivity depends on the hinge orientation relative to gravity.

### Hinge rehearsal

- Place `0x68` just above the joint and `0x69` just below it on the same side of the sleeve. Secure the boards against twisting and leave wire slack. With the default **+Z / +Z** selection, keep both boards' +Z normals parallel to the hinge pin, pointing the same way along it. Orient them so flexion of the lower segment is positive by the right-hand rule. Choose signed axes from **±1 X, ±2 Y, ±3 Z** to match the actual boards.
- At 115200 baud, use `t` and `s` to identify the boards independently. Use `h` to toggle signed projected gyro rates. Rotate the whole straight assembly slowly around the hinge axis. The two rates should track in sign and magnitude. Hold the upper board still and slowly flex. The lower-minus-upper rate should be positive. If both axes track and flexion is negative, reverse both signs.
- Firmware 0.2.6 defaults to hinge mode. Override `KNEECARE_UPPER_AXIS` and `KNEECARE_LOWER_AXIS` in the existing private `config.local.h` if required. Set `KNEECARE_HINGE_GYRO=0` in `compiler.cpp.extra_flags`, or define it as `0` in the local header, to restore legacy mode. With `h` enabled, the angle trace prints the boot ID and accepted sequence for matching the serial raw estimate, zero reference, and final angle to the IMU vectors in the API packet.
- Restart FastAPI with its existing environment before uploading hinge firmware. After boot, send `z` while the worn sleeve or fixture is straight and still. A successful zero averages stationary gyro bias on both boards. The displayed estimate starts at 0° flexion. The new telemetry algorithm is `relative_hinge_gyro_v1`, flagged unvalidated. A missing frame, gyro saturation or a sample gap over 150 ms loses the angle reference and requires another zero.
- This mode integrates gyro rates and can drift. On a rigid protractor fixture, then separately on the sleeve, collect three bends and returns at 0°, 30°, 45°, 60° and 90°. Log reference, estimated degrees and absolute error for each sample. Report mean and maximum absolute error. Lock at 45° and lift, lower and rotate the whole assembly, recording the largest change. Hold still for 30 seconds and record ending minus starting angle. Remount and repeat after a new zero. Confirm advancing sequence, dashboard 0°, alerts and independent FSRs.
- Default engineering examples are **10–45°** for the firmware reference range, **45°** for the upper alert, **0.15 V** per contact channel, and **5 s** for API staleness. Dashboard exercise targets are managed independently in **Rehabilitation Plan** using the configured administrator token. Firmware values are in `config.local.h` and require a rebuild. Adjust `KNEECARE_STALE_SECONDS` in the backend terminal. Angle alerts have a 3° hysteresis, and optional short motor pulses have a 3 s cooldown. These settings are for demonstration.
- Processed FSR voltage is the nonnegative, polarity-adjusted difference from the unloaded baseline after filtering. No known-load curve or absolute force calculation is implemented.

## Telemetry contract

The canonical request is `POST /api/telemetry` with JSON, a Content-Length, and optional `X-KneeCare-Token`. The exact on-wire encoding is in [telemetry.h](KneeCare/telemetry.h) and the validated request model is in [backend/schemas.py](../backend/schemas.py). FastAPI serves the live schema at `/docs`. Successful ingestion returns HTTP 202.

| Field | Contract |
|---|---|
| Identity and time | `device_id`, `boot_id`, `firmware_version`, increasing integer `sequence`, timezone-qualified capture `timestamp`, `source: "HARDWARE"`. |
| IMUs | `imu_thigh` and `imu_shin`, each with `connected`, optional `error`, and, when connected, `accel_m_s2` and `gyro_deg_s` XYZ vectors. |
| Angle | Nullable `angle` with `degrees`, `algorithm: "relative_sagittal_v1"`, and `validation: "unvalidated"`. |
| FSRs | `fsr.heel`, `medial_forefoot`, `lateral_forefoot`, and `toe`, each with `status` and optional `error`. Available readings carry `raw` and `voltage_v`. Baselined readings can also include `calibration`, `baseline_v`, `adjusted_v`, and `contact`. |
| Metadata | Optional `adc`, `diagnostic`, `calibration: {imu, fsr, progress}`, and `alert`. Older clients remain compatible. |
| Fixture protection | `test: true` validates the request and authorizes normally, then acknowledges without updating hardware status or writing device records. |

## Troubleshooting

| Symptom | Check |
|---|---|
| Wi-Fi never connects | Check SSID, password, 2.4 GHz availability, and client isolation. |
| HTTP negative code or timeout | Read the accompanying transport description. Verify the LAN IP, network path, private firewall rule, and server bind address. |
| HTTP 401 / 409 / 422 | Check token / boot sequence and capture time / JSON validation details and clock skew, respectively. |
| Missing sensors | Check grounds, I²C power and pullups, AD0 straps, ADS1115 address, and selected ADC path. |
| Stale status | Check recent HTTP 202 acknowledgements, last receipt, API startup, and device ID filtering. Schema-only fixture packets leave status unchanged. |
| Calibration failed | Hold the reference still and unloaded as applicable, verify missing channels and supply levels, then repeat. |

The API is intended for a trusted private prototype network. LAN HTTP sends the telemetry token in cleartext. The dashboard polls only the latest packet, which can skip intermediate samples. Validate physical wiring, telemetry, timing, angles, and pressure response before using the prototype for measurements.

