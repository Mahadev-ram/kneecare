#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <algorithm>
#include <cstring>
#include <sys/time.h>
#include "processing.h"
#if __has_include("config.local.h")
#include "config.local.h"
#else
#include "config.example.h"
#endif

#ifndef KNEECARE_HINGE_GYRO
#define KNEECARE_HINGE_GYRO 1
#endif
#ifndef KNEECARE_UPPER_AXIS
#define KNEECARE_UPPER_AXIS 3
#endif
#ifndef KNEECARE_LOWER_AXIS
#define KNEECARE_LOWER_AXIS 3
#endif
static constexpr int hingeAxes[] = {KNEECARE_UPPER_AXIS, KNEECARE_LOWER_AXIS};
static_assert(hingeAxes[0] >= -3 && hingeAxes[0] <= 3 && hingeAxes[0] != 0 &&
              hingeAxes[1] >= -3 && hingeAxes[1] <= 3 && hingeAxes[1] != 0, "Use a signed axis from +/-1 to +/-3");
RelativeHinge hinge;
bool showHingeRates = false;
bool hingeReferenceLost = false;
Window hingeWindows[8]; // Two projected gyro rates and six acceleration components.

#ifndef KNEECARE_ALLOW_BENCH_IMU_75
#define KNEECARE_ALLOW_BENCH_IMU_75 0
#endif

static constexpr int imuAddress[] = {0x68, 0x69};
static constexpr int adcPins[] = {32, 33, 34, 35};
static constexpr int motorPin = 25;
static constexpr int samplesNeeded = 60;
static constexpr float adsVoltsPerCount = 4.096f / 32768;
static_assert(cfg::loadingPolarity == 1 || cfg::loadingPolarity == -1, "Loading polarity must be +1 or -1");
static_assert(cfg::targetMin >= 0 && cfg::targetMin < cfg::targetMax && cfg::targetMax <= 180, "Invalid exercise target");
static_assert(cfg::alertMax > 0 && cfg::alertMax <= 180, "Invalid alert angle");

struct Snapshot {
  Packet packet;
  unsigned long captured;
  bool traceAngle;
  float rawAngle, reference;
};
QueueHandle_t snapshots;
bool imuReady[2] = {};
int imuIdentity[2] = {-1, -1};
bool alertActive = false;
unsigned long motorUntil = 0, lastBuzz = 0;
float zero = NAN, filteredAngle = NAN;
float baselines[4] = {NAN, NAN, NAN, NAN}, filteredFsr[4] = {NAN, NAN, NAN, NAN};
bool contact[4] = {};
const char* imuCal = "uncalibrated";
const char* fsrCal = "uncalibrated";
enum class Job { idle, imu, fsr };
Job job = Job::idle;
Window windows[4];
unsigned long calibrationStarted = 0;
int progress = 0;

bool writeReg(int address, int reg, int first, int second = -1) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.write(first);
  if (second >= 0) Wire.write(second);
  return Wire.endTransmission() == 0;
}
struct RegisterRead {
  int pointerStatus;
  size_t requestedBytes;
  size_t receivedBytes;
};

RegisterRead readRegister(int address, int reg, uint8_t* data, uint8_t size);

RegisterRead readRegister(int address, int reg, uint8_t* data, uint8_t size) {
  Wire.beginTransmission(address);
  const bool pointerQueued = Wire.write(reg) == 1;
  const int pointerStatus = Wire.endTransmission(false);
  if (!pointerQueued || pointerStatus != 0)
    return {pointerQueued ? pointerStatus : -1, 0, 0};

  // Match the working sketch: write the register index without STOP, then
  // read using a repeated START and finish with STOP.
  const size_t requestedBytes = Wire.requestFrom(uint8_t(address), size_t(size), true);
  size_t receivedBytes = 0;
  while (receivedBytes < size && Wire.available()) {
    const int value = Wire.read();
    if (value < 0) break;
    data[receivedBytes++] = uint8_t(value);
  }
  return {pointerStatus, requestedBytes, receivedBytes};
}

bool readReg(int address, int reg, uint8_t* data, uint8_t size) {
  const auto read = readRegister(address, reg, data, size);
  return read.pointerStatus == 0 && read.requestedBytes == size && read.receivedBytes == size;
}
ImuSample imuRead(int i) {
  ImuSample sample;
  const int addr = imuAddress[i];
  uint8_t bytes[14];
  if (!imuReady[i]) {
    Wire.beginTransmission(addr);
    const auto response = Wire.endTransmission();
    if (response != 0) {
      sample.error = response == 2 ? "no_ack" : "i2c_probe_failed";
      return sample;
    }
    uint8_t identity;
    if (!readReg(addr, 0x75, &identity, 1)) {
      sample.error = "identity_read_failed";
      return sample;
    }
    imuIdentity[i] = identity;
    if (!acceptsImuIdentity(identity, KNEECARE_ALLOW_BENCH_IMU_75)) {
      sample.error = "unexpected_identity";
      return sample;
    }
    imuReady[i] = writeReg(addr, 0x6B, 0x00) && writeReg(addr, 0x1A, 3) &&
                  writeReg(addr, 0x1B, 0) && writeReg(addr, 0x1C, 0);
    sample.error = imuReady[i] ? "initializing" : "initialization_write_failed";
    return sample;
  }
  if (!readReg(addr, 0x3B, bytes, sizeof bytes)) {
    imuReady[i] = false;
    sample.error = "i2c_read_failed";
    return sample;
  }
  if (!decodeMotion(bytes, sizeof bytes, sample)) {
    imuReady[i] = false;
    sample.error = "invalid_motion_frame";
    return sample;
  }
  if (!KNEECARE_HINGE_GYRO && !gravityValid(sample)) sample.error = "acceleration_outside_estimator_window";
  return sample;
}

void reportImuState(int i, const ImuSample& reading) {
  static const char* lastError[2] = {"", ""};
  static int lastIdentity[2] = {-1, -1};
  const char* error = reading.error ? reading.error : "ok";
  if (std::strcmp(error, "initializing") == 0) return;
  const bool identityFault = std::strcmp(error, "unexpected_identity") == 0;
  if (std::strcmp(lastError[i], error) == 0 &&
      (!identityFault || lastIdentity[i] == imuIdentity[i])) return;
  lastError[i] = error;
  lastIdentity[i] = imuIdentity[i];
  if (identityFault)
    Serial.printf("IMU 0x%02X: unexpected WHO_AM_I 0x%02X\n", unsigned(imuAddress[i]), unsigned(imuIdentity[i]));
  else if (reading.ok && imuIdentity[i] == 0x75)
    Serial.printf("IMU 0x%02X: WHO_AM_I 0x75 (bench override; identity unverified), %s\n",
                  unsigned(imuAddress[i]), error);
  else
    Serial.printf("IMU 0x%02X: %s\n", unsigned(imuAddress[i]), error);
}

FsrSample fsrRead(int i, unsigned long elapsedMs) {
  FsrSample sample;
  if (cfg::adc == cfg::disabled) { sample.error = "adc_path_disabled"; return sample; }
  if (cfg::adc == cfg::direct) {
    sample.raw = analogRead(adcPins[i]);
    uint32_t millivolts = 0;
    for (int reading = 0; reading < 16; ++reading) millivolts += analogReadMilliVolts(adcPins[i]);
    sample.voltage = millivolts / 16000.0f;
  } else {
    // Single-shot AINi-to-GND, +/-4.096 V PGA, 860 SPS, comparator disabled.
    const uint16_t config = 0xC3E3 | (i << 12);
    uint8_t data[2];
    if (!writeReg(cfg::adsAddress, 1, config >> 8, config & 255)) {
      sample.error = "ads1115_not_responding"; return sample;
    }
    delay(2);
    if (!readReg(cfg::adsAddress, 1, data, 2) || !(data[0] & 0x80) ||
        !readReg(cfg::adsAddress, 0, data, 2)) {
      sample.error = "ads1115_conversion_failed"; return sample;
    }
    sample.raw = signedWord(data);
    sample.voltage = sample.raw * adsVoltsPerCount;
  }
  if (sample.voltage < -.015f || sample.voltage > 3.28f ||
      (cfg::adc == cfg::direct && sample.raw >= 4090)) {
    sample.status = "invalid";
    sample.error = "rail_or_range";
    sample.voltage = NAN;
    filteredFsr[i] = NAN;
    contact[i] = false;
    return sample;
  }
  sample.voltage = std::fmax(0, sample.voltage);
  sample.status = "ok";
  if (std::isfinite(baselines[i])) {
    sample.baseline = baselines[i];
    const float signal = adjustedVoltage(sample.voltage, sample.baseline, cfg::loadingPolarity);
    if (cfg::adc == cfg::direct) {
      contact[i] = directFsrContact(signal, contact[i]);
      const float display = directFsrDeadband(signal);
      filteredFsr[i] = display == 0 ? 0 : matchedSmoothing(filteredFsr[i], display, .40f, elapsedMs);
    } else {
      filteredFsr[i] = matchedSmoothing(filteredFsr[i], signal, .75f, 500);
      const float threshold = cfg::contactV[i];
      contact[i] = filteredFsr[i] >= (contact[i] ? .8f*threshold : threshold);
    }
    sample.adjusted = filteredFsr[i];
    sample.contact = contact[i];
  }
  return sample;
}

void calibrate(const Packet& packet, unsigned long now) {
  if (job == Job::idle) return;
  const bool imuJob = job == Job::imu;
  if (imuJob) {
    const bool still = stationary(packet.imu[0]) && stationary(packet.imu[1]);
    if (KNEECARE_HINGE_GYRO) {
      if (!still) {
        for (auto& window : hingeWindows) window = Window{};
      } else {
        for (int i = 0; i < 2; ++i) {
          hingeWindows[i].add(hingeRate(packet.imu[i], hingeAxes[i]));
          for (int axis = 0; axis < 3; ++axis)
            hingeWindows[2 + 3 * i + axis].add(packet.imu[i].a[axis]);
        }
      }
    } else if (still) {
      const float value = gravitySeparation(packet.imu[0], packet.imu[1]);
      if (std::isfinite(value)) windows[0].add(value);
    }
  } else {
    for (int i = 0; i < 4; ++i)
      if (windows[i].count < samplesNeeded && std::isfinite(packet.fsr[i].voltage))
        windows[i].add(packet.fsr[i].voltage);
  }
  unsigned collected = imuJob && KNEECARE_HINGE_GYRO ? hingeWindows[0].count : windows[0].count;
  if (!imuJob)
    for (int i = 1; i < 4; ++i) collected = std::min(collected, windows[i].count);
  const int percentage = int(collected * 100 / samplesNeeded);
  if (percentage / 25 != progress / 25) Serial.printf("Calibration %d%%\n", percentage);
  progress = percentage;
  if (collected < samplesNeeded && now - calibrationStarted < 8000) return;
  if (imuJob && KNEECARE_HINGE_GYRO) {
    bool accepted = collected >= samplesNeeded;
    for (int i = 0; i < 8; ++i) accepted &= hingeWindows[i].stable(i < 2 ? 1.5f : 0.5f);
    if (accepted) {
      hinge.zero(hingeWindows[0].mean(), hingeWindows[1].mean(), now);
      Serial.printf("IMU hinge zero complete: 0 deg; gyro biases %.3f, %.3f deg/s\n", hinge.upperBias, hinge.lowerBias);
    } else {
      Serial.printf("IMU hinge zero failed: %u/%d consecutive stationary samples or unstable window; retry z\n", collected, samplesNeeded);
    }
    imuCal = accepted ? "calibrated" : "failed";
    job = Job::idle;
    return;
  }
  bool accepted = windows[0].count >= samplesNeeded;
  if (imuJob) {
    accepted &= windows[0].stable(2.5f);
    if (accepted) zero = windows[0].mean();
    imuCal = accepted ? "calibrated" : "failed";
  } else {
    unsigned calibrated = 0;
    const char* names[] = {"heel", "medial", "lateral", "toe"};
    for (int i = 0; i < 4; ++i) {
      if (windows[i].count >= samplesNeeded && windows[i].stable(.06f)) {
        baselines[i] = windows[i].mean();
        ++calibrated;
        Serial.printf("FSR %s: baseline %.3f V\n", names[i], baselines[i]);
      } else {
        Serial.printf("FSR %s: calibration unavailable (%u/%d valid samples%s)\n", names[i],
                      windows[i].count, samplesNeeded,
                      windows[i].count >= samplesNeeded ? ", unstable" : "");
      }
    }
    fsrCal = calibrated ? "calibrated" : "failed";
    Serial.printf("FSR calibration complete: %u/4 channels\n", calibrated);
    job = Job::idle;
    return;
  }
  if (accepted) {
    if (imuJob) Serial.printf("IMU calibration complete: straight reference %.2f deg\n", zero);
    else Serial.println("FSR calibration complete: four unloaded baselines stored");
  } else if (windows[0].count < samplesNeeded) {
    Serial.printf("%s calibration failed: collected %u/%d valid samples; %s\n",
      imuJob ? "IMU" : "FSR", windows[0].count, samplesNeeded,
      imuJob ? "both sensors must be connected and stationary" : "all four channels must be readable and in range");
  } else {
    Serial.println(imuJob ? "IMU calibration failed: reference varied by more than 2.5 deg"
                          : "FSR calibration failed: an unloaded channel varied by more than 0.06 V");
  }
  job = Job::idle;
}

int diagnosticAddress = -1;
int diagnosticSample = 0;
unsigned long diagnosticLast = 0;

void startImuDiagnostic(int address, unsigned long now) {
  Serial.printf("IMU diagnostic requested: 0x%02X\n", unsigned(address));
  if (diagnosticAddress >= 0 || job != Job::idle) {
    Serial.println("Finish the active diagnostic or calibration first");
    return;
  }
  Wire.beginTransmission(address);
  const int probe = Wire.endTransmission();
  Wire.beginTransmission(address);
  Wire.write(0x6B);
  Wire.write(0x00);
  const int wake = Wire.endTransmission();

  uint8_t identity = 0;
  const auto read = readRegister(address, 0x75, &identity, 1);
  Serial.printf("IMU diagnostic 0x%02X: probe=%d wake=%d WHO_AM_I pointer=%d returned=%u consumed=%u",
                unsigned(address), probe, wake, read.pointerStatus,
                unsigned(read.requestedBytes), unsigned(read.receivedBytes));
  if (read.pointerStatus == 0 && read.requestedBytes == 1 && read.receivedBytes == 1)
    Serial.printf(" value=0x%02X\n", unsigned(identity));
  else
    Serial.println(" value=unavailable");
  Serial.println("Raw diagnostic counts only. Tilt this module during the six samples.");

  diagnosticAddress = address;
  diagnosticSample = 0;
  diagnosticLast = now;
}

void sampleImuDiagnostic(unsigned long now) {
  if (diagnosticAddress < 0 || now - diagnosticLast < 500) return;
  diagnosticLast = now;
  uint8_t bytes[14];
  const auto read = readRegister(diagnosticAddress, 0x3B, bytes, sizeof bytes);
  Serial.printf("IMU 0x%02X sample %d/6: 0x3B pointer=%d returned=%u consumed=%u",
                unsigned(diagnosticAddress), ++diagnosticSample, read.pointerStatus,
                unsigned(read.requestedBytes), unsigned(read.receivedBytes));
  if (read.pointerStatus == 0 && read.requestedBytes == sizeof bytes && read.receivedBytes == sizeof bytes)
    Serial.printf(" accel=(%d,%d,%d) gyro=(%d,%d,%d) raw counts\n",
                  signedWord(bytes), signedWord(bytes + 2), signedWord(bytes + 4),
                  signedWord(bytes + 8), signedWord(bytes + 10), signedWord(bytes + 12));
  else
    Serial.println(" vectors=unavailable");
  if (diagnosticSample == 6) {
    Serial.printf("IMU 0x%02X diagnostic complete\n", unsigned(diagnosticAddress));
    diagnosticAddress = -1;
  }
}

void dispatchSerialCommands(unsigned long now) {
  while (Serial.available()) {
    const int command = Serial.read();
    if (command == 'h') {
      showHingeRates = !showHingeRates;
      Serial.printf("Signed gyro diagnostic %s: 0x68 axis %+d, 0x69 axis %+d\n", showHingeRates ? "on" : "off", hingeAxes[0], hingeAxes[1]);
      continue;
    }
    if (command == 't' || command == 's') {
      startImuDiagnostic(imuAddress[command == 's'], now);
      continue;
    }
    if (command != 'z' && command != 'f') continue;
    if (diagnosticAddress >= 0) { Serial.println("Finish the active IMU diagnostic first"); continue; }
    if (job != Job::idle) { Serial.println("Calibration already collecting"); continue; }
    if (command == 'f' && cfg::adc == cfg::disabled) { Serial.println("Select the actual FSR ADC in config.local.h"); continue; }
    job = command == 'z' ? Job::imu : Job::fsr;
    calibrationStarted = now;
    progress = 0;
    for (auto& window : windows) window = Window{};
    if (job == Job::imu) {
      zero = filteredAngle = NAN;
      hinge = RelativeHinge{};
      hingeReferenceLost = false;
      for (auto& window : hingeWindows) window = Window{};
      imuCal = "collecting";
      Serial.println("Collecting: keep mounted thigh and shin sensors straight and still");
    } else {
      for (float& baseline : baselines) baseline = NAN;
      for (float& value : filteredFsr) value = NAN;
      for (bool& flag : contact) flag = false;
      fsrCal = "collecting";
      Serial.println("Collecting: leave all four FSR channels unloaded and still");
    }
  }
}

void networkTask(void*) {
  if (!cfg::ssid[0] || !cfg::url[0] || strncmp(cfg::url, "http://", 7) != 0) {
    Serial.println("Telemetry disabled: configure Wi-Fi and the HTTP LAN endpoint in config.local.h");
    vTaskDelete(nullptr);
    return;
  }
  char boot[20];
  snprintf(boot, sizeof boot, "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
  Serial.printf("Telemetry destination: %s\n", cfg::url);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  unsigned long sequence = 0, delayMs = 500, lastConnect = millis() - 11000;
  bool wasConnected = false, waitingClock = false;
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      if (wasConnected) Serial.println("Wi-Fi link lost");
      wasConnected = false;
      if (millis() - lastConnect > 10000) {
        lastConnect = millis();
        WiFi.begin(cfg::ssid, cfg::password);
        Serial.println("Connecting to configured Wi-Fi");
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }
    if (!wasConnected) {
      wasConnected = true;
      Serial.printf("Wi-Fi connected: %s\n", WiFi.localIP().toString().c_str());
      configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    }
    Snapshot sample;
    timeval now;
    const bool clockAvailable = gettimeofday(&now, nullptr) == 0;
    if (!clockAvailable || now.tv_sec < 1700000000) {
      if (!waitingClock) Serial.println("Waiting for SNTP; telemetry paused");
      waitingClock = true;
    } else if (xQueueReceive(snapshots, &sample, 0) == pdTRUE) {
      const unsigned long sampleAgeMs = millis() - sample.captured;
      if (sampleAgeMs >= 1000) {
        vTaskDelay(pdMS_TO_TICKS(500));
        continue;
      }
      waitingClock = false;
      char timestamp[40], date[28];
      tm utc;
      const int64_t capturedUs = int64_t(now.tv_sec) * 1000000 + now.tv_usec - int64_t(sampleAgeMs) * 1000;
      const time_t seconds = capturedUs / 1000000;
      gmtime_r(&seconds, &utc);
      strftime(date, sizeof date, "%Y-%m-%dT%H:%M:%S", &utc);
      snprintf(timestamp, sizeof timestamp, "%s.%03ldZ", date, long(capturedUs / 1000 % 1000));
      const auto payload = encode(sample.packet, cfg::device, boot, timestamp, sequence++);
      WiFiClient client;
      HTTPClient http;
      http.setConnectTimeout(1500);
      http.setTimeout(2000);
      if (!http.begin(client, cfg::url)) {
        Serial.println("Invalid HTTP endpoint configuration");
        delayMs = 5000;
      } else {
        http.addHeader("Content-Type", "application/json");
        if (cfg::token[0]) http.addHeader("X-KneeCare-Token", cfg::token);
        const int code = http.POST(String(payload.c_str()));
        if (code == 202) {
          Serial.printf("Telemetry accepted HTTP 202, sequence %lu\n", sequence - 1);
          if (sample.traceAngle) {
            Serial.printf("Angle trace boot=%s seq=%lu algorithm=%s raw=%.2f zero=%.2f final=%.2f cal=%s\n",
                          boot, sequence - 1, sample.packet.angleAlgorithm, sample.rawAngle,
                          sample.reference, sample.packet.angle, sample.packet.imuCal);
          }
          delayMs = 500;
        } else if (code < 0) {
          Serial.printf("HTTP transport %d: %s\n", code, HTTPClient::errorToString(code).c_str());
          delayMs = std::min(delayMs * 2, 8000UL);
        } else {
          const String body = http.getSize() >= 0 && http.getSize() <= 2048 ? http.getString() : "(body omitted)";
          Serial.printf("HTTP %d: %.300s\n", code, body.c_str());
          delayMs = code >= 400 && code < 500 ? 4000 : std::min(delayMs * 2, 8000UL);
        }
        http.end();
      }
    }
    vTaskDelay(pdMS_TO_TICKS(delayMs));
  }
}

void logSensors(const Packet& packet) {
  // Drop this snapshot if the UART is busy. The telemetry task has its own queue.
  char line[384];
  const auto& thigh = packet.imu[0];
  const auto& shin = packet.imu[1];
  const int length = snprintf(line, sizeof line,
    "Sensors: thigh ax=%.2f m/s2 (%s); shin ax=%.2f m/s2 (%s); angle=%.1f deg; "
    "FSR V heel=%.3f(%s) medial=%.3f(%s) lateral=%.3f(%s raw=%d) toe=%.3f(%s)\n",
    thigh.ok ? thigh.a[0] : NAN, thigh.error ? thigh.error : "ok",
    shin.ok ? shin.a[0] : NAN, shin.error ? shin.error : "ok", packet.angle,
    packet.fsr[0].voltage, packet.fsr[0].error ? packet.fsr[0].error : packet.fsr[0].status,
    packet.fsr[1].voltage, packet.fsr[1].error ? packet.fsr[1].error : packet.fsr[1].status,
    packet.fsr[2].voltage, packet.fsr[2].error ? packet.fsr[2].error : packet.fsr[2].status, packet.fsr[2].raw,
    packet.fsr[3].voltage, packet.fsr[3].error ? packet.fsr[3].error : packet.fsr[3].status);
  if (length > 0 && size_t(length) < sizeof line && Serial.availableForWrite() >= length)
    Serial.write(reinterpret_cast<const uint8_t*>(line), size_t(length));
}

void setup() {
  Serial.setTxBufferSize(1024);
  Serial.begin(115200);
  Serial.printf("KneeCare %s | %s | t: thigh, s: shin, h: signed gyro, z: IMU zero, f: FSR baseline\n",
                firmwareVersion, KNEECARE_HINGE_GYRO ? "relative hinge gyro" : "legacy gravity");
  Serial.printf("z: straight-leg zero; f: unloaded FSR baseline. Provisional range %.1f-%.1f deg\n", cfg::targetMin, cfg::targetMax);
  pinMode(motorPin, OUTPUT);
  digitalWrite(motorPin, LOW);
  if (!Wire.begin(21, 22, 50000)) {
    Serial.println("I2C initialization failed on GPIO 21/22");
  }
  Wire.setTimeOut(12);
  if (cfg::adc == cfg::direct) {
    analogReadResolution(12);
    for (const int pin : adcPins) analogSetPinAttenuation(pin, ADC_11db);
  }
  snapshots = xQueueCreate(1, sizeof(Snapshot));
  if (snapshots) {
    if (xTaskCreate(networkTask, "telemetry", 8192, nullptr, 1, nullptr) != pdPASS)
      Serial.println("Could not start telemetry task");
  } else Serial.println("Could not allocate telemetry queue");
}

void loop() {
  const unsigned long now = millis();
  if (motorUntil && int32_t(now - motorUntil) >= 0) {
    digitalWrite(motorPin, LOW);
    motorUntil = 0;
  }
  dispatchSerialCommands(now);
  sampleImuDiagnostic(now);
  static unsigned long last = 0;
  if (now - last < 50) { delay(1); return; }
  const unsigned long elapsedMs = now - last;
  last = now;
  Packet packet;
  packet.adc = cfg::adc == cfg::direct ? "esp32_adc1" : cfg::adc == cfg::ads1115 ? "ads1115" : nullptr;
  for (int i = 0; i < 2; ++i) {
    packet.imu[i] = imuRead(i);
    reportImuState(i, packet.imu[i]);
  }
  for (int i = 0; i < 4; ++i) packet.fsr[i] = fsrRead(i, elapsedMs);
  calibrate(packet, now);
  const float upperRate = hingeRate(packet.imu[0], hingeAxes[0]);
  const float lowerRate = hingeRate(packet.imu[1], hingeAxes[1]);
  float angle;
  float rawAngle = NAN;
  if (KNEECARE_HINGE_GYRO) {
    packet.angleAlgorithm = "relative_hinge_gyro_v1";
    const bool hadReference = hinge.referenced;
    angle = hinge.update(std::fabs(upperRate) < 249.5f ? upperRate : NAN,
                         std::fabs(lowerRate) < 249.5f ? lowerRate : NAN, now);
    if (hinge.referenced) rawAngle = hinge.angle;
    if (hadReference && !hinge.referenced) {
      imuCal = "uncalibrated";
      hingeReferenceLost = true;
      Serial.println("IMU hinge reference lost: missing frame, saturated gyro, or sample gap; retry z");
    }
  } else {
    rawAngle = gravitySeparation(packet.imu[0], packet.imu[1]);
    angle = zeroedGravityAngle(rawAngle, zero);
  }
  packet.imuCal = imuCal;
  packet.fsrCal = fsrCal;
  packet.progress = progress;
  if (cfg::adc == cfg::disabled) packet.diagnostic = "Confirm and select the FSR ADC path";
  if (hingeReferenceLost) packet.diagnostic = "Hinge reference lost. Hold straight and still, then send z.";
  if (std::isfinite(angle)) {
    filteredAngle = matchedSmoothing(std::isfinite(filteredAngle) ? filteredAngle : 0.0f,
                                     angle, .55f, elapsedMs);
    packet.angle = KNEECARE_HINGE_GYRO ? angle : filteredAngle;
    const bool above = filteredAngle > cfg::alertMax - (alertActive ? 3 : 0);
    if (above && !alertActive && cfg::vibration && (!lastBuzz || now - lastBuzz >= 3000)) {
      digitalWrite(motorPin, HIGH);
      motorUntil = now + 180;
      lastBuzz = now;
    }
    alertActive = above;
    packet.alert = above;
  } else {
    filteredAngle = NAN;
    alertActive = false;
  }
  const Snapshot snapshot{packet, millis(), showHingeRates, rawAngle,
                          KNEECARE_HINGE_GYRO ? (hinge.referenced ? 0.0f : NAN) : zero};
  if (snapshots) xQueueOverwrite(snapshots, &snapshot);
  static unsigned long lastLog = 0;
  if (now - lastLog >= 1000) {
    lastLog = now;
    if (showHingeRates) Serial.printf("Hinge gyro deg/s: 0x68=%+.3f 0x69=%+.3f lower-upper=%+.3f\n",
                                     upperRate, lowerRate, lowerRate - upperRate);
    logSensors(packet);
  }
}
