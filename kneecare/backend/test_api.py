import tempfile
import unittest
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


