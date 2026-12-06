import { format } from 'date-fns';
import { Activity, AlertTriangle, BarChart3, CalendarClock, CloudRain, Cpu, Droplets, MapPin, RefreshCw, Ruler, Waves } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getIotDevices, getSensorReadings } from '@/lib/api';
import { DISTANCE_CRITICAL_CM, DISTANCE_WARNING_CM, getFloodDepthFeet, getFloodStage } from '@/lib/floodLevel';
import type { IotDevice, SensorReading } from '@/types/index';
import DashboardMap from './DashboardMap';

function DeviceIcon({ type }: { type: string }) {
  if (type === 'rainfall') return <CloudRain className="h-4 w-4 text-primary" />;
  if (type === 'distance') return <Ruler className="h-4 w-4 text-primary" />;
  return <Droplets className="h-4 w-4 text-primary" />;
}

function StatusDot({ status, stage, isAlert }: { status: string; stage?: string; isAlert?: boolean }) {
  if (stage === 'critical' || (isAlert && stage !== 'warning')) return <span className="h-2.5 w-2.5 rounded-full bg-red-600 critical-pulse shrink-0" />;
  if (stage === 'warning') return <span className="h-2.5 w-2.5 rounded-full bg-orange-500 critical-pulse shrink-0" />;
  if (status === 'active') return <span className="h-2.5 w-2.5 rounded-full bg-[hsl(var(--severity-low))] shrink-0" />;
  return <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/40 shrink-0" />;
}

function SensorChart({ readings, threshold, unit, device }: {
  readings: SensorReading[];
  threshold: number;
  unit: string;
  device: IotDevice;
}) {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  const isFloodDepthChart = device.sensor_type === 'distance'
    ? getFloodDepthFeet(device, 0) !== null
    : getFloodDepthFeet(device) !== null;
  const data = [...readings]
    .filter(r => new Date(r.recorded_at).getTime() >= cutoff)
    .reverse()
    .map(r => ({
      time: format(new Date(r.recorded_at), 'HH:mm'),
      value: isFloodDepthChart
        ? (getFloodDepthFeet(device, r.value) ?? r.value) / 3.28084
        : r.value,
    alert: r.is_alert,
    }));

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
          <XAxis dataKey="time" tick={{ fontSize: 9, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} interval="preserveStartEnd" />
          <YAxis tick={{ fontSize: 9, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
          <Tooltip
            contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 4, fontSize: 11 }}
            formatter={(v: number) => [`${v.toFixed(2)} ${isFloodDepthChart ? 'm' : unit}`, 'Reading']}
          />
          {device.sensor_type === 'distance' ? (
            <>
              <ReferenceLine y={DISTANCE_WARNING_CM} stroke="#f97316" strokeDasharray="3 3" label={{ value: `Warning ≤${DISTANCE_WARNING_CM} cm`, fill: '#f97316', fontSize: 9, position: 'insideTopRight' }} />
              <ReferenceLine y={DISTANCE_CRITICAL_CM} stroke="#dc2626" strokeDasharray="3 3" label={{ value: `Critical ≤${DISTANCE_CRITICAL_CM} cm`, fill: '#dc2626', fontSize: 9, position: 'insideTopRight' }} />
            </>
          ) : isFloodDepthChart ? (
            <>
              <ReferenceLine y={1.524} stroke="#f97316" strokeDasharray="3 3" label={{ value: 'High 1.524 m', fill: '#f97316', fontSize: 9, position: 'insideTopRight' }} />
              <ReferenceLine y={2.134} stroke="#dc2626" strokeDasharray="3 3" label={{ value: 'Critical 2.134 m', fill: '#dc2626', fontSize: 9, position: 'insideTopRight' }} />
            </>
          ) : (
            <ReferenceLine y={threshold} stroke="hsl(var(--severity-critical))" strokeDasharray="3 3" label={{ value: 'Threshold', fill: 'hsl(var(--severity-critical))', fontSize: 9, position: 'insideTopRight' }} />
          )}
          <Line type="monotone" dataKey="value" stroke={isFloodDepthChart ? '#f97316' : 'hsl(var(--primary))'} strokeWidth={1.5} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function IoTDashboard() {
  const [devices, setDevices] = useState<IotDevice[]>([]);
  const [readings, setReadings] = useState<Record<string, SensorReading[]>>({});
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(async () => {
    const devs = await getIotDevices();
    setDevices(devs);
    const readMap: Record<string, SensorReading[]> = {};
    await Promise.all(devs.map(async d => {
      readMap[d.id] = await getSensorReadings(d.id, 40);
    }));
    setReadings(readMap);
    setLoading(false);
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadAll(), 15000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  const activeDevices = devices.filter(device => device.status === 'active');
  const primary = activeDevices[0] ?? devices[0] ?? null;
  const primaryReadings = primary ? readings[primary.id] ?? [] : [];
  const primaryStage = primary ? getFloodStage(primary) : 'unsupported';
  const primaryReadingAge = primary?.last_reading_at
    ? Date.now() - new Date(primary.last_reading_at).getTime()
    : Number.POSITIVE_INFINITY;
  const primaryOnline = primary?.status === 'active'
    && primary.last_reading !== null
    && Number.isFinite(primaryReadingAge)
    && primaryReadingAge <= 15 * 60 * 1000;

  const waterLevelMeters = (device: IotDevice): number | null => {
    if (device.last_reading === null) return null;
    const depthFeet = getFloodDepthFeet(device);
    if (depthFeet !== null) return depthFeet / 3.28084;
    return null;
  };

  const currentMeters = primary ? waterLevelMeters(primary) : null;
  const stageLabel = !primary
    ? 'No Monitoring Station'
    : !primaryOnline
      ? 'Sensor Offline'
      : primaryStage === 'critical'
        ? 'Critical'
        : primaryStage === 'warning'
          ? 'High'
          : primaryStage === 'uncalibrated'
            ? 'Calibration Needed'
            : 'Normal';

  const alertItems = primaryReadings
    .filter(reading => {
      if (!primary) return false;
      const stage = getFloodStage(primary, reading.value);
      return reading.is_alert || stage === 'warning' || stage === 'critical';
    })
    .slice(0, 8);

  return (
    <div className="mx-auto w-full max-w-[1600px] p-3 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-[0.16em] text-primary">Operations Center</p>
          <h1 className="flex items-center gap-3 text-2xl font-bold text-slate-900">
            <Waves className="h-7 w-7 text-primary" />
            Flood Monitoring
          </h1>
          <p className="mt-1 text-sm text-slate-600">Real-Time Water Level from IoT Sensor</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex h-9 items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 text-sm font-semibold text-emerald-800">
            <span className={`h-2.5 w-2.5 rounded-full ${primaryOnline ? 'bg-emerald-600' : 'bg-slate-400'}`} />
            {primaryOnline ? 'Live Data' : 'No Live Reading'}
          </div>
          <Button variant="outline" size="sm" className="h-9 w-9 p-0" onClick={loadAll} disabled={loading} aria-label="Refresh flood monitoring data">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {[0, 1, 2].map(index => <Skeleton key={index} className="h-44 rounded-xl" />)}
        </div>
      ) : !primary ? (
        <Card className="border-dashed">
          <CardContent className="flex min-h-64 flex-col items-center justify-center p-8 text-center">
            <Cpu className="mb-3 h-10 w-10 text-slate-300" />
            <p className="text-lg font-bold text-slate-800">No Monitoring Station Registered</p>
            <p className="mt-2 max-w-md text-sm text-slate-600">Register an IoT flood monitoring device to display actual water-level readings.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="mb-4 grid gap-4 lg:grid-cols-3">
            <Card className="border-sky-100 bg-white">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base text-slate-800">
                  <Ruler className="h-5 w-5 text-primary" />
                  Current Water Level
                </CardTitle>
              </CardHeader>
              <CardContent className="flex min-h-32 items-center justify-between gap-4 px-5 pb-5">
                <div>
                  <p className="text-5xl font-bold tracking-tight text-sky-800">
                    {primaryOnline && currentMeters !== null ? currentMeters.toFixed(2) : '—'}
                    {primaryOnline && currentMeters !== null && <span className="ml-2 text-xl font-semibold">m</span>}
                  </p>
                  {!primaryOnline && <p className="mt-2 text-sm font-semibold text-slate-500">No current reading</p>}
                </div>
                {primaryOnline && (
                  <div className={`rounded-2xl border px-4 py-3 text-center ${
                    primaryStage === 'critical'
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : primaryStage === 'warning'
                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  }`}>
                    <div className="flex items-center justify-center gap-2 text-lg font-bold">
                      <span className={`flex h-7 w-7 items-center justify-center rounded-full ${
                        primaryStage === 'critical' ? 'bg-red-600' : primaryStage === 'warning' ? 'bg-amber-500' : 'bg-emerald-600'
                      } text-white`}>✓</span>
                      {stageLabel}
                    </div>
                    <p className="mt-1 text-xs font-medium">Safe or Configured Level</p>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="border-slate-200 bg-white">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base text-slate-800">
                  <Activity className="h-5 w-5 text-primary" />
                  Water Level Status
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 px-5 pb-5">
                {[
                  { label: 'Normal', color: 'bg-emerald-500', detail: 'Normal Water Level' },
                  { label: 'High', color: 'bg-amber-400', detail: 'High Water Level' },
                  { label: 'Critical', color: 'bg-red-600', detail: 'Critical Water Level' },
                ].map(item => (
                  <div key={item.label} className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className={`h-3.5 w-3.5 rounded-full ${item.color}`} />
                      <span className="text-sm font-semibold text-slate-800">{item.detail}</span>
                    </div>
                    {primaryOnline && stageLabel === item.label && <span className="text-xs font-bold text-slate-500">Current</span>}
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card className="border-slate-200 bg-white">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base text-slate-800">
                  <CalendarClock className="h-5 w-5 text-primary" />
                  Latest Reading
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 px-5 pb-5 text-sm">
                <div className="grid grid-cols-[130px_1fr] gap-2">
                  <span className="text-slate-500">Date and Time</span>
                  <strong className="break-words text-slate-800">{primary.last_reading_at ? format(new Date(primary.last_reading_at), 'MMM d, yyyy h:mm a') : 'No update recorded'}</strong>
                </div>
                <div className="grid grid-cols-[130px_1fr] gap-2">
                  <span className="text-slate-500">Latest Sensor Reading</span>
                  <strong className="text-slate-800">{primaryOnline ? `${primary.last_reading?.toFixed(2)} ${primary.alert_unit}` : 'No current reading'}</strong>
                </div>
                <div className="grid grid-cols-[130px_1fr] gap-2">
                  <span className="text-slate-500">Sensor Connection Status</span>
                  <strong className={primaryOnline ? 'text-emerald-700' : 'text-slate-600'}>{primaryOnline ? 'Connected' : 'Offline'}</strong>
                </div>
                <div className="grid grid-cols-[130px_1fr] gap-2">
                  <span className="text-slate-500">Monitoring Station</span>
                  <strong className="break-words text-slate-800">{primary.name}</strong>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card className="mb-4 border-slate-200 bg-white">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-lg text-slate-800">
                <BarChart3 className="h-5 w-5 text-primary" />
                Water Level History (Last 6 Hours)
              </CardTitle>
            </CardHeader>
            <CardContent className="px-5 pb-5">
              {primaryReadings.length > 0 ? (
                <SensorChart readings={primaryReadings} threshold={primary.alert_threshold} unit={primary.alert_unit} device={primary} />
              ) : (
                <div className="flex h-64 items-center justify-center text-sm text-slate-500">
                  No water-level history available.
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
            <Card className="min-h-[330px] border-slate-200 bg-white">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-lg text-slate-800">
                  <AlertTriangle className="h-5 w-5 text-amber-500" />
                  Alerts and Notifications
                </CardTitle>
              </CardHeader>
              <CardContent className="px-5 pb-5">
                {alertItems.length === 0 ? (
                  <div className="flex min-h-52 items-center justify-center text-center">
                    <div>
                      <span className="mx-auto mb-3 flex h-9 w-9 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">✓</span>
                      <p className="text-sm font-semibold text-slate-700">{primaryOnline ? 'No high or critical flood alerts.' : 'Sensor offline - no current alert can be confirmed.'}</p>
                    </div>
                  </div>
                ) : (
                  <div className="max-h-64 space-y-3 overflow-y-auto pr-1">
                    {alertItems.map(item => {
                      const stage = getFloodStage(primary, item.value);
                      return (
                        <div key={item.id} className="flex items-start gap-3 border-b border-slate-100 pb-3 last:border-0">
                          <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white ${
                            stage === 'critical' ? 'bg-red-600' : 'bg-amber-500'
                          }`}>
                            {stage === 'critical' ? '!' : '▲'}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-slate-800">{stage === 'critical' ? 'Critical water level reached.' : 'High water level reached.'}</p>
                            <p className="mt-1 text-xs text-slate-500">{format(new Date(item.recorded_at), 'MMM d, yyyy h:mm a')}</p>
                          </div>
                          <strong className="text-sm text-slate-700">{item.value.toFixed(2)} {item.unit}</strong>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="min-h-[330px] overflow-hidden border-slate-200 bg-white">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-lg text-slate-800">
                  <MapPin className="h-5 w-5 text-primary" />
                  Monitoring Station Map
                </CardTitle>
              </CardHeader>
              <CardContent className="h-[270px] p-0">
                <DashboardMap embedded />
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
