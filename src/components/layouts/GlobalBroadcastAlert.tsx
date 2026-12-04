import { format } from 'date-fns';
import { AlertTriangle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { getNotifications, markNotificationRead } from '@/lib/api';
import { playBroadcastSound as playSound } from '@/lib/broadcastAudio';
import type { Notification } from '@/types/index';

const POLL_INTERVAL_MS = 15000;
const INITIAL_ALERT_SOUND_WINDOW_MS = 2 * 60 * 1000;
const BROADCAST_VIBRATION_PATTERN = [300, 100, 300, 100, 500];

async function vibrateForForegroundBroadcast() {
  if (document.visibilityState !== 'visible' || typeof navigator.vibrate !== 'function') return;
  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration?.pushManager && await registration.pushManager.getSubscription()) return;
    }
  } catch (error) {
    console.error('Could not check for a push subscription before vibrating.', error);
  }
  try {
    navigator.vibrate(BROADCAST_VIBRATION_PATTERN);
  } catch (error) {
    console.error('Could not vibrate for the foreground broadcast alert.', error);
  }
}

export function GlobalBroadcastAlert() {
  const { user, profile } = useAuth();
  const [alerts, setAlerts] = useState<Notification[]>([]);
  const [acknowledging, setAcknowledging] = useState(false);
  const hasShownLoadError = useRef(false);
  const hasLoadedInitialAlerts = useRef(false);
  const seenNotificationIds = useRef(new Set<string>());

  const playBroadcastSound = useCallback(async (isCriticalFlood = false) => {
    try {
      await playSound(isCriticalFlood);
    } catch (error) {
      toast.info('The broadcast is displayed, but your browser blocked automatic sound. Tap “Play alert sound” to hear it.', {
        id: 'broadcast-audio-blocked',
      });
      if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
        toast.error('Unable to play the broadcast alert sound.', {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, []);

  const loadAlerts = useCallback(async () => {
    if (!user || !profile) return;
    try {
      const notifications = await getNotifications(user.id, profile.role, 0, 100, false);
      hasShownLoadError.current = false;
      const unreadBroadcasts = notifications.filter(
        notification => !notification.is_read && !notification.title.startsWith('New Emergency Report:'),
      );
      const newAlerts = unreadBroadcasts.filter(notification => !seenNotificationIds.current.has(notification.id));
      notifications.forEach(notification => seenNotificationIds.current.add(notification.id));
      const hasRecentAlert = newAlerts.some(notification => {
        const ageMs = Date.now() - Date.parse(notification.created_at);
        return ageMs >= 0 && ageMs <= INITIAL_ALERT_SOUND_WINDOW_MS;
      });
      if (newAlerts.length > 0 && (hasLoadedInitialAlerts.current || hasRecentAlert)) {
        void vibrateForForegroundBroadcast();
        void playBroadcastSound(newAlerts.some(notification => notification.title.startsWith('Flood Critical')));
      }
      hasLoadedInitialAlerts.current = true;
      setAlerts(current => {
        const existingIds = new Set(current.map(notification => notification.id));
        return [
          ...current,
          ...unreadBroadcasts.filter(notification => !existingIds.has(notification.id)),
        ];
      });
    } catch (error) {
      if (!hasShownLoadError.current) {
        toast.error(error instanceof Error ? error.message : 'Could not check for broadcast alerts.');
        hasShownLoadError.current = true;
      }
    }
  }, [playBroadcastSound, profile, user]);

  useEffect(() => {
    void loadAlerts();
    const timer = window.setInterval(() => void loadAlerts(), POLL_INTERVAL_MS);
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadAlerts();
    };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadAlerts]);

  const acknowledgeAlerts = async () => {
    if (acknowledging || alerts.length === 0) return;
    setAcknowledging(true);
    const acknowledgedIds: string[] = [];
    let failed = false;
    for (const notification of alerts) {
      const result = await markNotificationRead(notification.id);
      if (result.error) {
        failed = true;
      } else {
        acknowledgedIds.push(notification.id);
      }
    }
    setAcknowledging(false);
    if (acknowledgedIds.length > 0) {
      setAlerts(current => current.filter(notification => !acknowledgedIds.includes(notification.id)));
    }
    if (failed) {
      toast.error('Some alerts could not be acknowledged. They will remain available to review.');
    }
  };

  const hasCriticalFloodAlert = alerts.some(notification => notification.title.startsWith('Flood Critical'));
  const hasWarningFloodAlert = alerts.some(notification => notification.title.startsWith('Flood Warning'));
  const floodIconTone = hasCriticalFloodAlert
    ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
    : hasWarningFloodAlert
      ? 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300'
      : 'bg-[hsl(var(--severity-critical)/0.12)] text-[hsl(var(--severity-critical))]';

  return (
    <AlertDialog open={alerts.length > 0}>
      <AlertDialogContent className="max-w-[calc(100%-2rem)] sm:max-w-lg">
        <AlertDialogHeader>
          <div className={`mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full sm:mx-0 ${floodIconTone}`}>
            <AlertTriangle className="h-6 w-6" />
          </div>
          <AlertDialogTitle>Emergency Broadcast Alert</AlertDialogTitle>
          <AlertDialogDescription>
            Please review the following message{alerts.length === 1 ? '' : 's'} from LDRRMO.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
          {alerts.map(notification => {
            const isFloodWarning = notification.title.startsWith('Flood Warning');
            const isFloodCritical = notification.title.startsWith('Flood Critical');
            const floodTone = isFloodCritical
              ? 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/30'
              : isFloodWarning
                ? 'border-orange-300 bg-orange-50 dark:border-orange-800 dark:bg-orange-950/30'
                : 'border-[hsl(var(--severity-critical)/0.35)] bg-[hsl(var(--severity-critical)/0.06)]';
            const floodTextTone = isFloodCritical
              ? 'text-red-700 dark:text-red-300'
              : isFloodWarning
                ? 'text-orange-700 dark:text-orange-300'
                : '';
            return (
            <section key={notification.id} className={`rounded-md border p-3 ${floodTone}`}>
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h2 className={`text-sm font-semibold ${floodTextTone}`}>{notification.title}</h2>
                <time className="text-[11px] text-muted-foreground">
                  {format(new Date(notification.created_at), 'MMM d, h:mm a')}
                </time>
              </div>
              <p className="whitespace-pre-wrap text-sm text-foreground/90">{notification.body}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void playBroadcastSound(isFloodCritical)}>
                Play alert sound
              </Button>
            </section>
            );
          })}
        </div>
        <AlertDialogFooter>
          <Button className="w-full sm:w-auto" onClick={() => void acknowledgeAlerts()} disabled={acknowledging}>
            {acknowledging ? 'Saving…' : 'Acknowledge'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
