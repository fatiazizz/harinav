// Small typed wrapper around fetch. Every request goes to our own backend (/api),
// sends the session cookie, and turns error responses into exceptions.

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin' });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'unknown',
      error?.message ?? 'Request failed',
    );
  }
  return body as T;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: 'ok' | 'error';
  providers: { googleMaps: 'configured' | 'missing'; openai: 'configured' | 'missing' };
}

export interface SessionResponse {
  sessionType: 'guest' | 'authenticated';
  expiresAt: string;
  user: null | { id: string; email: string };
}
