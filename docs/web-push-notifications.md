# Browser push notifications

The site is an installable PWA, and Web Push works in supported browsers such as Chrome, Firefox, and Safari. Users can opt in on each supported device; permission is requested only after they tap **Enable notifications**. Push is sent to opted-in browsers, while the in-app alert remains available to other users when they return to the site.

## Configure the push service

1. Generate a VAPID key pair locally:

   ```sh
   node scripts/generate-web-push-vapid-keys.mjs
   ```

   The command prints a JSON object containing a private key. Keep it secret; do not commit it, paste it into chat, or expose it in frontend configuration.

2. In the Supabase project's **Edge Functions → Secrets**, set:
   - `WEBPUSH_VAPID_KEYS` to the complete generated JSON object.
   - `WEBPUSH_CONTACT` to a valid contact URI, such as `mailto:alerts@example.org`.

3. Apply the database migration and deploy the API:

   ```sh
   supabase db push
   supabase functions deploy ldrrmo-api --no-verify-jwt
   ```

4. Deploy the updated website over HTTPS.

## Enable a device

After signing in, tap **Enable notifications** and accept the browser/OS permission prompt. Browsers require this user action while the site is open; they cannot ask permission while the site is closed. Once permission is granted and the device is subscribed, the service worker can show operating-system pop-up alerts while the site tab is closed. Android and desktop users can use a supported browser without installing the PWA. On iPhone or iPad, add the site to the Home Screen and open it from there; Web Push requires iOS/iPadOS 16.4 or newer. Notification permission must be granted separately in each browser/device.

Every broadcast sends browser push alongside its selected channel to opted-in devices in the selected audience. Push can show an operating-system notification while the app is closed; users without a push subscription can still see the in-app alert when they return. The app requests vibration for foreground alerts on supported devices, and push notifications request vibration through the browser/operating system.

Browser permission is per device and can be changed later in device/browser settings. Push requires an internet connection and cannot be delivered to a browser where the user has not granted notification permission. Vibration depends on browser/device support and may be suppressed by operating-system settings, silent mode, or Do Not Disturb; desktop computers may not have vibration hardware. Emergency push notifications request the device's default notification sound, and browsers do not reliably support custom notification sounds.
