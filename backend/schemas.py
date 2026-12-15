from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

Name = Annotated[str, Field(min_length=1, max_length=100)]
Mode = Literal["DEMO", "HARDWARE"]
AngleDegrees = Annotated[float, Field(ge=0, le=180)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Vector(StrictModel):
    x: float
    y: float
    z: float


class Imu(StrictModel):
    connected: bool | None
    error: Name | None = None
    accel_m_s2: Vector | None = None
    gyro_deg_s: Vector | None = None

    @model_validator(mode="after")
    def check_vectors(self):
        if self.connected is True and (self.accel_m_s2 is None or self.gyro_deg_s is None):
            raise ValueError("Connected IMU requires both vectors")
        if self.connected is not True and (self.accel_m_s2 is not None or self.gyro_deg_s is not None):
            raise ValueError("Unavailable IMU cannot include vectors")
        return self


class Fsr(StrictModel):
    status: Literal["ok", "missing", "invalid"]
    raw: int | None = Field(default=None, ge=-32768, le=32767)
    voltage_v: float | None = Field(default=None, ge=0, le=6.144)
    calibration: Literal["uncalibrated", "calibrated"] = "uncalibrated"

    baseline_v: float | None = Field(default=None, ge=0, le=6.144)
    adjusted_v: float | None = Field(default=None, ge=0, le=6.144)
    contact: bool | None = None
    error: Name | None = None

    @model_validator(mode="after")
    def check_availability(self):
        if self.status == "ok" and (self.raw is None or self.voltage_v is None):
            raise ValueError("Available FSR requires raw and voltage")
        if self.status != "ok" and (self.raw is not None or self.voltage_v is not None):
            raise ValueError("Unavailable FSR cannot include measurements")
        if (self.adjusted_v is not None or self.contact is not None) and (
            self.status != "ok" or self.baseline_v is None or self.calibration != "calibrated"
        ):
            raise ValueError("Processed FSR requires an available, baseline-calibrated channel")
        return self


class FsrChannels(StrictModel):
    heel: Fsr
    medial_forefoot: Fsr
    lateral_forefoot: Fsr
    toe: Fsr


class Angle(StrictModel):
    degrees: AngleDegrees
    algorithm: Literal["relative_sagittal_v1", "relative_gravity_dot_v1", "relative_hinge_gyro_v1"]
    validation: Literal["unvalidated"]


class Calibration(StrictModel):
    imu: Literal["uncalibrated", "collecting", "calibrated", "failed"]
    fsr: Literal["uncalibrated", "collecting", "calibrated", "failed"]
    progress: int = Field(ge=0, le=100)


class Telemetry(StrictModel):
    device_id: Name
    boot_id: Name
    firmware_version: Name
    sequence: int = Field(ge=0, le=2**53 - 1, strict=True)
    timestamp: AwareDatetime
    source: Literal["HARDWARE"]
    imu_thigh: Imu
    imu_shin: Imu
    angle: Angle | None = None
    fsr: FsrChannels
    calibration: Calibration | None = None
    adc: Literal["esp32_adc1", "ads1115"] | None = None
    alert: Literal["above_angle_threshold"] | None = None
    diagnostic: Name | None = None
    test: bool = False

    @model_validator(mode="after")
    def check_angle(self):
        if self.angle and not (self.imu_thigh.connected and self.imu_shin.connected):
            raise ValueError("Relative angle requires two connected IMUs")
        if self.calibration and self.angle and self.calibration.imu != "calibrated":
            raise ValueError("Angle requires successful zero calibration")
        if self.alert and not self.angle:
            raise ValueError("Angle alert requires an available angle")
        return self


class DeviceStatus(StrictModel):
    state: Literal["connected", "stale", "disconnected"]
    packet: Telemetry | None
    age_seconds: float | None
    last_seen: AwareDatetime | None = None
    reason: str | None = None


class Reading(StrictModel):
    region: Literal["Heel", "Medial forefoot", "Lateral forefoot", "Toe"]
    raw: int | None = Field(ge=-32768, le=32767)
    voltage: float | None = Field(ge=0, le=6.144)
    share: float | None = Field(ge=0, le=100)
    status: Literal["ok", "missing", "invalid"] | None = None
    calibration: Literal["uncalibrated", "calibrated"] | None = None


class Sample(StrictModel):
    timestamp: AwareDatetime
    deviceId: Name | None = None
    angle: AngleDegrees | None
    pressure: list[Reading] = Field(max_length=4)


class Event(StrictModel):
    time: AwareDatetime
    severity: Literal["Info", "Notice"]
    title: Name
    description: str = Field(max_length=500)
    source: Mode


ChannelKey = Literal["heel", "medial_forefoot", "lateral_forefoot", "toe"]
LoadLimit = Annotated[float, Field(gt=0, le=32767)]


class HistoryClear(StrictModel):
    source: Literal["DEMO", "HARDWARE", "ALL"]
    confirmation: Name


class PhoneSettings(StrictModel):
    enabled: bool
    cooldown: int = Field(ge=0, le=600)


class PhoneCrossing(StrictModel):
    session: Name
    boot: Name
    sequence: int = Field(ge=0)
    channel: ChannelKey | Literal["angle"]
    value: float = Field(ge=0, le=32767)
    limit: LoadLimit


class Assignment(StrictModel):
    id: Name
    name: Name
    min: AngleDegrees
    max: AngleDegrees
    reps: int = Field(ge=1, le=250, strict=True)
    hold: float = Field(ge=0, le=120)
    rest: float = Field(ge=0, le=600)
    instructions: str = Field(max_length=500)
    completed: Literal[0] = 0
    angleLimit: Annotated[float, Field(gt=0, le=180)] | None = None
    angleEnabled: bool = True
    loadLimit: LoadLimit | None = None
    loadLimits: dict[ChannelKey, LoadLimit | None] | None = None

    @model_validator(mode="after")
    def check_range(self):
        if self.max - self.min < 2:
            raise ValueError("Angle range needs at least 2 degrees")
        return self


class Plan(StrictModel):
    source: Mode
    assignments: list[Assignment] = Field(max_length=25)

    @model_validator(mode="after")
    def check_ids(self):
        if len({row.id for row in self.assignments}) != len(self.assignments):
            raise ValueError("Duplicate assignment IDs")
        return self


class Session(StrictModel):
    id: Name
    assignmentId: Name
    date: AwareDatetime
    exercise: Name
    completed: int = Field(ge=0, le=250, strict=True)
    prescribed: int = Field(ge=1, le=250, strict=True)
    peak: AngleDegrees | None
    source: Mode
    duration: float = Field(ge=0)
    outcome: Literal["target met", "ended early", "cancelled"]
    measurements: list[Sample] = Field(default_factory=list, max_length=3600)
    events: list[Event] = Field(default_factory=list, max_length=500)

    @model_validator(mode="after")
    def check_session(self):
        if self.completed > self.prescribed or (
            self.outcome == "target met" and self.completed != self.prescribed
        ):
            raise ValueError("Outcome and repetition count disagree")
        if any(event.source != self.source for event in self.events):
            raise ValueError("Session and event sources disagree")
        return self


class SessionSummary(Session):
    measurements: list[Sample] = Field(default_factory=list, exclude=True)



