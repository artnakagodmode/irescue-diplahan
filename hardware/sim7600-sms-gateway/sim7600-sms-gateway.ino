#include <ArduinoJson.h>
#include <ctype.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>

#include "secrets.h"

constexpr int MODEM_RX_PIN = 16;
constexpr int MODEM_TX_PIN = 17;
constexpr unsigned long MODEM_BAUD = 115200;
constexpr bool ENABLE_SMS_GATEWAY = true;
constexpr unsigned long POLL_INTERVAL_MS = 10000;
constexpr int TRIG_PIN = 25;
constexpr int ECHO_PIN = 26;
constexpr unsigned long READING_INTERVAL_MS = 15000;
constexpr unsigned long ECHO_TIMEOUT_US = 30000;
constexpr float MIN_DISTANCE_CM = 2.0;
constexpr float MAX_DISTANCE_CM = 400.0;
constexpr size_t MAX_RESPONSE_BYTES = 12000;

HardwareSerial modem(2);
String apiBase;
unsigned long lastPoll = 0;
unsigned long lastReading = 0;
bool clockSynchronized = false;

String urlEncode(const String& value) {
  const char* hex = "0123456789ABCDEF";
  String encoded;
  for (size_t i = 0; i < value.length(); i++) {
    const uint8_t c = static_cast<uint8_t>(value[i]);
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      encoded += static_cast<char>(c);
    } else {
      encoded += '%';
      encoded += hex[c >> 4];
      encoded += hex[c & 0x0F];
    }
  }
  return encoded;
}

void synchronizeClock() {
  if (clockSynchronized) return;
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  const unsigned long started = millis();
  while (millis() - started < 30000) {
    if (time(nullptr) >= 1700000000) {
      clockSynchronized = true;
      return;
    }
    delay(250);
  }
  Serial.println("NTP time sync failed; HTTPS requests need a valid clock.");
}

const char* wifiStatusLabel(wl_status_t status) {
  switch (status) {
    case WL_NO_SSID_AVAIL: return "SSID not found";
    case WL_CONNECT_FAILED: return "connection or authentication failed";
    case WL_CONNECTION_LOST: return "connection lost";
    case WL_DISCONNECTED: return "disconnected";
    case WL_CONNECTED: return "connected";
    default: return "other Wi-Fi status";
  }
}

void connectWiFi() {
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    Serial.print("Connecting to Wi-Fi");
    const unsigned long started = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - started < 20000) {
      delay(500);
      Serial.print('.');
    }
    if (WiFi.status() != WL_CONNECTED) {
      Serial.printf("\nWi-Fi connection failed: %s (%d)\n",
        wifiStatusLabel(WiFi.status()), static_cast<int>(WiFi.status()));
      return;
    }
    Serial.printf("\nWi-Fi connected. IP: %s\n", WiFi.localIP().toString().c_str());
  }
  synchronizeClock();
}

bool waitForModem(const char* expected, unsigned long timeoutMs) {
  String response;
  const unsigned long started = millis();
  while (millis() - started < timeoutMs) {
    while (modem.available()) {
      const char c = static_cast<char>(modem.read());
      response += c;
      if (response.indexOf("ERROR") >= 0 || response.indexOf("+CMS ERROR") >= 0) return false;
      if (response.indexOf(expected) >= 0) return true;
    }
    delay(1);
  }
  return false;
}

bool sendCommand(const String& command, const char* expected, unsigned long timeoutMs = 5000) {
  while (modem.available()) modem.read();
  modem.print(command);
  modem.print("\r\n");
  return waitForModem(expected, timeoutMs);
}

bool initializeModem() {
  modem.begin(MODEM_BAUD, SERIAL_8N1, MODEM_RX_PIN, MODEM_TX_PIN);
  for (int attempt = 0; attempt < 5; attempt++) {
    if (sendCommand("AT", "OK")) break;
    if (attempt == 4) return false;
    delay(1000);
  }
  if (!sendCommand("ATE0", "OK")) return false;
  if (!sendCommand("AT+CMGF=1", "OK")) return false;
  if (!sendCommand("AT+CSCS=\"UCS2\"", "OK")) return false;
  if (!sendCommand("AT+CSMP=17,167,0,8", "OK")) return false;
  return true;
}

void appendHexWord(String& output, uint16_t value) {
  const char* hex = "0123456789ABCDEF";
  output += hex[(value >> 12) & 0x0F];
  output += hex[(value >> 8) & 0x0F];
  output += hex[(value >> 4) & 0x0F];
  output += hex[value & 0x0F];
}

String encodeUcs2(const String& text) {
  String encoded;
  for (size_t i = 0; i < text.length();) {
    const uint8_t first = static_cast<uint8_t>(text[i++]);
    uint32_t codePoint;
    size_t continuationCount;
    if (first < 0x80) {
      codePoint = first;
      continuationCount = 0;
    } else if ((first & 0xE0) == 0xC0) {
      codePoint = first & 0x1F;
      continuationCount = 1;
    } else if ((first & 0xF0) == 0xE0) {
      codePoint = first & 0x0F;
      continuationCount = 2;
    } else if ((first & 0xF8) == 0xF0) {
      codePoint = first & 0x07;
      continuationCount = 3;
    } else {
      return "";
    }

    if (i + continuationCount > text.length()) return "";
    for (size_t j = 0; j < continuationCount; j++) {
      const uint8_t next = static_cast<uint8_t>(text[i++]);
      if ((next & 0xC0) != 0x80) return "";
      codePoint = (codePoint << 6) | (next & 0x3F);
    }
    if (codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) return "";

    if (codePoint <= 0xFFFF) {
      appendHexWord(encoded, static_cast<uint16_t>(codePoint));
    } else {
      codePoint -= 0x10000;
      appendHexWord(encoded, static_cast<uint16_t>(0xD800 + (codePoint >> 10)));
      appendHexWord(encoded, static_cast<uint16_t>(0xDC00 + (codePoint & 0x3FF)));
    }
  }
  return encoded;
}

bool sendSms(const String& phoneNumber, const String& message) {
  const String encodedNumber = encodeUcs2(phoneNumber);
  const String encodedMessage = encodeUcs2(message);
  if (encodedNumber.isEmpty() || encodedMessage.isEmpty()) return false;

  if (!sendCommand("AT+CMGF=1", "OK")) return false;
  if (!sendCommand("AT+CSCS=\"UCS2\"", "OK")) return false;
  if (!sendCommand("AT+CSMP=17,167,0,8", "OK")) return false;

  while (modem.available()) modem.read();
  modem.print("AT+CMGS=\"");
  modem.print(encodedNumber);
  modem.print("\"\r\n");
  if (!waitForModem(">", 10000)) return false;

  modem.print(encodedMessage);
  modem.write(0x1A);
  if (!waitForModem("+CMGS:", 60000)) return false;
  return waitForModem("OK", 10000);
}

bool requestApi(const String& url, const String* body, String& responseBody) {
  WiFiClientSecure client;
  client.setCACert(SUPABASE_ROOT_CA);

  HTTPClient request;
  request.setTimeout(20000);
  if (!request.begin(client, url)) return false;
  request.addHeader("apikey", SUPABASE_ANON_KEY);
  request.addHeader("X-Device-Token", DEVICE_TOKEN);
  if (body != nullptr) request.addHeader("Content-Type", "application/json");

  const int status = body == nullptr
    ? request.GET()
    : request.POST(*body);
  responseBody = request.getString();
  request.end();
  return status >= 200 && status < 300;
}

bool acknowledgeMessage(const String& messageId, bool sent, const String& error) {
  JsonDocument body;
  body["device_code"] = DEVICE_CODE;
  body["message_id"] = messageId;
  body["sent"] = sent;
  if (!sent) body["error"] = error;

  String payload;
  serializeJson(body, payload);
  String response;
  const String url = apiBase + "?action=device-sms-result";
  return requestApi(url, &payload, response);
}

bool readDistanceCm(float& distanceCm) {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  const unsigned long duration = pulseIn(ECHO_PIN, HIGH, ECHO_TIMEOUT_US);
  if (duration == 0) return false;
  distanceCm = duration * 0.0343 / 2.0;
  return distanceCm >= MIN_DISTANCE_CM && distanceCm <= MAX_DISTANCE_CM;
}

void uploadDistanceReading() {
  float distanceCm;
  if (!readDistanceCm(distanceCm)) {
    Serial.println("HC-SR04 returned no echo or a distance outside 2-400 cm.");
    return;
  }

  JsonDocument body;
  body["device_code"] = DEVICE_CODE;
  body["reading"] = distanceCm;
  String payload;
  serializeJson(body, payload);

  String response;
  const String url = apiBase + "?action=device-reading";
  if (!requestApi(url, &payload, response)) {
    Serial.println("Distance reading upload failed; check the device code/token and API deployment.");
    return;
  }
  Serial.printf("Uploaded distance: %.2f cm\n", distanceCm);
}

void pollSmsQueue() {
  String response;
  const String url = apiBase + "?action=device-sms-poll&device_code=" + urlEncode(DEVICE_CODE);
  if (!requestApi(url, nullptr, response)) {
    Serial.println("SMS queue request failed; check Wi-Fi, device credentials, and API deployment.");
    return;
  }
  if (response.length() > MAX_RESPONSE_BYTES) {
    Serial.println("SMS queue response was too large.");
    return;
  }

  JsonDocument document;
  if (deserializeJson(document, response)) {
    Serial.println("SMS queue returned invalid JSON.");
    return;
  }

  JsonArray messages = document["data"]["messages"].as<JsonArray>();
  for (JsonObject message : messages) {
    const String messageId = message["id"] | "";
    const String phoneNumber = message["phone_number"] | "";
    const String text = message["message"] | "";
    if (messageId.isEmpty() || phoneNumber.isEmpty() || text.isEmpty()) {
      Serial.println("Skipping an invalid SMS queue item.");
      continue;
    }

    Serial.printf("Sending SMS job %s\n", messageId.c_str());
    const bool sent = sendSms(phoneNumber, text);
    const String error = sent ? "" : "SIM7600 AT+CMGS failed or timed out.";
    if (!acknowledgeMessage(messageId, sent, error)) {
      Serial.printf("Could not acknowledge SMS job %s; it may be retried.\n", messageId.c_str());
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  digitalWrite(TRIG_PIN, LOW);
  apiBase = String(SUPABASE_URL);
  while (apiBase.endsWith("/")) apiBase.remove(apiBase.length() - 1);
  apiBase += "/functions/v1/ldrrmo-api";

  if (ENABLE_SMS_GATEWAY && !initializeModem()) {
    Serial.println("SIM7600 did not respond. Check UART wiring, power, and baud rate.");
  }
  connectWiFi();
  if (ENABLE_SMS_GATEWAY) lastPoll = millis() - POLL_INTERVAL_MS;
}

void loop() {
  connectWiFi();
  if (millis() - lastReading >= READING_INTERVAL_MS) {
    lastReading = millis();
    uploadDistanceReading();
  }
  if (ENABLE_SMS_GATEWAY && millis() - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = millis();
    pollSmsQueue();
  }
  delay(50);
}
