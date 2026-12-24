// Scrambles shop records on the phone before they are sent, so the service in the middle cannot read them.
// Two keys: `full` for the owner's and family phones, `open` for everything a helper's phone may see.
import { ShopError } from '../domain/errors';

const text = new TextEncoder();

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const raw = atob(s);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export const newKey = () => toBase64(random(32));
/** Safe inside a web address or header, unlike plain base64. */
export const newId = () => Array.from(random(16), (b) => b.toString(16).padStart(2, '0')).join('');
export const newToken = () => newId() + newId();

const keys = new Map<string, Promise<CryptoKey>>();
function keyFor(raw: string): Promise<CryptoKey> {
  let k = keys.get(raw);
  if (!k) keys.set(raw, (k = crypto.subtle.importKey('raw', fromBase64(raw), 'AES-GCM', false, ['encrypt', 'decrypt'])));
  return k;
}

/** `about` says what the message is and who it is from. It is checked on opening, so messages cannot be swapped around. */
export async function sealBytes(key: string, bytes: Uint8Array<ArrayBuffer>, about: string): Promise<string> {
  const iv = random(12);
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text.encode(about) }, await keyFor(key), bytes));
  const out = new Uint8Array(12 + box.length);
  out.set(iv);
  out.set(box, 12);
  return toBase64(out);
}
/** Throws when the message was changed, or was made with another key. */
export async function openBytes(key: string, sealed: string, about: string): Promise<Uint8Array> {
  const all = fromBase64(sealed);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: text.encode(about) }, await keyFor(key), all.subarray(12)));
}
export const seal = (key: string, value: unknown, about: string) => sealBytes(key, text.encode(JSON.stringify(value)), about);
export const unseal = async <T>(key: string, sealed: string, about: string) => JSON.parse(new TextDecoder().decode(await openBytes(key, sealed, about))) as T;

// ---------- Codes that people read and type ----------

/** No I, L, O or U, which are easily mixed up. 32 letters = 5 bits each. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 60 bits, and it works once for 10 minutes. */
export const JOIN_LENGTH = 12;
/** 120 bits, because it is kept for years. */
export const RECOVERY_LENGTH = 24;
export const newCode = (length: number) => Array.from(random(length), (b) => LETTERS[b & 31]).join('');
export const showCode = (code: string) => code.match(/.{1,4}/g)!.join('-');
/** Forgives small letters, spaces, dashes, and the letters people mix up. */
export function readCode(typed: string): string {
  const code = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (![JOIN_LENGTH, RECOVERY_LENGTH].includes(code.length) || [...code].some((c) => !LETTERS.includes(c)))
    throw new ShopError('That code is not complete. Check it and type it again.');
  return code;
}

/** The service only ever sees `id`. `key` cannot be worked out from it. Slow on purpose, against guessing. */
export async function fromCode(code: string): Promise<{ id: string; key: string }> {
  const base = await crypto.subtle.importKey('raw', text.encode(code), 'PBKDF2', false, ['deriveBits']);
  const slow = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: text.encode('cosmetics-shop code'), iterations: 300_000 }, base, 256);
  const master = await crypto.subtle.importKey('raw', slow, 'HKDF', false, ['deriveBits']);
  const part = async (info: string) =>
    toBase64(new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: text.encode(info) }, master, 256)));
  return { id: await part('id'), key: await part('key') };
}
