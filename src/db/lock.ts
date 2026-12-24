// PIN lock and Helper Mode. They belong to this phone, so they are never part of a backup.
// The PIN keeps curious hands out; it does not encrypt the records.
import { ShopError, check } from './ops';
import { LOCK_KEY, db } from './schema';

export interface Lock {
  salt: string;
  /** '' = no PIN */
  pin: string;
  rescue: string;
  tries: number;
  waitUntil: number;
  helper: boolean;
}
const NO_LOCK: Lock = { salt: '', pin: '', rescue: '', tries: 0, waitUntil: 0, helper: false };

export async function getLock(): Promise<Lock> {
  return { ...NO_LOCK, ...((await db.settings.get(LOCK_KEY))?.value as Partial<Lock> | undefined) };
}
const save = (patch: Partial<Lock>) =>
  db.transaction('rw', db.settings, async () => {
    await db.settings.put({ key: LOCK_KEY, value: { ...(await getLock()), ...patch } });
  });

const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
async function scramble(code: string, salt: string): Promise<string> {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', text.encode(code), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: text.encode(salt), iterations: 100_000 }, key, 256));
}

/** Sets the PIN and returns the rescue code that opens the app if the PIN is forgotten. */
export async function setPin(pin: string): Promise<string> {
  check(/^\d{4,6}$/.test(pin), 'Use 4, 5 or 6 numbers.');
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const code = Array.from(crypto.getRandomValues(new Uint32Array(8)), (n) => n % 10).join('');
  await save({ salt, pin: await scramble(pin, salt), rescue: await scramble(code, salt), tries: 0, waitUntil: 0 });
  return code;
}
export const removePin = () => save(NO_LOCK);

/** 'rescue' means the rescue code was used, and the forgotten PIN is now removed. */
export async function tryPin(code: string, now = Date.now()): Promise<'ok' | 'wrong' | 'rescue'> {
  const lock = await getLock();
  if (!lock.pin) return 'ok';
  const wait = Math.ceil((lock.waitUntil - now) / 1000);
  if (wait > 0) throw new ShopError(`Too many wrong tries. Wait ${wait > 90 ? `${Math.ceil(wait / 60)} minutes` : `${wait} seconds`}, then try again.`);
  const mixed = await scramble(code, lock.salt);
  if (mixed === lock.pin) {
    await save({ tries: 0, waitUntil: 0 });
    return 'ok';
  }
  if (mixed === lock.rescue) {
    await removePin();
    return 'rescue';
  }
  const tries = lock.tries + 1;
  // After every fifth wrong try the wait doubles: 30 seconds, 1 minute, ... up to 15 minutes.
  await save({ tries, waitUntil: tries % 5 ? 0 : now + Math.min(900, 30 * 2 ** (tries / 5 - 1)) * 1000 });
  return 'wrong';
}

export async function setHelper(on: boolean) {
  if (on) check((await getLock()).pin, 'Set a PIN first, so only you can leave Helper Mode.');
  await save({ helper: on });
}
