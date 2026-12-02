# LDRRMO Diplahan Emergency Response System

This repository preserves the existing React/Vite application and deploys its frontend as a Render Static Site. Supabase supplies PostgreSQL, Authentication, private photo storage, Row Level Security, and the `ldrrmo-api` Edge Function. The browser uses only the Supabase project URL and public anon key; the service-role key stays server-side.

The migration files define the target schema and application adapter. **They do not contain a copy of your live MySQL records or uploaded files.** No database transfer or live deployment has been run from this repository. Export and back up any existing XAMPP database before following the optional data-import section below.

## 1. Create and configure Supabase

1. Create a Supabase Free project. From **Project Settings → API**, copy the Project URL and the public anon key. Never put the service-role key in the frontend, `.env`, GitHub, or Render.
2. In the new project's **SQL Editor**, run [`supabase/migrations/20261116000000_initial_schema.sql`](./supabase/migrations/20261116000000_initial_schema.sql) once. It creates the initial application tables, constraints, indexes, triggers, RPCs, RLS policies, and a private `report-photos` bucket. Then run [`supabase/migrations/20261202000000_sms_outbox.sql`](./supabase/migrations/20261202000000_sms_outbox.sql) and [`supabase/migrations/20261202010000_add_distance_sensor_type.sql`](./supabase/migrations/20261202010000_add_distance_sensor_type.sql) in order. These are for a fresh project in timestamp order; they are not idempotent upgrade scripts for an existing schema.
3. Install the Supabase CLI, authenticate, link the project, and deploy the Edge Function:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase functions deploy ldrrmo-api --no-verify-jwt
   ```

   `supabase/config.toml` disables the gateway JWT check because the same function accepts device-token sensor submissions. The function itself validates each user bearer token against Supabase Auth before any user action; the sensor endpoint validates a registered device token. Confirm the deployment has `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` available as Edge Function secrets. Supabase normally injects these project values. If a value is missing, add it in the Edge Function secret settings only; do not print or commit it.
4. Configure **Authentication → URL Configuration** after Render assigns the site URL:
   - Site URL: `https://YOUR-SITE.onrender.com`
   - Redirect URL: `https://YOUR-SITE.onrender.com/**`
   - Enable email confirmation if you want signup email verification. Supabase's default email delivery has provider/rate limits; configure an SMTP provider only if you accept that service's terms/cost.

## 2. First administrator and user accounts

There are no default users or passwords. Create a resident account through `/register` and confirm its email if confirmation is enabled. To grant the initial administrator, first verify the account's linked profile in the SQL Editor:

```sql
SELECT id, email, role, is_active, auth_user_id
FROM public.profiles
WHERE lower(email) = lower('admin@example.gov.ph');
```

After confirming this is the intended account, promote it:

```sql
UPDATE public.profiles
SET role = 'admin'
WHERE lower(email) = lower('admin@example.gov.ph')
  AND auth_user_id IS NOT NULL;
```

The SQL Editor runs with database-owner privileges; restrict access to trusted project administrators. Admin-created accounts are created in Supabase Auth by the Edge Function, and the administrator supplies their initial password securely. Legacy MySQL password hashes are not imported. An imported user can register using the same email to link the confirmed Supabase Auth account to the existing profile, or an administrator can create that account and securely provide an initial password. The app does not currently have a self-service password-reset screen; administrators must use User Management or Supabase Auth account administration to reset/re-invite users.

## 3. Optional, non-destructive MySQL data import

Do this only if you have existing records to preserve. Back up the source database first and retain an untouched copy. Apply the initial schema and import into a **separate, fresh Supabase staging project**, not into a populated production project. This migration is a one-time schema creation script, not an upgrade script; do not run it against an existing application schema. Importing into a fresh staging project leaves any current production database untouched while you validate the copy. The schema preserves numeric IDs and foreign-key relationships, but does not transfer rows or files automatically.

1. Use phpMyAdmin/MySQL tools to export CSVs with headers for the tables listed in `xampp/database.sql`. Do not export password hashes into the new system. Normalize profile emails to lowercase and resolve duplicates before import; the PostgreSQL profile email constraint is unique.
2. Import in dependency order, preserving each source numeric `id`:
   1. `profiles` (exclude legacy password columns; leave `auth_user_id` empty)
   2. `evacuation_centers`, `emergency_reports`, `iot_devices`, `system_config`
   3. `report_assignments`, `safe_routes`, `status_updates`, `location_updates`, `sensor_readings`, `notifications`, `caller_logs`, `audit_logs`, `login_attempts`
   4. `notification_reads` after both its referenced profiles and notifications
3. Map MySQL JSON columns to PostgreSQL `jsonb` (notably `safe_routes.path_json`, `audit_logs.old_values`, and `audit_logs.new_values`); ensure dates, booleans, enum-like values, nulls, and decimal GPS coordinates are valid PostgreSQL CSV values. Skip columns not present in the new schema, including password hashes and `sms_api_key`. The schema seeds several `system_config` keys: inspect same-key source settings and keep a separate reconciliation list; never use `ON CONFLICT DO UPDATE` or otherwise overwrite a target value during bulk import. Import only keys not already present, and manually review conflicting settings before any deliberate future change. Configure provider credentials as Edge Function secrets if a provider is later implemented; never copy them into the frontend-readable settings table. Do not drop, truncate, or replace target/source rows to resolve import errors; investigate and correct the CSV or mapping instead.
4. After imports, reset each identity sequence so later inserts do not collide with imported IDs:

   ```sql
   DO $$
   DECLARE
     table_name text;
   BEGIN
     FOREACH table_name IN ARRAY ARRAY[
       'profiles', 'evacuation_centers', 'emergency_reports', 'report_assignments',
       'safe_routes', 'status_updates', 'location_updates', 'iot_devices',
       'sensor_readings', 'notifications', 'notification_reads', 'caller_logs',
       'audit_logs', 'login_attempts'
     ]
     LOOP
       EXECUTE format(
         'SELECT setval(pg_get_serial_sequence(%L, %L), coalesce(max(id), 1), max(id) IS NOT NULL) FROM public.%I',
         'public.' || table_name, 'id', table_name
       );
     END LOOP;
   END $$;
   ```

5. Uploaded XAMPP photos are not in the SQL database. Copy them separately to the private Supabase `report-photos` bucket after each owner's Supabase Auth account exists. Use the Auth user's UUID as the first path segment and a UUID filename with `.jpg`, `.png`, `.webp`, or `.gif` extension (for example `AUTH-UUID/PHOTO-UUID.jpg`); the Edge Function accepts only this path format. Update each imported `emergency_reports.photo_url` to that private object path. Do not leave old localhost/XAMPP URLs in the imported rows.
6. Each imported account's profile remains unlinked until a matching Supabase Auth user is email-confirmed (when confirmation is enabled). The Auth trigger then links the profile and preserves its role. Verify the email/profile match and assigned role before users sign in. Passwords must be reset; hashes from MySQL cannot authenticate in Supabase.

CSV import behavior varies by tool and invalid dates, JSON, or legacy values can prevent loading. Validate row counts and foreign keys against the source before changing any production endpoint. Keep the original MySQL database and current Supabase production data unchanged until an authorized cutover decision. If the destination already contains live data, stop: this ID-preserving import procedure is not a merge plan. Use a staging project and prepare an explicit key-mapping/reconciliation plan for any future merge; do not bulk-import over live tables. No data migration is claimed until you complete and verify this process.

## 4. Local frontend development

Install Node.js 22+ and Corepack, copy [`.env.example`](./.env.example) to `.env`, and set:

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
```

Then run:

```sh
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

No XAMPP, Apache, PHP, or local MySQL is required by the current frontend. The `xampp/` directory remains as the legacy schema/API and optional source for exporting old data; it is not used by the production build.

## 5. GitHub and Render Static Site

Create an empty GitHub repository, then from this project directory initialize and push the source (do not upload `.env` or other secrets):

```powershell
git init -b main
git add .
git commit -m "Prepare LDRRMO Supabase deployment"
git remote add origin https://github.com/YOUR_ACCOUNT/YOUR_REPOSITORY.git
git push -u origin main
```

For an existing Git repository, use its normal `git add`, `git commit`, and `git push` workflow instead of `git init` or adding a second remote. In Render, create a **Static Site** connected to that GitHub repository, or use the included Blueprint. Exact settings:

| Setting | Value |
|---|---|
| Build command | `corepack enable && corepack prepare pnpm@10.0.0 --activate && pnpm install --frozen-lockfile && pnpm build` |
| Publish directory | `dist` |
| Node version | `22.16.0` |
| Environment variable | `VITE_SUPABASE_URL` = Supabase Project URL |
| Environment variable | `VITE_SUPABASE_ANON_KEY` = Supabase public anon key |
| SPA fallback | Rewrite `/*` to `/index.html` (in `render.yaml`) |

These are public build-time values; do not set a service-role key on Render. The included [`render.yaml`](./render.yaml) selects Render's static runtime, uses `pnpm-lock.yaml`, publishes `dist`, and configures the SPA rewrite.

Render Static Sites and Supabase Free have usage limits and plan terms that can change. Check each provider's current limits; a free configuration is not a guarantee of unlimited or permanently free usage.

## 6. Feature availability and manual verification

The existing resident/staff/admin screens are retained and their API adapter now calls the Edge Function. The schema and handlers support resident/admin authentication and roles, incident reporting/status/history, GPS data, private incident photos, assignment, dashboard/analytics queries, evacuation centers, safe routes, flood devices/readings, caller logs, audit logs, and in-app notifications. Resident incident-map markers use rounded coordinates and omit addresses; exact incident coordinates remain staff-visible. This describes implemented code paths, not successful live Supabase tests.

Before public use, test with actual Supabase accounts and data:

- Confirm email signup/login, logout, session refresh, and the administrator reset/re-invitation procedure.
- Verify resident queries cannot read other residents' reports or perform staff/admin actions; verify staff and admin functions with distinct role accounts.
- Create/read a report with and without GPS, upload a private photo, and check signed-photo access as owner, staff, and another resident.
- Exercise assignment, status transitions, reports/history, map locations, dashboard counts, evacuation centers, sensor ingestion with a real device token, and audit entries.
- Try REST calls directly with the public anon key to confirm RLS denies protected writes and limits reads.
- On the deployed Render URL, refresh nested routes and confirm they load through the SPA rewrite.

Features that require attention or another service:

- Browser GPS requires device permission. Address lookup (Photon) and map tiles (OpenStreetMap/Esri) use external providers and depend on their availability and terms.
- Flood and distance readings require actual registered hardware or a trusted gateway; the ESP32/SIM7600 starter sketch posts raw ultrasonic distance readings every 15 seconds. Protect device tokens.
- In-app notifications are stored and shown in the app. SMS broadcasts can be queued for a registered GSM gateway; configure and flash the provided ESP32 sketch to poll the queue and send/acknowledge texts through the SIM7600 before SMS delivery is operational. See the [SIM7600 SMS gateway guide](./docs/sim7600-sms-gateway.md). Email and push delivery are not configured.
- The existing offline queue hook is not wired into the report submission flow; offline emergency submissions are not currently guaranteed.
- Live Auth, RLS, Storage, Edge Function, import, and Render deployment tests require your Supabase/Render projects and were not run here.
