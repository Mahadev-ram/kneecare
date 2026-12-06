#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <algorithm>
#include <sys/time.h>
#include "processing.h"
#if __has_include("config.local.h")
#include "config.local.h"
#else
#include "config.example.h"
#endif

static constexpr int imuAddress[] = {0x68, 0x69};
static constexpr int adcPins[] = {32, 33, 34, 35};
static constexpr int motorPin = 25;
static constexpr int samplesNeeded = 60;
static constexpr float adsVoltsPerCount = 4.096f / 32768;
static_assert(cfg::loadingPolarity == 1 || cfg::loadingPolarity == -1, "Loading polarity must be +1 or -1");
static_assert(cfg::targetMin >= 0 && cfg::targetMin < cfg::targetMax && cfg::targetMax <= 180, "Invalid exercise target");
static_assert(cfg::alertMax > 0 && cfg::alertMax <= 180, "Invalid alert angle");

struct Snapshot { Packet packet; unsigned long captured; };
QueueHandle_t snapshots;
bool imuReady[2] = {};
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
bool readReg(int address, int reg, uint8_t* data, uint8_t size) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(uint8_t(address), size) != size) return false;
  for (uint8_t i = 0; i < size; ++i) data[i] = Wire.read();
  return true;
}
int16_t signedWord(const uint8_t* bytes) {
  return int16_t((uint16_t(bytes[0]) << 8) | bytes[1]);
}
ImuSample imuRead(int i) {
  ImuSample sample;
  const int addr = imuAddress[i];
  uint8_t bytes[14];
  if (!imuReady[i]) {
    uint8_t identity;
    if (!readReg(addr, 0x75, &identity, 1) || identity != 0x68) return sample;
    imuReady[i] = writeReg(addr, 0x6B, 1) && writeReg(addr, 0x1A, 3) &&
                  writeReg(addr, 0x1B, 0) && writeReg(addr, 0x1C, 0);
    sample.error = "initializing";
    return sample;
  }
  if (!readReg(addr, 0x3B, bytes, sizeof bytes)) {
    imuReady[i] = false;
    sample.error = "i2c_read_failed";
    return sample;
  }
  sample.ok = true;
  sample.error = nullptr;
  for (int k = 0; k < 3; ++k) {
    sample.a[k] = signedWord(bytes + 2*k) * (9.80665f / 16384);
    sample.g[k] = signedWord(bytes + 8 + 2*k) / 131.0f;
  }
  if (!gravityValid(sample)) sample.error = "acceleration_outside_estimator_window";
  return sample;
}

FsrSample fsrRead(int i) {
  FsrSample sample;
  if (cfg::adc == cfg::disabled) { sample.error = "adc_path_disabled"; return sample; }
  if (cfg::adc == cfg::direct) {
    sample.raw = analogRead(adcPins[i]);
    sample.voltage = analogReadMilliVolts(adcPins[i]) / 1000.0f;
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
  const float previous = filteredFsr[i];
  filteredFsr[i] = std::isfinite(previous) ? previous + .25f*(sample.voltage-previous) : sample.voltage;
  if (std::isfinite(baselines[i])) {
    sample.baseline = baselines[i];
    sample.adjusted = adjustedVoltage(filteredFsr[i], sample.baseline, cfg::loadingPolarity);
    const float threshold = cfg::contactV[i];
    contact[i] = sample.adjusted >= (contact[i] ? .8f*threshold : threshold);
    sample.contact = contact[i];
  }
  return sample;
}

void calibrate(const Packet& packet, unsigned long now) {
  if (job == Job::idle) return;
  const bool imuJob = job == Job::imu;
  if (imuJob) {
    if (stationary(packet.imu[0]) && stationary(packet.imu[1])) {
      float value = wrap(pitch(packet.imu[1], cfg::shinSign) - pitch(packet.imu[0], cfg::thighSign));
      if (windows[0].count) value = windows[0].mean() + wrap(value - windows[0].mean());
      windows[0].add(value);
    }
  } else {
    bool valid = true;
    for (const auto& reading : packet.fsr) valid &= std::isfinite(reading.voltage);
    if (valid) for (int i = 0; i < 4; ++i) windows[i].add(packet.fsr[i].voltage);
  }
  const int percentage = int(windows[0].count * 100 / samplesNeeded);
  if (percentage / 25 != progress / 25) Serial.printf("Calibration %d%%\n", percentage);
  progress = percentage;
  if (windows[0].count < samplesNeeded && now - calibrationStarted < 8000) return;
  bool accepted = windows[0].count >= samplesNeeded;
  if (imuJob) {
    accepted &= windows[0].stable(2.5f);
    if (accepted) zero = windows[0].mean();
    imuCal = accepted ? "calibrated" : "failed";
  } else {
    for (const auto& window : windows) accepted &= window.stable(.06f);
    if (accepted) for (int i = 0; i < 4; ++i) baselines[i] = windows[i].mean();
    fsrCal = accepted ? "calibrated" : "failed";
  }
  Serial.println(accepted ? "Calibration complete" : "Calibration failed: insufficient valid or stable samples");
  job = Job::idle;
}

void serialCalibration(unsigned long now) {
  while (Serial.available()) {
    const int command = Serial.read();
    if (command != 'z' && command != 'f') continue;
    if (job != Job::idle) { Serial.println("Calibration already collecting"); continue; }
    if (command == 'f' && cfg::adc == cfg::disabled) { Serial.println("Select the actual FSR ADC in config.local.h"); continue; }
    job = command == 'z' ? Job::imu : Job::fsr;
    calibrationStarted = now;
    progress = 0;
    for (auto& window : windows) window = Window{};
    if (job == Job::imu) {
      zero = filteredAngle = NAN;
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
    "FSR V heel=%.3f(%s) medial=%.3f(%s) lateral=%.3f(%s) toe=%.3f(%s)\n",
    thigh.ok ? thigh.a[0] : NAN, thigh.error ? thigh.error : "ok",
    shin.ok ? shin.a[0] : NAN, shin.error ? shin.error : "ok", packet.angle,
    packet.fsr[0].voltage, packet.fsr[0].error ? packet.fsr[0].error : packet.fsr[0].status,
    packet.fsr[1].voltage, packet.fsr[1].error ? packet.fsr[1].error : packet.fsr[1].status,
    packet.fsr[2].voltage, packet.fsr[2].error ? packet.fsr[2].error : packet.fsr[2].status,
    packet.fsr[3].voltage, packet.fsr[3].error ? packet.fsr[3].error : packet.fsr[3].status);
  if (length > 0 && size_t(length) < sizeof line && Serial.availableForWrite() >= length)
    Serial.write(reinterpret_cast<const uint8_t*>(line), size_t(length));
}

void setup() {
  Serial.setTxBufferSize(1024);
  Serial.begin(115200);
  Serial.printf("KneeCare firmware %s boot\n", firmwareVersion);
  Serial.printf("z: straight-leg zero; f: unloaded FSR baseline. Provisional range %.1f-%.1f deg\n", cfg::targetMin, cfg::targetMax);
  pinMode(motorPin, OUTPUT);
  digitalWrite(motorPin, LOW);
  if (!Wire.begin(21, 22, 100000)) {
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
  serialCalibration(now);
  static unsigned long last = 0;
  if (now - last < 50) { delay(1); return; }
  last = now;
  Packet packet;
  packet.adc = cfg::adc == cfg::direct ? "esp32_adc1" : cfg::adc == cfg::ads1115 ? "ads1115" : nullptr;
  for (int i = 0; i < 2; ++i) packet.imu[i] = imuRead(i);
  for (int i = 0; i < 4; ++i) packet.fsr[i] = fsrRead(i);
  calibrate(packet, now);
  packet.imuCal = imuCal;
  packet.fsrCal = fsrCal;
  packet.progress = progress;
  if (cfg::adc == cfg::disabled) packet.diagnostic = "Confirm and select the FSR ADC path";
  if (std::isfinite(zero) && gravityValid(packet.imu[0]) && gravityValid(packet.imu[1])) {
    const float angle = std::fmax(0, cfg::flexionSign *
      wrap(pitch(packet.imu[1], cfg::shinSign) - pitch(packet.imu[0], cfg::thighSign) - zero));
    filteredAngle = std::isfinite(filteredAngle) ? filteredAngle + .22f*(angle-filteredAngle) : angle;
    packet.angle = filteredAngle;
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
  const Snapshot snapshot{packet, millis()};
  if (snapshots) xQueueOverwrite(snapshots, &snapshot);
  static unsigned long lastLog = 0;
  if (now - lastLog >= 1000) {
    lastLog = now;
    logSensors(packet);
  }
}
