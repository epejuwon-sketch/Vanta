import { redactObject } from './crypto.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export function logEvent(level: LogLevel, event: string, data?: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'test' && level !== 'error') return;
  const safeData = data ? (redactObject(data) as Record<string, unknown>) : undefined;
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(safeData ?? {}),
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
