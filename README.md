# KneeCare Smart Knee Rehabilitation Monitor

The local workspace offers two explicitly selected data sources. **DEMO** supplies simulated sensor samples and synthetic history. **HARDWARE** reads recent ESP32 packets over HTTP. It starts with an empty hardware history and never falls back to demo samples. This is a single-workstation engineering prototype.

## Start the frontend

Use Node.js 22.18+ and a Node version supported by the installed Vite release. From the project root in PowerShell:

```powershell
npm.cmd ci
npm.cmd run dev
```

Open the local URL printed by Vite, normally `http://localhost:5173`. The dev and preview servers forward `/api` to `http://127.0.0.1:8018`. To isolate test builds, set the Vite process environment variable `KNEECARE_PROXY_TARGET` to the test API origin. For a separately hosted frontend set `VITE_KNEECARE_API_URL` to the backend origin before building. Set `VITE_KNEECARE_DEVICE_ID` to pin polling to one device. Without this variable, the device status shows the most recent device and a running hardware session pins to the device it started with.

## Start the backend

Use Python 3.11+ from the project root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8018
```

Open `http://127.0.0.1:8018/docs` for the interactive API schema. Set these optional variables in the backend terminal before starting:

| Variable | Default | Purpose |
|---|---|---|
| `KNEECARE_DB` | `backend/kneecare.sqlite3` | Persistent SQLite file. The parent folder must exist. |
| `KNEECARE_STALE_SECONDS` | `5` | Maximum age used for connected hardware status. |
| `KNEECARE_CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Allowed browser origins, comma separated. |
| `KNEECARE_TELEMETRY_TOKEN` | Empty | Optional shared telemetry token. Configure it before accepting traffic from the ESP32. |
| `KNEECARE_PLAN_TOKEN` | Empty | Hardware plan changes are disabled while this is empty. When set, the local administrator enters it in the hardware plan editor. |
| `KNEECARE_TELEGRAM_BOT_TOKEN` | Empty | Optional Telegram bot token. Set this only in the backend process environment. |
| `KNEECARE_TELEGRAM_CHAT_ID` | Empty | Optional private Telegram chat ID. Set this only in the backend process environment. |

### Expo monitoring and history

On [Exercise Library](http://127.0.0.1:5178/exercises), choose **View demo** for setup, movement and return. Edit **Session limits**, then select **Use for this session**. The live setup offers **Edit session limits**, **Enable sound / Test beep**, and a start button for the selected exercise. Once started, the recording keeps those settings through finish. See **Progress & Reports → View details → Session limits**. To persist protected Hardware plan settings across sessions, use **Rehabilitation Plan → Edit plan** with the administrator token.

Port 5178 currently listens on laptop loopback. A same-network phone needs a separately authorized LAN bind and a reachable laptop Wi-Fi IPv4 address. Open the laptop address on port 5178 from the phone only after LAN access has been explicitly configured for a trusted network. Optional Telegram notifications do not require opening the dashboard to Wi-Fi clients.

Edit angle and per-channel Load index limits in Rehabilitation Plan. The 25,000 pressure bar is a display scale, and the alerts operate on the full relative Load index. While an alert is active, a valid reading must fall strictly below the limit minus the smaller of half the limit or 3 degrees for angle and 1,000 index units for load.

To enable Telegram, set both Telegram environment variables in the existing backend launch environment, then restart that backend. Open Device & Calibration, enter the administrator token, choose a per-channel cooldown, and select **Enable phone alerts**. Re-enter the token and select **Send test notification**. The dashboard shows whether the provider accepted the request. Check the destination chat for receipt. The open dashboard evaluates alerts during active Hardware sessions, and a browser reload requires enabling phone alerts again. Local monitoring and sound can run without Telegram.

After updating the backend, SQLite creates two additional tables on startup for scoped history cutoffs and phone notification status. Preserve the existing database path and launch settings. In Progress & Reports, export the selected mode with the history date range set to **All history** before clearing. Hardware history requires the administrator token and the confirmation phrase. Physical zero calibration remains in Device & Calibration.

The API includes health, device status, telemetry ingestion, exercises, plans, sessions, session measurements, and events. Sessions and plans are source-scoped. Completed and early-ended sessions contribute their recorded repetitions, while cancellations remain in history and do not contribute to daily totals. Demo sessions can be recorded offline in the browser and uploaded after the backend connects. Browser storage is finite. The application surfaces write failures and retains unsaved data in memory where possible. Session replay retains up to 3,600 samples and 500 events per recording.

## ESP32 setup and telemetry

See the [firmware commissioning guide](firmware/README.md) for the sketch, exact configuration, calibration, current schema, and physical verification. The example request below remains valid for older clients.

1. Put the ESP32 and development PC on the same trusted Wi-Fi network. For ESP32 testing, run the backend with `--host 0.0.0.0 --port 8018` and allow inbound TCP 8018 on the private network. Keep the frontend on the development PC.
2. In firmware, configure Wi-Fi SSID and password, backend URL `http://<PC-LAN-IP>:8018/api/telemetry`, a stable `device_id`, a fresh `boot_id` for each boot, and the firmware version. Synchronize time via SNTP before transmitting. Increment `sequence` within each boot, starting at zero. Use increasing capture timestamps with millisecond precision.
3. Send HTTP POST with `Content-Type: application/json`, a valid `Content-Length`, and `X-KneeCare-Token` matching the backend value when configured. Begin at one packet every 500 ms. The browser polls sequentially at roughly 2 Hz when the backend is available. It reads the latest packet, so intermediate samples can be skipped. Use this path for prototyping and raw inspection. Higher-rate movement capture needs a buffered endpoint or stream.
4. Select **HARDWARE** in **Device & Calibration**. A fresh accepted packet changes the device to connected. After the stale interval, the sensor values become unavailable and demo data remains inactive.

Canonical example with both IMUs reporting unavailable and one readable FSR channel. Replace the example timestamp with the actual capture time.

```json
{
  "device_id": "kneecare-esp32-01",
  "boot_id": "boot-c0a3105e",
  "firmware_version": "0.1.0",
  "sequence": 0,
  "timestamp": "2026-11-29T06:15:30.123Z",
  "source": "HARDWARE",
  "imu_thigh": { "connected": null },
  "imu_shin": { "connected": false },
  "angle": null,
  "fsr": {
    "heel": { "status": "ok", "raw": 123, "voltage_v": 0.015375, "calibration": "uncalibrated" },
    "medial_forefoot": { "status": "missing" },
    "lateral_forefoot": { "status": "invalid" },
    "toe": { "status": "missing" }
  }
}
```

- A connected IMU sends both `accel_m_s2` and `gyro_deg_s`, each an object with numeric `x`, `y`, and `z` components. Use `connected: false` for known disconnection and `null` if status is unavailable.
- FSR `raw` is the signed ADS1115 count. Compute `voltage_v` using the configured ADS1115 gain and ADC conversion. For missing or invalid channels, omit raw and voltage or send null for both. Hardware shares and calibrated force stay unavailable.
- The new firmware withholds `angle` until zero calibration succeeds. Its `relative_sagittal_v1` prototype estimates relative gravity-based pitch from aligned IMUs and uses gyro values to reject movement during calibration. An estimate uses `{"degrees": 45, "algorithm": "relative_sagittal_v1", "validation": "unvalidated"}`. The backend does not calculate angles from the raw vectors. Both IMUs must be connected to accept an angle.
- Expected responses are HTTP `202` accepted, `401` for a wrong telemetry token, `409` for duplicate or out-of-order packets, and `422` for invalid input. A duplicate retry can be discarded. Resetting the sequence requires a new boot ID and a later timestamp.
- HTTP on the LAN is suitable for this isolated engineering test. It transmits tokens in cleartext. The service has no multi-user authentication for session reads or writes. Keep it within your trusted network and use sample data.

### Hardware work remaining

Verify both MPU6050 devices, their mounting and axis alignment, offset and drift correction, and knee estimates against a reference goniometer. Verify the ADS1115 gain and four FSR channels, record unloaded baselines and known-load calibration curves, then validate repeatability. Validate sampling and repetition thresholds on the actual prototype before using counts to review patient movement. The four FSR channels measure external loading signals. Knee-joint force and pain require separate measurement methods.

## Session and repetition logic

The session clock runs **ready → running ⇄ paused → completed**. Completion carries an explicit outcome of target met, ended early, or cancelled. Active elapsed time uses the monotonic browser clock. Pause freezes elapsed and rest time and interrupts a partly completed movement. End freezes the clock and saves the event log and measurements. Navigation within the workspace preserves the session and its clock. Full reload ends the in-memory workflow.

The prototype counter filters incoming angles with an exponential moving average. A movement must remain below the start threshold for at least 200 ms, then stay within the target range for the configured hold duration or 200 ms, whichever is longer, and return below the return threshold for 200 ms. Start is 12° below the lower target and return is 8° below it, floored at 0°. These values and filtering are encapsulated in the counter configuration. A 500 ms minimum refractory period and the configured rest prevent duplicate counts. An unavailable angle, sample gap over 1.8 s, or filtered angle above the ceiling interrupts the movement. Source, assignment, and targets are fixed for an active session.

## Audit and verification

| Confirmed baseline defect | Cause | Correction |
|---|---|---|
| Edge rendered the Vite “Get started” screen | The entry point imported the starter component and stylesheet. The casing differed from the actual `app.tsx` filename. | Restored the KneeCare shell, router, and Tailwind theme in `src/main.tsx`, `src/app.tsx`, and `vite.config.ts`. |
| Production type check failed before bundling | The starter package manifest omitted the existing router, chart, icon, and Tailwind packages. TypeScript also reported the casing conflict. | Restored dependencies in `package.json` and `package-lock.json` and aligned the import path. |
| `npm.cmd test` failed with “Missing script” | The starter manifest omitted the test command. The three existing tests passed via `node --test`. | Restored the script and added workflow and API tests. |

The old interval-based preview, hard-coded overview badges, read-only plan, and lack of telemetry or persistence were confirmed by source inspection. These areas were unreachable from the baseline landing page in Edge. The Exercise Library includes four offline schematic demonstrations. Automatic repetition counting is available for heel slides and seated flexion. Extension and straight-leg raises can be observed in a session.

The replacement paths use `src/session-engine.ts`, `src/live-session.tsx`, `src/records.ts`, `src/workspace.tsx`, `src/hardware.ts`, and `backend/`.

```powershell
npm.cmd test
npm.cmd run build
.\.venv\Scripts\python.exe -m unittest backend.test_api -v
```

`scripts/browser-qa.mjs` accepts an Edge DevTools HTTP URL, frontend base URL with trailing slash, and writable download directory. Run it with a fresh test profile, a fresh local test database, and a token-free test backend. It exercises navigation, viewport sizing, live controls, download output, hardware freshness, and backend persistence.

