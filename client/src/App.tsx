import { useEffect, useState } from 'react';
import { apiGet, type HealthResponse, type SessionResponse } from './api/client';

// Phase 0 shell: proves the browser → backend → database chain works and that a
// guest session is created. The planner, map and trip screens are added in later phases.
export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([apiGet<HealthResponse>('/health'), apiGet<SessionResponse>('/session')])
      .then(([h, s]) => {
        setHealth(h);
        setSession(s);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Unexpected error'));
  }, []);

  return (
    <main className="shell">
      <h1>HariNav</h1>
      <p className="subtitle">AI-assisted multi-stop trip planning</p>

      {error && <p className="error">Could not reach the backend: {error}</p>}

      {health && (
        <section>
          <h2>System status</h2>
          <ul>
            <li>Backend: {health.status}</li>
            <li>Database: {health.database}</li>
            <li>Google Maps key: {health.providers.googleMaps}</li>
            <li>OpenAI key: {health.providers.openai}</li>
          </ul>
        </section>
      )}

      {session && (
        <section>
          <h2>Your session</h2>
          <p>
            You are using HariNav as a <strong>{session.sessionType}</strong>. Session data expires
            after 24 hours of inactivity (at most 7 days).
          </p>
        </section>
      )}
    </main>
  );
}
