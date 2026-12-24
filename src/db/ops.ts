// Every change to the shop's records. Each function is one atomic transaction:
// it either finishes completely or leaves everything as it was.
import { costOf, pickBatches, sliceAllocations, type Allocation } from '../domain/batches';
import { localDay, type Day } from '../domain/dates';
import { ShopError } from '../domain/errors';
import { allocate, cartTotals, money, refundFor, type CartLine, type Discount } from '../domain/money';
import type { Me } from './recorder';
import {
  DEFAULT_SETTINGS, LOSS_KINDS, OLD_NAME, db, uid,
  type Batch, type LossKind, type MoneyMove, type MoveKind, type PaidWith, type Product, type Sale, type SaleItem, type Settings, type Variant,
} from './schema';

export { ShopError };

/** The sale needs a "yes" first. Nothing has been saved. */
export class StockWarning extends Error {
  constructor(public short: { name: string; have: number; want: number }[], public expired: string[]) {
    super('Please check the stock');
  }
}

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ShopError(message);
}
const wholeQty = (n: number) => check(Number.isSafeInteger(n) && n > 0, 'Enter a quantity of 1 or more.');
export const amount = (n: number) => check(Number.isSafeInteger(n) && n >= 0, 'Enter a correct price.');
export const fullName = (name: string, label: string) => (label ? `${name} (${label})` : name);

export const audit = (text: string, at = Date.now()) => db.auditLog.add({ id: uid(), at, text });

/**
 * Works out stock from the movements, the same way on every phone. Adding up instead of overwriting is what
 * lets sales from two phones both count. Units sold beyond a batch are reported, not hidden.
 */
export async function settleStock(variantIds: Iterable<string>) {
  for (const id of new Set(variantIds)) {
    const [batches, moves] = await Promise.all([
      db.batches.where('variantId').equals(id).toArray(), db.stockMoves.where('variantId').equals(id).toArray(),
    ]);
    const left = new Map<string, number>();
    const sold = new Set<string>();
    const cancelled = new Set<string>();
    let lastSoldDay = '';
    for (const m of moves) {
      left.set(m.batchId, (left.get(m.batchId) ?? 0) + m.qty);
      if (m.kind === 'void') cancelled.add(m.refId);
      if (m.kind !== 'sale') continue;
      sold.add(m.refId);
      if (m.day > lastSoldDay) lastSoldDay = m.day;
    }
    let [stock, oversold] = [0, 0];
    for (const b of batches) {
      const sum = left.get(b.id) ?? 0;
      const qtyLeft = Math.max(0, sum);
      stock += qtyLeft;
      oversold += qtyLeft - sum;
      if (b.qtyLeft !== qtyLeft) await db.batches.update(b.id, { qtyLeft });
    }
    await db.variants.update(id, { stock, oversold, lastSoldDay, soldCount: [...sold].filter((s) => !cancelled.has(s)).length });
  }
}
const phoneTag = async () => ((await db.syncState.get('me')) as Me | undefined)?.tag ?? '';

function addMove(v: { id: string; productId: string }, a: Allocation, sign: 1 | -1, kind: MoveKind, at: Date, refId = '', note = '', id = uid()) {
  return db.stockMoves.add({
    id, variantId: v.id, productId: v.productId, batchId: a.batchId, qty: sign * a.qty,
    kind, unitCost: a.unitCost, day: localDay(at), at: at.getTime(), refId, note,
  });
}

/** How a wholesale purchase was paid for. 'owe' = the supplier is still waiting for the money. */
export type PayChoice = PaidWith | 'owe';

async function addBatch(v: Variant, b: { qty: number; unitCost: number; supplierId?: string; boughtOn: Day; expiresOn?: string; origin: Batch['origin'] }, at: Date, refId = '') {
  const id = uid();
  await db.batches.add({
    id, variantId: v.id, productId: v.productId, qtyIn: b.qty, qtyLeft: b.qty, unitCost: b.unitCost,
    supplierId: b.supplierId ?? '', boughtOn: b.boughtOn, expiresOn: b.expiresOn ?? '', origin: b.origin,
  });
  await addMove(v, { batchId: id, qty: b.qty, unitCost: b.unitCost }, 1, b.origin, at, refId);
  return id;
}

/** New wholesale stock: the batch, the purchase record, and the payment unless it is still owed. */
async function buy(v: Variant, name: string, b: { qty: number; unitCost: number; supplierId: string; boughtOn: Day; expiresOn: string }, pay: PayChoice, at: Date) {
  check(pay !== 'owe' || b.supplierId, 'Choose the supplier you still owe.');
  const id = await addBatch(v, { ...b, origin: 'bought' }, at);
  const total = b.qty * b.unitCost;
  const when = { day: b.boughtOn, at: at.getTime() };
  await db.purchases.add({
    id, supplierId: b.supplierId, productId: v.productId, variantId: v.id, name, label: v.label, qty: b.qty, unitCost: b.unitCost, total, ...when,
  });
  if (pay !== 'owe') {
    await db.supplierPayments.add({ id: uid(), supplierId: b.supplierId, purchaseId: id, amount: total, method: pay, note: '', ...when });
    await payFrom(pay, -total, 'supplier', id, at, b.boughtOn);
  }
}

/** Move shop money. Her own money ('other') never touches the shop's cash or MoMo. */
export async function payFrom(method: PaidWith, value: number, kind: MoneyMove['kind'], refId: string, at: Date, day = localDay(at), id = uid()) {
  if (method !== 'other' && value)
    await db.moneyMoves.add({ id, day, at: at.getTime(), method, amount: value, kind, refId });
}

export async function owedBy(customerId: string): Promise<number> {
  const rows = await db.creditEntries.where('customerId').equals(customerId).toArray();
  return rows.reduce((s, e) => s + e.amount, 0);
}

// ---------- Settings ----------

export async function getSettings(): Promise<Settings> {
  const row = await db.settings.get('main');
  const s = { ...DEFAULT_SETTINGS, ...(row?.value as Partial<Settings> | undefined) };
  return s.shopName === OLD_NAME ? { ...s, shopName: DEFAULT_SETTINGS.shopName } : s;
}
export function saveSettings(patch: Partial<Settings>) {
  return db.transaction('rw', db.settings, async () => {
    await db.settings.put({ key: 'main', value: { ...(await getSettings()), ...patch } });
  });
}

// ---------- Categories and brands ----------

export function saveNamed(table: 'categories' | 'brands', name: string, id?: string): Promise<string> {
  const clean = name.trim().replace(/\s+/g, ' ');
  return db.transaction('rw', db[table], async () => {
    check(clean, 'Enter a name.');
    const same = (await db[table].toArray()).find((r) => r.name.toLowerCase() === clean.toLowerCase());
    if (same && same.id !== id) {
      check(!id, `"${same.name}" already exists.`);
      return same.id;
    }
    const key = id ?? uid();
    await db[table].put({ id: key, name: clean });
    return key;
  });
}
export function deleteNamed(table: 'categories' | 'brands', id: string) {
  const field = table === 'categories' ? 'categoryId' : 'brandId';
  return db.transaction('rw', db[table], db.products, async () => {
    await db.products.where(field).equals(id).modify({ [field]: '' });
    await db[table].delete(id);
  });
}

// ---------- Products ----------

export interface VariantInput {
  id?: string;
  label: string;
  sellPrice: number;
  cost: number;
  qty: number;
  expiresOn: string;
  reorderAt: number;
  barcode: string;
}
export interface ProductInput {
  name: string;
  brandId: string;
  categoryId: string;
  /** undefined = keep the photo, '' = no photo */
  photo?: string;
  simple: boolean;
  supplierId: string;
  pay: PayChoice;
  variants: VariantInput[];
}

const productTables = [
  db.products, db.variants, db.batches, db.stockMoves, db.photos, db.auditLog, db.purchases, db.supplierPayments, db.moneyMoves,
];

async function checkVariants(list: VariantInput[], simple: boolean) {
  check(list.length > 0, 'Add at least one shade or size.');
  const labels = new Set<string>();
  const codes = new Set<string>();
  for (const v of list) {
    amount(v.sellPrice);
    amount(v.reorderAt);
    if (!simple) {
      const label = v.label.trim().toLowerCase();
      check(label, 'Give each shade or size a name.');
      check(!labels.has(label), `"${v.label.trim()}" is there twice.`);
      labels.add(label);
    }
    const code = v.barcode.trim();
    if (code) {
      const used = await db.variants.where('barcode').equals(code).filter((o) => o.id !== v.id).first();
      check(!used && !codes.has(code), 'Another product already uses that barcode.');
      codes.add(code);
    }
  }
}

async function insertVariant(productId: string, v: VariantInput, { name, simple, supplierId, pay }: ProductInput, at: Date) {
  amount(v.cost);
  check(Number.isSafeInteger(v.qty) && v.qty >= 0, 'Enter a correct quantity.');
  const day = localDay(at);
  const row: Variant = {
    id: uid(), productId, label: simple ? '' : v.label.trim(), sellPrice: v.sellPrice, lastCost: v.cost, stock: 0, oversold: 0,
    reorderAt: v.reorderAt, barcode: v.barcode.trim(), status: 'active', soldCount: 0, lastSoldDay: '', firstStockedDay: day,
  };
  await db.variants.add(row);
  if (v.qty > 0) {
    await buy(row, name.trim(), { qty: v.qty, unitCost: v.cost, supplierId, boughtOn: day, expiresOn: v.expiresOn }, pay, at);
    await settleStock([row.id]);
  }
  return row.id;
}

export function addProduct(input: ProductInput, at = new Date()): Promise<string> {
  return db.transaction('rw', productTables, async () => {
    check(input.name.trim(), 'Enter the product name.');
    await checkVariants(input.variants, input.simple);
    const id = uid();
    const photoId = input.photo ? uid() : '';
    if (input.photo) await db.photos.add({ id: photoId, dataUrl: input.photo });
    await db.products.add({
      id, name: input.name.trim(), brandId: input.brandId, categoryId: input.categoryId, photoId,
      status: 'active', simple: input.simple, createdAt: at.getTime(),
    });
    for (const v of input.variants) await insertVariant(id, v, input, at);
    return id;
  });
}

/** Change details and prices, and add new shades or sizes. Past sales keep their old name and price. */
export function updateProduct(id: string, input: ProductInput, at = new Date()) {
  return db.transaction('rw', productTables, async () => {
    const product = await db.products.get(id);
    check(product, 'This product is no longer here.');
    check(input.name.trim(), 'Enter the product name.');
    await checkVariants(input.variants, input.simple);
    let photoId = product.photoId;
    if (input.photo !== undefined) {
      if (photoId) await db.photos.delete(photoId);
      photoId = input.photo ? uid() : '';
      if (input.photo) await db.photos.add({ id: photoId, dataUrl: input.photo });
    }
    await db.products.update(id, {
      name: input.name.trim(), brandId: input.brandId, categoryId: input.categoryId, photoId, simple: input.simple,
    });
    for (const v of input.variants) {
      const old = v.id ? await db.variants.get(v.id) : undefined;
      if (!old) {
        await insertVariant(id, v, input, at);
        continue;
      }
      const label = input.simple ? '' : v.label.trim();
      if (old.sellPrice !== v.sellPrice)
        await audit(`Price of ${fullName(input.name.trim(), label)} changed from ${money(old.sellPrice)} to ${money(v.sellPrice)}`, at.getTime());
      await db.variants.update(old.id, { label, sellPrice: v.sellPrice, reorderAt: v.reorderAt, barcode: v.barcode.trim() });
    }
  });
}

export function setPrice(variantId: string, sellPrice: number) {
  return db.transaction('rw', db.variants, db.products, db.auditLog, async () => {
    amount(sellPrice);
    const v = await db.variants.get(variantId);
    const p = v && (await db.products.get(v.productId));
    check(v && p, 'This product is no longer here.');
    await db.variants.update(variantId, { sellPrice });
    await audit(`Price of ${fullName(p.name, v.label)} changed from ${money(v.sellPrice)} to ${money(sellPrice)}`);
  });
}

type Target = { productId: string; variantId?: string };

/** Items with sales or recorded losses are history: they can be taken off the shelf, not erased. */
export async function hasHistory({ productId, variantId }: Target): Promise<boolean> {
  const mine = (r: { variantId: string }) => !variantId || r.variantId === variantId;
  const sold = await db.saleItems.where('productId').equals(productId).filter(mine).first();
  if (sold) return true;
  const lost = await db.stockMoves.where('productId').equals(productId).filter((m) => mine(m) && LOSS_KINDS.includes(m.kind)).first();
  return !!lost;
}

async function erase({ productId, variantId }: Target, keepLosses: boolean) {
  const mine = (r: { variantId: string }) => !variantId || r.variantId === variantId;
  await db.batches.where('productId').equals(productId).filter(mine).delete();
  await db.stockMoves.where('productId').equals(productId)
    .filter((m) => mine(m) && !(keepLosses && (LOSS_KINDS.includes(m.kind) || m.kind === 'personal'))).delete();
  if (!keepLosses) {
    // A mistake disappears completely, together with what it was recorded to cost.
    const ids = await db.purchases.where('productId').equals(productId).filter(mine).primaryKeys();
    await db.supplierPayments.where('purchaseId').anyOf(ids).delete();
    await db.moneyMoves.where('refId').anyOf(ids).delete();
    await db.purchases.bulkDelete(ids);
  }
  if (variantId) return void (await db.variants.delete(variantId));
  await db.variants.where('productId').equals(productId).delete();
  const p = await db.products.get(productId);
  if (p?.photoId) await db.photos.delete(p.photoId);
  await db.products.delete(productId);
}

/** For mistakes: removes an item that was never sold. */
export function deleteForever(t: Target) {
  return db.transaction('rw', [...productTables, db.saleItems], async () => {
    check(!(await hasHistory(t)), 'This item has past sales, so take it off the shelf instead.');
    if (t.variantId) {
      const count = await db.variants.where('productId').equals(t.productId).count();
      check(count > 1, 'This is the only one left. Delete the whole product instead.');
    }
    await erase(t, false);
  });
}

export function setShelf({ productId, variantId }: Target, status: 'active' | 'archived') {
  return db.transaction('rw', db.products, db.variants, db.auditLog, async () => {
    const p = await db.products.get(productId);
    check(p, 'This product is no longer here.');
    const v = variantId ? await db.variants.get(variantId) : undefined;
    if (v) await db.variants.update(v.id, { status });
    else await db.products.update(productId, { status });
    await audit(`${fullName(p.name, v?.label ?? '')} ${status === 'archived' ? 'taken off the shelf' : 'put back on the shelf'}`);
  });
}

/** Erase a removed item completely. Past sales and losses keep their own copy, so old totals stay the same. */
export function purge(t: Target) {
  return db.transaction('rw', productTables, async () => {
    const p = await db.products.get(t.productId);
    const v = t.variantId ? await db.variants.get(t.variantId) : undefined;
    check(p && (v ?? p).status === 'archived', 'Take this item off the shelf first.');
    await erase(t, true);
    await audit(`${fullName(p.name, v?.label ?? '')} erased from past products`);
  });
}

// ---------- Stock ----------

export interface RestockInput {
  qty: number;
  unitCost: number;
  supplierId: string;
  pay: PayChoice;
  boughtOn: Day;
  expiresOn: string;
}
export function restock(variantId: string, input: RestockInput, at = new Date()) {
  return db.transaction('rw', productTables, async () => {
    wholeQty(input.qty);
    amount(input.unitCost);
    const v = await db.variants.get(variantId);
    const p = v && (await db.products.get(v.productId));
    check(v && p, 'This product is no longer here.');
    check(input.boughtOn <= localDay(at), 'The day you bought it cannot be in the future.');
    const { pay, qty, unitCost, supplierId, boughtOn, expiresOn } = input;
    await buy(v, p.name, { qty, unitCost, supplierId, boughtOn, expiresOn }, pay, at);
    await db.variants.update(variantId, { lastCost: input.unitCost });
    await settleStock([variantId]);
  });
}

/** Fix a typing mistake in a batch. Sales already made keep the cost they were recorded with. */
export function updateBatch(id: string, patch: Pick<Batch, 'unitCost' | 'expiresOn' | 'supplierId'>) {
  return db.transaction('rw', db.batches, db.purchases, db.supplierPayments, db.moneyMoves, async () => {
    amount(patch.unitCost);
    await db.batches.update(id, patch);
    const bought = await db.purchases.get(id);
    if (!bought) return;
    const { supplierId, unitCost } = patch;
    const total = bought.qty * unitCost;
    const paid = await db.supplierPayments.where('purchaseId').equals(id).first();
    check(paid || supplierId, 'You still owe for this, so keep a supplier on it.');
    await db.purchases.update(id, { supplierId, unitCost, total });
    if (!paid) return;
    await db.supplierPayments.update(paid.id, { supplierId, amount: total });
    await db.moneyMoves.where('refId').equals(id).modify({ amount: -total });
  });
}

/** Take units off the shelf without a sale. */
export function removeStock(variantId: string, kind: LossKind | 'personal', qty: number, note = '', at = new Date()) {
  return db.transaction('rw', db.variants, db.batches, db.stockMoves, async () => {
    wholeQty(qty);
    const v = await db.variants.get(variantId);
    check(v, 'This product is no longer here.');
    const rows = await db.batches.where('variantId').equals(variantId).toArray();
    const pick = pickBatches(rows, qty, localDay(at), kind === 'expired' ? 'first' : 'last');
    check(pick.short === 0, `Only ${v.stock} in stock.`);
    for (const a of pick.allocations) await addMove(v, a, -1, kind, at, '', note);
    await settleStock([variantId]);
  });
}

/** She counted the shelf: make the app agree. */
export function correctCount(variantId: string, counted: number, note = '', at = new Date()) {
  return db.transaction('rw', db.variants, db.batches, db.stockMoves, async () => {
    check(Number.isSafeInteger(counted) && counted >= 0, 'Enter how many you counted.');
    const v = await db.variants.get(variantId);
    check(v, 'This product is no longer here.');
    // Batches that went below zero start again from nothing, so the new count is the truth.
    for (const b of v.oversold ? await db.batches.where('variantId').equals(variantId).toArray() : []) {
      const sum = (await db.stockMoves.where('batchId').equals(b.id).toArray()).reduce((s, m) => s + m.qty, 0);
      if (sum < 0) await addMove(v, { batchId: b.id, qty: -sum, unitCost: b.unitCost }, 1, 'correction', at, '', note);
    }
    const diff = counted - v.stock;
    if (diff > 0) {
      await addBatch(v, { qty: diff, unitCost: v.lastCost, boughtOn: localDay(at), origin: 'correction' }, at);
    } else if (diff < 0) {
      const rows = await db.batches.where('variantId').equals(variantId).toArray();
      const { allocations } = pickBatches(rows, -diff, localDay(at));
      for (const a of allocations) await addMove(v, a, -1, 'correction', at, '', note);
    }
    await settleStock([variantId]);
  });
}

// ---------- Sales ----------

const saleTables = [
  db.sales, db.saleItems, db.products, db.variants, db.batches, db.stockMoves, db.moneyMoves, db.settings, db.auditLog,
  db.customers, db.creditEntries, db.bundles, db.syncState,
];

async function nextNo(): Promise<number> {
  const no = (((await db.settings.get('saleNo'))?.value as number | undefined) ?? 0) + 1;
  await db.settings.put({ key: 'saleNo', value: no });
  return no;
}

async function moveMoney(cash: number, momo: number, kind: 'sale' | 'void' | 'refund', refId: string, at: Date, id?: string) {
  await payFrom('cash', cash, kind, refId, at, undefined, id && `${id}:cash`);
  await payFrom('momo', momo, kind, refId, at, undefined, id && `${id}:momo`);
}

const addCredit = (sale: Sale, kind: 'sale' | 'void' | 'return', value: number, saleId: string, at: Date, dueOn = '', id = uid()) =>
  db.creditEntries.add({
    id, customerId: sale.customerId, customerName: sale.customerName, day: localDay(at), at: at.getTime(),
    kind, amount: value, method: '', saleId, dueOn, note: '',
  });

/** What one line takes from the shelf. A gift set's price is shared between its items by their normal prices. */
type Need = Pick<SaleItem, 'variantId' | 'qty' | 'unitPrice' | 'discount' | 'total' | 'bundleId' | 'bundleName'>;
async function needsOf(line: CartLine, t: { discount: number; total: number }): Promise<Need[]> {
  if (!line.bundleId)
    return [{ variantId: line.variantId, qty: line.qty, unitPrice: line.unitPrice, discount: t.discount, total: t.total, bundleId: '', bundleName: '' }];
  const set = await db.bundles.get(line.bundleId);
  check(set, 'One of these gift sets is no longer in the shop. Take it out and try again.');
  const prices = (await db.variants.bulkGet(set.parts.map((p) => p.variantId))).map((v) => v?.sellPrice ?? 0);
  const normal = set.parts.map((p, i) => p.qty * prices[i]!);
  const shares = allocate(t.total, normal.some((n) => n > 0) ? normal : set.parts.map((p) => p.qty));
  return set.parts.map((p, i) => ({
    variantId: p.variantId, qty: p.qty * line.qty, unitPrice: prices[i]!, discount: normal[i]! * line.qty - shares[i]!, total: shares[i]!,
    bundleId: set.id, bundleName: set.name,
  }));
}

export interface SaleInput {
  /** made once per cart, so a double tap cannot record the sale twice */
  id: string;
  lines: CartLine[];
  discount?: Discount | null;
  cash: number;
  momo: number;
  momoNote?: string;
  /** the part to pay later; needs a customer */
  credit?: number;
  dueOn?: Day | '';
  customerId?: string;
  /** the owner has seen the stock warning and said yes */
  confirmed?: boolean;
}

export function recordSale(input: SaleInput, at = new Date()): Promise<Sale> {
  return db.transaction('rw', saleTables, async () => {
    const already = await db.sales.get(input.id);
    if (already) return already;
    check(input.lines.length > 0, 'Add an item first.');
    for (const l of input.lines) {
      wholeQty(l.qty);
      amount(l.unitPrice);
    }
    amount(input.cash);
    amount(input.momo);
    const credit = input.credit ?? 0;
    amount(credit);
    const totals = cartTotals(input.lines, input.discount);
    check(input.cash + input.momo + credit === totals.total, 'The payments must add up to the total.');
    const customer = input.customerId ? await db.customers.get(input.customerId) : undefined;
    check(customer || !input.customerId, 'This customer is no longer in your list.');
    check(customer || !credit, 'Choose who will pay later.');

    const day = localDay(at);
    const short: StockWarning['short'] = [];
    const expired: string[] = [];
    let cost = 0;
    const needs: Need[] = [];
    for (const [i, line] of input.lines.entries()) needs.push(...(await needsOf(line, totals.lines[i]!)));
    for (const line of needs) {
      const v = await db.variants.get(line.variantId);
      const p = v && (await db.products.get(v.productId));
      check(v && p, 'One of these items is no longer in the shop. Take it out and try again.');
      const rows = await db.batches.where('variantId').equals(v.id).toArray();
      const pick = pickBatches(rows, line.qty, day);
      const name = fullName(p.name, v.label);
      if (pick.usesExpired) expired.push(name);
      if (pick.short > 0) {
        short.push({ name, have: line.qty - pick.short, want: line.qty });
        const batchId = await addBatch(v, { qty: pick.short, unitCost: v.lastCost, boughtOn: day, origin: 'correction' }, at, input.id);
        pick.allocations.push({ batchId, qty: pick.short, unitCost: v.lastCost });
      }
      for (const a of pick.allocations) await addMove(v, a, -1, 'sale', at, input.id);
      const lineCost = costOf(pick.allocations);
      cost += lineCost;
      await db.saleItems.add({
        id: uid(), saleId: input.id, productId: p.id, variantId: v.id, name: p.name, label: v.label, qty: line.qty,
        unitPrice: line.unitPrice, discount: line.discount, total: line.total, cost: lineCost,
        allocations: pick.allocations, returnedQty: 0, refItemId: '', bundleId: line.bundleId, bundleName: line.bundleName, day, status: 'done',
      });
      await settleStock([v.id]);
    }
    // Throwing here rolls back everything written above.
    if (!input.confirmed && (short.length || expired.length)) throw new StockWarning(short, expired);

    const sale: Sale = {
      id: input.id, no: await nextNo(), by: await phoneTag(), kind: 'sale', status: 'done', at: at.getTime(), day,
      subtotal: totals.subtotal, discount: totals.discount, total: totals.total, cost,
      cash: input.cash, momo: input.momo, credit, customerId: customer?.id ?? '', customerName: customer?.name ?? '',
      momoNote: input.momo ? (input.momoNote ?? '').trim() : '', refSaleId: '', voidedAt: 0,
    };
    await db.sales.add(sale);
    await moveMoney(input.cash, input.momo, 'sale', sale.id, at);
    if (credit) await addCredit(sale, 'sale', credit, sale.id, at, input.dueOn ?? '');
    return sale;
  });
}

/** Two phones can both have a sale 12, so the other phones put their letter in front. */
export const saleNumber = (s: Pick<Sale, 'no' | 'by'>) => `${s.by}${s.no}`;

/** Cancel a sale: stock returns to the exact batches, and the money leaves today's cash or MoMo. */
export function voidSale(id: string, at = new Date()) {
  return db.transaction('rw', saleTables, async () => {
    const sale = await db.sales.get(id);
    check(sale && sale.kind === 'sale', 'This sale cannot be cancelled.');
    if (sale.status === 'void') return;
    const items = await db.saleItems.where('saleId').equals(id).toArray();
    check(items.every((i) => i.returnedQty === 0), 'Some items were already returned, so this sale cannot be cancelled. Return the rest instead.');
    if (sale.credit)
      check((await owedBy(sale.customerId)) >= sale.credit, `${sale.customerName} has already paid some of this, so it cannot be cancelled. Return the items instead.`);
    // The ids are made from the sale, so if two phones cancel it at once, it is still cancelled only once.
    const mark = `v:${id}`;
    // A helper's phone gets the stock back when the owner cancels its sale, but is not told about the sale itself.
    for (const item of items) check(!(await db.stockMoves.get(`${mark}:${item.id}:0`)), 'This sale was already cancelled on another phone.');
    for (const item of items) {
      const v = await db.variants.get(item.variantId);
      if (v) {
        for (const [n, a] of item.allocations.entries()) await addMove(v, a, 1, 'void', at, id, '', `${mark}:${item.id}:${n}`);
        await settleStock([v.id]);
      }
      await db.saleItems.update(item.id, { status: 'void' });
    }
    await db.sales.update(id, { status: 'void', voidedAt: at.getTime() });
    await moveMoney(-sale.cash, -sale.momo, 'void', id, at, mark);
    if (sale.credit) await addCredit(sale, 'void', -sale.credit, id, at, '', `${mark}:credit`);
    await audit(`Sale ${saleNumber(sale)} (${money(sale.total)}) cancelled`, at.getTime());
  });
}

/** How a refund is shared: first off what is still owed on credit, then money back. */
export async function refundSplit(item: SaleItem, qty: number): Promise<{ refund: number; offDebt: number; giveBack: number }> {
  const refund = refundFor(item.total, item.qty, item.returnedQty, qty);
  const sale = await db.sales.get(item.saleId);
  const owed = sale?.credit ? await owedBy(sale.customerId) : 0;
  const offDebt = Math.max(0, Math.min(owed, refund));
  return { refund, offDebt, giveBack: refund - offDebt };
}

/** A customer brings items back. Recorded as a negative sale dated today. */
export function returnItem(
  itemId: string, qty: number, refundBy: 'cash' | 'momo', condition: 'good' | 'damaged', at = new Date(),
): Promise<Sale> {
  return db.transaction('rw', saleTables, async () => {
    wholeQty(qty);
    const item = await db.saleItems.get(itemId);
    check(item && item.status === 'done' && item.qty > 0, 'This item cannot be returned.');
    check(item.returnedQty + qty <= item.qty, `Only ${item.qty - item.returnedQty} can be returned.`);
    const day = localDay(at);
    const { refund, offDebt, giveBack } = await refundSplit(item, qty);
    const origin = await db.sales.get(item.saleId);
    const back = sliceAllocations(item.allocations, item.returnedQty, qty);
    const cost = costOf(back);
    const sale: Sale = {
      id: uid(), no: await nextNo(), by: await phoneTag(), kind: 'return', status: 'done', at: at.getTime(), day,
      subtotal: 0 - refund, discount: 0, total: 0 - refund, cost: 0 - cost,
      cash: refundBy === 'cash' ? 0 - giveBack : 0, momo: refundBy === 'momo' ? 0 - giveBack : 0,
      credit: 0 - offDebt, customerId: origin?.customerId ?? '', customerName: origin?.customerName ?? '',
      momoNote: '', refSaleId: item.saleId, voidedAt: 0,
    };
    const row: SaleItem = {
      ...item, id: uid(), saleId: sale.id, qty: -qty, discount: 0, total: 0 - refund, cost: 0 - cost, allocations: back, returnedQty: 0, refItemId: item.id, day,
    };
    await db.sales.add(sale);
    await db.saleItems.add(row);
    await db.saleItems.update(item.id, { returnedQty: item.returnedQty + qty });
    const ref = { id: item.variantId, productId: item.productId };
    for (const a of back) {
      await addMove(ref, a, 1, 'return', at, sale.id);
      if (condition === 'damaged') await addMove(ref, a, -1, 'damaged', at, sale.id, 'Returned by customer');
    }
    await settleStock([item.variantId]);
    await moveMoney(sale.cash, sale.momo, 'refund', sale.id, at);
    if (offDebt) await addCredit(sale, 'return', -offDebt, item.saleId, at);
    await audit(`${qty} x ${fullName(item.name, item.label)} returned: ${[giveBack || !offDebt ? `${money(giveBack)} given back` : '', offDebt ? `${money(offDebt)} taken off credit` : ''].filter(Boolean).join(', ')}`, at.getTime());
    return sale;
  });
}

export type { Product };
