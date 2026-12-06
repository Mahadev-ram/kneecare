#include "KneeCare/processing.h"
#include <cassert>
#include <ctime>
#include <iostream>

int main(int argc, char** argv) {
  assert(argc <= 2);
  Packet p;
  p.adc = "ads1115";
  p.imu[0].ok = p.imu[1].ok = true;
  for (auto& m : p.imu) { m.a[2] = 9.80665f; m.error = nullptr; }
  assert(stationary(p.imu[0]));
  p.imu[1].a[0] = 6.93435f;
  p.imu[1].a[2] = 6.93435f;
  assert(std::fabs(pitch(p.imu[1], 1) - pitch(p.imu[0], 1) - 45) < .01f);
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
