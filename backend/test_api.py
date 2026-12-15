import os
import tempfile
import unittest
from unittest.mock import Mock, patch
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from .main import create_app


def packet(sequence=10, age=0, boot_id="boot-a"):
    return {
        "device_id": "qa-esp32", "boot_id": boot_id, "firmware_version": "qa-1", "sequence": sequence,
        "timestamp": (datetime.now(timezone.utc) - timedelta(seconds=age)).isoformat(),
        "source": "HARDWARE", "imu_thigh": {"connected": None}, "imu_shin": {"connected": False}, "angle": None,
        "fsr": {
            "heel": {"status": "ok", "raw": 123, "voltage_v": 0.015375},
            "medial_forefoot": {"status": "missing"}, "lateral_forefoot": {"status": "missing"},
            "toe": {"status": "invalid"},
        },
    }


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "test.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.path, stale_seconds=5, telemetry_token="qa", plan_token="editor")))
        self.headers = {"X-KneeCare-Token": "qa"}

    def test_validation_and_connection(self):
        self.assertEqual(self.client.get("/api/health").json(), {"status": "ok"})
        self.assertEqual(self.client.get("/api/device/status").json()["state"], "disconnected")
        data = packet()
        self.assertEqual(self.client.post("/api/telemetry", json=data).status_code, 401)
        self.assertEqual(self.client.post("/api/telemetry", json=data, headers=self.headers).status_code, 202)
        self.assertEqual(self.client.post("/api/telemetry", json=data, headers=self.headers).status_code, 409)
        self.assertEqual(self.client.post("/api/telemetry", json=packet(9), headers=self.headers).status_code, 409)
        self.assertEqual(self.client.post("/api/telemetry", json=packet(0, boot_id="boot-b"), headers=self.headers).status_code, 202)
        status = self.client.get("/api/device/status").json()
        self.assertEqual(status["state"], "connected")
        self.assertEqual(status["packet"]["boot_id"], "boot-b")
        self.assertIsNone(status["packet"]["fsr"]["toe"]["raw"])

    def test_stale_and_invalid_sensor_data(self):
        old = packet(age=10)
        self.assertEqual(self.client.post("/api/telemetry", json=old, headers=self.headers).status_code, 202)
        self.assertEqual(self.client.get("/api/device/status").json()["state"], "stale")
        for patch in [
            {"angle": {"degrees": 30, "algorithm": "relative_sagittal_v1", "validation": "unvalidated"}},
            {"imu_thigh": {"connected": True}}, {"timestamp": "2026-11-29T00:00:00"},
            {"fsr": {"heel": {"status": "ok"}}},
        ]:
            self.assertEqual(self.client.post("/api/telemetry", json={**packet(11), **patch}, headers=self.headers).status_code, 422)
        self.assertEqual(self.client.post("/api/telemetry", json=packet(11, age=-60), headers=self.headers).status_code, 422)

    def test_plan_validation(self):
        assignment = {"id": "extension", "name": "Extension", "min": 40, "max": 60, "reps": 3, "hold": 1, "rest": 0, "instructions": "Demo"}
        good = {"source": "DEMO", "assignments": [assignment]}
        self.assertEqual(self.client.put("/api/plans", json=good).status_code, 200)
        self.assertEqual(self.client.get("/api/plans").json()["assignments"][0]["reps"], 3)
        self.assertEqual(self.client.get("/api/plans?source=HARDWARE").json()["assignments"], [])
        hardware = {**good, "source": "HARDWARE"}
        self.assertEqual(self.client.put("/api/plans", json=hardware).status_code, 403)
        self.assertEqual(self.client.put("/api/plans", json=hardware, headers={"X-KneeCare-Plan-Token": "editor"}).status_code, 200)
        self.assertEqual(self.client.put("/api/plans", json={"source": "DEMO", "assignments": [{**assignment, "reps": -1}]}).status_code, 422)

    def test_session_and_measurements_persist_and_are_source_filtered(self):
        now = datetime.now(timezone.utc).isoformat()
        sample = {"timestamp": now, "angle": 44, "pressure": []}
        event = {"time": now, "severity": "Info", "title": "Session ended", "description": "Ended early", "source": "DEMO"}
        record = {"id": "qa-session", "assignmentId": "slide", "date": now, "exercise": "Heel slide",
                  "completed": 1, "prescribed": 2, "peak": 44, "source": "DEMO", "duration": 5.5,
                  "outcome": "ended early", "measurements": [sample], "events": [event]}
        self.assertEqual(self.client.post("/api/sessions", json={**record, "outcome": "target met"}).status_code, 422)
        for _ in range(2):
            self.assertEqual(self.client.post("/api/sessions", json=record).status_code, 201)
        self.assertEqual(self.client.post("/api/sessions", json={**record, "completed": 0}).status_code, 409)
        with TestClient(create_app(self.path)) as restarted:
            self.assertEqual(restarted.get("/api/sessions?source=HARDWARE").json(), [])
            self.assertEqual(restarted.get("/api/sessions").json()[0]["completed"], 1)
            self.assertEqual(restarted.get("/api/sessions/qa-session/measurements").json()[0]["angle"], 44)
            self.assertEqual(len(restarted.get("/api/events").json()), 1)
            self.assertEqual(restarted.get("/api/sessions/unknown").status_code, 404)



    def test_scoped_history_clear_survives_restart_and_rejects_replay(self):
        now = datetime.now(timezone.utc).isoformat()
        demo = {"id": "demo", "assignmentId": "slide", "date": now, "exercise": "Heel slide",
                "completed": 0, "prescribed": 1, "peak": 42, "source": "DEMO", "duration": 5,
                "outcome": "ended early", "measurements": [], "events": []}
        hardware = {**demo, "id": "hardware", "source": "HARDWARE"}
        for row in (demo, hardware):
            self.assertEqual(self.client.post("/api/sessions", json=row).status_code, 201)
        clear = {"source": "HARDWARE", "confirmation": "CLEAR HARDWARE"}
        route = "/api/history/clear"
        self.assertEqual(self.client.get("/api/history/preview?source=HARDWARE").json()["rom"], 1)
        self.assertEqual(self.client.post(route, json=clear).status_code, 403)
        admin = {"X-KneeCare-Plan-Token": "editor"}
        self.assertEqual(self.client.post(route, json={**clear, "confirmation": ""}, headers=admin).status_code, 422)
        result = self.client.post(route, json=clear, headers=admin)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["sessions"], 1)
        with TestClient(create_app(self.path)) as restarted:
            self.assertEqual(restarted.get("/api/sessions?source=HARDWARE").json(), [])
            self.assertEqual(restarted.get("/api/sessions?source=DEMO").json()[0]["id"], "demo")
            self.assertEqual(restarted.post("/api/sessions", json=hardware).status_code, 410)

        fresh = {**hardware, "id": "second-hardware", "date": datetime.now(timezone.utc).isoformat()}
        self.assertEqual(self.client.post("/api/sessions", json=fresh).status_code, 201)
        all_history = {"source": "ALL", "confirmation": "CLEAR ALL"}
        self.assertEqual(self.client.get("/api/history/preview?source=ALL").json()["sessions"], 2)
        self.assertEqual(self.client.post(route, json=all_history).status_code, 403)
        self.assertEqual(self.client.post(route, json=all_history, headers=admin).json()["sessions"], 2)
        for row in (demo, fresh):
            self.assertEqual(self.client.get("/api/sessions", params={"source": row["source"]}).json(), [])
            self.assertEqual(self.client.post("/api/sessions", json=row).status_code, 410)

    def test_phone_is_opt_in_deduplicated_and_failure_keeps_telemetry_running(self):
        sender = Mock(side_effect=[True, OSError("offline")])
        with patch.dict(os.environ, {"KNEECARE_TELEGRAM_BOT_TOKEN": "mock", "KNEECARE_TELEGRAM_CHAT_ID": "mock"}):
            app = create_app(self.path, plan_token="editor", telemetry_token="qa", send_phone=sender)
        with TestClient(app) as client:
            route = "/api/phone/crossing"
            event = {"session": "run", "boot": "boot", "sequence": 1, "channel": "heel", "value": 8000, "limit": 8000}
            admin = {"X-KneeCare-Plan-Token": "editor"}
            self.assertEqual(client.post(route, json=event).json()["state"], "disabled")
            self.assertEqual(client.put("/api/phone/settings", json={"enabled": True, "cooldown": 0}).status_code, 403)
            key = client.put("/api/phone/settings", json={"enabled": True, "cooldown": 0}, headers=admin).json()["key"]
            self.assertEqual(client.post("/api/phone/test", json={}, headers=admin).status_code, 200)
            capability = {"X-KneeCare-Phone-Key": key}
            self.assertEqual(client.post(route, json=event, headers=capability).status_code, 200)
            self.assertEqual(client.post(route, json=event, headers=capability).json()["state"], "duplicate")
            self.assertEqual(sender.call_count, 2)
            self.assertEqual(client.get("/api/expo").json()["last"], "provider request failed")
            self.assertEqual(client.post("/api/telemetry", json=packet(), headers=self.headers).status_code, 202)

    def test_restart_requires_fresh_telemetry_and_ignores_test_packets(self):
        self.assertEqual(self.client.post("/api/telemetry", json=packet(), headers=self.headers).status_code, 202)
        with TestClient(create_app(self.path)) as restarted:
            status = restarted.get("/api/device/status").json()
            self.assertEqual(status["state"], "stale")
            self.assertIn("API startup", status["reason"])
            self.assertEqual(status["packet"]["sequence"], 10)
            self.assertIsNotNone(status["last_seen"])
            test = {**packet(11), "test": True}
            self.assertEqual(restarted.post("/api/telemetry", json=test).json(), {"accepted": True, "test": True})
            self.assertEqual(restarted.get("/api/device/status").json()["state"], "stale")
            self.assertEqual(restarted.post("/api/telemetry", json=packet(11)).status_code, 202)
            self.assertEqual(restarted.get("/api/device/status").json()["state"], "connected")

    def test_calibration_validation(self):
        vector = {"x": 0, "y": 0, "z": 9.8}
        imu = {"connected": True, "accel_m_s2": vector, "gyro_deg_s": vector}
        good = {**packet(), "imu_thigh": imu, "imu_shin": imu,
                "angle": {"degrees": 30, "algorithm": "relative_sagittal_v1", "validation": "unvalidated"},
                "calibration": {"imu": "calibrated", "fsr": "uncalibrated", "progress": 100}}
        self.assertEqual(self.client.post("/api/telemetry", json=good, headers=self.headers).status_code, 202)
        for sequence, algorithm in enumerate(("relative_gravity_dot_v1", "relative_hinge_gyro_v1"), 30):
            updated = {**good, **packet(sequence), "imu_thigh": imu, "imu_shin": imu,
                       "angle": {**good["angle"], "degrees": 0, "algorithm": algorithm}}
            self.assertEqual(self.client.post("/api/telemetry", json=updated, headers=self.headers).status_code, 202)
            self.assertEqual(self.client.get("/api/device/status").json()["packet"]["angle"], updated["angle"])
        for bad in [
            {**good, "calibration": {"imu": "collecting", "fsr": "uncalibrated", "progress": 50}},
            {**good, "imu_thigh": {"connected": False}},
            {**good, "fsr": {**good["fsr"], "toe": {"status": "missing", "contact": True}}},
        ]:
            self.assertEqual(self.client.post("/api/telemetry", json=bad, headers=self.headers).status_code, 422)

    def test_firmware_payload_with_both_imus_missing(self):
        missing_imu = {"connected": False, "error": "not_detected"}
        missing_fsr = {"status": "missing", "error": "adc_path_disabled"}
        payload = {
            **packet(),
            "firmware_version": "0.2.0",
            "test": False,
            "imu_thigh": missing_imu,
            "imu_shin": missing_imu,
            "angle": None,
            "calibration": {"imu": "uncalibrated", "fsr": "uncalibrated", "progress": 0},
            "adc": None,
            "alert": None,
            "diagnostic": "Confirm and select the FSR ADC path",
            "fsr": {key: missing_fsr for key in ("heel", "medial_forefoot", "lateral_forefoot", "toe")},
        }
        response = self.client.post("/api/telemetry", json=payload, headers=self.headers)
        self.assertEqual(response.status_code, 202, response.text)
        status = self.client.get("/api/device/status").json()
        self.assertEqual(status["state"], "connected")
        received = status["packet"]
        self.assertEqual(received["device_id"], payload["device_id"])
        self.assertEqual(received["sequence"], payload["sequence"])
        self.assertIsNone(received["angle"])
        for key in ("imu_thigh", "imu_shin"):
            self.assertFalse(received[key]["connected"])
            self.assertEqual(received[key]["error"], "not_detected")
            self.assertIsNone(received[key]["accel_m_s2"])
            self.assertIsNone(received[key]["gyro_deg_s"])
        self.assertTrue(all(channel["status"] == "missing" for channel in received["fsr"].values()))

    def test_extended_firmware_payload(self):
        imu = {"connected": True, "error": None, "accel_m_s2": {"x": 0, "y": 0, "z": 9.80665},
               "gyro_deg_s": {"x": 0, "y": 0, "z": 0}}
        payload = {**packet(), "test": False, "firmware_version": "0.2.0", "imu_thigh": imu, "imu_shin": imu,
                   "angle": {"degrees": 46, "algorithm": "relative_sagittal_v1", "validation": "unvalidated"},
                   "calibration": {"imu": "calibrated", "fsr": "calibrated", "progress": 100},
                   "adc": "ads1115", "diagnostic": None, "alert": "above_angle_threshold"}
        payload["fsr"]["heel"] = {"status": "ok", "error": None, "raw": 1600, "voltage_v": .2,
                                  "calibration": "calibrated", "baseline_v": .04, "adjusted_v": .16, "contact": True}
        response = self.client.post("/api/telemetry", json=payload, headers=self.headers)
        self.assertEqual(response.status_code, 202, response.text)
        status = self.client.get("/api/device/status").json()
        self.assertEqual(status["state"], "connected")
        self.assertEqual(status["packet"]["alert"], "above_angle_threshold")
        self.assertTrue(status["packet"]["fsr"]["heel"]["contact"])

    def test_sensor_update_packets_and_legacy_angle(self):
        imu = {"connected": True, "accel_m_s2": {"x": 0, "y": 0, "z": 9.81},
               "gyro_deg_s": {"x": 0, "y": 0, "z": 0}}
        absent = {"connected": False, "error": "no_ack"}
        cases = [
            (imu, imu, "relative_sagittal_v1", False),
            (imu, imu, "relative_gravity_dot_v1", True),
            (imu, absent, None, False),
            (absent, absent, None, False),
            (absent, absent, None, True),
        ]
        for index, (thigh, shin, algorithm, fsrs_available) in enumerate(cases):
            with self.subTest(index=index):
                payload = packet(index, boot_id=f"sensor-case-{index}")
                payload.update(device_id=f"sensor-case-{index}", imu_thigh=thigh, imu_shin=shin,
                               adc="esp32_adc1", calibration={
                                   "imu": "calibrated" if algorithm else "uncalibrated",
                                   "fsr": "uncalibrated", "progress": 0,
                               })
                payload["angle"] = {"degrees": 42, "algorithm": algorithm,
                                    "validation": "unvalidated"} if algorithm else None
                channel = {"status": "ok", "raw": 640, "voltage_v": 0.421} if fsrs_available else {"status": "missing"}
                payload["fsr"] = {key: channel for key in payload["fsr"]}
                reply = self.client.post("/api/telemetry", json=payload, headers=self.headers)
                self.assertEqual(reply.status_code, 202, reply.text)
                result = self.client.get("/api/device/status", params={"device_id": payload["device_id"]}).json()["packet"]
                self.assertEqual(result["angle"], payload["angle"])
                self.assertEqual(result["imu_thigh"]["connected"], thigh["connected"])
                self.assertEqual(result["imu_shin"]["connected"], shin["connected"])
                self.assertEqual(result["fsr"]["heel"]["voltage_v"], channel.get("voltage_v"))

    def test_exact_firmware_encoder(self):
        import shutil
        import subprocess

        compiler = shutil.which("g++")
        if compiler is None:
            self.skipTest("g++ is needed for the portable firmware encoder fixture")
        fixture = Path(__file__).resolve().parents[1] / "firmware" / "test_packet.cpp"
        executable = Path(self.directory.name) / "packet.exe"
        subprocess.run([compiler, "-std=c++17", str(fixture), "-o", str(executable)], check=True)
        try:
            payload = subprocess.check_output([str(executable)])
        except OSError as error:
            if getattr(error, "winerror", None) != 4551:
                raise
            self.skipTest("Windows Application Control blocked execution of the compiled fixture")
        response = self.client.post("/api/telemetry", content=payload,
                                    headers={**self.headers, "Content-Type": "application/json"})
        self.assertEqual(response.status_code, 202, response.text)
        status = self.client.get("/api/device/status").json()
        self.assertEqual(status["state"], "connected")
        self.assertEqual(status["packet"]["calibration"]["imu"], "calibrated")
        self.assertTrue(status["packet"]["fsr"]["heel"]["contact"])
