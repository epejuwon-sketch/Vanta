import { redactSecrets } from './crypto.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export function logEvent(level: LogLevel, event: string, data?: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'test' && level !== 'error') return;
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(data ? JSON.parse(redactSecrets(JSON.stringify(data))) : {}),
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
