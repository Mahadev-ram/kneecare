import os
import time
from threading import Lock
import secrets
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal

from fastapi import BackgroundTasks, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .phone import telegram_sender
from .schemas import HistoryClear, PhoneCrossing, PhoneSettings, DeviceStatus, Event, Mode, Plan, Sample, Session, SessionSummary, Telemetry

DEFAULT_DB = Path(__file__).with_name("kneecare.sqlite3")
MAX_BODY = 5 * 1024 * 1024
EXERCISES = [
    {"id": "extension", "name": "Seated knee extension"},
    {"id": "slide", "name": "Supine heel slide"},
    {"id": "flexion", "name": "Seated knee flexion"},
    {"id": "raise", "name": "Straight-leg raise"},
]


def create_app(db_path=None, stale_seconds=None, telemetry_token=None, plan_token=None, send_phone=telegram_sender):
    db_path = db_path or os.getenv("KNEECARE_DB", str(DEFAULT_DB))
    stale_seconds = stale_seconds if stale_seconds is not None else float(os.getenv("KNEECARE_STALE_SECONDS", "5"))
    if stale_seconds <= 0:
        raise ValueError("KNEECARE_STALE_SECONDS must be positive")
    telemetry_token = telemetry_token if telemetry_token is not None else os.getenv("KNEECARE_TELEMETRY_TOKEN", "")

    plan_token = plan_token if plan_token is not None else os.getenv("KNEECARE_PLAN_TOKEN", "")

    bot_token = os.getenv("KNEECARE_TELEGRAM_BOT_TOKEN", "")
    chat_id = os.getenv("KNEECARE_TELEGRAM_CHAT_ID", "")
    phone_key = ""
    phone_cooldown = 10
    phone_lock = Lock()

    def authorize_admin(token):
        if not plan_token or not secrets.compare_digest(token, plan_token):
            raise HTTPException(403, "Administrator authorization required")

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
                CREATE TABLE IF NOT EXISTS history_clear (source TEXT PRIMARY KEY, cleared_at REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS phone_notice (
                    id TEXT PRIMARY KEY, channel TEXT NOT NULL, queued REAL NOT NULL, state TEXT NOT NULL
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
        allow_headers=["Content-Type", "X-KneeCare-Token", "X-KneeCare-Plan-Token", "X-KneeCare-Phone-Key"],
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
            db.execute("BEGIN IMMEDIATE")
            cutoff = db.execute("SELECT cleared_at FROM history_clear WHERE source=?", (record.source,)).fetchone()
            if cutoff and record.date.timestamp() <= cutoff[0]:
                raise HTTPException(410, "Session predates the last history clear")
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

    def history_counts(db, source):
        sources = ("DEMO", "HARDWARE") if source == "ALL" else (source, source)
        rows = db.execute("SELECT payload FROM session WHERE source IN (?,?)", sources).fetchall()
        records = [Session.model_validate_json(row[0]) for row in rows]
        return {"sessions": len(records), "samples": sum(len(row.measurements) for row in records),
                "events": db.execute("SELECT COUNT(*) FROM event WHERE source IN (?,?)", sources).fetchone()[0],
                "rom": sum(row.peak is not None for row in records)}

    @app.get("/api/history/preview")
    def history_preview(source: Literal["DEMO", "HARDWARE", "ALL"]):
        with database() as db:
            return history_counts(db, source)

    @app.post("/api/history/clear")
    def clear_history(payload: HistoryClear, token: Annotated[str, Header(alias="X-KneeCare-Plan-Token")] = ""):
        if payload.confirmation != "CLEAR " + payload.source:
            raise HTTPException(422, "Confirm the selected history scope")
        if payload.source != "DEMO":
            authorize_admin(token)
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            counts = history_counts(db, payload.source)
            cutoff = time.time()
            for source in (("DEMO", "HARDWARE") if payload.source == "ALL" else (payload.source,)):
                db.execute("INSERT OR REPLACE INTO history_clear VALUES (?,?)", (source, cutoff))
                db.execute("DELETE FROM event WHERE source=?", (source,))
                db.execute("DELETE FROM session WHERE source=?", (source,))
        return {**counts, "cleared_at": cutoff}

    @app.get("/api/history/cutoffs")
    def history_cutoffs():
        with database() as db:
            return dict(db.execute("SELECT source,cleared_at FROM history_clear").fetchall())

    @app.get("/api/expo")
    def expo():
        with database() as db:
            latest = db.execute("SELECT state FROM phone_notice ORDER BY queued DESC LIMIT 1").fetchone()
        return {"configured": bool(bot_token and chat_id), "enabled": bool(phone_key),
                "cooldown": phone_cooldown, "last": latest[0] if latest else None}

    @app.put("/api/phone/settings")
    def phone_settings(settings: PhoneSettings, token: Annotated[str, Header(alias="X-KneeCare-Plan-Token")] = ""):
        authorize_admin(token)
        if settings.enabled and not (bot_token and chat_id):
            raise HTTPException(409, "Set the private Telegram bot and chat configuration first")
        nonlocal phone_key, phone_cooldown
        with phone_lock:
            phone_key = secrets.token_urlsafe(32) if settings.enabled else ""
            phone_cooldown = settings.cooldown
            return {"key": phone_key}

    def finish_notice(identifier, message, capability):
        with phone_lock:
            allowed = bool(phone_key) and secrets.compare_digest(phone_key, capability)
        status = "disabled"
        if allowed:
            try:
                status = "provider accepted" if send_phone(bot_token, chat_id, message) else "provider rejected"
            except Exception:
                status = "provider request failed"
        with database() as db:
            db.execute("UPDATE phone_notice SET state=? WHERE id=?", (status, identifier))

    def queue_notice(tasks, identifier, channel, message, capability):
        with phone_lock:
            if not phone_key:
                return {"state": "disabled"}
            if not secrets.compare_digest(phone_key, capability):
                raise HTTPException(403, "Enable phone notifications in this browser first")
            now = time.time()
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT 1 FROM phone_notice WHERE id=?", (identifier,)).fetchone():
                    return {"state": "duplicate"}
                last = db.execute("SELECT queued FROM phone_notice WHERE channel=? AND state NOT IN ('cooldown','disabled') ORDER BY queued DESC LIMIT 1", (channel,)).fetchone()
                state = "cooldown" if last and now - last[0] < phone_cooldown else "queued"
                db.execute("INSERT INTO phone_notice VALUES (?,?,?,?)", (identifier, channel, now, state))
            if state == "queued":
                tasks.add_task(finish_notice, identifier, message, capability)
            return {"state": state}

    @app.post("/api/phone/test")
    def phone_test(tasks: BackgroundTasks, token: Annotated[str, Header(alias="X-KneeCare-Plan-Token")] = ""):
        authorize_admin(token)
        return queue_notice(tasks, secrets.token_hex(16), "test", "KneeCare test notification", phone_key)

    @app.post("/api/phone/crossing")
    def phone_crossing(payload: PhoneCrossing, tasks: BackgroundTasks,
                       key: Annotated[str, Header(alias="X-KneeCare-Phone-Key")] = ""):
        if payload.value < payload.limit:
            raise HTTPException(422, "Crossing value must reach its limit")
        identifier = f"{payload.session}:{payload.boot}:{payload.sequence}:{payload.channel}"
        label = payload.channel.replace("_", " ")
        unit = "degrees" if payload.channel == "angle" else "relative load index"
        return queue_notice(tasks, identifier, payload.channel,
                            f"KneeCare bench alert | {label}: {payload.value:g} reached {payload.limit:g} {unit}", key)

    return app


app = create_app()




