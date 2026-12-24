// Every change to the shop's records. Each function is one atomic transaction:
// it either finishes completely or leaves everything as it was.
import { costOf, pickBatches, sliceAllocations, type Allocation } from '../domain/batches';
import { localDay, type Day } from '../domain/dates';
import { cartTotals, money, refundFor, type CartLine, type Discount } from '../domain/money';
import {
  DEFAULT_SETTINGS, LOSS_KINDS, db, uid,
  type Batch, type LossKind, type MoveKind, type Product, type Sale, type SaleItem, type Settings, type Variant,
} from './schema';

/** A problem worth showing to the owner in plain words. */
export class ShopError extends Error {}

/** The sale needs a "yes" first. Nothing has been saved. */
export class StockWarning extends Error {
  constructor(public short: { name: string; have: number; want: number }[], public expired: string[]) {
    super('Please check the stock');
  }
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ShopError(message);
}
const wholeQty = (n: number) => check(Number.isSafeInteger(n) && n > 0, 'Enter a quantity of 1 or more.');
const amount = (n: number) => check(Number.isSafeInteger(n) && n >= 0, 'Enter a correct price.');
export const fullName = (name: string, label: string) => (label ? `${name} (${label})` : name);

const audit = (text: string, at = Date.now()) => db.auditLog.add({ id: uid(), at, text });

async function syncStock(variantId: string, extra: Partial<Variant> = {}) {
  const rows = await db.batches.where('variantId').equals(variantId).toArray();
  await db.variants.update(variantId, { ...extra, stock: rows.reduce((s, b) => s + b.qtyLeft, 0) });
}

function addMove(v: { id: string; productId: string }, a: Allocation, sign: 1 | -1, kind: MoveKind, at: Date, refId = '', note = '') {
  return db.stockMoves.add({
    id: uid(), variantId: v.id, productId: v.productId, batchId: a.batchId, qty: sign * a.qty,
    kind, unitCost: a.unitCost, day: localDay(at), at: at.getTime(), refId, note,
  });
}

/** Take units off batches, or put them back. Batches of a purged product are skipped. */
async function shiftBatches(allocations: Allocation[], sign: 1 | -1) {
  for (const a of allocations) {
    await db.batches.where('id').equals(a.batchId).modify((b) => {
      b.qtyLeft += sign * a.qty;
    });
  }
}

async function addBatch(v: Variant, b: { qty: number; unitCost: number; supplier?: string; boughtOn: Day; expiresOn?: string; origin: Batch['origin'] }, at: Date, refId = '') {
  const id = uid();
  await db.batches.add({
    id, variantId: v.id, productId: v.productId, qtyIn: b.qty, qtyLeft: b.qty, unitCost: b.unitCost,
    supplier: b.supplier?.trim() ?? '', boughtOn: b.boughtOn, expiresOn: b.expiresOn ?? '', origin: b.origin,
  });
  await addMove(v, { batchId: id, qty: b.qty, unitCost: b.unitCost }, 1, b.origin, at, refId);
  return id;
}

// ---------- Settings ----------

export async function getSettings(): Promise<Settings> {
  const row = await db.settings.get('main');
  return { ...DEFAULT_SETTINGS, ...(row?.value as Partial<Settings> | undefined) };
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
  supplier: string;
  variants: VariantInput[];
}

const productTables = [db.products, db.variants, db.batches, db.stockMoves, db.photos, db.auditLog];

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

async function insertVariant(productId: string, v: VariantInput, simple: boolean, supplier: string, at: Date) {
  amount(v.cost);
  check(Number.isSafeInteger(v.qty) && v.qty >= 0, 'Enter a correct quantity.');
  const day = localDay(at);
  const row: Variant = {
    id: uid(), productId, label: simple ? '' : v.label.trim(), sellPrice: v.sellPrice, lastCost: v.cost, stock: 0,
    reorderAt: v.reorderAt, barcode: v.barcode.trim(), status: 'active', soldCount: 0, lastSoldDay: '', firstStockedDay: day,
  };
  await db.variants.add(row);
  if (v.qty > 0) {
    await addBatch(row, { qty: v.qty, unitCost: v.cost, supplier, boughtOn: day, expiresOn: v.expiresOn, origin: 'bought' }, at);
    await syncStock(row.id);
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
    for (const v of input.variants) await insertVariant(id, v, input.simple, input.supplier, at);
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
        await insertVariant(id, v, input.simple, input.supplier, at);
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
  supplier: string;
  boughtOn: Day;
  expiresOn: string;
}
export function restock(variantId: string, input: RestockInput, at = new Date()) {
  return db.transaction('rw', db.variants, db.batches, db.stockMoves, async () => {
    wholeQty(input.qty);
    amount(input.unitCost);
    const v = await db.variants.get(variantId);
    check(v, 'This product is no longer here.');
    await addBatch(v, { ...input, origin: 'bought' }, at);
    await syncStock(variantId, { lastCost: input.unitCost });
  });
}

/** Fix a typing mistake in a batch. Sales already made keep the cost they were recorded with. */
export function updateBatch(id: string, patch: Pick<Batch, 'unitCost' | 'expiresOn' | 'supplier'>) {
  return db.transaction('rw', db.batches, async () => {
    amount(patch.unitCost);
    await db.batches.update(id, patch);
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
    await shiftBatches(pick.allocations, -1);
    for (const a of pick.allocations) await addMove(v, a, -1, kind, at, '', note);
    await syncStock(variantId);
  });
}

/** She counted the shelf: make the app agree. */
export function correctCount(variantId: string, counted: number, note = '', at = new Date()) {
  return db.transaction('rw', db.variants, db.batches, db.stockMoves, async () => {
    check(Number.isSafeInteger(counted) && counted >= 0, 'Enter how many you counted.');
    const v = await db.variants.get(variantId);
    check(v, 'This product is no longer here.');
    const diff = counted - v.stock;
    if (diff > 0) {
      await addBatch(v, { qty: diff, unitCost: v.lastCost, boughtOn: localDay(at), origin: 'correction' }, at);
    } else if (diff < 0) {
      const rows = await db.batches.where('variantId').equals(variantId).toArray();
      const { allocations } = pickBatches(rows, -diff, localDay(at));
      await shiftBatches(allocations, -1);
      for (const a of allocations) await addMove(v, a, -1, 'correction', at, '', note);
    }
    await syncStock(variantId);
  });
}

// ---------- Sales ----------

const saleTables = [
  db.sales, db.saleItems, db.products, db.variants, db.batches, db.stockMoves, db.moneyMoves, db.settings, db.auditLog,
];

async function nextNo(): Promise<number> {
  const no = (((await db.settings.get('saleNo'))?.value as number | undefined) ?? 0) + 1;
  await db.settings.put({ key: 'saleNo', value: no });
  return no;
}

async function moveMoney(cash: number, momo: number, kind: 'sale' | 'void' | 'refund', refId: string, at: Date) {
  for (const [method, value] of [['cash', cash], ['momo', momo]] as const)
    if (value) await db.moneyMoves.add({ id: uid(), day: localDay(at), at: at.getTime(), method, amount: value, kind, refId });
}

export interface SaleInput {
  /** made once per cart, so a double tap cannot record the sale twice */
  id: string;
  lines: CartLine[];
  discount?: Discount | null;
  cash: number;
  momo: number;
  momoNote?: string;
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
    const totals = cartTotals(input.lines, input.discount);
    check(input.cash + input.momo === totals.total, 'Cash and MoMo must add up to the total.');

    const day = localDay(at);
    const short: StockWarning['short'] = [];
    const expired: string[] = [];
    let cost = 0;
    for (const [i, line] of input.lines.entries()) {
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
      await shiftBatches(pick.allocations, -1);
      for (const a of pick.allocations) await addMove(v, a, -1, 'sale', at, input.id);
      const lineCost = costOf(pick.allocations);
      cost += lineCost;
      const t = totals.lines[i]!;
      await db.saleItems.add({
        id: uid(), saleId: input.id, productId: p.id, variantId: v.id, name: p.name, label: v.label, qty: line.qty,
        unitPrice: line.unitPrice, discount: t.discount, total: t.total, cost: lineCost,
        allocations: pick.allocations, returnedQty: 0, day, status: 'done',
      });
      await syncStock(v.id, { soldCount: v.soldCount + 1, lastSoldDay: day });
    }
    // Throwing here rolls back everything written above.
    if (!input.confirmed && (short.length || expired.length)) throw new StockWarning(short, expired);

    const sale: Sale = {
      id: input.id, no: await nextNo(), kind: 'sale', status: 'done', at: at.getTime(), day,
      subtotal: totals.subtotal, discount: totals.discount, total: totals.total, cost,
      cash: input.cash, momo: input.momo, momoNote: input.momo ? (input.momoNote ?? '').trim() : '', refSaleId: '', voidedAt: 0,
    };
    await db.sales.add(sale);
    await moveMoney(input.cash, input.momo, 'sale', sale.id, at);
    return sale;
  });
}

/** Cancel a sale: stock returns to the exact batches, and the money leaves today's cash or MoMo. */
export function voidSale(id: string, at = new Date()) {
  return db.transaction('rw', saleTables, async () => {
    const sale = await db.sales.get(id);
    check(sale && sale.kind === 'sale', 'This sale cannot be cancelled.');
    if (sale.status === 'void') return;
    const items = await db.saleItems.where('saleId').equals(id).toArray();
    check(items.every((i) => i.returnedQty === 0), 'Some items were already returned, so this sale cannot be cancelled. Return the rest instead.');
    for (const item of items) {
      await shiftBatches(item.allocations, 1);
      const v = await db.variants.get(item.variantId);
      if (v) {
        for (const a of item.allocations) await addMove(v, a, 1, 'void', at, id);
        await syncStock(v.id, { soldCount: Math.max(0, v.soldCount - 1) });
      }
      await db.saleItems.update(item.id, { status: 'void' });
    }
    await db.sales.update(id, { status: 'void', voidedAt: at.getTime() });
    await moveMoney(-sale.cash, -sale.momo, 'void', id, at);
    await audit(`Sale ${sale.no} (${money(sale.total)}) cancelled`, at.getTime());
  });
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
    const refund = refundFor(item.total, item.qty, item.returnedQty, qty);
    const back = sliceAllocations(item.allocations, item.returnedQty, qty);
    const cost = costOf(back);
    const sale: Sale = {
      id: uid(), no: await nextNo(), kind: 'return', status: 'done', at: at.getTime(), day,
      subtotal: -refund, discount: 0, total: -refund, cost: -cost,
      cash: refundBy === 'cash' ? -refund : 0, momo: refundBy === 'momo' ? -refund : 0,
      momoNote: '', refSaleId: item.saleId, voidedAt: 0,
    };
    const row: SaleItem = {
      ...item, id: uid(), saleId: sale.id, qty: -qty, discount: 0, total: -refund, cost: -cost, allocations: back, returnedQty: 0, day,
    };
    await db.sales.add(sale);
    await db.saleItems.add(row);
    await db.saleItems.update(item.id, { returnedQty: item.returnedQty + qty });
    const ref = { id: item.variantId, productId: item.productId };
    for (const a of back) {
      await addMove(ref, a, 1, 'return', at, sale.id);
      if (condition === 'damaged') await addMove(ref, a, -1, 'damaged', at, sale.id, 'Returned by customer');
    }
    if (condition === 'good') {
      await shiftBatches(back, 1);
      if (await db.variants.get(item.variantId)) await syncStock(item.variantId);
    }
    await moveMoney(sale.cash, sale.momo, 'refund', sale.id, at);
    await audit(`${qty} x ${fullName(item.name, item.label)} returned, ${money(refund)} given back`, at.getTime());
    return sale;
  });
}

export type { Product };
