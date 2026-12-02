ALTER TABLE public.iot_devices
  DROP CONSTRAINT IF EXISTS iot_devices_sensor_type_check;

ALTER TABLE public.iot_devices
  ADD CONSTRAINT iot_devices_sensor_type_check
  CHECK (sensor_type IN ('water_level', 'rainfall', 'wind_speed', 'temperature', 'distance'));
