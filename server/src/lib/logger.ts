import { pino } from 'pino';
import { env } from '../config/env.js';

// Structured logs with personal data removed (AR-13). Anything under these keys
// is replaced with "[redacted]" wherever it appears in a log object.
export const REDACTED_KEYS = [
  'email',
  'password',
  'password_hash',
  'token',
  'token_hash',
  'cookie',
  'authorization',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'text',
  'input_text',
  'apiKey',
];

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [...REDACTED_KEYS, ...REDACTED_KEYS.map((k) => `*.${k}`)],
    censor: '[redacted]',
  },
});
