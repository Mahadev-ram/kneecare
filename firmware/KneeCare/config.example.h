#pragma once
namespace cfg {
constexpr char ssid[] = "";
constexpr char password[] = "";
constexpr char url[] = "http://10.33.33.160:8018/api/telemetry";
constexpr char token[] = "";
constexpr char device[] = "kneecare-esp32-01";
enum Adc { disabled, direct, ads1115 };
constexpr Adc adc = disabled; // Set to direct or ads1115 after tracing the wiring.
constexpr int adsAddress = 0x48; // ADDR tied to GND
constexpr int thighSign = 1, shinSign = 1, flexionSign = 1;
constexpr float contactV[4] = {.15f, .15f, .15f, .15f};
constexpr float targetMin = 10, targetMax = 45, alertMax = 45;
constexpr int loadingPolarity = 1; // +1 when voltage rises with load
constexpr bool vibration = false;
}
