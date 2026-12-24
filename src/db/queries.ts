import { isExpired, sellingPace } from '../domain/batches';
import { addDays, daysBetween, startOfMonth, startOfWeek, weekday, type Day } from '../domain/dates';
import { openDebts, type Debt } from '../domain/credit';
import { daysLeft, suggestBuy } from '../domain/pace';
import { LOSS_KINDS, db, type Batch, type Bundle, type Customer, type Product, type Supplier, type Variant } from './schema';

/** One sellable thing: a product, or one shade/size of it. */
export interface Item {
  id: string;
  product: Product;
  variant: Variant;
  /** lower-case text used by search */
  text: string;
}

/** A gift set that can be sold now: every item in it is on the shelf list. */
export interface GiftSet {
  bundle: Bundle;
  parts: { item: Item; qty: number }[];
  /** how many whole sets the stock allows */
  stock: number;
}

export interface Catalog {
  items: Item[];
  sets: GiftSet[];
  categories: { id: string; name: string }[];
  brands: { id: string; name: string }[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export async function loadCatalog(): Promise<Catalog> {
  const [products, variants, categories, brands, bundles] = await Promise.all([
    db.products.where('status').equals('active').toArray(),
    db.variants.toArray(),
    db.categories.toArray(),
    db.brands.toArray(),
    db.bundles.toArray(),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const names = new Map([...categories, ...brands].map((n) => [n.id, n.name]));
  const items: Item[] = [];
  for (const variant of variants) {
    const product = byId.get(variant.productId);
    if (!product || variant.status !== 'active') continue;
    const text = [product.name, variant.label, names.get(product.brandId), names.get(product.categoryId), variant.barcode]
      .filter(Boolean).join(' ').toLowerCase();
    items.push({ id: variant.id, product, variant, text });
  }
  items.sort((a, b) => byName(a.product, b.product) || a.variant.label.localeCompare(b.variant.label));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const sets = bundles.sort(byName).flatMap((bundle): GiftSet[] => {
    const parts = bundle.parts.flatMap((p) => {
      const item = itemById.get(p.variantId);
      return item ? [{ item, qty: p.qty }] : [];
    });
    if (parts.length < bundle.parts.length) return [];
    return [{ bundle, parts, stock: Math.min(...parts.map((p) => Math.floor(p.item.variant.stock / p.qty))) }];
  });
  return { items, sets, categories: categories.sort(byName), brands: brands.sort(byName) };
}

export function searchItems(items: Item[], query: string): Item[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? items.filter((i) => words.every((w) => i.text.includes(w))) : items;
}

/** Best sellers first, then the newest items, so the grid is useful from day one. */
export function quickPick(items: Item[], limit: number): Item[] {
  return [...items]
    .sort((a, b) => b.variant.soldCount - a.variant.soldCount || b.product.createdAt - a.product.createdAt)
    .slice(0, limit);
}

export interface Totals {
  sales: number;
  cost: number;
  grossProfit: number;
  /** after expenses, testers, damaged and expired stock */
  netProfit: number;
  units: number;
  count: number;
  /** money from sales only */
  cash: number;
  momo: number;
  credit: number;
  /** old credit paid back */
  repaid: number;
  expenses: number;
  losses: number;
  personal: number;
}

async function loadRange(from: Day, to: Day) {
  const [sales, items, moneyMoves, moves, expenses] = await Promise.all([
    db.sales.where('day').between(from, to, true, true).toArray(),
    db.saleItems.where('day').between(from, to, true, true).toArray(),
    db.moneyMoves.where('day').between(from, to, true, true).toArray(),
    db.stockMoves.where('day').between(from, to, true, true).toArray(),
    db.expenses.where('day').between(from, to, true, true).toArray(),
  ]);
  return {
    sales: sales.filter((s) => s.status === 'done'), items: items.filter((i) => i.status === 'done'), moneyMoves, moves, expenses,
  };
}

function addUp({ sales, items, moneyMoves, moves, expenses }: Awaited<ReturnType<typeof loadRange>>): Totals {
  const t: Totals = {
    sales: 0, cost: 0, grossProfit: 0, netProfit: 0, units: 0, count: 0, cash: 0, momo: 0, credit: 0, repaid: 0, expenses: 0, losses: 0, personal: 0,
  };
  for (const s of sales) {
    t.sales += s.total;
    t.cost += s.cost;
    t.credit += s.credit;
    if (s.kind === 'sale') t.count += 1;
  }
  for (const i of items) t.units += i.qty;
  for (const m of moneyMoves) {
    if (m.kind === 'credit') t.repaid += m.amount;
    else if (m.kind !== 'expense' && m.kind !== 'supplier') t[m.method] += m.amount;
  }
  for (const m of moves) {
    if (LOSS_KINDS.includes(m.kind)) t.losses -= m.qty * m.unitCost;
    else if (m.kind === 'personal') t.personal -= m.qty * m.unitCost;
  }
  for (const e of expenses) t.expenses += e.amount;
  t.grossProfit = t.sales - t.cost;
  t.netProfit = t.grossProfit - t.expenses - t.losses;
  return t;
}

export const periodTotals = async (from: Day, to: Day): Promise<Totals> => addUp(await loadRange(from, to));

export interface Bucket {
  /** first day of the day, week or month */
  start: Day;
  sales: number;
  profit: number;
  units: number;
}
export interface TopItem {
  key: string;
  name: string;
  label: string;
  units: number;
  sales: number;
  profit: number;
}
export interface RangeReport {
  totals: Totals;
  step: 'day' | 'week' | 'month';
  buckets: Bucket[];
  /** average sales for each weekday, Monday first */
  weekdays: number[];
  top: TopItem[];
}

export async function rangeReport(from: Day, to: Day): Promise<RangeReport> {
  const rows = await loadRange(from, to);
  const days = daysBetween(from, to) + 1;
  const step = days <= 31 ? 'day' : days <= 120 ? 'week' : 'month';
  const startOf = step === 'day' ? (d: Day) => d : step === 'week' ? startOfWeek : startOfMonth;
  const buckets = new Map<Day, Bucket>();
  const weekdayDays = Array<number>(7).fill(0);
  const firstSale = rows.sales.reduce((a, s) => (s.day < a ? s.day : a), to);
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const start = startOf(d);
    if (!buckets.has(start)) buckets.set(start, { start, sales: 0, profit: 0, units: 0 });
    if (d >= firstSale) weekdayDays[weekday(d)]! += 1;
  }
  const weekdaySales = Array<number>(7).fill(0);
  for (const s of rows.sales) {
    const b = buckets.get(startOf(s.day))!;
    b.sales += s.total;
    b.profit += s.total - s.cost;
    weekdaySales[weekday(s.day)]! += s.total;
  }
  const top = new Map<string, TopItem>();
  for (const i of rows.items) {
    buckets.get(startOf(i.day))!.units += i.qty;
    const t = top.get(i.variantId) ?? { key: i.variantId, name: i.name, label: i.label, units: 0, sales: 0, profit: 0 };
    t.units += i.qty;
    t.sales += i.total;
    t.profit += i.total - i.cost;
    top.set(i.variantId, t);
  }
  return {
    totals: addUp(rows), step, buckets: [...buckets.values()],
    weekdays: weekdaySales.map((s, i) => (weekdayDays[i] ? Math.round(s / weekdayDays[i]!) : 0)),
    top: [...top.values()].filter((t) => t.units > 0),
  };
}

export interface CategorySales {
  /** '' = no category, or a product erased since */
  id: string;
  name: string;
  sales: number;
}
export interface Dashboard extends RangeReport {
  /** the same number of days just before, or null when the shop has no records that far back */
  before: Totals | null;
  categories: CategorySales[];
}
export async function dashboard(from: Day, to: Day): Promise<Dashboard> {
  const days = daysBetween(from, to) + 1;
  const [start, end] = [addDays(from, -days), addDays(from, -1)];
  const [report, first, products, names, items] = await Promise.all([
    rangeReport(from, to), db.sales.orderBy('day').first(), db.products.toArray(), db.categories.toArray(),
    db.saleItems.where('day').between(from, to, true, true).filter((i) => i.status === 'done').toArray(),
  ]);
  // A few quiet days before the first sale are fine; a period before the shop's records is not.
  const comparable = first && first.day <= addDays(start, Math.floor(days / 4));
  const nameOf = new Map(names.map((c) => [c.id, c.name]));
  const categoryOf = new Map(products.map((p) => [p.id, p.categoryId]));
  const byCategory = new Map<string, CategorySales>();
  for (const i of items) {
    const known = categoryOf.get(i.productId) ?? '';
    const id = nameOf.has(known) ? known : '';
    const row = byCategory.get(id) ?? { id, name: nameOf.get(id) ?? 'Other', sales: 0 };
    row.sales += i.total;
    byCategory.set(id, row);
  }
  return {
    ...report, before: comparable ? await periodTotals(start, end) : null,
    categories: [...byCategory.values()].sort((a, b) => Number(!a.id) - Number(!b.id) || b.sales - a.sales),
  };
}

export interface RestockRow {
  item: Item;
  daysLeft: number | null;
  buy: number;
}
/** How fast each item sells: units over the last 30 days, or since it came into the shop. */
export async function paces(items: Item[], today: Day): Promise<Map<string, RestockRow>> {
  const sold = await unitsSold(addDays(today, -29));
  return new Map(items.map((item) => {
    const v = item.variant;
    const window = Math.max(7, Math.min(30, daysBetween(v.firstStockedDay, today) + 1));
    const units = sold.get(v.id) ?? 0;
    return [v.id, { item, daysLeft: daysLeft(v.stock, units, window), buy: suggestBuy(v.stock, v.reorderAt, units, window) }];
  }));
}
/** Low on stock, or gone within a week at the present pace. Most urgent first. */
export async function restockRows(today: Day): Promise<RestockRow[]> {
  const rows = [...(await paces((await loadCatalog()).items, today)).values()];
  return rows.filter((r) => isLow(r.item.variant) || (r.daysLeft !== null && r.daysLeft <= 7))
    .sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999) || a.item.variant.stock - b.item.variant.stock);
}

/** What is on the shelf now, at what it cost and at what it would sell for. */
export async function shelfValue(): Promise<{ cost: number; retail: number }> {
  const [{ items }, batches] = await Promise.all([loadCatalog(), db.batches.toArray()]);
  const active = new Set(items.map((i) => i.id));
  return {
    cost: batches.reduce((s, b) => s + (active.has(b.variantId) ? b.qtyLeft * b.unitCost : 0), 0),
    retail: items.reduce((s, i) => s + i.variant.stock * i.variant.sellPrice, 0),
  };
}

export interface CustomerRow {
  customer: Customer;
  owes: number;
  debts: Debt[];
  overdue: boolean;
}
export async function customerRows(today: Day): Promise<CustomerRow[]> {
  const [customers, entries] = await Promise.all([db.customers.toArray(), db.creditEntries.toArray()]);
  return customers
    .map((customer) => {
      const mine = entries.filter((e) => e.customerId === customer.id);
      const debts = openDebts(mine);
      return {
        customer, debts, owes: mine.reduce((s, e) => s + e.amount, 0), overdue: debts.some((d) => d.dueOn !== '' && d.dueOn < today),
      };
    })
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.owes - a.owes || byName(a.customer, b.customer));
}

export interface SupplierRow {
  supplier: Supplier;
  bought: number;
  owed: number;
}
export async function supplierRows(): Promise<SupplierRow[]> {
  const [suppliers, purchases, payments] = await Promise.all([db.suppliers.toArray(), db.purchases.toArray(), db.supplierPayments.toArray()]);
  const add = (rows: { supplierId: string }[], value: (r: never) => number) => {
    const out = new Map<string, number>();
    for (const r of rows) out.set(r.supplierId, (out.get(r.supplierId) ?? 0) + value(r as never));
    return out;
  };
  const bought = add(purchases, (p: { total: number }) => p.total);
  const paid = add(payments, (p: { amount: number }) => p.amount);
  return suppliers
    .map((supplier) => ({
      supplier, bought: bought.get(supplier.id) ?? 0, owed: (bought.get(supplier.id) ?? 0) - (paid.get(supplier.id) ?? 0),
    }))
    .sort((a, b) => b.owed - a.owed || byName(a.supplier, b.supplier));
}

export async function unitsSold(from: Day): Promise<Map<string, number>> {
  const sold = new Map<string, number>();
  await db.saleItems.where('day').aboveOrEqual(from).each((i) => {
    if (i.status === 'done') sold.set(i.variantId, (sold.get(i.variantId) ?? 0) + i.qty);
  });
  return sold;
}

export interface SlowItem {
  item: Item;
  pace: 'none' | 'slow';
  sold: number;
  /** cost price of what is still on the shelf */
  tiedUp: number;
}

/** Only judges items that have been on the shelf for the whole period. */
export async function notSelling(items: Item[], days: number, today: Day): Promise<SlowItem[]> {
  const start = addDays(today, -days);
  const [sold, batches] = await Promise.all([unitsSold(start), db.batches.toArray()]);
  const value = new Map<string, number>();
  for (const b of batches) value.set(b.variantId, (value.get(b.variantId) ?? 0) + b.qtyLeft * b.unitCost);
  const out: SlowItem[] = [];
  for (const item of items) {
    if (item.variant.firstStockedDay > start) continue;
    const units = sold.get(item.id) ?? 0;
    const pace = sellingPace(units, item.variant.stock, days);
    if (pace) out.push({ item, pace, sold: units, tiedUp: value.get(item.id) ?? 0 });
  }
  return out.sort((a, b) => b.tiedUp - a.tiedUp);
}

export const isLow = (v: Variant) => v.stock <= v.reorderAt || v.oversold > 0;

export interface ExpiringBatch {
  item: Item;
  batch: Batch;
  expired: boolean;
}
export async function expiringSoon(items: Item[], withinDays: number, today: Day): Promise<ExpiringBatch[]> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const rows = await db.batches.where('expiresOn').between('0', addDays(today, withinDays), true, true).toArray();
  return rows.flatMap((batch) => {
    const item = byId.get(batch.variantId);
    return item && batch.qtyLeft > 0 ? [{ item, batch, expired: isExpired(batch, today) }] : [];
  });
}
