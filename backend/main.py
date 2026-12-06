import os
import secrets
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .schemas import DeviceStatus, Event, Mode, Plan, Sample, Session, SessionSummary, Telemetry

DEFAULT_DB = Path(__file__).with_name("kneecare.sqlite3")
MAX_BODY = 5 * 1024 * 1024
EXERCISES = [
    {"id": "extension", "name": "Seated knee extension"},
    {"id": "slide", "name": "Supine heel slide"},
    {"id": "flexion", "name": "Seated knee flexion"},
    {"id": "raise", "name": "Straight-leg raise"},
]


def create_app(db_path=None, stale_seconds=None, telemetry_token=None, plan_token=None):
    db_path = db_path or os.getenv("KNEECARE_DB", str(DEFAULT_DB))
    stale_seconds = stale_seconds if stale_seconds is not None else float(os.getenv("KNEECARE_STALE_SECONDS", "5"))
    if stale_seconds <= 0:
        raise ValueError("KNEECARE_STALE_SECONDS must be positive")
    telemetry_token = telemetry_token if telemetry_token is not None else os.getenv("KNEECARE_TELEMETRY_TOKEN", "")

    plan_token = plan_token if plan_token is not None else os.getenv("KNEECARE_PLAN_TOKEN", "")

    @contextmanager
    def database():
        connection = sqlite3.connect(db_path, timeout=5)
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    started_at = 0.0

    @asynccontextmanager
    async def lifespan(_app):
        nonlocal started_at
        started_at = datetime.now(timezone.utc).timestamp()
        with database() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS device (
                    id TEXT PRIMARY KEY, sequence INTEGER NOT NULL,
                    recorded REAL NOT NULL, received REAL NOT NULL, payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS device_boot (
                    device_id TEXT NOT NULL, boot_id TEXT NOT NULL, sequence INTEGER NOT NULL,
                    PRIMARY KEY(device_id, boot_id)
                );
                CREATE TABLE IF NOT EXISTS plan (source TEXT PRIMARY KEY, payload TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS session (
                    id TEXT PRIMARY KEY, source TEXT NOT NULL, recorded REAL NOT NULL, payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS event (
                    id INTEGER PRIMARY KEY, source TEXT NOT NULL, recorded REAL NOT NULL, payload TEXT NOT NULL
                );
            """)
        yield

    app = FastAPI(title="KneeCare local API", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=os.getenv("KNEECARE_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(","),
        allow_methods=["GET", "POST", "PUT"],
        allow_headers=["Content-Type", "X-KneeCare-Token", "X-KneeCare-Plan-Token"],
    )

    @app.middleware("http")
    async def limit_body(request: Request, call_next):
        if request.method in {"POST", "PUT"}:
            try:
                length = int(request.headers.get("content-length", "0"))
            except ValueError:
                return JSONResponse({"detail": "Invalid Content-Length"}, status_code=400)
            if length < 1:
                return JSONResponse({"detail": "A Content-Length is required"}, status_code=411)
            if length > MAX_BODY:
                return JSONResponse({"detail": "Request exceeds 5 MiB"}, status_code=413)
        return await call_next(request)

    @app.get("/api/health")
    def health():
        with database() as db:
            db.execute("SELECT 1")
        return {"status": "ok"}

    @app.post("/api/telemetry", status_code=202)
    def ingest(packet: Telemetry, token: Annotated[str, Header(alias="X-KneeCare-Token")] = ""):
        if telemetry_token and not secrets.compare_digest(token, telemetry_token):
            raise HTTPException(401, "Invalid telemetry token")
        if packet.test:
            return {"accepted": True, "test": True}
        now = datetime.now(timezone.utc).timestamp()
        recorded = packet.timestamp.timestamp()
        if recorded > now + 5:
            raise HTTPException(422, "Device timestamp exceeds the allowed clock skew")
        with database() as db:
            boot = db.execute("""
                INSERT INTO device_boot VALUES (?, ?, ?)
                ON CONFLICT(device_id,boot_id) DO UPDATE SET sequence=excluded.sequence
                WHERE excluded.sequence > device_boot.sequence
            """, (packet.device_id, packet.boot_id, packet.sequence))
            if not boot.rowcount:
                raise HTTPException(409, "Duplicate or out-of-order sequence")
            updated = db.execute("""
                INSERT INTO device VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET sequence=excluded.sequence, recorded=excluded.recorded,
                    received=excluded.received, payload=excluded.payload
                WHERE excluded.recorded > device.recorded
            """, (packet.device_id, packet.sequence, recorded, now, packet.model_dump_json()))
            if not updated.rowcount:
                raise HTTPException(409, "Duplicate or out-of-order telemetry")
        return {"accepted": True}

    @app.get("/api/device/status", response_model=DeviceStatus)
    def device_status(device_id: str | None = None):
        with database() as db:
            if device_id:
                row = db.execute("SELECT recorded,received,payload FROM device WHERE id=?", (device_id,)).fetchone()
            else:
                row = db.execute("SELECT recorded,received,payload FROM device ORDER BY recorded DESC LIMIT 1").fetchone()
        if row is None:
            return DeviceStatus(state="disconnected", packet=None, age_seconds=None, reason="No accepted hardware telemetry")
        age = max(0, datetime.now(timezone.utc).timestamp() - min(row[0], row[1]))
        reason = ("Waiting for telemetry since API startup" if row[1] < started_at else
                  "Latest sample or receipt exceeded the freshness timeout" if age > stale_seconds else None)
        return DeviceStatus(state="stale" if reason else "connected",
                            packet=Telemetry.model_validate_json(row[2]), age_seconds=age,
                            last_seen=datetime.fromtimestamp(row[1], timezone.utc), reason=reason)

    @app.get("/api/exercises")
    def exercises():
        return [{**exercise, "status": "example requiring clinician approval"} for exercise in EXERCISES]

    @app.get("/api/plans", response_model=Plan)
    def get_plan(source: Mode = "DEMO"):
        with database() as db:
            row = db.execute("SELECT payload FROM plan WHERE source=?", (source,)).fetchone()
        return Plan.model_validate_json(row[0]) if row else Plan(source=source, assignments=[])

    @app.put("/api/plans", response_model=Plan)
    def save_plan(plan: Plan, token: Annotated[str, Header(alias="X-KneeCare-Plan-Token")] = ""):
        if plan.source == "HARDWARE" and (not plan_token or not secrets.compare_digest(token, plan_token)):
            raise HTTPException(403, "Hardware plan editing requires the configured administrator token")
        with database() as db:
            db.execute("INSERT OR REPLACE INTO plan VALUES (?, ?)", (plan.source, plan.model_dump_json()))
        return plan

    @app.post("/api/sessions", response_model=SessionSummary, status_code=201)
    def save_session(record: Session):
        payload = record.model_dump_json()
        with database() as db:
            inserted = db.execute("INSERT OR IGNORE INTO session VALUES (?,?,?,?)",
                                  (record.id, record.source, record.date.timestamp(), payload))
            if inserted.rowcount:
                db.executemany("INSERT INTO event(source,recorded,payload) VALUES (?,?,?)",
                               [(event.source, event.time.timestamp(), event.model_dump_json()) for event in record.events])
            elif db.execute("SELECT payload FROM session WHERE id=?", (record.id,)).fetchone()[0] != payload:
                raise HTTPException(409, "Session ID already exists with different data")
        return SessionSummary.model_validate(record.model_dump())

    @app.get("/api/sessions", response_model=list[SessionSummary])
    def sessions(source: Mode = "DEMO"):
        with database() as db:
            rows = db.execute("SELECT payload FROM session WHERE source=? ORDER BY recorded DESC LIMIT 250", (source,)).fetchall()
        return [SessionSummary.model_validate_json(row[0]) for row in rows]

    @app.get("/api/sessions/{session_id}", response_model=Session)
    def session(session_id: str):
        with database() as db:
            row = db.execute("SELECT payload FROM session WHERE id=?", (session_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Unknown session")
        return Session.model_validate_json(row[0])

    @app.get("/api/sessions/{session_id}/measurements", response_model=list[Sample])
    def measurements(session_id: str):
        return session(session_id).measurements

    @app.get("/api/events", response_model=list[Event])
    def events(source: Mode = "DEMO"):
        with database() as db:
            rows = db.execute("SELECT payload FROM event WHERE source=? ORDER BY recorded DESC LIMIT 500", (source,)).fetchall()
        return [Event.model_validate_json(row[0]) for row in rows]

    return app


app = create_app()




