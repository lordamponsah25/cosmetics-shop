// Sits under every save. When this phone shares its shop, each change is written down in the same
// transaction as the change itself, so nothing can be saved without being shared, or the other way round.
// When the shop is not shared, it only passes saves through.
import type { DBCore, DBCoreMutateRequest, DBCoreTransaction, Middleware } from 'dexie';
import { ShopError } from '../domain/errors';

type Fields = Record<string, unknown>;

/** owner = everything; family = may look at everything; helper = may sell, and never receives costs */
export type Role = 'owner' | 'family' | 'helper';

/** This phone's place in the shared shop. Never part of a backup. */
export interface Me {
  key: 'me';
  /** unique for each phone */
  device: string;
  /** letter in front of its sale numbers; '' for the first phone */
  tag: string;
  role: Role;
  /** the newest stamp seen */
  clock: string;
}

export interface Edit {
  k: 'new' | 'set' | 'del';
  table: string;
  id: string;
  f?: Fields;
}
/** Everything one save changed. It is always sent and applied whole. */
export interface Group {
  t: string;
  /** made on a helper's phone, so the costs are still missing */
  helper: boolean;
  edits: Edit[];
}
export interface ChangeRow extends Edit {
  /** the row's own key; `id` is the changed record */
  n: string;
  t: string;
}

/** What is known about when a record changed. Only kept for records that changed after they were made. */
export interface Stamp {
  /** table/id */
  id: string;
  /** made (or brought back) at */
  b?: string;
  /** when each field was last changed */
  f?: Record<string, string>;
  /** deleted at */
  d?: string;
  /** field values that arrived while the record itself is not here */
  p?: Fields;
}

interface Rule {
  /** worked out on every phone from the movements, so never sent */
  derived?: Fields;
  /** never sent to a helper's phone */
  secret?: Fields;
  /** helpers receive this table */
  open?: boolean;
}
const NO_PERSON = { phone: '', shades: '', skin: '', note: '', followUpOn: '', followUpNote: '' };
export const SHARED: Record<string, Rule> = {
  products: { open: true },
  variants: { open: true, derived: { stock: 0, oversold: 0, soldCount: 0, lastSoldDay: '' }, secret: { lastCost: 0 } },
  categories: { open: true },
  brands: { open: true },
  photos: { open: true },
  bundles: { open: true },
  batches: { open: true, derived: { qtyLeft: 0 }, secret: { unitCost: 0, supplierId: '' } },
  stockMoves: { open: true, secret: { unitCost: 0, note: '' } },
  customers: { open: true, secret: NO_PERSON },
  settings: { open: true },
  sales: { secret: { cost: 0 } },
  saleItems: { derived: { returnedQty: 0 }, secret: { cost: 0 } },
  moneyMoves: {},
  creditEntries: {},
  expenses: {},
  suppliers: {},
  purchases: {},
  supplierPayments: {},
  dayCloses: {},
  auditLog: {},
};
export const SHARED_TABLES = Object.keys(SHARED);
/** The rest of the settings (look, text size, reminders) belongs to each phone. */
export const SHARED_SETTINGS = ['shopName', 'currency', 'expiryNear', 'expiryFar'];

// ---------- Stamps: time, counter, phone. They sort as text, and never repeat. ----------

const pad = (n: number, size: number) => n.toString(36).padStart(size, '0');
export function nextStamp(clock: string, device: string, now = Date.now()): string {
  const [ms = '0', count = '0'] = clock.split('-');
  const seen = parseInt(ms, 36) || 0;
  let [time, n] = now > seen ? [now, 0] : [seen, parseInt(count, 36) + 1];
  if (n >= 36 ** 3) [time, n] = [time + 1, 0];
  return `${pad(time, 9)}-${pad(n, 3)}-${device}`;
}

// ---------- What a helper's phone may change ----------

const HELPER_NEW: Record<string, (f: Fields) => boolean> = {
  sales: (f) => f.kind === 'sale',
  saleItems: (f) => Number(f.qty) > 0,
  stockMoves: (f) => ['sale', 'void', 'correction'].includes(String(f.kind)),
  moneyMoves: (f) => f.kind === 'sale' || f.kind === 'void',
  creditEntries: (f) => f.kind === 'sale' || f.kind === 'void',
  batches: (f) => f.origin === 'correction',
  customers: () => true,
  auditLog: () => true,
};
const HELPER_SET: Record<string, string[]> = { sales: ['status', 'voidedAt'], saleItems: ['status'] };
/** Checked on the helper's phone, and again by every phone that receives the change. */
export function helperMay(e: Edit): boolean {
  if (e.k === 'new') return HELPER_NEW[e.table]?.(e.f ?? {}) ?? false;
  return e.k === 'set' && Object.keys(e.f ?? {}).every((name) => HELPER_SET[e.table]?.includes(name) ?? false);
}

// ---------- Recording ----------

/** Saves made while applying another phone's changes are not this phone's own changes. */
const quiet = new WeakSet<object>();
export const setQuiet = (trans: object, on: boolean) => void (on ? quiet.add(trans) : quiet.delete(trans));

interface Session {
  me: Me;
  t: string;
  n: number;
}
const sessions = new WeakMap<object, Promise<Session | null>>();

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
export function withoutDerived(table: string, row: Fields): Fields {
  const derived = SHARED[table]!.derived ?? {};
  return Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'id' && !(name in derived)));
}

/** The settings row holds shared and private settings together; only the shared ones count. */
function settingFields(row: Fields | undefined): Fields | null {
  if (row?.key === 'trip') return { value: row.value };
  if (row?.key !== 'main') return null;
  const value = (row.value ?? {}) as Fields;
  return Object.fromEntries(SHARED_SETTINGS.filter((k) => k in value).map((k) => [k, value[k]]));
}

function editFor(table: string, id: string, old: Fields | undefined, row: Fields | undefined): Edit | null {
  if (table === 'settings') {
    const now = settingFields(row);
    const before = settingFields(old) ?? {};
    if (!now) return null;
    const f = Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, before[k])));
    return Object.keys(f).length ? { k: 'set', table, id, f } : null;
  }
  if (!row) return old ? { k: 'del', table, id } : null;
  const now = withoutDerived(table, row);
  if (!old) return { k: 'new', table, id, f: now };
  const f = Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, old[k])));
  return Object.keys(f).length ? { k: 'set', table, id, f } : null;
}

/**
 * Deleting one of these can turn out to matter once the other phones are heard, so a copy stays: a customer may
 * have been given credit, and a helper's sale of an erased product still needs its cost.
 */
export const KEEPS_COPY = ['customers', 'suppliers', 'variants', 'batches'];
/** An id worked out from another record (like "v:...") is the same on every phone that makes it. */
export const isMark = (id: string) => id.includes(':');
/** Only these can be made more than once, so the time they were made is kept. */
export const keepsBirth = (table: string, id: string) => isMark(id) || KEEPS_COPY.includes(table);

function stampFor(e: Edit, t: string, old: Stamp | undefined, row: Fields | undefined): Stamp | null {
  const id = `${e.table}/${e.id}`;
  if (e.k === 'del') return KEEPS_COPY.includes(e.table) && row ? { id, f: old?.f, b: old?.b, d: t, p: withoutDerived(e.table, row) } : { id, b: old?.b, d: t };
  if (e.k === 'new') return old || keepsBirth(e.table, e.id) ? { id, b: t } : null;
  return { ...old, id, f: { ...old?.f, ...Object.fromEntries(Object.keys(e.f!).map((k) => [k, t])) } };
}

/** Told after this phone wrote down a change of its own. */
export const saves = new Set<() => void>();

const EXTRA = ['changes', 'stamps', 'syncState'];

export const recorder: Middleware<DBCore> = {
  stack: 'dbcore',
  name: 'recorder',
  level: 1.5,
  create(core) {
    const session = (trans: DBCoreTransaction): Promise<Session | null> => {
      let s = sessions.get(trans);
      if (!s) {
        const table = core.table('syncState');
        s = Promise.resolve(table.get({ trans, key: 'me' })).then((me: Me | undefined) => {
          if (!me) return null;
          const t = nextStamp(me.clock, me.device);
          return Promise.resolve(table.mutate({ type: 'put', trans, values: [{ ...me, clock: t }] })).then(() => ({ me, t, n: 0 }));
        });
        sessions.set(trans, s);
      }
      return s;
    };
    return {
      ...core,
      transaction(stores, mode, options) {
        const extra = mode === 'readwrite' && stores.some((s) => s in SHARED) ? EXTRA.filter((s) => !stores.includes(s)) : [];
        return core.transaction([...stores, ...extra], mode, options);
      },
      table(name) {
        const down = core.table(name);
        if (!SHARED[name]) return down;
        const keyName = name === 'settings' ? 'key' : 'id';
        const record = async (req: DBCoreMutateRequest, s: Session) => {
          const trans = req.trans;
          let keys: string[];
          if (req.type === 'deleteRange')
            keys = (await down.query({ trans, values: false, query: { index: down.schema.primaryKey, range: req.range } })).result as string[];
          else if (req.type === 'delete') keys = [...req.keys] as string[];
          else keys = req.values.map((v: Fields) => String(v[keyName]));
          const olds = (req.type === 'add' ? [] : await down.getMany({ trans, keys })) as (Fields | undefined)[];
          const rows = req.type === 'add' || req.type === 'put' ? (req.values as Fields[]) : [];
          const edits = keys.flatMap((id, i) => {
            const e = editFor(name, id, olds[i], rows[i]);
            return e ? [{ e, old: olds[i] }] : [];
          });
          if (edits.length && s.me.role === 'family') throw new ShopError('This phone can look at the shop, but not change it.');
          if (s.me.role === 'helper') {
            if (!edits.every(({ e }) => helperMay(e))) throw new ShopError('Only the owner can change this.');
            for (const { e } of edits) for (const k of Object.keys(SHARED[name]!.secret ?? {})) if (name !== 'customers') delete e.f![k];
          }
          const res = await down.mutate(req);
          if (res.numFailures || !edits.length) return res;
          const stamps = core.table('stamps');
          const known = (await stamps.getMany({ trans, keys: edits.map(({ e }) => `${e.table}/${e.id}`) })) as (Stamp | undefined)[];
          const marked = edits.flatMap(({ e, old }, i) => stampFor(e, s.t, known[i], old) ?? []);
          if (marked.length) await stamps.mutate({ type: 'put', trans, values: marked });
          const lines = edits.map(({ e }): ChangeRow => ({ ...e, t: s.t, n: `${s.t}.${pad(s.n++, 4)}` }));
          await core.table('changes').mutate({ type: 'put', trans, values: lines });
          saves.forEach((tell) => tell());
          return res;
        };
        return {
          ...down,
          mutate(req) {
            const trans = req.trans as unknown as IDBTransaction;
            if (trans.mode === 'versionchange' || quiet.has(trans)) return down.mutate(req);
            return session(req.trans).then((s) => (s ? record(req, s) : down.mutate(req)));
          },
        };
      },
    };
  },
};
