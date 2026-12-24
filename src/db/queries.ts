import { isExpired, sellingPace } from '../domain/batches';
import { addDays, type Day } from '../domain/dates';
import { LOSS_KINDS, db, type Batch, type Product, type Variant } from './schema';

/** One sellable thing: a product, or one shade/size of it. */
export interface Item {
  id: string;
  product: Product;
  variant: Variant;
  /** lower-case text used by search */
  text: string;
}

export interface Catalog {
  items: Item[];
  categories: { id: string; name: string }[];
  brands: { id: string; name: string }[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export async function loadCatalog(): Promise<Catalog> {
  const [products, variants, categories, brands] = await Promise.all([
    db.products.where('status').equals('active').toArray(),
    db.variants.toArray(),
    db.categories.toArray(),
    db.brands.toArray(),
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
  return { items, categories: categories.sort(byName), brands: brands.sort(byName) };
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
  units: number;
  count: number;
  cash: number;
  momo: number;
  losses: number;
  personal: number;
}

export async function periodTotals(from: Day, to: Day): Promise<Totals> {
  const [sales, items, moneyMoves, moves] = await Promise.all([
    db.sales.where('day').between(from, to, true, true).toArray(),
    db.saleItems.where('day').between(from, to, true, true).toArray(),
    db.moneyMoves.where('day').between(from, to, true, true).toArray(),
    db.stockMoves.where('day').between(from, to, true, true).toArray(),
  ]);
  const t: Totals = { sales: 0, cost: 0, grossProfit: 0, units: 0, count: 0, cash: 0, momo: 0, losses: 0, personal: 0 };
  for (const s of sales) {
    if (s.status !== 'done') continue;
    t.sales += s.total;
    t.cost += s.cost;
    if (s.kind === 'sale') t.count += 1;
  }
  for (const i of items) if (i.status === 'done') t.units += i.qty;
  for (const m of moneyMoves) t[m.method] += m.amount;
  for (const m of moves) {
    if (LOSS_KINDS.includes(m.kind)) t.losses -= m.qty * m.unitCost;
    else if (m.kind === 'personal') t.personal -= m.qty * m.unitCost;
  }
  t.grossProfit = t.sales - t.cost;
  return t;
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

export const isLow = (v: Variant) => v.stock <= v.reorderAt;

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
