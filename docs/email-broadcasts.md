# Email Broadcasts

Every manual broadcast and automatic flood alert is emailed to active profiles in its target audience. The recipient list is filtered by the selected role, and each valid email address receives an individual message. Missing, invalid, and duplicate addresses are skipped.

## Configure Resend

1. Create a Resend account and verify the sender domain/address you want to use.
2. Create an API key with permission to send email.
3. In the Supabase Dashboard, open **Edge Functions → Secrets** for the production project and set:
   - `RESEND_API_KEY`: the Resend API key.
   - `BROADCAST_FROM_EMAIL`: the verified sender, for example `LDRRMO Alerts <alerts@example.org>`.
4. Ensure the `ldrrmo-api` Edge Function is deployed, then send a test broadcast to a restricted audience first. Changing Supabase Edge Function secrets does not require putting the API key in the website or source code.

Keep the API key in Supabase Secrets only; never put it in the frontend or source control. Recipient addresses may be Gmail or another email provider. The sender must be verified with Resend.

If either secret is missing, the selected broadcast channel still proceeds, but the result reports that email was not sent. The **Email** channel reports a failed delivery status when no email is delivered. Resend delivery counts and skipped/failed recipients are returned to the broadcast page without exposing recipient addresses.
