#pragma once
#include <cmath>
#include <cstdio>
#include <string>

inline constexpr char firmwareVersion[] = "0.2.6";

struct ImuSample {
  bool ok = false;
  float a[3] = {}, g[3] = {};
  const char* error = "not_detected";
};
struct FsrSample {
  const char* status = "missing";
  const char* error = nullptr;
  int raw = 0;
  float voltage = NAN, baseline = NAN, adjusted = NAN;
  int contact = -1;
};
struct Packet {
  ImuSample imu[2];
  FsrSample fsr[4];
  const char* imuCal = "uncalibrated";
  const char* fsrCal = "uncalibrated";
  const char* adc = nullptr;
  const char* diagnostic = nullptr;
  int progress = 0;
  float angle = NAN;
  const char* angleAlgorithm = "relative_gravity_dot_v1";
  bool alert = false;
};

inline std::string quoted(const char* value) {
  if (!value) return "null";
  std::string result = "\"";
  for (const unsigned char* p = reinterpret_cast<const unsigned char*>(value); *p; ++p) {
    if (*p < 32) {
      char escaped[8]; snprintf(escaped, sizeof escaped, "\\u%04x", unsigned(*p)); result += escaped;
    } else {
      if (*p == '"' || *p == '\\') result += '\\';
      result += char(*p);
    }
  }
  return result + '"';
}
inline std::string numeric(float value) {
  if (!std::isfinite(value)) return "null";
  char out[36]; snprintf(out, sizeof out, "%.5f", double(value)); return out;
}
inline std::string vectorJson(const float* v) {
  return "{\"x\":" + numeric(v[0]) + ",\"y\":" + numeric(v[1]) + ",\"z\":" + numeric(v[2]) + "}";
}
inline std::string encode(const Packet& p, const char* device, const char* boot, const char* time, unsigned long sequence,
                          bool test = false) {
  std::string json = "{\"device_id\":" + quoted(device) + ",\"boot_id\":" + quoted(boot) +
    ",\"firmware_version\":" + quoted(firmwareVersion) + ",\"timestamp\":" + quoted(time) + ",\"sequence\":" +
    std::to_string(sequence) + ",\"source\":\"HARDWARE\",\"test\":" + (test ? "true" : "false");
  const char* imuKeys[] = {"imu_thigh", "imu_shin"};
  for (int i = 0; i < 2; ++i) {
    const auto& m = p.imu[i];
    json += "," + quoted(imuKeys[i]) + ":{\"connected\":" + (m.ok ? "true" : "false") + ",\"error\":" + quoted(m.error);
    if (m.ok) json += ",\"accel_m_s2\":" + vectorJson(m.a) + ",\"gyro_deg_s\":" + vectorJson(m.g);
    json += "}";
  }
  json += ",\"angle\":";
  json += std::isfinite(p.angle) ? "{\"degrees\":" + numeric(p.angle) + ",\"algorithm\":" + quoted(p.angleAlgorithm) + ",\"validation\":\"unvalidated\"}" : "null";
  json += ",\"calibration\":{\"imu\":" + quoted(p.imuCal) + ",\"fsr\":" + quoted(p.fsrCal) +
    ",\"progress\":" + std::to_string(p.progress) + "},\"adc\":" + quoted(p.adc) + ",\"diagnostic\":" + quoted(p.diagnostic) +
    ",\"alert\":" + (p.alert ? "\"above_angle_threshold\"" : "null") + ",\"fsr\":{";
  const char* keys[] = {"heel", "medial_forefoot", "lateral_forefoot", "toe"};
  for (int i = 0; i < 4; ++i) {
    const auto& f = p.fsr[i];
    if (i) json += ",";
    json += quoted(keys[i]) + ":{\"status\":" + quoted(f.status) + ",\"error\":" + quoted(f.error);
    if (std::isfinite(f.voltage)) json += ",\"raw\":" + std::to_string(f.raw) + ",\"voltage_v\":" + numeric(f.voltage);
    if (std::isfinite(f.baseline)) {
      json += ",\"calibration\":\"calibrated\",\"baseline_v\":" + numeric(f.baseline) + ",\"adjusted_v\":" + numeric(f.adjusted);
      if (f.contact >= 0) json += f.contact ? ",\"contact\":true" : ",\"contact\":false";
    }
    json += "}";
  }
  return json + "}}";
}
