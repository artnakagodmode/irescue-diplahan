import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { getNotifications, markNotificationRead } from '@/lib/api';
import type { Notification } from '@/types/index';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { format } from 'date-fns';

const POLL_INTERVAL_MS = 15000;

export function GlobalBroadcastAlert() {
  const { user, profile } = useAuth();
  const [alerts, setAlerts] = useState<Notification[]>([]);
  const [acknowledging, setAcknowledging] = useState(false);
  const hasShownLoadError = useRef(false);

  const loadAlerts = useCallback(async () => {
    if (!user || !profile) return;
    try {
      const notifications = await getNotifications(user.id, profile.role, 0, 100, false);
      hasShownLoadError.current = false;
      const unreadBroadcasts = notifications.filter(notification => !notification.is_read);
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
  }, [profile, user]);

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

  return (
    <AlertDialog open={alerts.length > 0}>
      <AlertDialogContent className="max-w-[calc(100%-2rem)] sm:max-w-lg">
        <AlertDialogHeader>
          <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-[hsl(var(--severity-critical)/0.12)] text-[hsl(var(--severity-critical))] sm:mx-0">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <AlertDialogTitle>Emergency Broadcast Alert</AlertDialogTitle>
          <AlertDialogDescription>
            Please review the following message{alerts.length === 1 ? '' : 's'} from LDRRMO.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
          {alerts.map(notification => (
            <section key={notification.id} className="rounded-md border border-[hsl(var(--severity-critical)/0.35)] bg-[hsl(var(--severity-critical)/0.06)] p-3">
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h2 className="text-sm font-semibold">{notification.title}</h2>
                <time className="text-[11px] text-muted-foreground">
                  {format(new Date(notification.created_at), 'MMM d, h:mm a')}
                </time>
              </div>
              <p className="whitespace-pre-wrap text-sm text-foreground/90">{notification.body}</p>
            </section>
          ))}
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
