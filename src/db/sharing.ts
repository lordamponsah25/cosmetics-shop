// One shop on several phones. Phones exchange the changes they made (see recorder.ts), in any order and
// more than once, and still end up with the same records. Totals such as stock are never sent: each phone
// works them out from the movements, so two sales on two phones always count as two.
import Dexie from 'dexie';
import { ShopError } from '../domain/errors';
import { takeSnapshot } from './backup';
import { fullName, getSettings, owedBy, saleNumber, settleStock } from './ops';
import {
  KEEPS_COPY, SHARED, SHARED_SETTINGS, SHARED_TABLES, helperMay, isMark, keepsBirth, setQuiet, withoutDerived,
  type ChangeRow, type Edit, type Group, type Me, type Role, type Stamp,
} from './recorder';
import type { Link } from '../share/engine';
import { DEFAULT_SETTINGS, db, uid, type Sale } from './schema';

type Fields = Record<string, unknown>;
const allTables = () => [...SHARED_TABLES, 'changes', 'stamps', 'syncState'].map((t) => db.table(t));

export const getMe = async (): Promise<Me | null> => ((await db.syncState.get('me')) as Me | undefined) ?? null;

// ---------- Applying one change to one record ----------

export interface Rec {
  row?: Fields;
  stamp?: Stamp;
}

/** The newest change to each field wins; a deleted record stays deleted unless it was brought back later. */
export function fold(rec: Rec, e: Edit, t: string): Rec {
  const { row, stamp: s } = rec;
  const id = `${e.table}/${e.id}`;
  const keep = KEEPS_COPY.includes(e.table);
  const born = s?.b ?? '';
  const f = { ...s?.f };
  const since = (k: string) => ((f[k] ?? '') > born ? f[k]! : born);
  if (e.k === 'del') {
    if (born > t || (s?.d ?? '') >= t) return rec;
    if (!keep) return { stamp: { id, b: s?.b, d: t } };
    return { stamp: { id, b: s?.b, f: s?.f, d: t, p: row ? withoutDerived(e.table, row) : s?.p } };
  }
  if (e.k === 'set') {
    if (!row && s?.d && !keep) return rec;
    const next: Fields = { ...(row ?? s?.p) };
    for (const [k, v] of Object.entries(e.f!)) if (t >= since(k)) [next[k], f[k]] = [v, t];
    return row ? { row: next, stamp: { ...s, id, f } } : { stamp: { ...s, id, f, p: next } };
  }
  if (row) {
    // Made once, so this is a repeat; or made by two phones, and the later one counts.
    if (!keepsBirth(e.table, e.id) || t <= born) return rec;
    const next = { ...row };
    for (const [k, v] of Object.entries(e.f!)) if (t > since(k)) next[k] = v;
    return { row: next, stamp: { ...s, id, b: t, f } };
  }
  if (s?.d && t <= s.d) return keep ? { stamp: { ...s, p: { ...e.f, ...s.p } } } : rec;
  // The record arrives. Newer values that came before it still count.
  const values: Fields = { ...s?.p, ...e.f };
  const newer: Record<string, string> = {};
  for (const [k, at] of Object.entries(f)) if (s?.p && k in s.p && at >= t) [values[k], newer[k]] = [s.p[k], at];
  const { derived, secret } = SHARED[e.table]!;
  return {
    row: { ...derived, ...secret, ...values, id: e.id },
    stamp: s || keepsBirth(e.table, e.id) ? { id, b: t, f: newer } : undefined,
  };
}

const settingsRow = (id: string, row: Fields | undefined): Fields => {
  if (id === 'trip') return { value: row?.value };
  const value = (row?.value ?? {}) as Fields;
  return Object.fromEntries(SHARED_SETTINGS.filter((k) => k in value).map((k) => [k, value[k]]));
};

async function applyEdits(list: { e: Edit; t: string }[]) {
  const byTable = new Map<string, Map<string, { e: Edit; t: string }[]>>();
  for (const item of list) {
    const ids = byTable.get(item.e.table) ?? new Map<string, { e: Edit; t: string }[]>();
    byTable.set(item.e.table, ids);
    ids.set(item.e.id, [...(ids.get(item.e.id) ?? []), item]);
  }
  const variants = new Set<string>();
  const items = new Set<string>();
  const note = (table: string, row: Fields | undefined) => {
    if (!row) return;
    if (table === 'variants') variants.add(String(row.id));
    if (table === 'batches' || table === 'stockMoves') variants.add(String(row.variantId));
    if (table === 'saleItems') for (const id of [row.id, row.refItemId]) if (id) items.add(String(id));
  };
  for (const [table, ids] of byTable) {
    const keys = [...ids.keys()];
    const [rows, stamps] = await Promise.all([db.table(table).bulkGet(keys), db.stamps.bulkGet(keys.map((k) => `${table}/${k}`))]);
    const put: Fields[] = [];
    const gone: string[] = [];
    const marked: Stamp[] = [];
    keys.forEach((key, i) => {
      const old = rows[i] as Fields | undefined;
      note(table, old);
      let rec: Rec = { row: table === 'settings' ? settingsRow(key, old) : old, stamp: stamps[i] };
      for (const { e, t } of ids.get(key)!) rec = fold(rec, e, t);
      note(table, rec.row);
      if (rec.stamp) marked.push(rec.stamp);
      if (table === 'settings') put.push({ key, value: key === 'trip' ? rec.row!.value : { ...(old?.value as Fields), ...rec.row } });
      else if (rec.row) put.push(rec.row);
      else if (old) gone.push(key);
    });
    await db.table(table).bulkPut(put);
    await db.table(table).bulkDelete(gone);
    await db.stamps.bulkPut(marked);
  }
  return { variants, items };
}

/** Erased products can still have batches here, so those count too. */
const everyVariant = async () => [...(await db.variants.toCollection().primaryKeys()), ...(await db.batches.orderBy('variantId').uniqueKeys())] as string[];

async function settleReturns(ids: Iterable<string>) {
  for (const id of ids) {
    const back = await db.saleItems.where('refItemId').equals(id).filter((r) => r.status === 'done').toArray();
    await db.saleItems.update(id, { returnedQty: back.reduce((s, r) => s - r.qty, 0) });
  }
}

// ---------- Taking in changes from other phones ----------

/**
 * Applies each change completely or not at all. Safe to repeat, and changes to a record may come in any order.
 * One rule for whoever delivers them: a helper's sale comes after the stock it was sold from, so its cost is known.
 */
export function mergeGroups(groups: Group[]): Promise<void> {
  return db.transaction('rw', allTables(), async () => {
    const trans = Dexie.currentTransaction.idbtrans;
    const me = await getMe();
    if (!me) throw new ShopError('This phone does not share a shop.');
    setQuiet(trans, true);
    const good = groups.filter((g) => !g.helper || g.edits.every(helperMay));
    const { variants, items } = await applyEdits(good.flatMap((g) => g.edits.map((e) => ({ e, t: g.t }))));
    const clock = good.reduce((c, g) => (g.t > c ? g.t : c), me.clock);
    await db.syncState.put({ ...me, clock });
    await settleStock(variants);
    await settleReturns(items);
    if (me.role !== 'helper') {
      // The owner's phones share what they repair. A family phone only shows it until theirs arrives.
      setQuiet(trans, me.role !== 'owner');
      await fillCosts(good.filter((g) => g.helper));
      if (me.role === 'owner') await repair(items);
    }
    setQuiet(trans, false);
  });
}

/** A helper's phone does not know what things cost, so the costs of its sales are filled in here. */
async function fillCosts(groups: Group[]) {
  const settled = async (table: string, id: string, field: string) => !!(await db.stamps.get(`${table}/${id}`))?.f?.[field];
  const copy = async (table: string, id: string) => ((await db.table(table).get(id)) ?? (await db.stamps.get(`${table}/${id}`))?.p) as Fields | undefined;
  const lastCost = async (variantId: string) => Number((await copy('variants', variantId))?.lastCost ?? 0);
  for (const g of groups) {
    const ids = (table: string) => g.edits.filter((e) => e.k === 'new' && e.table === table).map((e) => e.id);
    const costOfBatch = async (batchId: string, variantId: string) => Number((await copy('batches', batchId))?.unitCost ?? (await lastCost(variantId)));
    for (const id of ids('batches')) {
      const b = await db.batches.get(id);
      if (b && !(await settled('batches', id, 'unitCost'))) await db.batches.update(id, { unitCost: await lastCost(b.variantId) });
    }
    for (const id of ids('stockMoves')) {
      const m = await db.stockMoves.get(id);
      if (m && !(await settled('stockMoves', id, 'unitCost'))) await db.stockMoves.update(id, { unitCost: await costOfBatch(m.batchId, m.variantId) });
    }
    for (const id of ids('saleItems')) {
      const i = await db.saleItems.get(id);
      if (!i || (await settled('saleItems', id, 'cost'))) continue;
      const allocations = [];
      for (const a of i.allocations) allocations.push({ ...a, unitCost: await costOfBatch(a.batchId, i.variantId) });
      await db.saleItems.update(id, { allocations, cost: allocations.reduce((s, a) => s + a.qty * a.unitCost, 0) });
    }
    for (const id of ids('sales')) {
      if (await settled('sales', id, 'cost')) continue;
      const list = await db.saleItems.where('saleId').equals(id).toArray();
      await db.sales.update(id, { cost: list.reduce((s, i) => s + i.cost, 0) });
    }
  }
}

/** Puts right what two phones did at the same time without knowing of each other. Doing it twice changes nothing. */
async function repair(changed: Set<string>) {
  // One phone cancelled the sale while another took the same items back: only the cancelling counts.
  for (const r of await db.sales.where('refSaleId').above('').filter((s) => s.kind === 'return' && s.status === 'done').toArray()) {
    const sale = await db.sales.get(r.refSaleId);
    if (sale?.status === 'void') await undoReturn(r);
  }
  // The same items recorded as brought back on two phones: the first ones count.
  for (const id of changed) {
    const item = await db.saleItems.get(id);
    if (!item || item.qty < 0 || item.returnedQty <= item.qty) continue;
    const back = await db.saleItems.where('refItemId').equals(id).filter((r) => r.status === 'done').toArray();
    const returns = back.flatMap((r) => ({ id: r.saleId, qty: -r.qty }));
    const sales = (await db.sales.bulkGet(returns.map((r) => r.id))).flatMap((s, i) => (s ? [{ s, qty: returns[i]!.qty }] : []));
    let room = item.qty;
    for (const { s, qty } of sales.sort((a, b) => a.s.at - b.s.at || (a.s.id < b.s.id ? -1 : 1))) {
      if (qty <= room) room -= qty;
      else await undoReturn(s);
    }
  }
  // Deleted on one phone while another gave them credit, or bought from them: the record comes back.
  const deleted = async (table: string) => (await db.stamps.where('id').startsWith(`${table}/`).filter((s) => !!s.d).toArray())
    .map((s) => ({ id: s.id.slice(table.length + 1), copy: s.p }));
  for (const { id, copy } of await deleted('customers')) {
    if ((await db.customers.get(id)) || !(await owedBy(id))) continue;
    const name = (await db.creditEntries.where('customerId').equals(id).first())?.customerName ?? 'Customer';
    await db.customers.put({ phone: '', shades: '', skin: '', note: '', followUpOn: '', followUpNote: '', createdAt: 0, name, ...copy, id });
  }
  for (const { id, copy } of await deleted('suppliers')) {
    if (await db.suppliers.get(id)) continue;
    const used = (await db.purchases.where('supplierId').equals(id).count()) + (await db.supplierPayments.where('supplierId').equals(id).count());
    if (used) await db.suppliers.put({ name: 'Supplier', phone: '', note: '', ...copy, id });
  }
  // The same category typed on two phones becomes one.
  for (const [table, field] of [['categories', 'categoryId'], ['brands', 'brandId']] as const) {
    const first = new Map<string, string>();
    for (const row of await db[table].orderBy('id').toArray()) {
      const name = row.name.toLowerCase();
      const keep = first.get(name);
      if (!keep) first.set(name, row.id);
      else {
        await db.products.where(field).equals(row.id).modify({ [field]: keep });
        await db[table].delete(row.id);
      }
    }
  }
}

/** Every id is made from the return, so two phones that repair it at once still do it once. */
async function undoReturn(r: Sale) {
  const items = await db.saleItems.where('saleId').equals(r.id).toArray();
  for (const i of items) {
    await db.saleItems.update(i.id, { status: 'void' });
    for (const m of await db.stockMoves.where('variantId').equals(i.variantId).filter((x) => x.refId === r.id && !isMark(x.id)).toArray())
      await db.stockMoves.put({ ...m, id: `r:${m.id}`, qty: -m.qty });
  }
  for (const m of await db.moneyMoves.where('refId').equals(r.id).filter((x) => !isMark(x.id)).toArray())
    await db.moneyMoves.put({ ...m, id: `r:${m.id}`, amount: -m.amount });
  if (r.credit)
    await db.creditEntries.put({
      id: `r:${r.id}`, customerId: r.customerId, customerName: r.customerName, day: r.day, at: r.at, kind: 'return', amount: -r.credit, method: '',
      saleId: r.refSaleId, dueOn: '', note: '',
    });
  await db.sales.update(r.id, { status: 'void', voidedAt: r.at });
  const what = items.map((i) => `${-i.qty} x ${fullName(i.name, i.label)}`).join(', ');
  await db.auditLog.put({ id: `r:${r.id}`, at: r.at, text: `Return ${saleNumber(r)} (${what}) removed, because another phone had already cancelled or returned it` });
  await settleStock(items.map((i) => i.variantId));
  await settleReturns(items.map((i) => i.refItemId));
}

// ---------- Sending this phone's changes ----------

/** What this phone changed and has not sent yet, oldest first. */
export async function waitingGroups(limit = 200): Promise<Group[]> {
  const helper = (await getMe())?.role === 'helper';
  const out = new Map<string, Group>();
  for (const { t, n: _, ...edit } of await db.changes.orderBy('n').toArray() as ChangeRow[]) {
    const g = out.get(t) ?? { t, helper, edits: [] };
    if (!out.has(t) && out.size === limit) break;
    out.set(t, g);
    g.edits.push(edit);
  }
  return [...out.values()];
}
export const markSent = (stamps: string[]) => db.changes.where('t').anyOf(stamps).delete();

/** The part of a change that a helper's phone may receive, or null. Costs, suppliers, debts and sales are left out. */
export function forHelper(g: Group): Group | null {
  const edits = g.edits.flatMap((e): Edit[] => {
    const f = e.f && openFields(e.table, e.id, e.f);
    if (!SHARED[e.table]?.open || (e.k !== 'del' && !f)) return [];
    return e.k === 'set' && !Object.keys(f!).length ? [] : [{ ...e, ...(f ? { f } : {}) }];
  });
  return edits.length ? { t: g.t, helper: g.helper, edits } : null;
}
function openFields(table: string, id: string, f: Fields): Fields | null {
  const { open, secret = {} } = SHARED[table]!;
  if (!open || (table === 'settings' && id !== 'main')) return null;
  return Object.fromEntries(Object.entries(f).filter(([k]) => !(k in secret)));
}

// ---------- Starting, and joining ----------

/** Everything a new phone needs to begin. */
export interface ShopState {
  rows: Record<string, Fields[]>;
  stamps: Stamp[];
  clock: string;
}

/** The first phone: its records become the shared shop. */
export function startSharing(as: { device?: string; link?: Link } = {}): Promise<Me> {
  return db.transaction('rw', allTables(), async () => {
    const old = await getMe();
    if (old) return old;
    await settleStock(await everyVariant());
    // Settings that were never saved would later look like changes made on this phone.
    await db.settings.put({ key: 'main', value: await getSettings() });
    const me: Me = { key: 'me', device: as.device ?? uid().slice(-10), tag: '', role: 'owner', clock: '' };
    await db.syncState.put(me);
    if (as.link) await db.syncState.put(as.link);
    return me;
  });
}

export function shopState(role: Role): Promise<ShopState> {
  return db.transaction('r', allTables(), async () => {
    const helper = role === 'helper';
    const rows: ShopState['rows'] = {};
    for (const table of SHARED_TABLES) {
      if (helper && !SHARED[table]!.open) continue;
      const all = (await db.table(table).toArray()) as Fields[];
      if (table === 'settings') rows[table] = all.filter((r) => r.key === 'main' || (r.key === 'trip' && !helper)).map((r) => ({ key: r.key, ...settingsRow(String(r.key), r) }));
      else rows[table] = all.map((r) => ({ ...(helper ? openFields(table, '', withoutDerived(table, r)) : withoutDerived(table, r)), id: r.id }));
    }
    const stamps = (await db.stamps.toArray()).flatMap((s): Stamp[] => {
      if (!helper) return [s];
      const table = s.id.slice(0, s.id.indexOf('/'));
      if (!SHARED[table]?.open || s.id === 'settings/trip') return [];
      return [{ ...s, ...(s.p ? { p: openFields(table, '', s.p) ?? undefined } : {}) }];
    });
    return { rows, stamps, clock: (await getMe())?.clock ?? '' };
  });
}

/** This phone's own records make way for the shared shop, after a safety copy. */
export async function joinShop(state: ShopState, as: { tag: string; role: Role; device?: string; link?: Link }): Promise<Me> {
  await takeSnapshot('before-joining');
  return db.transaction('rw', allTables(), async () => {
    const trans = Dexie.currentTransaction.idbtrans;
    setQuiet(trans, true);
    const mine = await getSettings();
    for (const table of [...SHARED_TABLES, 'changes', 'stamps']) if (table !== 'settings' && table !== 'photos') await db.table(table).clear();
    await db.settings.bulkDelete(['trip', 'saleNo']);
    await db.settings.put({ key: 'main', value: { ...mine, onboarded: true } });
    for (const [table, list] of Object.entries(state.rows)) {
      if (!SHARED[table]) continue;
      if (table !== 'settings') {
        const { derived, secret } = SHARED[table];
        await db.table(table).bulkPut(list.map((r) => ({ ...derived, ...secret, ...r })));
        continue;
      }
      for (const { key, ...f } of list)
        await db.settings.put(key === 'trip' ? { key, value: f.value } : { key: 'main', value: { ...mine, ...f, onboarded: true } });
    }
    await db.stamps.bulkPut(state.stamps);
    const me: Me = { key: 'me', device: as.device ?? uid().slice(-10), tag: as.tag, role: as.role, clock: state.clock };
    await db.syncState.put(me);
    if (as.link) await db.syncState.put(as.link);
    await settleStock(await everyVariant());
    await settleReturns(new Set((await db.saleItems.where('refItemId').above('').toArray()).map((i) => i.refItemId)));
    setQuiet(trans, false);
    return me;
  });
}

/** This phone is no longer part of the shop: the shop's records leave it. Its PIN, look and old safety copy stay. */
export async function eraseShop(): Promise<void> {
  await db.transaction('rw', [...allTables(), db.snapshots], async () => {
    const trans = Dexie.currentTransaction.idbtrans;
    setQuiet(trans, true);
    const { theme, textSize } = await getSettings();
    for (const table of [...SHARED_TABLES, 'changes', 'stamps', 'syncState']) if (table !== 'settings') await db.table(table).clear();
    await db.settings.bulkDelete(['trip', 'saleNo']);
    await db.settings.put({ key: 'main', value: { ...DEFAULT_SETTINGS, theme, textSize } });
    await db.snapshots.where('day').notEqual('before-joining').delete();
    setQuiet(trans, false);
  });
}
/** The last phone stops sharing and goes on alone with all its records. */
export function keepRecords(): Promise<void> {
  return db.transaction('rw', db.changes, db.stamps, db.syncState, async () => {
    for (const t of [db.changes, db.stamps, db.syncState]) await t.clear();
  });
}
