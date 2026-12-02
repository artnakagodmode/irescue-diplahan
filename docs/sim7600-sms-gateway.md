# SIM7600 SMS gateway

The website queues supervisor/admin SMS broadcasts in Supabase. An ESP32 polls the `ldrrmo-api` Edge Function over Wi-Fi, sends each message through the SIM7600 with `AT+CMGS`, then acknowledges the result. The browser never accesses the modem directly, and the Supabase service-role key must never be placed on the ESP32.

## Set up the backend

1. Apply these migrations after the initial schema, in order:
   - `supabase/migrations/20261202000000_sms_outbox.sql`
   - `supabase/migrations/20261202010000_add_distance_sensor_type.sql`
2. Deploy the updated function:

   ```sh
   supabase functions deploy ldrrmo-api --no-verify-jwt
   ```

3. Sign in as an administrator and register the ESP32 in **IoT Device Management**. Choose **Distance**, use centimeters, and give it a unique device code and descriptive name. The same registration and token are used for sensor uploads and SMS queue polling. Save the device token somewhere secure when it is shown; it is only shown once.
4. Ensure the registered device is active. Set up the ESP32's Wi-Fi internet access and verify that the SIM has SMS service/credit and the SIM7600 can send a test SMS.

## Flash the ESP32

The starter sketch is in `hardware/sim7600-sms-gateway/sim7600-sms-gateway.ino`.

1. In Arduino IDE, install the Espressif ESP32 board support and ArduinoJson 7.
2. Make a local copy of `secrets.h.example` named `secrets.h` in the same folder. Set the Wi-Fi name/password, public Supabase anon key, and registered device code/token. Use only the public anon key here, never the service-role key. `secrets.h` is ignored by Git; do not share or commit it. The Supabase URL and Google Trust Services root certificate are already set in the example.
3. Use **ESP32 Dev Module** as the board. Connect HC-SR04 TRIG to GPIO25 and its level-shifted ECHO output to GPIO26. Connect SIM7600 TX to ESP32 GPIO16 (RX), SIM7600 RX to ESP32 GPIO17 (TX), and share ground. The modem UART uses 115200 baud.
4. Power the SIM7600 using the supply specified for its carrier board; do not assume the ESP32 3.3 V output or a breadboard can provide the modem's peak current. Check the carrier's UART voltage requirements before wiring. Keep the HC-SR04 ECHO level shifter/divider in place; ESP32 GPIO is not 5 V tolerant.
5. Upload the sketch and open Serial Monitor at 115200 baud. The ESP32 connects to Wi-Fi, synchronizes its clock for TLS, uploads a distance reading every 15 seconds, and polls/sends/acknowledges SMS jobs every ten seconds.

## Device API

Use the Supabase project URL configured for the website. Both requests require the registered device code and the 64-character device token in `X-Device-Token`. The server returns JSON under a `data` property.

Poll no more often than every 10 seconds:

```http
GET https://PROJECT_REF.supabase.co/functions/v1/ldrrmo-api?action=device-sms-poll&device_code=DEVICE_CODE
X-Device-Token: DEVICE_TOKEN
```

An empty queue returns `{"data":{"messages":[]}}`. Each returned message has an `id`, `phone_number` in E.164 format, `message`, and `attempt_count`. Send the message to that number using the SIM7600, then acknowledge it:

```http
POST https://PROJECT_REF.supabase.co/functions/v1/ldrrmo-api?action=device-sms-result
X-Device-Token: DEVICE_TOKEN
Content-Type: application/json

{"device_code":"DEVICE_CODE","message_id":"MESSAGE_ID","sent":true}
```

If sending fails, set `sent` to `false` and include a short `error` string. The backend retries up to three times, including after a gateway restart. A message accepted by the cellular network but not acknowledged before a restart may be sent again; this is at-least-once delivery, not a carrier delivery receipt. Keep the token private, use HTTPS with certificate validation, and never send the service-role key from the device.

## Broadcast behavior

Choosing **SMS** on the broadcast page creates one outbox job for each active recipient with a Philippine mobile number (formats such as `09xxxxxxxxx` and `+639xxxxxxxxx` are accepted). Numbers that are missing or invalid are skipped and reported in the notification. The app does not currently record SMS consent; only send production alerts to recipients who agreed to receive them. Titles are prepended to the SMS; the combined message is limited to 670 characters to bound Unicode multipart length. Long texts may use multiple carrier-billed SMS parts. A broadcast remains pending until all gateway jobs finish; partial delivery failures are shown in notification status.

The HC-SR04 reports **distance from the sensor to the reflecting surface**, in centimeters. It does not directly measure water depth. The current backend threshold rule alerts when a reading is greater than or equal to the threshold, so do not treat raw distance as flood depth. To generate meaningful rising-water alerts, calibrate the sensor's mounting height and convert distance to water height before choosing an alert threshold.

The backend queue and starter firmware are ready for setup, but have not been tested on your physical board or live Supabase project. Keep emergency SMS testing limited to consenting test numbers until the gateway is verified. Cellular SMS is billed by the carrier; longer Unicode messages may be split into multiple parts.
