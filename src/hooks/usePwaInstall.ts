import { useCallback, useEffect, useState } from 'react';

type InstallOutcome = 'accepted' | 'dismissed';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: InstallOutcome; platform: string }>;
}

interface PwaInstallState {
  canInstall: boolean;
  installed: boolean;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let appInstalled = false;
const listeners = new Set<() => void>();

function isStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return window.matchMedia?.('(display-mode: standalone)').matches === true || iosStandalone;
}

function getInstallState(): PwaInstallState {
  return {
    canInstall: deferredPrompt !== null,
    installed: appInstalled || isStandalone(),
  };
}

function notifyListeners() {
  listeners.forEach(listener => listener());
}

if (typeof window !== 'undefined') {
  appInstalled = isStandalone();
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifyListeners();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    appInstalled = true;
    notifyListeners();
  });
}

export function usePwaInstall() {
  const [state, setState] = useState(getInstallState);

  useEffect(() => {
    const updateState = () => setState(getInstallState());
    listeners.add(updateState);
    updateState();
    return () => {
      listeners.delete(updateState);
    };
  }, []);

  const install = useCallback(async (): Promise<InstallOutcome | 'unavailable'> => {
    const prompt = deferredPrompt;
    if (!prompt) return 'unavailable';

    deferredPrompt = null;
    notifyListeners();
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === 'accepted') appInstalled = true;
    notifyListeners();
    return outcome;
  }, []);

  return { ...state, install };
}
