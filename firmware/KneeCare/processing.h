#pragma once
#include "telemetry.h"

inline float wrap(float value) {
  return std::remainder(value, 360.0f);
}
inline bool gravityValid(const ImuSample& m) {
  if (!m.ok) return false;
  const auto* a = m.a;
  const float norm2 = a[0]*a[0] + a[1]*a[1] + a[2]*a[2];
  return norm2 >= 7.5f*7.5f && norm2 <= 12.0f*12.0f && a[0]*a[0] + a[2]*a[2] > 25;
}
inline bool stationary(const ImuSample& m) {
  return gravityValid(m) && std::fabs(m.g[0]) < 3 && std::fabs(m.g[1]) < 3 && std::fabs(m.g[2]) < 3;
}
inline float pitch(const ImuSample& m, int sign) {
  return sign * std::atan2(m.a[0], m.a[2]) * 57.2957795f;
}
struct Window {
  float low = INFINITY, high = -INFINITY, sum = 0;
  unsigned count = 0;
  void add(float v) { low = std::fmin(low, v); high = std::fmax(high, v); sum += v; ++count; }
  bool stable(float width) const { return count && high-low <= width; }
  float mean() const { return sum / count; }
};
inline float adjustedVoltage(float filtered, float baseline, int polarity) {
  return std::fmax(0, polarity * (filtered - baseline));
}

