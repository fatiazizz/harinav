import { AppError } from '../../lib/errors.js';

/**
 * A failed call to an external provider. Messages never contain the request URL,
 * headers or API key, so they are safe to log.
 */
export type ProviderErrorKind =
  | 'timeout' // no answer within the time budget
  | 'unavailable' // network error or provider 5xx (after the retry)
  | 'quota' // provider 429, or our own daily cap reached
  | 'configuration' // key rejected or API not enabled (401/403)
  | 'not_found' // a place ID or route that does not exist
  | 'invalid_request'; // provider says the request is malformed

export class ProviderError extends Error {
  constructor(
    public readonly provider: 'google_maps' | 'openai',
    public readonly kind: ProviderErrorKind,
    /** Provider status text such as INVALID_ARGUMENT (no payload details). */
    public readonly providerStatus?: string,
  ) {
    super(`${provider} ${kind}${providerStatus ? ` (${providerStatus})` : ''}`);
  }

  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'unavailable';
  }
}

/** Converts a provider failure into a short, user-safe API error. */
export function toAppError(err: ProviderError): AppError {
  switch (err.kind) {
    case 'timeout':
    case 'unavailable':
      return new AppError(
        503,
        'maps_unavailable',
        'The maps service is not responding. Please try again.',
      );
    case 'quota':
      return new AppError(
        503,
        'maps_quota',
        "HariNav has reached today's safety limit for this kind of map request, so it is paused until tomorrow (UTC). Nothing was charged for this attempt.",
      );
    case 'configuration':
      return new AppError(
        502,
        'maps_configuration',
        'The maps service is not set up correctly on the server.',
      );
    case 'not_found':
      return new AppError(
        422,
        'place_not_found',
        'One of the places could not be found. Please choose it again.',
      );
    case 'invalid_request':
      return new AppError(
        422,
        'route_not_possible',
        'A driving route could not be found for these places.',
      );
  }
}
