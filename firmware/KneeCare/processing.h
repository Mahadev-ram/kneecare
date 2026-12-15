#pragma once
#include "telemetry.h"
#include <cstdint>
#include <initializer_list>

inline bool acceptsImuIdentity(uint8_t identity, bool allowBenchImu75) {
  return identity == 0x68 || (allowBenchImu75 && identity == 0x75);
}

inline int16_t signedWord(const uint8_t* bytes) {
  const uint16_t high = bytes[0], low = bytes[1];
  const int32_t word = (high << 8) | low;
  return int16_t(word >= 0x8000 ? word - 0x10000 : word);
}

inline bool decodeMotion(const uint8_t* bytes, size_t count, ImuSample& sample) {
  if (count != 14) return false;
  bool allZero = true, allOnes = true;
  for (const int offset : {0, 2, 4, 8, 10, 12}) {
    const auto value = signedWord(bytes + offset);
    allZero &= value == 0;
    allOnes &= value == -1;
  }
  if (allZero || allOnes) return false;
  for (int axis = 0; axis < 3; ++axis) {
    sample.a[axis] = signedWord(bytes + 2 * axis) * (9.80665f / 16384);
    sample.g[axis] = signedWord(bytes + 8 + 2 * axis) / 131.0f;
  }
  sample.ok = true;
  sample.error = nullptr;
  return true;
}

inline float matchedSmoothing(float prior, float value, float retention500ms, unsigned long elapsedMs) {
  return std::isfinite(prior) ? value + (prior - value) *
    std::pow(retention500ms, elapsedMs / 500.0f) : value;
}

inline float directFsrDeadband(float aboveBaseline) {
  return aboveBaseline < 0.045f ? 0.0f : aboveBaseline;
}

inline bool gravityValid(const ImuSample& m) {
  if (!m.ok) return false;
  const auto* a = m.a;
  const float norm2 = a[0]*a[0] + a[1]*a[1] + a[2]*a[2];
  return norm2 >= 7.5f*7.5f && norm2 <= 12.0f*12.0f;
}
inline bool stationary(const ImuSample& m) {
  return gravityValid(m) && std::fabs(m.g[0]) < 3 && std::fabs(m.g[1]) < 3 && std::fabs(m.g[2]) < 3;
}
inline float gravitySeparation(const ImuSample& thigh, const ImuSample& shin) {
  if (!gravityValid(thigh) || !gravityValid(shin)) return NAN;
  float dot = 0, thighNorm2 = 0, shinNorm2 = 0;
  for (int axis = 0; axis < 3; ++axis) {
    dot += thigh.a[axis] * shin.a[axis];
    thighNorm2 += thigh.a[axis] * thigh.a[axis];
    shinNorm2 += shin.a[axis] * shin.a[axis];
  }
  const float cosine = dot / std::sqrt(thighNorm2 * shinNorm2);
  return std::acos(std::fmax(-1.0f, std::fmin(1.0f, cosine))) * 57.2957795f;
}

inline float zeroedGravityAngle(float separation, float reference) {
  if (!std::isfinite(separation) || !std::isfinite(reference)) return NAN;
  const float difference = std::fabs(separation - reference);
  return difference < 2.0f ? 0.0f : std::fmin(difference, 150.0f);
}

inline bool directFsrContact(float aboveBaseline, bool previous) {
  return aboveBaseline >= (previous ? 0.036f : 0.045f);
}
struct Window {
  float low = INFINITY, high = -INFINITY, sum = 0;
  unsigned count = 0;
  void add(float v) { low = std::fmin(low, v); high = std::fmax(high, v); sum += v; ++count; }
  bool stable(float width) const { return count && high-low <= width; }
  float mean() const { return sum / count; }
};

// Signed axis uses ±1 for X, ±2 for Y, ±3 for Z.
inline float hingeRate(const ImuSample& sample, int axis) {
  return sample.ok ? (axis < 0 ? -1.0f : 1.0f) * sample.g[std::abs(axis) - 1] : NAN;
}

struct RelativeHinge {
  bool referenced = false;
  float upperBias = 0, lowerBias = 0, angle = 0, previousRate = 0;
  uint32_t previousMs = 0;

  void zero(float upper, float lower, uint32_t now) {
    *this = {true, upper, lower, 0, 0, now};
  }
  float update(float upper, float lower, uint32_t now) {
    if (!referenced) return NAN;
    const uint32_t dt = now - previousMs;
    if (!std::isfinite(upper) || !std::isfinite(lower) || dt > 150) {
      referenced = false;
      return NAN;
    }
    if (dt) {
      const float rate = (lower - lowerBias) - (upper - upperBias);
      angle += (rate + previousRate) * (0.0005f * dt);
      previousRate = rate;
      previousMs = now;
    }
    return std::fmax(0, std::fmin(180, angle));
  }
};
inline float adjustedVoltage(float filtered, float baseline, int polarity) {
  return std::fmax(0, polarity * (filtered - baseline));
}

