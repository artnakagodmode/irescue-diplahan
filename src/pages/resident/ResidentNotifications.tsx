import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { getNotifications, updateProfile } from '@/lib/api';
import type { Notification } from '@/types/index';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Bell, AlertTriangle, MapPin, Radio, Smartphone } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { normalizePhilippineMobile } from '@/lib/phone';
import { getMapFocusLocation } from '@/lib/mapFocus';

export default function ResidentNotifications() {
  const { user, profile, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const [notifs, setNotifs] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [smsEnabled, setSmsEnabled] = useState(profile?.sms_alerts_enabled ?? false);
  const [savingSms, setSavingSms] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState(profile?.phone ?? '');
  const [savingPhone, setSavingPhone] = useState(false);

  useEffect(() => {
    setSmsEnabled(profile?.sms_alerts_enabled ?? false);
  }, [profile?.sms_alerts_enabled]);

  useEffect(() => {
    setPhoneNumber(profile?.phone ?? '');
  }, [profile?.phone]);

  const load = () => {
    if (!user || !profile) return;
    getNotifications(user.id, profile.role, 0, 50, false).then(data => {
      setNotifs(data);
      setLoading(false);
    }).catch(error => {
      toast.error(error instanceof Error ? error.message : 'Could not load notifications.');
      setLoading(false);
    });
  };

  useEffect(() => { load(); }, [user, profile]);

  useEffect(() => {
    const timer = window.setInterval(load, 20000);
    return () => window.clearInterval(timer);
  }, [user, profile]);

  const savePhoneNumber = async () => {
    if (!user || !profile) return;
    const phone = normalizePhilippineMobile(phoneNumber);
    if (!phone) {
      toast.error('Enter a valid Philippine mobile number.');
      return;
    }
    setSavingPhone(true);
    try {
      const { error } = await updateProfile(user.id, { phone });
      if (error) {
        toast.error(error.message);
        return;
      }
      setPhoneNumber(phone);
      try {
        await refreshProfile();
      } catch {
        toast.error('Phone number saved, but your profile could not be refreshed.');
        return;
      }
      toast.success('Phone number saved. SMS delivery is currently unavailable.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save your phone number.');
    } finally {
      setSavingPhone(false);
    }
  };

  const updateSmsPreference = async (enabled: boolean) => {
    if (!user || !profile) return;
    const previousValue = profile.sms_alerts_enabled;
    setSavingSms(true);
    try {
      const { error } = await updateProfile(user.id, { sms_alerts_enabled: enabled });
      if (error) {
        setSmsEnabled(previousValue);
        toast.error(error.message);
        return;
      }
      setSmsEnabled(enabled);
      try {
        await refreshProfile();
      } catch {
        toast.error('SMS preference saved, but your profile could not be refreshed.');
        return;
      }
      toast.success(enabled ? 'Emergency SMS alerts enabled.' : 'Emergency SMS alerts disabled.');
    } catch (error) {
      setSmsEnabled(previousValue);
      toast.error(error instanceof Error ? error.message : 'Could not update SMS preference.');
    } finally {
      setSavingSms(false);
    }
  };

  return (
    <div className="p-4 md:p-8 max-w-2xl mx-auto">
      <div className="mb-6">
        <p className="text-xs uppercase tracking-widest text-muted-foreground mb-1">Account Alerts</p>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Bell className="h-5 w-5 text-[hsl(var(--severity-moderate))] shrink-0" />
          Notifications
        </h1>
        <p className="text-sm text-muted-foreground mt-1">{notifs.length} alert{notifs.length !== 1 ? 's' : ''}</p>
      </div>

      <Card className="bg-card border-border mb-6">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-primary" />
            Emergency SMS alerts
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div role="status" className="mb-5 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p>
              SMS delivery is temporarily unavailable because the GSM gateway is disconnected. No texts will be sent.
              {smsEnabled ? ' You can turn off your saved SMS consent below.' : ' New SMS opt-ins are paused.'}
            </p>
          </div>
          <div className="mb-5 space-y-2">
            <label htmlFor="sms-alert-phone" className="text-sm font-medium">
              Phone number for alerts
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="sms-alert-phone"
                type="tel"
                autoComplete="tel"
                value={phoneNumber}
                onChange={event => setPhoneNumber(event.target.value)}
                placeholder="09XXXXXXXXX"
                disabled={savingPhone || savingSms}
              />
              <Button
                type="button"
                onClick={() => void savePhoneNumber()}
                disabled={
                  savingPhone
                  || savingSms
                  || !normalizePhilippineMobile(phoneNumber)
                  || normalizePhilippineMobile(phoneNumber) === normalizePhilippineMobile(profile?.phone ?? '')
                }
              >
                {savingPhone ? 'Saving…' : 'Save number'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Your number stays on your profile, but cannot receive SMS while the gateway is unavailable. Changing it resets SMS consent.
            </p>
          </div>
          <div className="flex items-start gap-3">
            <Checkbox
              id="sms-alert-opt-in"
              checked={smsEnabled}
              disabled={savingSms || savingPhone || !smsEnabled}
              onCheckedChange={checked => {
                if (checked === true || checked === false) void updateSmsPreference(checked);
              }}
            />
            <div className="space-y-1">
              <label htmlFor="sms-alert-opt-in" className="text-sm font-medium leading-none">
                SMS consent {smsEnabled ? 'is currently on' : 'is currently off'}
              </label>
              <p className="text-xs text-muted-foreground">
                You can turn off existing consent. It cannot be enabled again until SMS service is restored.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {loading ? (
        <div className="space-y-3">
          {[0,1,2].map(i => <Skeleton key={i} className="h-20 w-full rounded" />)}
        </div>
      ) : notifs.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <Bell className="h-8 w-8 mx-auto mb-3 opacity-30" />
          <p className="text-sm">No notifications yet.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {notifs.map(n => {
            const focusLocation = getMapFocusLocation({
              focusLocation: { latitude: n.latitude, longitude: n.longitude },
            });
            const isEmergencyReportAlert = profile?.role !== 'resident'
              && n.title.toLowerCase().startsWith('new emergency report:');
            return (
              <Card
                key={n.id}
                className={`bg-card border-border${isEmergencyReportAlert ? ' cursor-pointer hover:border-primary/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary' : ''}`}
                role={isEmergencyReportAlert ? 'link' : undefined}
                tabIndex={isEmergencyReportAlert ? 0 : undefined}
                aria-label={isEmergencyReportAlert ? 'Open emergency reports' : undefined}
                onClick={isEmergencyReportAlert ? () => navigate('/dashboard/reports') : undefined}
                onKeyDown={isEmergencyReportAlert ? event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    navigate('/dashboard/reports');
                  }
                } : undefined}
              >
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-primary/10 border border-primary/20 mt-0.5">
                      {n.title.includes('Alert') || n.title.includes('⚠️')
                        ? <AlertTriangle className="h-4 w-4 text-[hsl(var(--severity-critical))]" />
                        : <Radio className="h-4 w-4 text-primary" />
                      }
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <p className="text-sm font-semibold text-balance flex-1">{n.title}</p>
                        <p className="text-[11px] text-muted-foreground/60 shrink-0 whitespace-nowrap">
                          {format(new Date(n.created_at), 'MMM d, h:mm a')}
                        </p>
                      </div>
                      <p className="text-xs text-muted-foreground text-pretty">{n.body}</p>
                      {isEmergencyReportAlert && (
                        <p className="mt-3 text-xs font-semibold text-primary">Open emergency reports →</p>
                      )}
                      {focusLocation && !isEmergencyReportAlert && (
                        <div className="mt-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={event => {
                              event.stopPropagation();
                              navigate(
                                profile?.role === 'resident' ? '/resident/map' : '/dashboard/map',
                                { state: { focusLocation } },
                              );
                            }}
                            onKeyDown={event => event.stopPropagation()}
                          >
                            <MapPin className="mr-1.5 h-3.5 w-3.5" />
                            View in map
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
