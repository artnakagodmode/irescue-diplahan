ALTER TABLE public.profiles
  ADD COLUMN sms_alerts_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN sms_alerts_consented_at timestamptz;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_sms_alerts_consent_timestamp
  CHECK (NOT sms_alerts_enabled OR sms_alerts_consented_at IS NOT NULL);

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_sms_alerts_valid_phone
  CHECK (
    NOT sms_alerts_enabled
    OR (
      phone IS NOT NULL
      AND regexp_replace(phone, '[[:space:]().-]', '', 'g')
        ~ '^([+]639[0-9]{9}|639[0-9]{9}|09[0-9]{9}|9[0-9]{9})$'
    )
  );

CREATE INDEX idx_profiles_sms_alerts_enabled
  ON public.profiles (role, id)
  WHERE is_active = true AND sms_alerts_enabled = true;

INSERT INTO public.notifications (title, body, channel, status, target_user_id, sent_at)
SELECT
  'Set up emergency SMS alerts',
  CASE
    WHEN profile.phone IS NULL
      OR regexp_replace(profile.phone, '[[:space:]().-]', '', 'g')
        !~ '^([+]639[0-9]{9}|639[0-9]{9}|09[0-9]{9}|9[0-9]{9})$'
    THEN 'Please add a valid Philippine mobile number on the Notifications page, then opt in to SMS alerts to receive emergency broadcasts by text. SMS requires cellular signal, and carrier charges may apply.'
    ELSE 'Your phone number is on file. To receive emergency broadcasts by SMS, opt in on the Notifications page. SMS requires cellular signal, and carrier charges may apply.'
  END,
  'in_app',
  'sent',
  profile.id,
  now()
FROM public.profiles AS profile
WHERE profile.is_active = true
  AND profile.sms_alerts_enabled = false
  AND NOT EXISTS (
    SELECT 1
    FROM public.notifications AS existing
    WHERE existing.target_user_id = profile.id
      AND existing.title = 'Set up emergency SMS alerts'
  );

CREATE OR REPLACE FUNCTION public.link_auth_user_to_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  linked_id bigint;
  signup_phone text;
  normalized_phone text;
  wants_sms boolean;
BEGIN
  IF NEW.email IS NULL OR NEW.email_confirmed_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE auth_user_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  signup_phone := NULLIF(btrim(NEW.raw_user_meta_data ->> 'phone'), '');
  normalized_phone := regexp_replace(COALESCE(signup_phone, ''), '[[:space:]().-]', '', 'g');
  wants_sms := COALESCE(NEW.raw_user_meta_data ->> 'sms_alerts_enabled' = 'true', false)
    AND normalized_phone ~ '^([+]639[0-9]{9}|639[0-9]{9}|09[0-9]{9}|9[0-9]{9})$';

  UPDATE public.profiles
  SET auth_user_id = NEW.id,
      phone = COALESCE(signup_phone, phone)
  WHERE lower(email) = lower(NEW.email)
    AND auth_user_id IS NULL
  RETURNING id INTO linked_id;

  IF linked_id IS NOT NULL THEN
    UPDATE public.profiles
    SET sms_alerts_enabled = wants_sms,
        sms_alerts_consented_at = CASE WHEN wants_sms THEN now() ELSE NULL END
    WHERE id = linked_id;
    RETURN NEW;
  END IF;

  INSERT INTO public.profiles (
    auth_user_id, email, full_name, phone, address, role,
    sms_alerts_enabled, sms_alerts_consented_at
  )
  VALUES (
    NEW.id,
    lower(NEW.email),
    COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''), split_part(NEW.email, '@', 1)),
    signup_phone,
    NULLIF(NEW.raw_user_meta_data ->> 'address', ''),
    'resident',
    wants_sms,
    CASE WHEN wants_sms THEN now() ELSE NULL END
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.stamp_sms_alert_consent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.sms_alerts_enabled AND NOT OLD.sms_alerts_enabled THEN
    NEW.sms_alerts_consented_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.stamp_sms_alert_consent() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_stamp_sms_alert_consent
BEFORE UPDATE OF sms_alerts_enabled ON public.profiles
FOR EACH ROW
WHEN (NOT OLD.sms_alerts_enabled AND NEW.sms_alerts_enabled)
EXECUTE FUNCTION public.stamp_sms_alert_consent();

CREATE OR REPLACE FUNCTION public.reset_sms_alert_consent_on_phone_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.sms_alerts_enabled := false;
  NEW.sms_alerts_consented_at := NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_sms_alert_consent_on_phone_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_reset_sms_alert_consent_on_phone_change
BEFORE UPDATE OF phone ON public.profiles
FOR EACH ROW
WHEN (OLD.phone IS DISTINCT FROM NEW.phone)
EXECUTE FUNCTION public.reset_sms_alert_consent_on_phone_change();

CREATE OR REPLACE FUNCTION public.cancel_pending_sms_on_opt_out()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  affected_notification_id bigint;
BEGIN
  IF OLD.sms_alerts_enabled AND NOT NEW.sms_alerts_enabled THEN
    FOR affected_notification_id IN
      UPDATE public.sms_outbox
      SET status = 'failed',
          error_message = 'Recipient opted out before SMS delivery.',
          updated_at = now()
      WHERE target_user_id = NEW.id
        AND status = 'pending'
      RETURNING notification_id
    LOOP
      PERFORM public.refresh_sms_notification(affected_notification_id);
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_pending_sms_on_opt_out() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_cancel_pending_sms_on_opt_out
AFTER UPDATE ON public.profiles
FOR EACH ROW
WHEN (OLD.sms_alerts_enabled AND NOT NEW.sms_alerts_enabled)
EXECUTE FUNCTION public.cancel_pending_sms_on_opt_out();

CREATE OR REPLACE FUNCTION public.claim_sms_outbox(p_device_id bigint, p_limit integer DEFAULT 1)
RETURNS TABLE(id bigint, notification_id bigint, phone_number text, message text, attempt_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_limit < 1 OR p_limit > 3 THEN
    RAISE EXCEPTION 'Claim limit must be between 1 and 3' USING ERRCODE = '22023';
  END IF;

  UPDATE public.sms_outbox AS outbox
  SET status = 'failed',
      claimed_by = NULL,
      claimed_at = NULL,
      error_message = 'SMS delivery timed out after the maximum number of attempts.',
      updated_at = now()
  WHERE outbox.status = 'sending'
    AND outbox.claimed_at < now() - interval '3 minutes'
    AND outbox.attempt_count >= 3;

  UPDATE public.sms_outbox AS outbox
  SET status = 'pending',
      claimed_by = NULL,
      claimed_at = NULL,
      updated_at = now()
  WHERE outbox.status = 'sending'
    AND outbox.claimed_at < now() - interval '3 minutes'
    AND outbox.attempt_count < 3;

  UPDATE public.sms_outbox AS outbox
  SET status = 'failed',
      claimed_by = NULL,
      claimed_at = NULL,
      error_message = 'Recipient did not have active SMS consent when the alert was queued.',
      updated_at = now()
  FROM public.profiles AS recipient
  WHERE outbox.target_user_id = recipient.id
    AND outbox.status = 'pending'
    AND (
      recipient.is_active IS NOT TRUE
      OR recipient.sms_alerts_enabled IS NOT TRUE
      OR recipient.sms_alerts_consented_at IS NULL
      OR recipient.sms_alerts_consented_at > outbox.created_at
    );

  RETURN QUERY
  WITH available AS (
    SELECT outbox.id
    FROM public.sms_outbox AS outbox
    JOIN public.profiles AS recipient ON recipient.id = outbox.target_user_id
    WHERE outbox.status = 'pending'
      AND outbox.attempt_count < 3
      AND recipient.is_active = true
      AND recipient.sms_alerts_enabled = true
      AND recipient.sms_alerts_consented_at <= outbox.created_at
    ORDER BY outbox.created_at, outbox.id
    FOR UPDATE OF outbox SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.sms_outbox AS outbox
  SET status = 'sending',
      attempt_count = outbox.attempt_count + 1,
      claimed_by = p_device_id,
      claimed_at = now(),
      updated_at = now()
  FROM available
  WHERE outbox.id = available.id
  RETURNING
    outbox.id,
    outbox.notification_id,
    outbox.phone_number::text,
    outbox.message::text,
    outbox.attempt_count::integer;

  UPDATE public.notifications AS notification
  SET status = CASE
        WHEN EXISTS (
          SELECT 1 FROM public.sms_outbox AS outbox
          WHERE outbox.notification_id = notification.id
            AND outbox.status IN ('pending', 'sending')
        ) THEN 'pending'
        WHEN EXISTS (
          SELECT 1 FROM public.sms_outbox AS outbox
          WHERE outbox.notification_id = notification.id
            AND outbox.status = 'failed'
        ) THEN 'failed'
        ELSE 'sent'
      END,
      sent_at = CASE
        WHEN EXISTS (
          SELECT 1 FROM public.sms_outbox AS outbox
          WHERE outbox.notification_id = notification.id
            AND outbox.status IN ('pending', 'sending', 'failed')
        ) THEN NULL
        ELSE now()
      END,
      error_message = CASE
        WHEN EXISTS (
          SELECT 1 FROM public.sms_outbox AS outbox
          WHERE outbox.notification_id = notification.id
            AND outbox.status = 'failed'
        ) THEN concat_ws(' ', nullif(notification.error_message, ''), 'One or more SMS deliveries failed.')
        ELSE notification.error_message
      END
  WHERE notification.channel = 'sms'
    AND notification.status = 'pending'
    AND EXISTS (
      SELECT 1 FROM public.sms_outbox AS outbox
      WHERE outbox.notification_id = notification.id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_sms_outbox(bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sms_outbox(bigint, integer) TO service_role;
