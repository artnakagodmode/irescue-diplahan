ALTER TABLE public.notifications
  ADD COLUMN latitude numeric(10, 7),
  ADD COLUMN longitude numeric(10, 7),
  ADD CONSTRAINT chk_notification_coordinates CHECK ((latitude IS NULL) = (longitude IS NULL)),
  ADD CONSTRAINT chk_notification_latitude CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  ADD CONSTRAINT chk_notification_longitude CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180);

CREATE OR REPLACE FUNCTION public.record_sensor_reading(
  p_device_id bigint,
  p_reading numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_device public.iot_devices;
  v_alert boolean;
  v_depth_ft numeric;
  v_stage smallint := 0;
  v_latched_stage smallint := 0;
  v_notification_id bigint;
  v_notification_ids jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_device FROM public.iot_devices
  WHERE id = p_device_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The device is inactive or does not exist' USING ERRCODE = 'P0002';
  END IF;

  IF v_device.sensor_type = 'distance' THEN
    IF p_reading < 2 OR p_reading > 400 THEN
      RAISE EXCEPTION 'Distance readings must be between 2 and 400 cm' USING ERRCODE = '22023';
    END IF;
    v_stage := CASE
      WHEN p_reading <= 15 THEN 2
      WHEN p_reading <= 25 THEN 1
      ELSE 0
    END;
    v_latched_stage := v_device.flood_alert_latched_stage;
  ELSIF v_device.sensor_type = 'water_level'
    AND lower(v_device.alert_unit) IN ('ft', 'feet', 'm', 'meter', 'meters')
  THEN
    IF lower(v_device.alert_unit) IN ('ft', 'feet') THEN
      v_depth_ft := greatest(0, p_reading);
    ELSE
      v_depth_ft := greatest(0, p_reading * 3.28084);
    END IF;

    v_stage := CASE
      WHEN v_depth_ft >= 7 THEN 2
      WHEN v_depth_ft >= 5 THEN 1
      ELSE 0
    END;
    v_latched_stage := v_device.flood_alert_latched_stage;
  ELSE
    v_alert := p_reading >= v_device.alert_threshold;
    INSERT INTO public.sensor_readings(device_id, value, unit, is_alert)
    VALUES (v_device.id, p_reading, v_device.alert_unit, v_alert);
    UPDATE public.iot_devices
    SET last_reading = p_reading, last_reading_at = now()
    WHERE id = v_device.id;
    IF v_alert THEN
      INSERT INTO public.notifications(title, body, channel, status, target_role, sent_at, latitude, longitude)
      SELECT 'Sensor Alert: ' || v_device.name,
             'Measured ' || p_reading::text || ' ' || v_device.alert_unit
               || '; configured threshold is ' || v_device.alert_threshold::text
               || ' ' || v_device.alert_unit || '.',
             'in_app', 'sent', roles.role, now(), v_device.latitude, v_device.longitude
      FROM (VALUES ('ldrrmo_staff'), ('supervisor'), ('admin')) AS roles(role);
    END IF;
    RETURN jsonb_build_object('accepted', true, 'is_alert', v_alert);
  END IF;

  IF v_stage = 0 THEN
    v_latched_stage := 0;
  ELSIF v_stage = 2 AND v_latched_stage < 2 THEN
    IF v_device.sensor_type = 'distance' THEN
      INSERT INTO public.notifications (title, body, channel, status, target_role, sent_at, latitude, longitude)
      VALUES (
        'Flood Critical: Water is 15 cm from sensor',
        format(
          '%s detected the water surface %s cm from the sensor. Critical flood danger: evacuate immediately and move to safety.',
          v_device.name,
          round(p_reading, 2)
        ),
        'in_app',
        'sent',
        'resident',
        now(),
        v_device.latitude,
        v_device.longitude
      )
      RETURNING id INTO v_notification_id;
    ELSE
      INSERT INTO public.notifications (title, body, channel, status, target_role, sent_at, latitude, longitude)
      VALUES (
        'Flood Critical: Water level reached 7 ft',
        format(
          '%s reports a critical flood level of 7 ft (current level: %s ft). Follow official LDRRMO instructions and move to safety.',
          v_device.name,
          round(v_depth_ft, 2)
        ),
        'in_app',
        'sent',
        'resident',
        now(),
        v_device.latitude,
        v_device.longitude
      )
      RETURNING id INTO v_notification_id;
    END IF;
    v_notification_ids := v_notification_ids || jsonb_build_array(v_notification_id);
    v_latched_stage := 2;
  ELSIF v_stage = 1 AND v_latched_stage < 1 THEN
    IF v_device.sensor_type = 'distance' THEN
      INSERT INTO public.notifications (title, body, channel, status, target_role, sent_at, latitude, longitude)
      VALUES (
        'Flood Warning: Water is 25 cm from sensor',
        format(
          '%s detected the water surface %s cm from the sensor. Warning level reached: prepare to evacuate and follow official LDRRMO instructions.',
          v_device.name,
          round(p_reading, 2)
        ),
        'in_app',
        'sent',
        'resident',
        now(),
        v_device.latitude,
        v_device.longitude
      )
      RETURNING id INTO v_notification_id;
    ELSE
      INSERT INTO public.notifications (title, body, channel, status, target_role, sent_at, latitude, longitude)
      VALUES (
        'Flood Warning: Water level reached 5 ft',
        format(
          '%s reports that the flood level has reached 5 ft (current level: %s ft). Monitor official LDRRMO updates and prepare for possible evacuation.',
          v_device.name,
          round(v_depth_ft, 2)
        ),
        'in_app',
        'sent',
        'resident',
        now(),
        v_device.latitude,
        v_device.longitude
      )
      RETURNING id INTO v_notification_id;
    END IF;
    v_notification_ids := v_notification_ids || jsonb_build_array(v_notification_id);
    v_latched_stage := 1;
  END IF;

  v_alert := v_stage > 0;
  INSERT INTO public.sensor_readings(device_id, value, unit, is_alert)
  VALUES (v_device.id, p_reading, v_device.alert_unit, v_alert);
  UPDATE public.iot_devices
  SET last_reading = p_reading,
      last_reading_at = now(),
      flood_alert_latched_stage = v_latched_stage
  WHERE id = v_device.id;

  RETURN jsonb_build_object(
    'accepted', true,
    'is_alert', v_alert,
    'water_depth_ft', v_depth_ft,
    'alert_stage', CASE
      WHEN v_device.sensor_type = 'distance' AND v_stage = 2 THEN 'critical'
      WHEN v_device.sensor_type = 'distance' AND v_stage = 1 THEN 'warning'
      WHEN v_device.sensor_type = 'distance' THEN 'normal'
      WHEN v_depth_ft IS NULL THEN 'unsupported'
      WHEN v_stage = 2 THEN 'critical'
      WHEN v_stage = 1 THEN 'warning'
      ELSE 'normal'
    END,
    'flood_notification_ids', v_notification_ids
  );
END;
$$;
