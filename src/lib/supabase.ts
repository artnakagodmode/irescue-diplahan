type AuthUser = {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  email_confirmed_at?: string | null;
};

export interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user: AuthUser;
}

type AuthResult = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: AuthUser;
};

const SESSION_KEY = 'ldrrmo-supabase-session-v1';
const AUTH_EVENT = 'ldrrmo:supabase-auth-change';
let refreshInFlight: Promise<AuthSession | null> | null = null;

export class SupabaseRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'SupabaseRequestError';
  }
}

function configuration() {
  const projectUrl = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
  const publicKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!projectUrl || !publicKey) {
    throw new Error('Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the deployment environment.');
  }
  return { projectUrl, publicKey };
}

function readStoredSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as AuthSession;
    if (
      typeof session.access_token !== 'string'
      || typeof session.refresh_token !== 'string'
      || typeof session.expires_at !== 'number'
      || typeof session.user?.id !== 'string'
    ) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    localStorage.removeItem(SESSION_KEY);
    return null;
  }
}

function notifyAuthChange(session: AuthSession | null) {
  window.dispatchEvent(new CustomEvent(AUTH_EVENT, { detail: session }));
}

function storeSession(result: AuthResult): AuthSession {
  if (!result.access_token || !result.refresh_token || !result.user?.id) {
    throw new Error('Supabase Auth returned an incomplete session.');
  }
  const session: AuthSession = {
    access_token: result.access_token,
    refresh_token: result.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (result.expires_in ?? 3600),
    user: result.user,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  notifyAuthChange(session);
  return session;
}

async function authRequest<T>(
  path: string,
  body?: Record<string, unknown>,
  accessToken?: string,
): Promise<T> {
  const { projectUrl, publicKey } = configuration();
  const headers = new Headers({ apikey: publicKey });
  if (body) headers.set('Content-Type', 'application/json');
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  const response = await fetch(`${projectUrl}/auth/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new SupabaseRequestError(`Supabase Auth returned an invalid response (${response.status}).`, response.status);
  }
  if (!response.ok) {
    const message = typeof result === 'object' && result !== null
      ? ('msg' in result && typeof result.msg === 'string'
        ? result.msg
        : 'message' in result && typeof result.message === 'string'
          ? result.message
          : 'Supabase Auth request failed.')
      : 'Supabase Auth request failed.';
    throw new SupabaseRequestError(message, response.status);
  }
  return result as T;
}

export async function getAuthSession(): Promise<AuthSession | null> {
  const session = readStoredSession();
  if (!session) return null;
  if (session.expires_at > Math.floor(Date.now() / 1000) + 30) return session;
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const result = await authRequest<AuthResult>('token?grant_type=refresh_token', {
          refresh_token: session.refresh_token,
        });
        return storeSession(result);
      } catch (error) {
        if (error instanceof SupabaseRequestError && error.status >= 400 && error.status < 500) {
          localStorage.removeItem(SESSION_KEY);
          notifyAuthChange(null);
          return null;
        }
        throw error;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

export async function signInWithPassword(email: string, password: string): Promise<AuthSession> {
  const result = await authRequest<AuthResult>('token?grant_type=password', { email, password });
  return storeSession(result);
}

export async function signUpResident(input: {
  email: string;
  password: string;
  full_name: string;
  phone: string;
  address: string;
  sms_alerts_enabled: boolean;
}): Promise<{ session: AuthSession | null }> {
  const result = await authRequest<AuthResult>('signup', {
    email: input.email,
    password: input.password,
    data: {
      full_name: input.full_name,
      phone: input.phone,
      address: input.address,
      sms_alerts_enabled: input.sms_alerts_enabled,
    },
  });
  return {
    session: result.access_token ? storeSession(result) : null,
  };
}

export async function signOut(): Promise<void> {
  const session = readStoredSession();
  try {
    if (session) await authRequest('logout', {}, session.access_token);
  } finally {
    localStorage.removeItem(SESSION_KEY);
    notifyAuthChange(null);
  }
}

export function subscribeToAuthChanges(callback: (session: AuthSession | null) => void): () => void {
  const handleChange = (event: Event) => {
    callback((event as CustomEvent<AuthSession | null>).detail);
  };
  const handleStorage = (event: StorageEvent) => {
    if (event.key === SESSION_KEY) callback(readStoredSession());
  };
  window.addEventListener(AUTH_EVENT, handleChange);
  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener(AUTH_EVENT, handleChange);
    window.removeEventListener('storage', handleStorage);
  };
}

export async function supabaseApiRequest<T>(
  action: string,
  options: RequestInit = {},
  query: Record<string, string> = {},
): Promise<T> {
  const publicActions = new Set(['public-report', 'public-report-status']);
  const session = await getAuthSession();
  if (!session && !publicActions.has(action)) throw new SupabaseRequestError('Sign in to continue.', 401);
  const { projectUrl, publicKey } = configuration();
  const url = new URL(`${projectUrl}/functions/v1/ldrrmo-api`);
  url.searchParams.set('action', action);
  Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
  const headers = new Headers(options.headers);
  headers.set('apikey', publicKey);
  if (session) headers.set('Authorization', `Bearer ${session.access_token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');

  let response: Response;
  try {
    response = await fetch(url, { ...options, headers });
  } catch {
    throw new Error('Cannot reach the Supabase API. Check the project URL and network connection.');
  }

  if (!response.ok) {
    let message = `Supabase API request failed (${response.status}).`;
    try {
      const body = await response.json() as { error?: { message?: string } };
      message = body.error?.message ?? message;
    } catch {
      // Keep the HTTP status message when the function did not return JSON.
    }
    throw new SupabaseRequestError(message, response.status);
  }

  let body: { data?: T; error?: { message?: string } };
  try {
    body = await response.json() as { data?: T; error?: { message?: string } };
  } catch {
    throw new Error(`Supabase API returned an invalid response (${response.status}).`);
  }
  if (body.error) throw new Error(body.error.message ?? 'Supabase API request failed.');
  if (!('data' in body)) throw new Error('Supabase API response did not include the expected data.');
  return body.data as T;
}

export async function uploadReportMedia(file: File): Promise<string> {
  const form = new FormData();
  form.append('file', file);
  const result = await supabaseApiRequest<{ path: string }>('report-media', {
    method: 'POST',
    body: form,
  });
  return result.path;
}

export function getSupabaseProjectUrl(): string {
  return configuration().projectUrl;
}
