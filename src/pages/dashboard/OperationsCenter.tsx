import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import {
  Activity, ArrowUpRight, Bell, Building2, Droplets, FileText,
  MapPin, Route, ShieldAlert, Users, Waves,
} from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import DashboardMap from './DashboardMap';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/contexts/AuthContext';
import { getAnalyticsSummary, getEvacuationCenters, getIotDevices, getNotifications, getOperationsSummary, getSensorReadings } from '@/lib/api';
import { DISTANCE_CRITICAL_CM, DISTANCE_WARNING_CM, getFloodDepthFeet, getFloodStage } from '@/lib/floodLevel';
import type { EmergencyReport, EvacuationCenter, IotDevice, Notification, SensorReading } from '@/types/index';

const reportStatusColor: Record<string, string> = {
  open: 'bg-amber-100 text-amber-800',
  in_progress: 'bg-sky-100 text-sky-800',
  resolved: 'bg-emerald-100 text-emerald-800',
  closed: 'bg-slate-100 text-slate-700',
};

const emergencyIcon: Record<string, typeof Activity> = {
  fire: ShieldAlert,
  flood: Waves,
  medical: Activity,
  accident: MapPin,
};

function displayTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : format(date, 'h:mm a');
}

export default function OperationsCenter() {
  const { user, profile } = useAuth();
  const [recentReports, setRecentReports] = useState<EmergencyReport[]>([]);
  const [devices, setDevices] = useState<IotDevice[]>([]);
  const [centers, setCenters] = useState<EvacuationCenter[]>([]);
  const [sensorReadings, setSensorReadings] = useState<SensorReading[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [counts, setCounts] = useState({ open: 0, in_progress: 0, resolved: 0, total: 0 });
  const [inactiveAccountCount, setInactiveAccountCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notificationError, setNotificationError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [summary, devData, analytics, centerData] = await Promise.all([
        getOperationsSummary(),
        getIotDevices(),
        getAnalyticsSummary(),
        getEvacuationCenters(),
      ]);
      const levelSensor = devData.find(device =>
        device.status === 'active' && (device.sensor_type === 'water_level' || device.sensor_type === 'distance'),
      ) ?? null;
      const readings = levelSensor ? await getSensorReadings(levelSensor.id, 40) : [];

      setRecentReports(summary.reports as EmergencyReport[]);
      setDevices(devData);
      setCenters(centerData);
      setSensorReadings(readings);
      setCounts(summary.counts);
      setInactiveAccountCount(analytics.profiles.filter(account => !account.is_active).length);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }

    if (user && profile) {
      try {
        setNotifications(await getNotifications(user.id, profile.role, 0, 5, false));
        setNotificationError(null);
      } catch (error) {
        setNotificationError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [profile, user]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  const floodSensors = devices.filter(device =>
    device.status === 'active'
    && (device.sensor_type === 'water_level' || device.sensor_type === 'rainfall' || device.sensor_type === 'distance'),
  );
  const primarySensor = floodSensors.find(device => device.sensor_type === 'water_level' || device.sensor_type === 'distance') ?? null;
  const alertDevices = floodSensors.filter(device => {
    const stage = getFloodStage(device);
    if (stage !== 'unsupported' && stage !== 'uncalibrated') return stage === 'warning' || stage === 'critical';
    return device.sensor_type !== 'distance' && device.last_reading !== null && device.last_reading >= device.alert_threshold;
  });
  const hasCriticalFlood = alertDevices.some(device => getFloodStage(device) === 'critical');
  const hasWarningFlood = alertDevices.some(device => getFloodStage(device) === 'warning');
  const primaryStage = primarySensor ? getFloodStage(primarySensor) : 'unsupported';
  const readingAge = primarySensor?.last_reading_at
    ? Date.now() - new Date(primarySensor.last_reading_at).getTime()
    : Number.POSITIVE_INFINITY;
  const primaryOnline = Boolean(
    primarySensor?.last_reading !== null
    && primarySensor?.last_reading !== undefined
    && Number.isFinite(readingAge)
    && readingAge <= 15 * 60 * 1000,
  );
  const waterDepthFeet = primarySensor ? getFloodDepthFeet(primarySensor) : null;
  const waterLevelMeters = waterDepthFeet === null ? null : waterDepthFeet / 3.28084;

  const chartData = useMemo(() => {
    if (!primarySensor) return [];
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    return [...sensorReadings]
      .filter(reading => new Date(reading.recorded_at).getTime() >= cutoff)
      .reverse()
      .map(reading => {
        const depthFeet = getFloodDepthFeet(primarySensor, reading.value);
        return depthFeet === null ? null : {
          time: displayTime(reading.recorded_at),
          value: depthFeet / 3.28084,
        };
      })
      .filter((reading): reading is { time: string; value: number } => reading !== null && Number.isFinite(reading.value));
  }, [primarySensor, sensorReadings]);

  const statCards = [
    { label: 'Emergency Reports', value: counts.total, icon: FileText, tone: 'red' },
    { label: 'Flood Monitoring', value: floodSensors.length, icon: Waves, tone: 'blue' },
    { label: 'Evacuation Centers', value: centers.length, icon: Building2, tone: 'green' },
    { label: 'Inactive Accounts', value: inactiveAccountCount, icon: Users, tone: 'purple' },
  ];

  const canManageCenters = profile?.role === 'admin' || profile?.role === 'supervisor';
  const quickActions = [
    { label: 'Emergency Reports', detail: 'Review and assign incidents', href: '/dashboard/reports', icon: FileText, tone: 'red' },
    { label: 'Flood Monitoring', detail: 'Check the latest sensor levels', href: '/dashboard/iot', icon: Droplets, tone: 'blue' },
    canManageCenters
      ? { label: 'Evacuation Centers', detail: 'View safe locations', href: '/dashboard/evacuation', icon: Building2, tone: 'green' }
      : { label: 'GIS Map', detail: 'Open incident map', href: '/dashboard/map', icon: MapPin, tone: 'green' },
    { label: 'Route Guidance', detail: 'Review safe routes', href: '/dashboard/route-guidance', icon: Route, tone: 'purple' },
  ];

  const statusLabel = !primarySensor
    ? 'No monitoring station'
    : !primaryOnline
      ? 'Sensor offline'
      : primaryStage === 'critical'
        ? 'Critical'
        : primaryStage === 'warning'
          ? 'High'
          : primaryStage === 'uncalibrated'
            ? 'Calibration needed'
            : 'Normal';

  return (
    <div className="mx-auto w-full max-w-[1700px] space-y-4 p-3 sm:p-5">
      <div>
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">LDRRMO Operations</p>
        <h1 className="text-xl font-bold text-slate-900">Emergency Dashboard</h1>
        <p className="mt-1 text-xs text-slate-500">Municipality of Diplahan, Zamboanga Sibugay · refreshes every 15 seconds</p>
      </div>

      {loadError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          Dashboard data could not be refreshed: {loadError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {statCards.map(({ label, value, icon: Icon, tone }) => {
          const tones: Record<string, string> = {
            red: 'bg-rose-50 text-rose-700 ring-rose-100',
            blue: 'bg-sky-50 text-sky-700 ring-sky-100',
            green: 'bg-emerald-50 text-emerald-700 ring-emerald-100',
            purple: 'bg-violet-50 text-violet-700 ring-violet-100',
          };
          return (
            <div key={label} className="flex min-h-[96px] items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
              <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ring-1 ${tones[tone]}`}>
                <Icon className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1">
                {loading ? <Skeleton className="mb-1 h-7 w-12" /> : <div className="text-2xl font-bold leading-tight text-slate-900">{value}</div>}
                <div className="text-xs font-semibold text-slate-600 sm:text-sm">{label}</div>
              </div>
              <div className={`hidden h-1 w-12 self-end rounded-full sm:block ${tone === 'red' ? 'bg-rose-200' : tone === 'blue' ? 'bg-sky-200' : tone === 'green' ? 'bg-emerald-200' : 'bg-violet-200'}`} />
            </div>
          );
        })}
      </div>

      {alertDevices.length > 0 && (
        <div role="status" className={`flex items-start gap-3 rounded-lg border p-3 ${hasCriticalFlood ? 'border-red-200 bg-red-50 text-red-900' : 'border-orange-200 bg-orange-50 text-orange-900'}`}>
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">{hasCriticalFlood ? 'Critical flood level reached' : hasWarningFlood ? 'Flood warning level reached' : 'Sensor threshold exceeded'}</div>
            <div className="mt-0.5 text-xs">
              {alertDevices.map(device => `${device.name}: ${device.last_reading ?? 'No reading'} ${device.alert_unit}`).join(' · ')}
            </div>
          </div>
          <Link to="/dashboard/iot" className="shrink-0 text-xs font-semibold underline underline-offset-2">View sensors</Link>
        </div>
      )}

      <div className="grid items-stretch gap-4 xl:grid-cols-[minmax(0,1.8fr)_minmax(330px,1fr)]">
        <section aria-label="Emergency map" className="min-h-[390px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-slate-800" />
              <h2 className="text-sm font-bold text-slate-800">Emergency Map</h2>
            </div>
            <Link to="/dashboard/map" className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-3 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">
              View all <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="h-[390px]">
            <DashboardMap embedded />
          </div>
        </section>

        <section aria-label="Flood monitoring status" className="flex min-h-[390px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <Waves className="h-4 w-4 text-sky-700" />
              <h2 className="text-sm font-bold text-slate-800">Flood Monitoring Status</h2>
            </div>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${
              statusLabel === 'Critical' ? 'bg-red-100 text-red-800' :
              statusLabel === 'High' ? 'bg-amber-100 text-amber-800' :
              statusLabel === 'Normal' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
            }`}>
              <span className={`h-2 w-2 rounded-full ${
                statusLabel === 'Critical' ? 'bg-red-600' :
                statusLabel === 'High' ? 'bg-amber-500' :
                statusLabel === 'Normal' ? 'bg-emerald-600' : 'bg-slate-400'
              }`} />
              {statusLabel}
            </span>
          </div>

          <div className="relative overflow-hidden bg-gradient-to-br from-blue-950 via-blue-800 to-cyan-700 px-4 py-4 text-white">
            <Waves aria-hidden="true" className="absolute -right-4 -top-5 h-36 w-36 text-white/10" />
            <div className="relative">
              <div className="text-xs font-semibold text-white/80">Current Water Level</div>
              <div className="mt-1 text-4xl font-bold tracking-tight text-white">
                {primaryOnline && waterLevelMeters !== null ? `${waterLevelMeters.toFixed(2)} m` : '—'}
              </div>
              <div className="mt-1 truncate text-[11px] text-white/75">
                {primarySensor?.name ?? 'No active water-level sensor'}
              </div>
              <div className="mt-3 flex flex-wrap gap-3 text-[10px] text-white/90">
                {primarySensor?.sensor_type === 'distance' ? (
                  <>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />Warning ≤ {DISTANCE_WARNING_CM} cm</span>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-400" />Critical ≤ {DISTANCE_CRITICAL_CM} cm</span>
                  </>
                ) : (
                  <>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-400" />Normal &lt; 1.52 m</span>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />High 1.52–2.13 m</span>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-400" />Critical &gt; 2.13 m</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex min-h-[150px] flex-1 flex-col px-3 pb-3 pt-2">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-800">Water Level History</h3>
              <span className="text-[10px] text-slate-500">Last 6 hours</span>
            </div>
            {chartData.length > 0 ? (
              <div className="min-h-[125px] flex-1">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                    <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#64748b' }} tickLine={false} axisLine={false} minTickGap={18} />
                    <YAxis tick={{ fontSize: 9, fill: '#64748b' }} tickLine={false} axisLine={false} width={34} />
                    <Tooltip
                      contentStyle={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 11 }}
                      formatter={(value: number) => [`${value.toFixed(2)} m`, 'Water level']}
                    />
                    <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={{ r: 2, fill: '#2563eb' }} activeDot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex min-h-[125px] flex-1 items-center justify-center rounded-lg bg-slate-50 px-4 text-center text-xs text-slate-500">
                {primarySensor ? 'No water-level history is available yet.' : 'Add an active water-level sensor to see readings.'}
              </div>
            )}
            <Link to="/dashboard/iot" className="mt-2 inline-flex items-center gap-1 self-end text-[11px] font-semibold text-primary hover:underline">
              View monitoring <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.25fr_0.85fr_1.15fr]">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-bold text-slate-800">Recent Emergency Reports</h2>
            <Link to="/dashboard/reports" className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
              View all <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[440px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Location</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  [0, 1, 2].map(index => <tr key={index}><td className="px-3 py-3" colSpan={4}><Skeleton className="h-5 w-full" /></td></tr>)
                ) : recentReports.length === 0 ? (
                  <tr><td className="px-3 py-8 text-center text-slate-500" colSpan={4}>No emergency reports yet.</td></tr>
                ) : recentReports.slice(0, 4).map(report => {
                  const Icon = emergencyIcon[report.emergency_type] ?? ShieldAlert;
                  return (
                    <tr key={report.id} className="text-slate-700">
                      <td className="px-3 py-2.5">
                        <span className="inline-flex items-center gap-1.5 font-semibold capitalize">
                          <Icon className="h-3.5 w-3.5 text-primary" />{report.emergency_type}
                        </span>
                      </td>
                      <td className="max-w-[150px] truncate px-3 py-2.5">{report.address_text || 'Location unavailable'}</td>
                      <td className="px-3 py-2.5">
                        <span className={`rounded-full px-2 py-1 text-[9px] font-bold capitalize ${reportStatusColor[report.status] ?? 'bg-slate-100 text-slate-700'}`}>
                          {report.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{displayTime(report.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-bold text-slate-800">Quick Actions</h2>
          <div className="grid grid-cols-2 gap-2">
            {quickActions.map(({ label, detail, href, icon: Icon, tone }) => {
              const tones: Record<string, string> = {
                red: 'bg-rose-50 text-rose-700 group-hover:bg-rose-100',
                blue: 'bg-sky-50 text-sky-700 group-hover:bg-sky-100',
                green: 'bg-emerald-50 text-emerald-700 group-hover:bg-emerald-100',
                purple: 'bg-violet-50 text-violet-700 group-hover:bg-violet-100',
              };
              return (
                <Link key={href} to={href} className={`group flex min-h-[112px] flex-col items-center justify-center rounded-lg border border-slate-100 p-2 text-center transition hover:border-slate-200 hover:shadow-sm ${tones[tone]}`}>
                  <Icon className="mb-1 h-6 w-6" />
                  <span className="text-[11px] font-bold leading-tight">{label}</span>
                  <span className="mt-1 text-[9px] leading-tight text-slate-500">{detail}</span>
                </Link>
              );
            })}
          </div>
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-slate-700" />
              <h2 className="text-sm font-bold text-slate-800">Notifications</h2>
            </div>
            <Link to="/dashboard/notifications" className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
              View all <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {notificationError ? (
              <div role="alert" className="px-4 py-5 text-xs text-red-700">Notifications couldn’t be loaded: {notificationError}</div>
            ) : notifications.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">{loading ? 'Loading notifications…' : 'No recent notifications.'}</div>
            ) : notifications.slice(0, 4).map(notification => (
              <Link key={notification.id} to="/dashboard/notifications" className="flex gap-3 px-4 py-3 transition hover:bg-slate-50">
                <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${notification.is_read ? 'bg-slate-300' : 'bg-blue-600'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-slate-800">{notification.title}</span>
                  <span className="mt-0.5 line-clamp-2 block text-[10px] leading-4 text-slate-500">{notification.body}</span>
                </span>
                <span className="shrink-0 text-[9px] text-slate-400">{displayTime(notification.created_at)}</span>
              </Link>
            ))}
          </div>
        </section>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-[10px] text-slate-500">
        <span>Diplahan Emergency Response System</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />Live operations overview</span>
      </footer>
    </div>
  );
}
