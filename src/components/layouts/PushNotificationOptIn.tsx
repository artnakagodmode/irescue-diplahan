import { useCallback, useEffect, useState } from 'react';
import { Bell, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { getWebPushPublicKey, savePushSubscription } from '@/lib/api';

type PushState = 'loading' | 'ready' | 'enabled' | 'unsupported' | 'install-required' | 'denied' | 'error';

type AppleNavigator = Navigator & { standalone?: boolean };

function isIosDevice() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandaloneApp() {
  return window.matchMedia('(display-mode: standalone)').matches
    || (navigator as AppleNavigator).standalone === true;
}

function decodeVapidKey(value: string) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

export function PushNotificationOptIn() {
  const { user, profile } = useAuth();
  const [state, setState] = useState<PushState>('loading');
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const syncSubscription = useCallback(async (key: string, createIfMissing: boolean) => {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      if (!createIfMissing) return false;
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidKey(key),
      });
    }
    const { error } = await savePushSubscription(subscription.toJSON());
    if (error) throw error;
    return true;
  }, []);

  useEffect(() => {
    if (!user || !profile) return;
    let cancelled = false;
    const dismissalKey = `ldrrmo-push-prompt-dismissed:${user.id}`;
    setDismissed(sessionStorage.getItem(dismissalKey) === 'true');

    if (isIosDevice() && !isStandaloneApp()) {
      setState('install-required');
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window) || !window.isSecureContext) {
      setState('unsupported');
      return;
    }

    void (async () => {
      let key: string;
      try {
        key = await getWebPushPublicKey();
      } catch (error) {
        if (!cancelled) {
          setState('error');
          toast.error(error instanceof Error ? error.message : 'Could not load push notification settings.');
        }
        return;
      }
      if (cancelled) return;
      setPublicKey(key);
      if (Notification.permission === 'denied') {
        setState('denied');
        return;
      }
      if (Notification.permission === 'granted') {
        try {
          const synced = await syncSubscription(key, false);
          if (!cancelled) setState(synced ? 'enabled' : 'ready');
        } catch (error) {
          if (!cancelled) {
            setState('ready');
            toast.error(error instanceof Error ? error.message : 'Could not prepare push notifications.');
          }
        }
        return;
      }
      setState('ready');
    })();

    return () => {
      cancelled = true;
    };
  }, [profile, syncSubscription, user]);

  const enableNotifications = async () => {
    if (busy) return;
    if (!publicKey) {
      setState('error');
      toast.error('Push notifications are not configured on the server yet.');
      return;
    }
    setBusy(true);
    try {
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'ready');
        return;
      }
      await syncSubscription(publicKey, true);
      setState('enabled');
      setDismissed(false);
      toast.success('Push notifications enabled. Alerts can appear when the app is closed.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not enable push notifications.');
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    if (user) sessionStorage.setItem(`ldrrmo-push-prompt-dismissed:${user.id}`, 'true');
    setDismissed(true);
  };

  if (!profile || state === 'loading' || state === 'enabled' || state === 'unsupported') return null;
  if (dismissed) return null;

  const message = state === 'ready'
    ? Notification.permission === 'granted'
      ? 'Notifications are allowed. Finish connecting this device to receive LDRRMO broadcasts when the app is closed.'
      : 'Tap Enable notifications, then choose Allow in your browser popup. After setup, LDRRMO alerts can appear even when this site is closed.'
    : state === 'install-required'
      ? 'On iPhone or iPad, add this app to your Home Screen and open it there to enable notifications.'
      : state === 'denied'
        ? 'Notifications are blocked for this app. Allow them in your browser or device settings to receive broadcasts.'
        : 'Push notifications are not ready on the server yet. In-app alerts will still appear when you open the app.';

  return (
    <aside className="fixed inset-x-3 bottom-3 z-40 mx-auto flex max-w-xl items-start gap-3 rounded-lg border border-border bg-background p-4 shadow-xl" aria-live="polite">
      <Bell className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Get pop-up alerts when the app is closed</p>
        <p className="mt-1 text-xs text-muted-foreground">{message}</p>
        {state === 'ready' && (
          <Button size="sm" className="mt-3" onClick={() => void enableNotifications()} disabled={busy}>
            {busy ? 'Enabling…' : Notification.permission === 'granted' ? 'Finish setup' : 'Enable notifications'}
          </Button>
        )}
      </div>
      {(state !== 'ready' || !busy) && (
        <Button variant="ghost" size="icon" className="-mr-2 -mt-2 h-8 w-8 shrink-0" aria-label="Dismiss notification prompt" onClick={dismiss}>
          <X className="h-4 w-4" />
        </Button>
      )}
    </aside>
  );
}
