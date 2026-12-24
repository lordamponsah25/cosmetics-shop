import { liveQuery } from 'dexie';
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { ShopError } from '../db/ops';
import type { Role } from '../db/recorder';
import { DEFAULT_SETTINGS, db, type Settings } from '../db/schema';
import { localDay } from '../domain/dates';
import { currency } from '../domain/money';

// ---------- Data ----------

/** Runs a query and updates the screen whenever its records change. */
export function useLive<T>(query: () => Promise<T>, deps: unknown[]): T | undefined {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    const sub = liveQuery(query).subscribe({ next: (v) => setValue(() => v), error: (e) => console.error(e) });
    return () => sub.unsubscribe();
  }, deps);
  return value;
}

export const SettingsContext = createContext<Settings>(DEFAULT_SETTINGS);
export const useSettings = () => useContext(SettingsContext);
/** Someone is helping at the counter: no cost prices, suppliers or profit anywhere. */
export const HelperContext = createContext(false);
export const useHelper = () => useContext(HelperContext);
/** What this phone may do in a shared shop; '' when it does not share. */
export const RoleContext = createContext<Role | ''>('');
export const useRole = () => useContext(RoleContext);
/** A family phone looks at the shop and changes nothing. The records refuse it too (recorder.ts). */
export const useLookOnly = () => useRole() === 'family';

/** Today's local date; moves on at midnight or when the phone wakes up. */
export function useToday(): string {
  const [day, setDay] = useState(localDay());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const now = new Date();
      setDay(localDay(now));
      clearTimeout(timer);
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      timer = window.setTimeout(tick, midnight.getTime() - now.getTime());
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return day;
}

export function createStore<T>(value: T) {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      listeners.forEach((l) => l());
    },
    use(): T {
      const [, redraw] = useState({});
      useEffect(() => {
        const l = () => redraw({});
        listeners.add(l);
        return () => void listeners.delete(l);
      }, []);
      return value;
    },
  };
}

// ---------- Moving between screens ----------

export const go = (path: string) => {
  location.hash = path;
};
export const goBack = (fallback: string) => (history.length > 1 ? history.back() : go(fallback));
export function useRoute(): string[] {
  const read = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

// ---------- Messages ----------

interface ToastMessage {
  text: string;
  action?: { label: string; run: () => void };
}
const toastStore = createStore<ToastMessage | null>(null);
let toastTimer = 0;
export function toast(text: string, action?: ToastMessage['action']) {
  clearTimeout(toastTimer);
  toastStore.set({ text, action });
  toastTimer = window.setTimeout(() => toastStore.set(null), action ? 9000 : 3500);
}
export function Toast() {
  const t = toastStore.use();
  return (
    <div role="status" aria-live="polite">
      {t && (
        <div class="toast" key={t.text}>
          <span class="grow">{t.text}</span>
          {t.action && (
            <button class="btn" onClick={() => { toastStore.set(null); t.action!.run(); }}>
              {t.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface Question {
  title: string;
  body?: ComponentChildren;
  yes: string;
  no?: string;
  danger?: boolean;
  /** information only: one button */
  notice?: boolean;
}
const askStore = createStore<(Question & { answer: (yes: boolean) => void }) | null>(null);
export function ask(q: Question): Promise<boolean> {
  askStore.get()?.answer(false);
  return new Promise((resolve) => {
    askStore.set({ ...q, answer: (yes) => { askStore.set(null); resolve(yes); } });
  });
}
export function AskHost() {
  const q = askStore.use();
  if (!q) return null;
  return (
    <Sheet title={q.title} onClose={() => q.answer(false)}>
      {q.body && <div>{q.body}</div>}
      <button class={`btn full ${q.danger ? 'danger' : 'main'}`} onClick={() => q.answer(true)}>{q.yes}</button>
      {!q.notice && <button class="btn full plain" onClick={() => q.answer(false)}>{q.no ?? 'Cancel'}</button>}
    </Sheet>
  );
}

export function problem(e: unknown): string {
  if (e instanceof ShopError) return e.message;
  console.error(e);
  const name = (e as { name?: string; inner?: { name?: string } })?.inner?.name ?? (e as Error)?.name;
  if (name === 'QuotaExceededError') return 'This phone is out of space, so nothing was saved. Delete some photos or videos, then try again.';
  return 'Something went wrong and nothing was saved. Please try again.';
}
/** Runs a change. Shows any problem in a sheet, and returns whether it worked. */
export async function attempt(work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (e) {
    await ask({ title: 'Please check', body: problem(e), yes: 'OK', notice: true });
    return false;
  }
}

export async function shareText(title: string, text: string) {
  if (navigator.share) {
    try {
      return await navigator.share({ title, text });
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  await copyText(text);
}
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied. You can paste it in WhatsApp or SMS.');
  } catch {
    await ask({ title: 'Copy this text', body: <textarea class="input" rows={10} readOnly value={text} />, yes: 'Done', notice: true });
  }
}

// ---------- Building blocks ----------

// Keep sheets above the on-screen keyboard, so their buttons can always be reached.
const view = window.visualViewport;
const liftSheets = () => {
  const covered = view && view.scale === 1 ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
  document.documentElement.style.setProperty('--kb', `${Math.round(covered)}px`);
};
view?.addEventListener('resize', liftSheets);
view?.addEventListener('scroll', liftSheets);

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
    >
      <div>
        <div class="row">
          <h2 class="grow">{title}</h2>
          <button class="btn icon plain" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Top({ title, back, children }: { title: string; back?: string; children?: ComponentChildren }) {
  return (
    <header class="top">
      {back && <button class="btn icon plain" aria-label="Go back" onClick={() => goBack(back)}><Icon name="back" /></button>}
      <h1 class="grow">{title}</h1>
      {children}
    </header>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) {
  return (
    <label class="field">
      <span>{label}</span>
      {children}
      {hint && <small class="muted">{hint}</small>}
    </label>
  );
}

type TextProps = { value: string; onValue: (v: string) => void; placeholder?: string; id?: string };
export function Text({ value, onValue, ...rest }: TextProps & { maxLength?: number; inputMode?: 'tel' | 'numeric' }) {
  return <input class="input" autoComplete="off" maxLength={120} {...rest} value={value} onInput={(e) => onValue(e.currentTarget.value)} />;
}
export function MoneyText({ value, onValue, placeholder = '0.00', id }: TextProps) {
  return (
    <div class="money">
      <span class="muted" aria-hidden="true">{currency()}</span>
      <input
        id={id} class="input" inputMode="decimal" autoComplete="off" maxLength={12} placeholder={placeholder}
        value={value} onInput={(e) => onValue(e.currentTarget.value)}
      />
    </div>
  );
}
export function NumberText({ value, onValue, placeholder = '0', id }: TextProps) {
  return (
    <input
      id={id} class="input" inputMode="numeric" autoComplete="off" maxLength={6} placeholder={placeholder}
      value={value} onInput={(e) => onValue(e.currentTarget.value.replace(/\D/g, ''))}
    />
  );
}
export function DateText({ value, onValue }: TextProps) {
  return <input class="input" type="date" value={value} onInput={(e) => onValue(e.currentTarget.value)} />;
}

export function Stepper({ qty, onQty, min = 1, max = 99999, name }: { qty: number; onQty: (n: number) => void; min?: number; max?: number; name: string }) {
  const set = (n: number) => onQty(Math.max(min, Math.min(max, n)));
  return (
    <div class="stepper" role="group" aria-label={`Quantity of ${name}`}>
      <button class="btn icon" aria-label="One less" disabled={qty <= min} onClick={() => set(qty - 1)}><Icon name="minus" /></button>
      <input
        class="input" inputMode="numeric" aria-label="Quantity" value={String(qty)}
        maxLength={5} onFocus={(e) => e.currentTarget.select()}
        onInput={(e) => {
          // Counts as she types, so the total is right even if she taps Cash straight away.
          const n = parseInt(e.currentTarget.value.replace(/\D/g, ''), 10);
          if (n > 0) set(n);
        }}
        onBlur={(e) => { e.currentTarget.value = String(qty); }}
      />
      <button class="btn icon" aria-label="One more" disabled={qty >= max} onClick={() => set(qty + 1)}><Icon name="plus" /></button>
    </div>
  );
}

export function Chips<T extends string>({ options, value, onPick, label, even, flow }: { options: [T, string][]; value: T; onPick: (v: T) => void; label: string; even?: boolean; flow?: boolean }) {
  return (
    <div class={`chips ${even ? 'even' : flow ? 'flow' : ''}`} role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} class="chip" aria-pressed={id === value} onClick={() => onPick(id)}>{text}</button>
      ))}
    </div>
  );
}

export interface NamedChoice {
  id: string;
  /** text of a new name, or null when choosing from the list */
  fresh: string | null;
}
export const NO_CHOICE: NamedChoice = { id: '', fresh: null };
/** Choose from a list, or type a new name. */
export function NamedPicker({ label, list, value, onValue, none = 'None' }: { label: string; none?: string; list: { id: string; name: string }[]; value: NamedChoice; onValue: (v: NamedChoice) => void }) {
  const typing = value.fresh !== null || list.length === 0;
  return (
    <Field label={label}>
      {typing ? (
        <div class="row">
          <Text value={value.fresh ?? ''} onValue={(fresh) => onValue({ id: '', fresh })} placeholder="Type a new name" />
          {list.length > 0 && <button type="button" class="btn icon plain" aria-label="Choose from the list" onClick={() => onValue({ id: '', fresh: null })}><Icon name="close" /></button>}
        </div>
      ) : (
        <select class="input" value={value.id} onChange={(e) => onValue(e.currentTarget.value === '+' ? { id: '', fresh: '' } : { id: e.currentTarget.value, fresh: null })}>
          <option value="">{none}</option>
          {[...list].sort((a, b) => a.name.localeCompare(b.name)).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
          <option value="+">+ Add a new one</option>
        </select>
      )}
    </Field>
  );
}

export function Search({ onQuery, placeholder, onScan, start }: { onQuery: (q: string) => void; placeholder: string; onScan?: () => void; start?: string }) {
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div class={`search ${onScan ? 'scan' : ''}`}>
      <Icon name="search" />
      <input
        class="input" type="search" aria-label={placeholder} placeholder={placeholder} autoComplete="off" defaultValue={start}
        onInput={(e) => {
          const q = e.currentTarget.value;
          clearTimeout(timer.current);
          timer.current = window.setTimeout(() => onQuery(q), 120);
        }}
      />
      {onScan && <button class="btn icon plain" aria-label="Scan barcode" onClick={onScan}><Icon name="scan" /></button>}
    </div>
  );
}

export function Empty({ title, children, art = 'lipstick' }: { title: string; children?: ComponentChildren; art?: 'lipstick' | 'jar' }) {
  return (
    <div class="empty">
      <svg width="96" height="96" viewBox="0 0 96 96" aria-hidden="true">
        <circle cx="48" cy="48" r="46" fill="var(--plum-soft)" />
        {art === 'lipstick' ? (
          <>
            <path d="M40 42V28l14-7v21z" fill="#c4613f" />
            <path d="M37 42h20v9H37z" fill="#e8c79a" />
            <path d="M34 51h26v22a3 3 0 0 1-3 3H37a3 3 0 0 1-3-3z" fill="#b32a6b" />
          </>
        ) : (
          <>
            <path d="M30 32h36v9H30z" fill="#b32a6b" />
            <path d="M27 41h42v23a8 8 0 0 1-8 8H35a8 8 0 0 1-8-8z" fill="#c4613f" />
            <path d="M34 50h28v12H34z" fill="#fbf6f0" />
          </>
        )}
      </svg>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

// ---------- Photos ----------

/** The same name always gets the same colour. */
const toneOf = (name: string) => `var(--c${([...name].reduce((s, c) => (s * 31 + c.charCodeAt(0)) >>> 0, 7) % 7) + 1})`;
export function Photo({ id, name, large, mini }: { id: string; name: string; large?: boolean; mini?: boolean }) {
  const src = useLive(async () => (id ? (await db.photos.get(id))?.dataUrl ?? '' : ''), [id]);
  const cls = `photo${large ? ' large' : mini ? ' mini' : ''}`;
  return src ? <img class={cls} src={src} alt="" /> : <div class={cls} style={{ '--tone': toneOf(name) }} aria-hidden="true"><span style={{ position: 'relative' }}>{name.trim().charAt(0).toUpperCase()}</span></div>;
}

/** Shrinks a phone photo to a small square-ish picture (about 20-40 KB). */
export async function compressPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = canvas.toDataURL('image/webp', 0.72);
    // iPhones cannot write WebP and hand back a large PNG instead.
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    throw new ShopError('That picture could not be opened. Try another one.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- Icons ----------

const ICONS = {
  sell: 'M6 7h12l1 13H5zM9 10V6a3 3 0 0 1 6 0v4',
  stock: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  reports: 'M5 20V11M12 20V4M19 20v-6',
  customers: 'M9 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M2.5 20c0-4 3-6 6.500-6s6.500 2 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2.200.8 3.500 2.700 3.500 5.500',
  more: 'M5 6h14M5 12h14M5 18h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  warn: 'M12 4l9 16H3zM12 10v4M12 17v.5',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  cash: 'M3 7h18v10H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M6 12h.01M18 12h.01',
  momo: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7',
  scan: 'M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M8 9v6M11 9v6M13.500 9v6M16 9v6',
  up: 'M12 19V6M6 12l6-6 6 6',
  down: 'M12 5v13M6 12l6 6 6-6',
  lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3M12 15v2',
  helper: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4 21c0-4.500 3.500-6.500 8-6.500s8 2 8 6.500M9 18l2 2 4-4',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M5 19l1.500-1.500M17.500 6.500L19 5',
  truck: 'M3 6h11v10H3zM14 9h4l3 4v3h-7M7 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4M17 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  gift: 'M4 9h16v4H4zM6 13v7h12v-7M12 9v11M12 9c-5 0-5-5-2.500-5S12 9 12 9s0-5 2.500-5S17 9 12 9',
  list: 'M4 7l1.500 1.500L8 5.500M4 14l1.500 1.500L8 12.500M11 7h9M11 14h9M11 20h9M5 20h1',
  tag: 'M4 4h8l8 8-8 8-8-8zM8.500 8.500h.01',
  shop: 'M4 10l2-6h12l2 6M4 10v10h16V10M4 10h16M10 20v-6h4v6',
  save: 'M12 4v11M7 11l5 5 5-5M5 20h14',
} as const;
export type IconName = keyof typeof ICONS;
export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}
export function Badge({ kind = '', icon, children }: { kind?: '' | 'warn' | 'danger' | 'good'; icon?: IconName; children: ComponentChildren }) {
  return <span class={`badge ${kind}`}>{icon && <Icon name={icon} size={15} />}{children}</span>;
}
