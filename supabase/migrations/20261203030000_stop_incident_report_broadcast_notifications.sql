CREATE OR REPLACE FUNCTION public.submit_emergency_report(
  p_reporter_id bigint,
  p_emergency_type text,
  p_severity text,
  p_description text,
  p_latitude numeric,
  p_longitude numeric,
  p_address_text text,
  p_photo_url text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_report_id bigint;
  v_role text;
BEGIN
  SELECT role INTO v_role FROM public.profiles
  WHERE id = p_reporter_id AND is_active = true;
  IF v_role IS DISTINCT FROM 'resident' THEN
    RAISE EXCEPTION 'Only active residents can submit emergency reports' USING ERRCODE = '42501';
  END IF;
  IF (p_latitude IS NULL) <> (p_longitude IS NULL) THEN
    RAISE EXCEPTION 'Provide both coordinates, or leave both empty' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.emergency_reports
    (reporter_id, emergency_type, severity, description, latitude, longitude, address_text, photo_url)
  VALUES
    (p_reporter_id, p_emergency_type, p_severity, p_description, p_latitude, p_longitude, p_address_text, p_photo_url)
  RETURNING id INTO v_report_id;

  INSERT INTO public.audit_logs(user_id, action, table_name, record_id)
  VALUES (p_reporter_id, 'report_created', 'emergency_reports', v_report_id::text);

  RETURN v_report_id;
END;
$$;
