import { format } from 'date-fns';
import { Activity, AlertTriangle, CloudRain, Cpu, Droplets, RefreshCw, Ruler } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getIotDevices, getSensorReadings } from '@/lib/api';
import { DISTANCE_CRITICAL_CM, DISTANCE_WARNING_CM, getFloodDepthFeet, getFloodStage } from '@/lib/floodLevel';
import type { IotDevice, SensorReading } from '@/types/index';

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
  const isFloodDepthChart = device.sensor_type !== 'distance' && getFloodDepthFeet(device, 0) !== null;
  const data = [...readings].reverse().slice(-30).map(r => ({
    time: format(new Date(r.recorded_at), 'HH:mm'),
    value: isFloodDepthChart
      ? getFloodDepthFeet(device, r.value) ?? r.value
      : r.value,
    alert: r.is_alert,
  }));

  return (
    <div className="h-28 w-full mt-2">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
          <XAxis dataKey="time" tick={{ fontSize: 9, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} interval="preserveStartEnd" />
          <YAxis tick={{ fontSize: 9, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
          <Tooltip
            contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 4, fontSize: 11 }}
            formatter={(v: number) => [`${v.toFixed(2)} ${isFloodDepthChart ? 'ft' : unit}`, 'Reading']}
          />
          {device.sensor_type === 'distance' ? (
            <>
              <ReferenceLine y={DISTANCE_WARNING_CM} stroke="#f97316" strokeDasharray="3 3" label={{ value: `Warning ≤${DISTANCE_WARNING_CM} cm`, fill: '#f97316', fontSize: 9, position: 'insideTopRight' }} />
              <ReferenceLine y={DISTANCE_CRITICAL_CM} stroke="#dc2626" strokeDasharray="3 3" label={{ value: `Critical ≤${DISTANCE_CRITICAL_CM} cm`, fill: '#dc2626', fontSize: 9, position: 'insideTopRight' }} />
            </>
          ) : isFloodDepthChart ? (
            <>
              <ReferenceLine y={5} stroke="#f97316" strokeDasharray="3 3" label={{ value: 'Warning 5 ft', fill: '#f97316', fontSize: 9, position: 'insideTopRight' }} />
              <ReferenceLine y={7} stroke="#dc2626" strokeDasharray="3 3" label={{ value: 'Critical 7 ft', fill: '#dc2626', fontSize: 9, position: 'insideTopRight' }} />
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

  const alertDevices = devices.filter(d => {
    const stage = getFloodStage(d);
    if (stage !== 'unsupported' && stage !== 'uncalibrated') return stage === 'warning' || stage === 'critical';
    return d.sensor_type !== 'distance' && d.last_reading !== null && d.last_reading >= d.alert_threshold;
  });
  const alertHasCriticalFlood = alertDevices.some(device => getFloodStage(device) === 'critical');
  const alertHasWarningFlood = alertDevices.some(device => getFloodStage(device) === 'warning');
  const alertBannerTone = alertHasCriticalFlood
    ? 'border-red-500/50 bg-red-500/10'
    : alertHasWarningFlood
      ? 'border-orange-500/50 bg-orange-500/10'
      : 'border-[hsl(var(--severity-critical)/0.5)] bg-[hsl(var(--severity-critical)/0.1)]';

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto">
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-widest text-muted-foreground mb-1">Operations Center</p>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Activity className="h-5 w-5 text-primary shrink-0" />
            Flood Monitoring - Water Level
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{devices.length} monitoring station{devices.length !== 1 ? 's' : ''} registered</p>
        </div>
        <Button variant="outline" size="sm" className="h-8 w-8 p-0 shrink-0" onClick={loadAll} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Alert banner */}
      {alertDevices.length > 0 && (
        <div className={`mb-6 rounded border p-4 flex items-start gap-3 ${alertBannerTone}`}>
          <AlertTriangle className={`h-5 w-5 shrink-0 mt-0.5 ${alertHasCriticalFlood ? 'text-red-600' : alertHasWarningFlood ? 'text-orange-600' : 'text-[hsl(var(--severity-critical))]'}`} />
          <div>
            <p className={`text-sm font-semibold mb-1 ${alertHasCriticalFlood ? 'text-red-700' : alertHasWarningFlood ? 'text-orange-700' : 'text-[hsl(var(--severity-critical))]'}`}>
              {alertHasCriticalFlood ? 'Critical flood level reached' : alertHasWarningFlood ? 'Flood warning level reached' : 'Sensor threshold exceeded'}
            </p>
            {alertDevices.map(d => {
              const depth = d.sensor_type === 'distance' ? null : getFloodDepthFeet(d);
              const stage = getFloodStage(d);
              return (
                <p key={d.id} className={`text-xs ${stage === 'critical' ? 'text-red-700' : stage === 'warning' ? 'text-orange-700' : 'text-muted-foreground'}`}>
                  {d.name}: {depth !== null
                    ? `${depth.toFixed(2)} ft (${stage})`
                    : `${d.last_reading} ${d.alert_unit} (threshold: ${d.alert_threshold} ${d.alert_unit})`}
                </p>
              );
            })}
          </div>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[0,1,2].map(i => <Skeleton key={i} className="h-48 rounded" />)}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {devices.map(d => {
            const devReadings = readings[d.id] ?? [];
            const floodStage = getFloodStage(d);
            const floodDepth = d.sensor_type === 'distance' ? null : getFloodDepthFeet(d);
            const isFloodSensor = floodStage !== 'unsupported' && floodStage !== 'uncalibrated';
            const isAlert = isFloodSensor
              ? floodStage === 'warning' || floodStage === 'critical'
              : d.sensor_type !== 'distance' && d.last_reading !== null && d.last_reading >= d.alert_threshold;
            const cardTone = floodStage === 'critical'
              ? 'border-red-500 bg-red-50/60 dark:bg-red-950/20'
              : floodStage === 'warning'
                ? 'border-orange-500 bg-orange-50/60 dark:bg-orange-950/20'
                : isAlert ? 'border-[hsl(var(--severity-critical)/0.5)]' : 'border-border';
            return (
              <Card key={d.id} className={`bg-card ${cardTone}`}>
                <CardHeader className="pb-2 pt-4 px-5">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <StatusDot status={d.status} stage={floodStage} isAlert={isAlert} />
                    <DeviceIcon type={d.sensor_type} />
                    <span className="flex-1 min-w-0 break-words">{d.name}</span>
                    {floodStage === 'critical'
                      ? <Badge className="bg-red-600 text-xs text-white shrink-0 whitespace-normal">{d.sensor_type === 'distance' ? `Critical Water Level · ≤${DISTANCE_CRITICAL_CM} cm` : 'Critical Water Level · 7 ft'}</Badge>
                      : floodStage === 'warning'
                        ? <Badge className="bg-orange-500 text-xs text-white shrink-0 whitespace-normal">{d.sensor_type === 'distance' ? `High Water Level · ≤${DISTANCE_WARNING_CM} cm` : 'High Water Level · 5 ft'}</Badge>
                        : floodStage === 'uncalibrated'
                          ? <Badge variant="outline" className="text-xs shrink-0 whitespace-normal">Calibration Needed</Badge>
                          : isAlert && <Badge className="status-open text-xs shrink-0 whitespace-normal">Alert</Badge>}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-5 pb-4">
                  <div className="flex items-end justify-between gap-3 mb-1">
                    <div>
                      <p className="text-sm font-semibold text-slate-700">Current Water Level</p>
                      <p className="text-2xl font-bold">
                        {floodDepth !== null ? floodDepth.toFixed(2) : d.last_reading !== null ? d.last_reading.toFixed(2) : '—'}
                        <span className="text-sm font-normal text-muted-foreground ml-1">{floodDepth !== null ? 'ft' : d.alert_unit}</span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {d.sensor_type === 'distance'
                          ? `Warning: ≤${DISTANCE_WARNING_CM} cm · Critical: ≤${DISTANCE_CRITICAL_CM} cm`
                          : floodDepth !== null
                            ? 'Warning: 5 ft · Critical: 7 ft'
                            : floodStage === 'uncalibrated'
                              ? 'Set the 0-ft waterline reference to enable flood alerts'
                              : `Threshold: ${d.alert_threshold} ${d.alert_unit}`}
                        {d.last_reading_at && ` · ${format(new Date(d.last_reading_at), 'HH:mm')}`}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs font-semibold text-slate-700">Monitoring Station</p>
                      <p className="text-xs text-slate-600">{d.name}</p>
                      <p className="mt-1 text-xs text-slate-700"><strong>Sensor Connection Status:</strong> {d.status === 'active' ? 'Connected' : 'Offline'}</p>
                      <p className="text-xs text-slate-600"><strong>Latest Sensor Reading:</strong> {d.last_reading === null ? 'No current reading' : d.last_reading.toFixed(2)}</p>
                      <p className="text-xs text-slate-600"><strong>Last Sensor Update:</strong> {d.last_reading_at ? format(new Date(d.last_reading_at), 'MMM d, yyyy h:mm a') : 'No update recorded'}</p>
                    </div>
                  </div>
                  {devReadings.length > 0 ? (
                    <SensorChart readings={devReadings} threshold={d.alert_threshold} unit={d.alert_unit} device={d} />
                  ) : (
                    <div className="h-28 flex items-center justify-center text-xs text-muted-foreground/50">
                      <Cpu className="h-4 w-4 mr-2" />No readings yet
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
