const encoder = new TextEncoder();

/**
 * Workers' WebCrypto implementation rejects PBKDF2 with more than 100,000
 * iterations ("Pbkdf2 has a max iteration count of 100000"). 100,000 sits
 * inside the 100,000–1,000,000 range accepted by the Rust server, so password
 * hashes created here stay verifiable by sac-server as well.
 */
export const PBKDF2_ITERATIONS = 100_000;
export const MAX_PBKDF2_ITERATIONS = 100_000;

export class UnsupportedPasswordFormat extends Error {
  constructor(public readonly iterations: number) {
    super(`PBKDF2 iteration count ${iterations} is not supported in Workers (max ${MAX_PBKDF2_ITERATIONS})`);
  }
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (const byte of view) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function isHex(value: string, length?: number): boolean {
  return (length === undefined || value.length === length) && /^[0-9a-fA-F]+$/.test(value);
}

export async function sha256Hex(input: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(input)));
}

export function newToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

export function newId(): string {
  return crypto.randomUUID();
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toHex(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = toHex(salt);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${saltHex}$${await pbkdf2(password, salt, PBKDF2_ITERATIONS)}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Same encoded format as the Rust server: `pbkdf2-sha256$<iterations>$<salt hex>$<hash hex>`. */
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return false;
  if (iterations > MAX_PBKDF2_ITERATIONS) throw new UnsupportedPasswordFormat(iterations);
  const salt = fromHex(parts[2]);
  const expected = parts[3].toLowerCase();
  if (!salt || !/^[0-9a-f]{64}$/.test(expected)) return false;
  const actual = await pbkdf2(password, salt, iterations);
  return constantTimeEqual(actual, expected);
}

/** Fixed verifier used to keep login timing similar for unknown usernames. */
export const DUMMY_PASSWORD_HASH =
  'pbkdf2-sha256$100000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000';
