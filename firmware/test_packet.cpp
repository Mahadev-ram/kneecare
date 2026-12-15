#include "KneeCare/processing.h"
#include <cassert>
#include <ctime>
#include <iostream>

int main(int argc, char** argv) {
  assert(argc <= 2);
  assert(acceptsImuIdentity(0x68, false));
  assert(!acceptsImuIdentity(0x75, false));
  assert(acceptsImuIdentity(0x75, true));
  assert(!acceptsImuIdentity(0x76, true));
  uint8_t frame[14] = {0xFF, 0x80, 0, 0, 0x40, 0, 0, 0, 0, 131};
  ImuSample decoded;
  assert(!decodeMotion(frame, 13, decoded) && !decoded.ok);
  assert(decodeMotion(frame, 14, decoded));
  assert(decoded.ok && decoded.a[0] < 0 && decoded.g[0] == 1);
  uint8_t emptyFrame[14] = {};
  ImuSample missing;
  assert(!decodeMotion(emptyFrame, 14, missing) && !missing.ok);
  assert(std::isnan(gravitySeparation(decoded, missing)));
  assert(zeroedGravityAngle(179, 0) == 150);
  assert(directFsrDeadband(.044f) == 0);
  assert(directFsrDeadband(.045f) == .045f);
  assert(directFsrContact(.040f, true) && directFsrDeadband(.040f) == 0);
  assert(!directFsrContact(.035f, true));
  float filtered = 0;
  for (int i = 0; i < 10; ++i) filtered = matchedSmoothing(filtered, 1, .55f, 50);
  assert(std::fabs(filtered - .45f) < .0001f);
  ImuSample upper, lower;
  upper.ok = lower.ok = true;
  upper.g[2] = 1;
  lower.g[2] = -2;
  RelativeHinge hinge;
  assert(std::isnan(hinge.update(1, 2, 0)));
  hinge.zero(hingeRate(upper, 3), hingeRate(lower, -3), 0);
  assert(hinge.update(1, 2, 17) == 0);
  assert(hinge.update(21, 22, 71) == 0);
  // Ramp up and down over the ends of a known 45 degree bend.
  uint32_t sampleMs = 71;
  for (const unsigned dt : {90u, 110u, 100u, 100u, 100u, 100u, 100u, 100u, 100u, 100u}) {
    sampleMs += dt;
    hinge.update(21, 67, sampleMs);
  }
  sampleMs += 90;
  assert(std::fabs(hinge.update(31, 32, sampleMs) - 45) < .001f);
  sampleMs += 50;
  assert(std::fabs(hinge.update(-29, -28, sampleMs) - 45) < .001f);
  assert(std::isnan(hinge.update(1, 2, sampleMs + 151)));
  assert(std::isnan(hinge.update(1, 2, sampleMs + 170)));
  hinge.zero(1, 2, sampleMs + 170);
  assert(std::isnan(hinge.update(hingeRate(missing, 3), 2, sampleMs + 200)));
  // The legacy absolute difference can decrease on approach to its reference.
  assert(zeroedGravityAngle(20, 70) == 50);
  assert(zeroedGravityAngle(69, 70) == 0);
  assert(zeroedGravityAngle(100, 70) == 30);
  // Preserve signed direction and the degree scale through a full sweep.
  hinge.zero(0, 0, 0);
  for (uint32_t ms = 50; ms <= 5000; ms += 50) {
    const float flexion = hinge.update(17, 47, ms);
    assert(std::fabs(flexion - (ms - 25) * .03f) < .002f);
  }
  assert(std::fabs(hinge.update(17, -13, 5050) - 149.25f) < .002f);
  for (uint32_t ms = 5100; ms <= 10050; ms += 50) {
    const float flexion = hinge.update(-26, -56, ms);
    assert(std::fabs(flexion - std::fmax(0, 149.25f - (ms - 5050) * .03f)) < .002f);
  }
  Packet p;
  p.adc = "ads1115";
  p.imu[0].ok = p.imu[1].ok = true;
  for (auto& m : p.imu) { m.a[2] = 9.80665f; m.error = nullptr; }
  assert(stationary(p.imu[0]));
  p.imu[1].a[0] = 6.93435f;
  p.imu[1].a[2] = 6.93435f;
  assert(gravitySeparation(p.imu[0], p.imu[0]) < .01f);
  assert(std::fabs(gravitySeparation(p.imu[0], p.imu[1]) - 45) < .01f);
  assert(std::isnan(gravitySeparation(p.imu[0], ImuSample{})));
  assert(zeroedGravityAngle(46.9f, 45.0f) == 0);
  assert(zeroedGravityAngle(43.0f, 45.0f) == 2);
  assert(std::isnan(zeroedGravityAngle(45, NAN)));
  assert(!directFsrContact(.044f, false));
  assert(directFsrContact(.045f, false));
  assert(directFsrContact(.036f, true));
  assert(!directFsrContact(.035f, true));
  Window window;
  window.add(1);
  window.add(1.01f);
  assert(window.stable(.06f));
  assert(adjustedVoltage(.25f, .5f, 1) == 0);
  assert(adjustedVoltage(.25f, .5f, -1) == .25f);
  p.imuCal = p.fsrCal = "calibrated";
  p.progress = 100;
  p.angle = 46;
  p.alert = true;
  p.fsr[0] = {"ok", nullptr, 1600, .2f, .04f, .16f, 1};
  p.fsr[3].error = "ads1115_not_responding";
  char timestamp[24];
  const auto now = std::time(nullptr);
  const auto* utc = std::gmtime(&now);
  if (!utc || !std::strftime(timestamp, sizeof timestamp, "%Y-%m-%dT%H:%M:%SZ", utc))
    return 1;
  std::cout << encode(p, "host-fixture", "boot-test", argc == 2 ? argv[1] : timestamp, 1);
}
