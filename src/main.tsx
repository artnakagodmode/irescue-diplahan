import * as Sentry from "@sentry/react";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { AppWrapper } from "./components/common/PageMeta.tsx";
import "./hooks/usePwaInstall.ts";
import "./index.css";

Sentry.init({
  dsn: import.meta.env['VITE_SENTRY_DSN'] as string | undefined,
  environment: import.meta.env.MODE,
});

function AppErrorFallback() {
  useEffect(() => {
    const recoveryKey = 'ldrrmo-cache-recovery-attempted';
    if (sessionStorage.getItem(recoveryKey) === 'true') return;
    sessionStorage.setItem(recoveryKey, 'true');

    void (async () => {
      if ('caches' in window) {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames.map(name => caches.delete(name)));
      }
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map(registration => registration.unregister()));
      }
      window.location.reload();
    })();
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center p-6 text-center">
      <div>
        <p className="text-sm font-semibold text-slate-800">The page encountered an error.</p>
        <button
          type="button"
          className="mt-4 rounded-md bg-[#89151f] px-4 py-2 text-sm font-semibold text-white"
          onClick={() => window.location.reload()}
        >
          Refresh page
        </button>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <Sentry.ErrorBoundary fallback={<AppErrorFallback />}>
    <AppWrapper>
      <App />
    </AppWrapper>
  </Sentry.ErrorBoundary>
);
