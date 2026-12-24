// Keeps this phone and the shared shop the same. The app never waits for this: every sale is saved on the
// phone first, and sent when there is internet. Everything is scrambled here before it leaves (seal.ts).
import { ShopError } from '../domain/errors';
import { saves, type Group, type Role } from '../db/recorder';
import { SCHEMA_VERSION, db } from '../db/schema';
import { eraseShop, forHelper, getMe, joinShop, keepRecords, markSent, mergeGroups, shopState, startSharing, waitingGroups, type ShopState } from '../db/sharing';
import {
  JOIN_LENGTH, RECOVERY_LENGTH, fromCode, newCode, newId, newKey, newToken, openBytes, readCode, seal, sealBytes, unseal,
} from './seal';

/** The address of the service. Empty = this build has no sharing, and nothing about it is shown. */
export const SHARE_URL = import.meta.env.VITE_SHARE_URL ?? '';

export interface Phone {
  id: string;
  role: Role;
  tag: string;
  name: string;
  seenAt: number;
}
/** How this phone reaches the shared shop. It never leaves the phone and is not in backups. */
export interface Link {
  key: 'link';
  shop: string;
  device: string;
  token: string;
  /** for what helpers may see */
  open: string;
  /** for everything; '' on a helper's phone */
  full: string;
  name: string;
  /** how far this phone has read */
  seen: number;
  lastSync: number;
  phones: Phone[];
  /** name of the phone behind each letter on a sale, also of phones that were removed */
  names: Record<string, string>;
  /** changes that could not be read, which should never happen */
  unread: number;
  hasRecovery: boolean;
  /** this phone's clock against the service's, in milliseconds */
  clockOff: number;
}
export const getLink = async () => ((await db.syncState.get('link')) as Link | undefined) ?? null;
const saveLink = (patch: Partial<Link>) => db.syncState.update('link', patch as never);

// ---------- Talking to the service ----------

/** No internet, or the service did not answer. Nothing is lost; it is tried again. */
export class NoAnswer extends ShopError {}
class Refused extends Error {
  constructor(public code: string, public note: string) {
    super(code);
  }
}
const WORDS: Record<string, string> = {
  setup: 'That set-up word is not right.',
  code: 'This code does not work. It may be old or already used. Ask the owner for a new one.',
  'not-allowed': 'Only the owner can do this.',
  unknown: 'The shared shop does not know this phone.',
};
const inWords = (e: unknown) => (e instanceof Refused ? new ShopError(WORDS[e.code] ?? 'The shared shop could not do this. Please try again.') : e);

async function call<T>(op: string, body: Record<string, unknown>): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 30_000);
  let answer: { ok?: T; no?: string; note?: string };
  try {
    // Sent as plain text, so the browser does not ask permission with a second message each time.
    const r = await fetch(`${SHARE_URL}/shop`, { method: 'POST', body: JSON.stringify({ ...body, op }), signal: stop.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    answer = (await r.json()) as typeof answer;
  } catch {
    throw new NoAnswer('No answer from the shared shop. Check your internet, then try again.');
  } finally {
    clearTimeout(timer);
  }
  if (answer.no) throw answer.no === 'broken' ? new NoAnswer('The shared shop has a problem just now. Try again later.') : new Refused(answer.no, answer.note ?? '');
  return answer.ok as T;
}
const from = (l: Pick<Link, 'shop' | 'device' | 'token'>) => ({ shop: l.shop, device: l.device, token: l.token });

// ---------- Sending and receiving ----------

export const tagOf = (n: number): string => (n <= 0 ? '' : tagOf(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
const about = (what: string, l: { shop: string }, ...rest: (string | number)[]) => [what, l.shop, ...rest].join('|');
interface Packed {
  /** version of the records, so an old app never misreads a newer one */
  v: number;
  g: Group;
}
export class TooOld extends ShopError {}

interface Push {
  t: string;
  full: string;
  open: string;
}
async function pack(l: Link, g: Group): Promise<Push> {
  const forHelpers = forHelper(g);
  // A helper has only the `open` key. That is also how the other phones can be sure who made a change.
  return {
    t: g.t,
    full: await seal(l.full || l.open, { v: SCHEMA_VERSION, g } satisfies Packed, about('change', l, l.device, g.t, 'full')),
    open: forHelpers ? await seal(l.open, { v: SCHEMA_VERSION, g: forHelpers } satisfies Packed, about('change', l, l.device, g.t, 'open')) : '',
  };
}
interface Change {
  device: string;
  helper: boolean;
  t: string;
  box: string;
}
async function unpack(l: Link, c: Change): Promise<Group | null> {
  let p: Packed;
  try {
    p = await unseal<Packed>(l.full && !c.helper ? l.full : l.open, c.box, about('change', l, c.device, c.t, l.full ? 'full' : 'open'));
  } catch {
    return null;
  }
  if (p.v > SCHEMA_VERSION) throw new TooOld('Another phone has a newer version of the app. Update the app on this phone to go on sharing.');
  if (p.g.t !== c.t || !c.t.endsWith(`-${c.device}`) || !Array.isArray(p.g.edits)) return null;
  return { ...p.g, helper: c.helper };
}

interface SyncAnswer {
  changes: Change[];
  cursor: number;
  more: boolean;
  grown: number;
  hasRecovery: boolean;
  now: number;
  devices: { id: string; role: Role; tag: number; name: string; seenAt: number; gone: boolean }[];
}
const MAX_SEND = 2_000_000;
/** The full copy is made again after this many changes, so a new phone never has a long history to read. */
export const LIMITS = { renewAfter: 3000 };

async function exchange(): Promise<void> {
  for (;;) {
    const l = await getLink();
    if (!l) return;
    const push: Push[] = [];
    let size = 0;
    const waiting = await waitingGroups();
    for (const g of waiting) {
      const p = await pack(l, g);
      size += p.full.length + p.open.length;
      if (push.length && size > MAX_SEND) break;
      push.push(p);
    }
    const a = await call<SyncAnswer>('sync', { ...from(l), cursor: l.seen, push });
    await markSent(push.map((p) => p.t));
    const groups: Group[] = [];
    let unread = 0;
    for (const c of a.changes) {
      const g = await unpack(l, c);
      if (g) groups.push(g);
      else unread += 1;
    }
    if (groups.length) await mergeGroups(groups);
    const phones: Phone[] = [];
    const names = { ...l.names };
    for (const d of a.devices) {
      const name = await unseal<string>(l.open, d.name, about('name', l, d.id)).catch(() => '');
      const tag = tagOf(d.tag);
      if (name) names[tag] = name;
      if (!d.gone) phones.push({ id: d.id, role: d.role, tag, name, seenAt: d.seenAt });
    }
    // Only now is it safe to say "I have these". If the app closed before this, they come again and change nothing.
    await saveLink({ seen: a.cursor, lastSync: Date.now(), phones, names, unread: l.unread + unread, hasRecovery: a.hasRecovery, clockOff: Date.now() - a.now });
    if (a.more || waiting.length > push.length || (await db.changes.count())) continue;
    if ((await getMe())?.role === 'owner' && (a.grown < 0 || a.grown > LIMITS.renewAfter)) {
      const base = await sendCopy('full');
      await call('setBase', { ...from(l), base });
    }
    return;
  }
}

const PART = 1_000_000;
/** Sends a complete scrambled copy of the shop, in parts. Returns its id. */
async function sendCopy(kind: 'full' | 'open'): Promise<string> {
  const l = (await getLink())!;
  // `seen` was read before the copy is made, so the copy holds at least that much. The rest may come twice.
  const state = await shopState(kind === 'full' ? 'family' : 'helper');
  const bytes = new TextEncoder().encode(JSON.stringify({ v: SCHEMA_VERSION, state }));
  const base = newId();
  const parts = Math.ceil(bytes.length / PART);
  for (let n = 0; n < parts; n++) {
    const box = await sealBytes(kind === 'full' ? l.full : l.open, bytes.slice(n * PART, (n + 1) * PART), about('copy', l, base, n, parts));
    await call('putBase', { ...from(l), base, kind, seq: l.seen, parts, n, box });
  }
  return base;
}
interface Welcome {
  role: Role;
  tag: number;
  base: string;
  parts: number;
  seq: number;
}
/** Everything is fetched and checked before anything on this phone is replaced. */
async function enter(l: Link, w: Welcome) {
  const chunks: Uint8Array[] = [];
  for (let n = 0; n < w.parts; n++) {
    const { box } = await call<{ box: string }>('getBase', { ...from(l), base: w.base, n });
    chunks.push(await openBytes(l.full || l.open, box, about('copy', l, w.base, n, w.parts)));
  }
  const bytes = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  const { v, state } = JSON.parse(new TextDecoder().decode(bytes)) as { v: number; state: ShopState };
  if (v !== SCHEMA_VERSION) throw new TooOld('The two phones have different versions of the app. Update both, then try again.');
  await joinShop(state, { tag: tagOf(w.tag), role: w.role, device: l.device, link: { ...l, seen: w.seq } });
}

// ---------- When to share ----------

export type Status = 'idle' | 'busy' | 'offline' | 'old' | 'problem';
let status: Status = 'idle';
let running: Promise<void> | null = null;
let again = false;
const watchers = new Set<(s: Status) => void>();
/** Called when the owner took this phone out of the shop. */
let onRemoved = () => {};
const setStatus = (s: Status) => {
  status = s;
  watchers.forEach((w) => w(s));
};
export const watchStatus = (w: (s: Status) => void) => {
  watchers.add(w);
  w(status);
  return () => void watchers.delete(w);
};

/** Sends and receives now. Never throws; the result is in the status. */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      if (!(await getLink())) return;
      setStatus('busy');
      do {
        again = false;
        await exchange();
      } while (again);
      setStatus('idle');
    } catch (e) {
      if (e instanceof Refused && e.code === 'removed') return await wasRemoved(e.note);
      if (!(e instanceof NoAnswer)) console.error(e);
      setStatus(e instanceof NoAnswer ? 'offline' : e instanceof TooOld ? 'old' : 'problem');
    } finally {
      running = null;
    }
  })();
  return running;
}

/** The service alone cannot empty a phone: the note must be sealed with the shop's own key. */
async function wasRemoved(note: string) {
  const l = await getLink();
  if (!l) return;
  const removed = await unseal<string>(l.open, note, about('removed', l, l.device)).catch(() => '');
  if (removed !== l.device) return setStatus('problem');
  await eraseShop();
  setStatus('idle');
  onRemoved();
}

/** Shares when the app opens, comes back, gets internet, or saves something. A live line tells it about other phones. */
export function startEngine(removed: () => void): () => void {
  onRemoved = removed;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let line: WebSocket | null = null;
  let wait = 5_000;
  let stopped = false;
  const soon = (ms = 800) => {
    clearTimeout(timer);
    timer = setTimeout(() => void syncNow(), ms);
  };
  const connect = async () => {
    if (stopped || line || document.hidden || !navigator.onLine) return;
    const l = await getLink();
    if (!l || line || stopped) return;
    const socket = new WebSocket(`${SHARE_URL.replace(/^http/, 'ws')}/live`, ['shop', l.shop, l.device, l.token]);
    line = socket;
    socket.onopen = () => {
      wait = 5_000;
      soon(0);
    };
    socket.onmessage = () => soon(0);
    socket.onclose = () => {
      if (line !== socket) return;
      line = null;
      clearTimeout(retry);
      // Slower each time, up to 5 minutes, so a bad line does not empty the battery.
      if (!stopped) retry = setTimeout(() => void connect(), wait);
      wait = Math.min(wait * 2, 300_000);
    };
  };
  const drop = () => {
    const old = line;
    line = null;
    clearTimeout(retry);
    old?.close();
  };
  const wake = () => {
    if (document.hidden) return drop();
    soon(0);
    void connect();
  };
  const offline = () => drop();
  const saved = () => soon();
  saves.add(saved);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('offline', offline);
  const unwatch = watchStatus((s) => {
    // After joining or starting, the line opens without waiting for the next time the app opens.
    if (s === 'idle') void connect();
  });
  wake();
  return () => {
    stopped = true;
    clearTimeout(timer);
    drop();
    saves.delete(saved);
    unwatch();
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
    window.removeEventListener('offline', offline);
  };
}

/** For the steps where someone is waiting: shares now, and says why if it did not work. */
async function mustSync() {
  try {
    await shareOnce();
  } catch (e) {
    if (e instanceof Refused && e.code === 'removed') {
      await wasRemoved(e.note);
      throw new ShopError('This phone was taken out of the shared shop.');
    }
    throw inWords(e);
  }
}
async function shareOnce() {
  while (running) await running;
  const work = exchange();
  running = work.catch(() => undefined).finally(() => { running = null; });
  await work;
}
/** Ends this phone's place in the shop. If the service has already forgotten it, there is nothing left to end. */
async function finish(op: 'leave' | 'end') {
  try {
    await shareOnce();
    await call(op, from((await getLink())!));
  } catch (e) {
    if (e instanceof Refused && e.code === 'unknown') return;
    throw e instanceof Refused && op === 'end' && e.code === 'not-allowed' ? new ShopError('Remove the other phones first.') : inWords(e);
  }
}
const cleanName = (name: string) => {
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!clean) throw new ShopError('Give this phone a name, like “Ama’s phone”.');
  return clean;
};
const newDevice = () => newId().slice(0, 16);
const freshLink = (patch: Pick<Link, 'shop' | 'device' | 'token' | 'open' | 'full' | 'name'>): Link => ({
  key: 'link', seen: 0, lastSync: 0, phones: [], names: {}, unread: 0, hasRecovery: false, clockOff: 0, ...patch,
});

// ---------- The owner ----------

/** This phone's shop becomes the shared one. */
export async function openSharedShop(setup: string, phoneName: string): Promise<void> {
  const name = cleanName(phoneName);
  if (await getLink()) return;
  const l = freshLink({ shop: newId(), device: newDevice(), token: newToken(), open: newKey(), full: newKey(), name });
  try {
    await call('create', { ...from(l), setup: setup.trim(), name: await seal(l.open, name, about('name', l, l.device)) });
  } catch (e) {
    throw inWords(e);
  }
  await startSharing({ device: l.device, link: l });
  await mustSync();
  setStatus('idle');
}

export interface Invite {
  code: string;
  role: Role;
  id: string;
  key: string;
  expires: number;
}
export async function invitePhone(role: Role): Promise<Invite> {
  const l = (await getLink())!;
  const code = newCode(JOIN_LENGTH);
  const { id, key } = await fromCode(code);
  try {
    await call('invite', { ...from(l), invite: id, role });
  } catch (e) {
    throw inWords(e);
  }
  return { code, role, id, key, expires: Date.now() + 10 * 60_000 };
}
export interface Knock {
  device: string;
  name: string;
  /** shown on both phones, so the owner lets in the right one */
  check: string;
}
/** Has a phone typed the code yet? */
export async function whoKnocks(i: Invite): Promise<Knock | null> {
  const l = (await getLink())!;
  try {
    const r = await call<{ device: string | null; ask: string | null }>('look', { ...from(l), invite: i.id });
    if (!r.device || !r.ask) return null;
    const { name, check } = await unseal<{ name: string; check: string }>(i.key, r.ask, `ask|${r.device}`);
    return { device: r.device, name, check };
  } catch (e) {
    if (e instanceof DOMException) throw new ShopError('Something tried to join with a wrong code. Make a new code.');
    throw inWords(e);
  }
}
export async function letIn(i: Invite, k: Knock): Promise<void> {
  await mustSync();
  const l = (await getLink())!;
  try {
    const base = await sendCopy(i.role === 'helper' ? 'open' : 'full');
    // The helper's phone is never given the key to the costs.
    const box = await seal(i.key, { shop: l.shop, role: i.role, open: l.open, full: i.role === 'helper' ? '' : l.full }, `answer|${k.device}`);
    await call('allow', { ...from(l), invite: i.id, target: k.device, base, box, name: await seal(l.open, k.name, about('name', l, k.device)) });
  } catch (e) {
    throw inWords(e);
  }
  await syncNow();
}
export async function sendAway(i: Invite): Promise<void> {
  await call('refuse', { ...from((await getLink())!), invite: i.id }).catch(() => undefined);
}

export async function removePhone(id: string): Promise<void> {
  const l = (await getLink())!;
  try {
    await call('remove', { ...from(l), target: id, note: await seal(l.open, id, about('removed', l, id)) });
  } catch (e) {
    throw inWords(e);
  }
  await syncNow();
}

/** Makes a new paper code. The old one stops working. */
export async function newRecoveryCode(): Promise<string> {
  await mustSync();
  const l = (await getLink())!;
  const code = newCode(RECOVERY_LENGTH);
  const { id, key } = await fromCode(code);
  try {
    await call('setRecovery', { ...from(l), id, box: await seal(key, { shop: l.shop, open: l.open, full: l.full }, 'recovery') });
  } catch (e) {
    throw inWords(e);
  }
  await saveLink({ hasRecovery: true });
  return code;
}

/** The last phone stops sharing. Its records stay on it, and the scrambled copy online is deleted. */
export async function stopSharing(): Promise<void> {
  await finish('end');
  await keepRecords();
}

// ---------- A phone that joins ----------

export interface Asking {
  invite: string;
  key: string;
  device: string;
  token: string;
  name: string;
  check: string;
}
export async function askToJoin(typed: string, phoneName: string): Promise<Asking> {
  const name = cleanName(phoneName);
  const { id, key } = await fromCode(readCode(typed));
  const a: Asking = { invite: id, key, device: newDevice(), token: newToken(), name, check: String(crypto.getRandomValues(new Uint32Array(1))[0]! % 90 + 10) };
  try {
    await call('ask', { invite: id, device: a.device, token: a.token, box: await seal(key, { name, check: a.check }, `ask|${a.device}`) });
  } catch (e) {
    throw inWords(e);
  }
  return a;
}
/** true = the owner said yes and this phone now has the shop. */
export async function isAllowed(a: Asking): Promise<boolean> {
  try {
    const r = await call<{ box: string | null } & Welcome>('answer', { invite: a.invite, device: a.device, token: a.token });
    if (!r.box) return false;
    const box = await unseal<{ shop: string; role: Role; open: string; full: string }>(a.key, r.box, `answer|${a.device}`);
    if (box.role !== r.role) throw new ShopError('The answer was not right. Ask the owner for a new code.');
    await enter(freshLink({ shop: box.shop, device: a.device, token: a.token, open: box.open, full: box.full, name: a.name }), r);
  } catch (e) {
    throw inWords(e);
  }
  await syncNow();
  return true;
}
/** With the paper code: this phone becomes an owner's phone, and everything comes back. */
export async function recoverShop(typed: string, phoneName: string): Promise<void> {
  const name = cleanName(phoneName);
  const { id, key } = await fromCode(readCode(typed));
  try {
    const { box } = await call<{ box: string }>('recoverLook', { id });
    const keys = await unseal<{ shop: string; open: string; full: string }>(key, box, 'recovery');
    const l = freshLink({ ...keys, device: newDevice(), token: newToken(), name });
    const w = await call<Welcome>('recover', { ...from(l), id, name: await seal(l.open, name, about('name', l, l.device)) });
    await enter(l, w);
  } catch (e) {
    throw e instanceof Refused && e.code === 'code' ? new ShopError('This recovery code does not work. Check each letter and number.') : inWords(e);
  }
  await syncNow();
}
export const isRecovery = (typed: string) => readCode(typed).length === RECOVERY_LENGTH;

/** A family or helper phone leaves by itself, after sending what it still has. */
export async function leaveShop(): Promise<void> {
  await finish('leave');
  await eraseShop();
}
