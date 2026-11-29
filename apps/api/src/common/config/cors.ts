import { APP_ORIGIN, IS_PRODUCTION, WEB_ORIGIN } from './env';

function splitOrigins(value: string | undefined): string[] {
  return String(value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function isHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Builds the browser-origin allowlist. APP_ORIGIN/WEB_ORIGIN may contain a
 * comma-separated list; malformed values are ignored rather than passed to CORS.
 */
export function corsOrigins(): string[] {
  const configured = [
    ...splitOrigins(APP_ORIGIN),
    ...splitOrigins(WEB_ORIGIN),
    ...splitOrigins(process.env.CORS_EXTRA_ORIGINS),
  ].filter(isHttpOrigin);

  if (!IS_PRODUCTION) configured.push('http://localhost:3000');
  return [...new Set(configured)];
}
