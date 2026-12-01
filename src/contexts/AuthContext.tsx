import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { getAuthSession, signOut as supabaseSignOut, subscribeToAuthChanges } from '@/lib/supabase';
import { getProfile } from '@/lib/api';
import type { Profile, UserRole } from '@/types/index';
import { toast } from 'sonner';

export interface AuthUser {
  id: string;
  email: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  profile: Profile | null;
  role: UserRole | null;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null, profile: null, role: null, loading: true,
  signOut: async () => {}, refreshProfile: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshProfile = useCallback(async () => {
    const current = await getProfile();
    setProfile(current);
    setUser(current ? { id: String(current.id), email: current.email ?? '' } : null);
  }, []);

  useEffect(() => {
    let alive = true;
    const syncSession = async (session: Awaited<ReturnType<typeof getAuthSession>>) => {
      if (!alive) return;
      if (!session) {
        setUser(null);
        setProfile(null);
        setLoading(false);
        return;
      }
      setUser({ id: session.user.id, email: session.user.email ?? '' });
      try {
        const current = await getProfile();
        if (alive) {
          setProfile(current);
          if (!current) setUser(null);
          else setUser({ id: String(current.id), email: current.email ?? '' });
        }
      } catch (error) {
        if (alive) {
          toast.error('Unable to load your account profile', {
            description: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        if (alive) setLoading(false);
      }
    };
    const unsubscribe = subscribeToAuthChanges(session => { void syncSession(session); });
    getAuthSession()
      .then(session => syncSession(session))
      .catch(error => {
        if (alive) {
          toast.error('Unable to restore your Supabase session', {
            description: error instanceof Error ? error.message : String(error),
          });
          setUser(null);
          setProfile(null);
          setLoading(false);
        }
      });
    return () => { alive = false; unsubscribe(); };
  }, []);

  const signOut = async () => {
    try { await supabaseSignOut(); }
    finally { setUser(null); setProfile(null); }
  };

  return (
    <AuthContext.Provider value={{ user, profile, role: profile?.role ?? null, loading, signOut, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
