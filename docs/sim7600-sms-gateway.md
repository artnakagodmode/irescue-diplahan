# SIM7600 SMS gateway

The website can queue supervisor/admin SMS broadcasts in Supabase. An ESP32 polls the `ldrrmo-api` Edge Function over Wi-Fi, sends each message through the SIM7600 with `AT+CMGS`, then acknowledges the result. The browser never accesses the modem directly, and the Supabase service-role key must never be placed on the ESP32. SMS is currently disabled until a working GSM gateway is installed and verified.

## Set up the backend

1. Apply these migrations after the initial schema, in order:
   - `supabase/migrations/20261202000000_sms_outbox.sql`
   - `supabase/migrations/20261202010000_add_distance_sensor_type.sql`
   - `supabase/migrations/20261203000000_push_subscriptions.sql`
   - `supabase/migrations/20261203010000_sms_alert_opt_in.sql`
   - `supabase/migrations/20261203020000_calibrated_flood_alerts.sql`
2. Deploy the updated function:

   ```sh
   supabase functions deploy ldrrmo-api --no-verify-jwt
   ```

3. Keep the Edge Function secret `SMS_GATEWAY_ENABLED` unset or set to anything except `true` while the gateway is unavailable. This prevents new SMS queueing and makes device polling return an empty queue. Set it to exactly `true` only after a working gateway is installed and verified. Automatic flood SMS additionally requires `FLOOD_SMS_GATEWAY_ENABLED=true`.
4. Sign in as an administrator and register the ESP32 in **IoT Device Management**. Choose **Distance**, use centimeters, and give it a unique device code and descriptive name. The same registration and token are used for sensor uploads and SMS queue polling. Save the device token somewhere secure when it is shown; it is only shown once.
5. Ensure the registered device is active. Set up the ESP32's Wi-Fi internet access and verify that the SIM has SMS service/credit. Use only a consenting test number for any test SMS.

## Flash the ESP32

The starter sketch is in `hardware/sim7600-sms-gateway/sim7600-sms-gateway.ino`.

1. In Arduino IDE, install the Espressif ESP32 board support and ArduinoJson 7.
2. Make a local copy of `secrets.h.example` named `secrets.h` in the same folder. Set the Wi-Fi name/password, public Supabase anon key, and registered device code/token. Use only the public anon key here, never the service-role key. `secrets.h` is ignored by Git; do not share or commit it. The Supabase URL and Google Trust Services root certificate are already set in the example.
3. Use **ESP32 Dev Module** as the board. Connect HC-SR04 TRIG to GPIO25 and its level-shifted ECHO output to GPIO26. For SMS gateway use, connect SIM7600 TX to ESP32 GPIO16 (RX), SIM7600 RX to ESP32 GPIO17 (TX), and share ground. The modem UART uses 115200 baud.
4. For SMS gateway use, power the SIM7600 using the supply specified for its carrier board; do not assume the ESP32 3.3 V output or a breadboard can provide the modem's peak current. Check the carrier's UART voltage requirements before wiring. Keep the HC-SR04 ECHO level shifter/divider in place; ESP32 GPIO is not 5 V tolerant.
5. SMS queue polling is enabled by default in the sketch. Keep `ENABLE_SMS_GATEWAY` set to `true` only when the modem is wired and powered safely, `secrets.h` contains the registered device credentials, and the SIM has SMS service. The gateway sends pending queued messages as soon as it polls, so check for stale queued alerts before enabling it. Set it to `false` for sensor-only testing or to pause SMS delivery.
6. Upload the sketch and open Serial Monitor at 115200 baud. The ESP32 connects to Wi-Fi, synchronizes its clock for TLS, and uploads a distance reading every 15 seconds. SMS polling runs every ten seconds only when `ENABLE_SMS_GATEWAY` is `true`.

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

While `SMS_GATEWAY_ENABLED` is not exactly `true`, broadcasts do not queue SMS and device polling returns no messages. SMS controls on the website show that service is unavailable. When a gateway is restored, enable the setting only after checking for stale queued messages. With the gateway enabled, broadcasts queue SMS alongside the selected in-app, browser-push, or email channel for active recipients who provide a valid Philippine mobile number and explicitly opt in. New residents enter their phone number during registration and can separately consent to SMS; consent defaults off. Changing a phone number resets consent, and opting out cancels unclaimed messages. Actual delivery requires the registered ESP32/SIM7600 gateway to be online, powered, and provisioned with SMS service. Recipient phones need cellular signal; mobile data is not required. Carrier SMS charges may apply.

The HC-SR04 reports **distance from the sensor to the reflecting surface**, in centimeters. It does not directly measure water depth; as water rises, this distance gets smaller. Distance-sensor alerts do not require a zero-water calibration: a reading of **25 cm or less** triggers the warning/evacuation notification, and **15 cm or less** triggers the critical notification. Each stage is sent once until the distance rises above 25 cm, which re-arms the alerts. Warning notifications use the water-level alert sound, while critical notifications use the siren sound when browser audio is allowed. The optional 0-ft waterline reference in **IoT Device Management** is only used to estimate water depth in feet on sensor charts; enter the measured vertical sensor-to-water distance when the gauge reads 0 ft.

Non-distance water-level sensors that report feet or meters continue to use the calibrated 5 ft warning and 7 ft critical thresholds. Flood alerts create an in-app notification for active residents; the backend also attempts browser push and email, and queues SMS only for residents who opted in. Automatic flood SMS stays paused unless the Edge Function environment setting `FLOOD_SMS_GATEWAY_ENABLED` is exactly `true`; only enable it after the gateway is safely wired, configured, and tested. The supplied sound is attempted for each new in-app broadcast while the website is open. Residents can tap **Enable sound** on their home page to test it and authorize browser playback; if autoplay is still blocked, they can tap **Play alert sound** on the alert. Background push uses the device's normal notification sound; browsers do not reliably support custom MP3 sounds for system notifications.

The integrated firmware and alert workflow still need verification on the installed sensor and physical board. Keep emergency SMS testing limited to consenting test numbers until the gateway is verified. Cellular SMS is billed by the carrier; longer Unicode messages may be split into multiple parts.
