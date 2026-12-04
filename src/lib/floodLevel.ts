import type { IotDevice } from '@/types/index';

export type FloodStage = 'normal' | 'warning' | 'critical' | 'uncalibrated' | 'unsupported';

export const DISTANCE_WARNING_CM = 25;
export const DISTANCE_CRITICAL_CM = 15;

export function getFloodDepthFeet(device: IotDevice, reading = device.last_reading): number | null {
  if (reading === null || !Number.isFinite(Number(reading))) return null;

  if (device.sensor_type === 'distance') {
    const zeroDistanceCm = Number(device.zero_water_distance_cm);
    if (!Number.isFinite(zeroDistanceCm) || zeroDistanceCm <= 0) return null;
    return Math.max(0, (zeroDistanceCm - Number(reading)) / 30.48);
  }

  if (device.sensor_type !== 'water_level') return null;
  const unit = device.alert_unit.trim().toLowerCase();
  if (unit === 'ft' || unit === 'feet') return Math.max(0, Number(reading));
  if (unit === 'm' || unit === 'meter' || unit === 'meters') {
    return Math.max(0, Number(reading) * 3.28084);
  }
  return null;
}

export function getFloodStage(device: IotDevice, reading = device.last_reading): FloodStage {
  if (device.sensor_type === 'distance') {
    if (reading === null || !Number.isFinite(Number(reading))) return 'unsupported';
    if (Number(reading) <= DISTANCE_CRITICAL_CM) return 'critical';
    if (Number(reading) <= DISTANCE_WARNING_CM) return 'warning';
    return 'normal';
  }
  const depthFeet = getFloodDepthFeet(device, reading);
  if (depthFeet === null) return 'unsupported';
  if (depthFeet >= 7) return 'critical';
  if (depthFeet >= 5) return 'warning';
  return 'normal';
}
