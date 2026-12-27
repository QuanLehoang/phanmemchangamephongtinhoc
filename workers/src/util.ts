export const nowIso = () => new Date().toISOString();

export const unixNow = () => Math.floor(Date.now() / 1000);

export function charLength(value: string): number {
  return [...value].length;
}

export function takeChars(value: string, count: number): string {
  return [...value].slice(0, count).join('');
}

/** Converts SQLite `YYYY-MM-DD HH:MM:SS` or RFC 3339 text into an ISO timestamp. */
export function parseDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const raw = value.trim();
  const candidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function optionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim() === '' ? null : value;
}

export function trimOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function numberField(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
