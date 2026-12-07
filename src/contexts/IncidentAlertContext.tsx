import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { getAllReports } from '@/lib/api';

interface IncidentAlertContextValue {
  soundEnabled: boolean;
  enableSound: () => Promise<void>;
  acknowledgeReport: (reportId: string) => void;
}

const ALARM_AUDIO_URL = '/alarm-siren.mp3?v=deb5b8e05eb0';

const IncidentAlertContext = createContext<IncidentAlertContextValue | null>(null);

export function IncidentAlertProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const [soundEnabled, setSoundEnabled] = useState(false);
  const soundEnabledRef = useRef(false);
  const alarmAudioRef = useRef<HTMLAudioElement | null>(null);
  const seenReportIdsRef = useRef<Set<string> | null>(null);
  const pendingAlertIdsRef = useRef<Set<string>>(new Set());
  const alarmTimerRef = useRef<number | null>(null);
  const pendingAudioUnlockRef = useRef<EventListener | null>(null);
  const pollingRef = useRef(false);
  const lastPollErrorRef = useRef<string | null>(null);
  const isStaff = profile?.role === 'ldrrmo_staff' || profile?.role === 'supervisor' || profile?.role === 'admin';
  const acknowledgedIdsStorageKey = 'ldrrmo-acknowledged-emergency-reports';

  const getAcknowledgedIds = useCallback(() => {
    try {
      return new Set<string>(JSON.parse(sessionStorage.getItem(acknowledgedIdsStorageKey) ?? '[]') as string[]);
    } catch {
      return new Set<string>();
    }
  }, []);

  const stopAlarm = useCallback(() => {
    if (alarmTimerRef.current !== null) {
      window.clearInterval(alarmTimerRef.current);
      alarmTimerRef.current = null;
    }
    const alarmAudio = alarmAudioRef.current;
    if (alarmAudio) {
      alarmAudio.loop = false;
      alarmAudio.pause();
      alarmAudio.currentTime = 0;
    }
  }, []);

  const removePendingAudioUnlock = useCallback(() => {
    const handler = pendingAudioUnlockRef.current;
    if (!handler) return;
    document.removeEventListener('pointerdown', handler);
    document.removeEventListener('keydown', handler);
    pendingAudioUnlockRef.current = null;
  }, []);

  const startAlarm = useCallback(() => {
    const alarmAudio = alarmAudioRef.current;
    if (!soundEnabledRef.current || !alarmAudio || alarmTimerRef.current !== null) return;
    if (pendingAlertIdsRef.current.size === 0) return;

    alarmAudio.loop = true;
    alarmAudio.currentTime = 0;
    void alarmAudio.play().catch((error) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        if (pendingAudioUnlockRef.current) return;
        toast.info('Your browser blocked automatic sound. Click or tap anywhere once to enable incident alerts.', {
          id: 'incident-sound-permission',
        });
        const retryAfterInteraction: EventListener = () => {
          removePendingAudioUnlock();
          if (!soundEnabledRef.current || pendingAlertIdsRef.current.size === 0) return;
          void alarmAudio.play().catch((retryError) => {
            toast.error('Unable to play the incident sound', {
              description: retryError instanceof Error ? retryError.message : String(retryError),
            });
          });
        };
        pendingAudioUnlockRef.current = retryAfterInteraction;
        document.addEventListener('pointerdown', retryAfterInteraction);
        document.addEventListener('keydown', retryAfterInteraction);
        return;
      }
      toast.error('Unable to play the incident sound', {
        description: error instanceof Error ? error.message : String(error),
      });
    });
    alarmTimerRef.current = window.setInterval(() => {
      if (pendingAlertIdsRef.current.size === 0) {
        stopAlarm();
        return;
      }
    }, 1000);
  }, [removePendingAudioUnlock, stopAlarm]);

  const acknowledgeReport = useCallback((reportId: string) => {
    pendingAlertIdsRef.current.delete(reportId);
    const acknowledgedIds = getAcknowledgedIds();
    acknowledgedIds.add(reportId);
    try {
      sessionStorage.setItem(acknowledgedIdsStorageKey, JSON.stringify([...acknowledgedIds]));
    } catch {
      // The siren still stops for this session even if storage is unavailable.
    }
    toast.dismiss(`incident-${reportId}`);
    if (pendingAlertIdsRef.current.size === 0) stopAlarm();
  }, [getAcknowledgedIds, stopAlarm]);

  const enableSound = useCallback(async () => {
    if (soundEnabledRef.current) return;

    try {
      const alarmAudio = alarmAudioRef.current ?? new Audio(ALARM_AUDIO_URL);
      alarmAudio.preload = 'auto';
      alarmAudioRef.current = alarmAudio;
      alarmAudio.loop = false;
      alarmAudio.currentTime = 0;
      await alarmAudio.play();
      soundEnabledRef.current = true;
      setSoundEnabled(true);
      if (pendingAlertIdsRef.current.size > 0) startAlarm();
    } catch (error) {
      toast.error('Unable to enable incident sound alerts', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [startAlarm]);

  useEffect(() => {
    if (!isStaff) {
      soundEnabledRef.current = false;
      setSoundEnabled(false);
      removePendingAudioUnlock();
      stopAlarm();
      return;
    }

    const alarmAudio = alarmAudioRef.current ?? new Audio(ALARM_AUDIO_URL);
    alarmAudio.preload = 'auto';
    alarmAudioRef.current = alarmAudio;
    soundEnabledRef.current = true;
    setSoundEnabled(true);
  }, [isStaff, removePendingAudioUnlock, stopAlarm]);

  useEffect(() => {
    if (!isStaff) {
      seenReportIdsRef.current = null;
      return;
    }

    let active = true;
    const checkForReports = async () => {
      if (pollingRef.current) return;
      pollingRef.current = true;

      try {
        const { data, error } = await getAllReports(0, 200);
        if (!active) return;
        if (error) {
          if (lastPollErrorRef.current !== error.message) {
            toast.error('Unable to check for new incident reports', { description: error.message });
            lastPollErrorRef.current = error.message;
          }
          return;
        }
        if (data === null) return;

        lastPollErrorRef.current = null;
        const currentIds = new Set(data.map(report => report.id));
        if (seenReportIdsRef.current) {
          const newReports = data.filter(report => !seenReportIdsRef.current?.has(report.id));
          newReports.forEach(report => {
            if (getAcknowledgedIds().has(report.id)) return;
            pendingAlertIdsRef.current.add(report.id);
            toast.error(`New ${report.emergency_type} report`, {
              description: `${report.severity} severity${report.address_text ? ` · ${report.address_text}` : ''}`,
              duration: Number.POSITIVE_INFINITY,
              id: `incident-${report.id}`,
              action: {
                label: 'View report',
                onClick: () => navigate(`/dashboard/reports?reportId=${encodeURIComponent(report.id)}`),
              },
              cancel: {
                label: 'Acknowledge',
                onClick: () => acknowledgeReport(report.id),
              },
            });
          });
          startAlarm();
        } else {
          const acknowledgedIds = getAcknowledgedIds();
          data
            .filter(report => report.status !== 'resolved' && report.status !== 'closed')
            .filter(report => !acknowledgedIds.has(report.id))
            .forEach(report => {
              pendingAlertIdsRef.current.add(report.id);
              toast.error(`Unacknowledged ${report.emergency_type} report`, {
                description: `${report.severity} severity${report.address_text ? ` · ${report.address_text}` : ''}`,
                duration: Number.POSITIVE_INFINITY,
                id: `incident-${report.id}`,
                action: {
                  label: 'View report',
                  onClick: () => navigate(`/dashboard/reports?reportId=${encodeURIComponent(report.id)}`),
                },
                cancel: {
                  label: 'Acknowledge',
                  onClick: () => acknowledgeReport(report.id),
                },
              });
            });
          if (pendingAlertIdsRef.current.size > 0) startAlarm();
        }
        seenReportIdsRef.current = currentIds;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (lastPollErrorRef.current !== message) {
          toast.error('Unable to check for new incident reports', { description: message });
          lastPollErrorRef.current = message;
        }
      } finally {
        pollingRef.current = false;
      }
    };

    void checkForReports();
    const timer = window.setInterval(() => void checkForReports(), 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
      seenReportIdsRef.current = null;
      pendingAlertIdsRef.current.forEach(reportId => toast.dismiss(`incident-${reportId}`));
      pendingAlertIdsRef.current.clear();
      removePendingAudioUnlock();
      stopAlarm();
    };
  }, [acknowledgeReport, getAcknowledgedIds, isStaff, navigate, removePendingAudioUnlock, startAlarm, stopAlarm]);

  return (
    <IncidentAlertContext.Provider value={{ soundEnabled, enableSound, acknowledgeReport }}>
      {children}
    </IncidentAlertContext.Provider>
  );
}

export function useIncidentAlerts() {
  const context = useContext(IncidentAlertContext);
  if (!context) throw new Error('useIncidentAlerts must be used within IncidentAlertProvider');
  return context;
}
