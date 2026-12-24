import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { creditCsv, expensesCsv, makeBackup, readBackup, readSnapshot, restoreBackup, salesCsv } from '../src/db/backup';
import * as ledger from '../src/db/ledger';
import * as ops from '../src/db/ops';
import { customerRows, loadCatalog, periodTotals, rangeReport, shelfValue, supplierRows } from '../src/db/queries';
import { BACKUP_TABLES, ShopDB, db, toVersion2, type Rows } from '../src/db/schema';
import { niceTicks, shortNumber } from '../src/domain/chart';
import { openDebts, reminderFor, reminderText } from '../src/domain/credit';
import { endOfMonth, monthName, startOfWeek, weekday } from '../src/domain/dates';

const NOW = new Date(2026, 11, 24, 10);
const TODAY = '2026-12-24';
async function add(name: string, over: Partial<ops.VariantInput> = {}, buy: { supplierId?: string; pay?: ops.PayChoice } = {}) {
  const productId = await ops.addProduct({
    name, brandId: '', categoryId: '', simple: true, supplierId: buy.supplierId ?? '', pay: buy.pay ?? 'other',
    variants: [{ label: '', sellPrice: 2000, cost: 1000, qty: 10, expiresOn: '', reorderAt: 2, barcode: '', ...over }],
  }, NOW);
  return { productId, id: (await db.variants.where('productId').equals(productId).first())!.id };
}
let n = 0;
const sell = (variantId: string, qty: number, unitPrice: number, more: Partial<ops.SaleInput> = {}, at = NOW) =>
  ops.recordSale({ id: `s${++n}`, lines: [{ variantId, qty, unitPrice }], cash: qty * unitPrice, momo: 0, ...more }, at);
const person = (name = 'Ama') => ledger.saveCustomer({ ...ledger.BLANK_CUSTOMER, name });
const box = async () => {
  const t = { cash: 0, momo: 0 };
  for (const m of await db.moneyMoves.toArray()) t[m.method] += m.amount;
  return t;
};
const owes = async (id: string) => (await customerRows(TODAY)).find((r) => r.customer.id === id)!.owes;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe('expenses and net profit', () => {
  it('takes expenses and losses off profit, but not stock purchases or personal use', async () => {
    const shop = await ledger.saveSupplier({ name: 'Makola', phone: '', note: '' });
    const { id } = await add('Cream', {}, { supplierId: shop, pay: 'cash' });
    await sell(id, 4, 2000);
    await ops.removeStock(id, 'tester', 1, '', NOW);
    await ops.removeStock(id, 'personal', 1, '', NOW);
    await ledger.addExpense({ day: TODAY, category: 'Transport', amount: 700, method: 'cash', note: '' }, NOW);
    await ledger.addExpense({ day: TODAY, category: 'Rent', amount: 300, method: 'other', note: '' }, NOW);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({
      sales: 8000, grossProfit: 4000, expenses: 1000, losses: 1000, personal: 1000, netProfit: 2000, cash: 8000,
    });
    expect(await box()).toEqual({ cash: 8000 - 10000 - 700, momo: 0 });
    expect(await shelfValue()).toEqual({ cost: 4000, retail: 8000 });
  });
  it('deleting a mistake puts the money back and is logged', async () => {
    const id = await ledger.addExpense({ day: '2026-12-20', category: 'Bags', amount: 500, method: 'momo', note: '' }, NOW);
    expect(await box()).toEqual({ cash: 0, momo: -500 });
    await ledger.deleteExpense(id);
    expect(await box()).toEqual({ cash: 0, momo: 0 });
    expect((await db.auditLog.toArray())[0]!.text).toContain('Bags');
  });
  it('refuses empty, zero and future expenses', async () => {
    const e = { day: TODAY, category: 'Rent', amount: 100, method: 'cash' as const, note: '' };
    await expect(ledger.addExpense({ ...e, amount: 0 }, NOW)).rejects.toThrow('amount');
    await expect(ledger.addExpense({ ...e, category: ' ' }, NOW)).rejects.toThrow('what the money');
    await expect(ledger.addExpense({ ...e, day: '2026-12-25' }, NOW)).rejects.toThrow('future');
  });
});

describe('suppliers', () => {
  it('tracks what is owed and part payments', async () => {
    const s = await ledger.saveSupplier({ name: 'Makola', phone: '', note: '' });
    expect(await ledger.saveSupplier({ name: ' makola ', phone: '', note: '' })).toBe(s);
    const { id } = await add('Cream', { qty: 5, cost: 1000 }, { supplierId: s, pay: 'owe' });
    await ops.restock(id, { qty: 2, unitCost: 1200, supplierId: s, pay: 'momo', boughtOn: '2026-12-23', expiresOn: '' }, NOW);
    expect((await supplierRows())[0]).toMatchObject({ bought: 7400, owed: 5000 });
    expect(await box()).toEqual({ cash: 0, momo: -2400 });
    await ledger.paySupplier(s, 2000, 'cash', '', NOW);
    expect((await supplierRows())[0]!.owed).toBe(3000);
    await expect(ledger.paySupplier(s, 3001, 'cash', '', NOW)).rejects.toThrow('cannot be more');
    await expect(ledger.deleteSupplier(s)).rejects.toThrow('record stays');
    const later = (await db.supplierPayments.toArray()).find((p) => !p.purchaseId)!;
    await ledger.deleteSupplierPayment(later.id);
    expect((await supplierRows())[0]!.owed).toBe(5000);
    expect((await box()).cash).toBe(0);
  });
  it('needs a supplier to owe, and changes nothing when refused', async () => {
    await expect(add('Cream', {}, { pay: 'owe' })).rejects.toThrow('supplier');
    expect(await db.products.count()).toBe(0);
  });
  it('fixing a batch cost fixes the purchase and the money', async () => {
    const s = await ledger.saveSupplier({ name: 'Makola', phone: '', note: '' });
    await add('Cream', { qty: 5, cost: 1000 }, { supplierId: s, pay: 'cash' });
    const b = (await db.batches.toArray())[0]!;
    await ops.updateBatch(b.id, { unitCost: 900, expiresOn: '', supplierId: s });
    expect((await supplierRows())[0]).toMatchObject({ bought: 4500, owed: 0 });
    expect((await box()).cash).toBe(-4500);
  });
  it('deleting a mistaken product removes its purchase; purging a sold one keeps it', async () => {
    const s = await ledger.saveSupplier({ name: 'Makola', phone: '', note: '' });
    const wrong = await add('Wrong', {}, { supplierId: s, pay: 'cash' });
    await ops.deleteForever({ productId: wrong.productId });
    expect([await db.purchases.count(), await db.supplierPayments.count(), await db.moneyMoves.count()]).toEqual([0, 0, 0]);
    const sold = await add('Sold', {}, { supplierId: s, pay: 'owe' });
    await sell(sold.id, 1, 2000);
    await ops.setShelf({ productId: sold.productId }, 'archived');
    await ops.purge({ productId: sold.productId });
    expect((await supplierRows())[0]!.owed).toBe(10000);
  });
});

describe('customer credit', () => {
  it('records part payment now, part later, and repayments by cash and MoMo', async () => {
    const { id } = await add('Cream');
    const ama = await person();
    await sell(id, 2, 2000, { cash: 1000, credit: 3000, customerId: ama, dueOn: '2027-01-05' });
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 4000, cash: 1000, credit: 3000, repaid: 0 });
    await ledger.payCustomerCredit(ama, 1200, 'momo', '', NOW);
    await ledger.payCustomerCredit(ama, 800, 'cash', '', NOW);
    expect(await owes(ama)).toBe(1000);
    // Repayments are not new sales.
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 4000, cash: 1000, momo: 0, repaid: 2000 });
    expect(await box()).toEqual({ cash: 1800, momo: 1200 });
    await expect(ledger.payCustomerCredit(ama, 1001, 'cash', '', NOW)).rejects.toThrow('cannot be more');
    await expect(ledger.deleteCustomer(ama)).rejects.toThrow('still owes');
  });
  it('needs a customer and exact totals', async () => {
    const { id } = await add('Cream');
    await expect(sell(id, 1, 2000, { cash: 0, credit: 2000 })).rejects.toThrow('who will pay');
    await expect(sell(id, 1, 2000, { cash: 0, credit: 1999, customerId: await person() })).rejects.toThrow('add up');
    expect(await db.sales.count()).toBe(0);
  });
  it('cancelling clears the debt, unless it was already paid', async () => {
    const { id } = await add('Cream');
    const ama = await person();
    const a = await sell(id, 1, 2000, { cash: 0, credit: 2000, customerId: ama });
    await ops.voidSale(a.id, NOW);
    expect(await owes(ama)).toBe(0);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 0, credit: 0 });
    const b = await sell(id, 1, 2000, { cash: 0, credit: 2000, customerId: ama });
    await ledger.payCustomerCredit(ama, 500, 'cash', '', NOW);
    await expect(ops.voidSale(b.id, NOW)).rejects.toThrow('already paid some');
  });
  it('a return first reduces the debt, then gives money back', async () => {
    const { id } = await add('Cream');
    const ama = await person();
    const s = await sell(id, 2, 2000, { cash: 1000, credit: 3000, customerId: ama });
    await ledger.payCustomerCredit(ama, 1500, 'cash', '', NOW);
    const item = (await db.saleItems.where('saleId').equals(s.id).first())!;
    expect(await ops.refundSplit(item, 1)).toEqual({ refund: 2000, offDebt: 1500, giveBack: 500 });
    await ops.returnItem(item.id, 1, 'cash', 'good', NOW);
    expect(await owes(ama)).toBe(0);
    expect((await box()).cash).toBe(1000 + 1500 - 500);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 2000, credit: 1500, cash: 500 });
  });
  it('pays the earliest due date first and spots overdue debts', async () => {
    const sale = (saleId: string, amount: number, dueOn: string, at: number) => ({ kind: 'sale' as const, saleId, amount, dueOn, at });
    const off = (kind: 'payment' | 'void', amount: number, saleId = '') => ({ kind, amount: -amount, saleId, dueOn: '', at: 9 });
    const book = [sale('late', 500, '2027-02-01', 1), sale('none', 300, '', 2), sale('soon', 400, '2026-12-01', 3)];
    expect(openDebts([...book, off('payment', 600)]).map((d) => [d.saleId, d.left])).toEqual([['late', 300], ['none', 300]]);
    expect(openDebts([...book, off('void', 500, 'late')]).map((d) => d.saleId)).toEqual(['soon', 'none']);
    const { id } = await add('Cream');
    const ama = await person();
    await sell(id, 1, 2000, { cash: 0, credit: 2000, customerId: ama, dueOn: TODAY });
    expect((await customerRows(TODAY))[0]!.overdue).toBe(false);
    expect((await customerRows('2026-12-25'))[0]!.overdue).toBe(true);
  });
  it('reminds only about what is due', () => {
    const debts = [{ saleId: 'a', dueOn: '2026-12-01', at: 1, left: 300 }, { saleId: 'b', dueOn: '2027-01-10', at: 2, left: 500 }, { saleId: 'c', dueOn: '', at: 3, left: 50 }];
    expect(reminderFor(debts, TODAY)).toEqual({ amount: 300, dueOn: '2026-12-01', overdue: true });
    expect(reminderFor(debts.slice(1), TODAY)).toEqual({ amount: 500, dueOn: '2027-01-10', overdue: false });
    expect(reminderFor(debts.slice(2), TODAY)).toEqual({ amount: 50, dueOn: '', overdue: false });
  });
  it('writes a polite reminder', () => {
    const p = { name: 'Ama', shop: 'Glow', owes: 'GH₵ 20.00', dueOn: '01/01/2027' };
    expect(reminderText({ ...p, overdue: false })).toContain('is due on 01/01/2027');
    expect(reminderText({ ...p, overdue: true })).toContain('was due on 01/01/2027');
    expect(reminderText({ ...p, dueOn: '', overdue: false })).not.toContain('due on');
  });
});

describe('gift sets', () => {
  it('takes every item from stock and shares the price without losing a pesewa', async () => {
    const cream = await add('Cream', { sellPrice: 2000, cost: 1000 });
    const lip = await add('Lipstick', { sellPrice: 1500, cost: 600 });
    const set = await ledger.saveBundle({ name: 'Gift', price: 3001, parts: [{ variantId: cream.id, qty: 1 }, { variantId: lip.id, qty: 2 }] });
    expect((await loadCatalog()).sets[0]!.stock).toBe(5);
    const s = await ops.recordSale({ id: 'g', lines: [{ variantId: '', bundleId: set, qty: 2, unitPrice: 3001 }], cash: 6002, momo: 0 }, NOW);
    expect(s).toMatchObject({ total: 6002, cost: 2 * 1000 + 4 * 600 });
    const items = await db.saleItems.toArray();
    expect(items.map((i) => [i.name, i.qty, i.bundleName])).toEqual([['Cream', 2, 'Gift'], ['Lipstick', 4, 'Gift']]);
    expect(items.reduce((t, i) => t + i.total, 0)).toBe(6002);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 6002, units: 6 });
    expect((await db.variants.get(lip.id))!.stock).toBe(6);
    await ops.voidSale(s.id, NOW);
    expect((await db.variants.get(lip.id))!.stock).toBe(10);
  });
  it('disappears from selling when one of its items leaves the shelf', async () => {
    const a = await add('A');
    const b = await add('B');
    await ledger.saveBundle({ name: 'Set', price: 100, parts: [{ variantId: a.id, qty: 1 }, { variantId: b.id, qty: 1 }] });
    await ops.setShelf({ productId: a.productId }, 'archived');
    expect((await loadCatalog()).sets).toHaveLength(0);
    await expect(ledger.saveBundle({ name: 'One', price: 1, parts: [{ variantId: b.id, qty: 1 }] })).rejects.toThrow('two items');
  });
});

describe('reports over time', () => {
  it('groups days, weeks and months and finds top sellers', async () => {
    const cheap = await add('Cheap', { sellPrice: 300, cost: 250 });
    const rich = await add('Rich', { sellPrice: 5000, cost: 1000 });
    await sell(cheap.id, 5, 300, {}, new Date(2026, 11, 21, 23, 30));
    await sell(rich.id, 1, 5000, {}, new Date(2026, 11, 22, 0, 5));
    const week = await rangeReport('2026-12-18', TODAY);
    expect(week.step).toBe('day');
    expect(week.buckets).toHaveLength(7);
    expect(week.buckets.map((b) => b.sales)).toEqual([0, 0, 0, 1500, 5000, 0, 0]);
    expect(week.top.find((t) => t.name === 'Cheap')).toMatchObject({ units: 5, profit: 250 });
    expect(week.weekdays[0]).toBe(1500); // 21/12/2026 is a Monday
    const quarter = await rangeReport('2026-10-01', TODAY);
    expect(quarter.step).toBe('week');
    expect(quarter.buckets.reduce((s, b) => s + b.sales, 0)).toBe(6500);
    const year = await rangeReport('2026-01-01', '2026-12-31');
    expect(year.buckets).toHaveLength(12);
    expect(year.buckets[11]).toMatchObject({ start: '2026-12-01', sales: 6500, units: 6 });
  });
  it('has round numbers beside the chart', () => {
    expect(niceTicks(0, 336)).toEqual([0, 200, 400]);
    expect(niceTicks(-30, 100)).toEqual([-50, 0, 50, 100]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
    expect([950, 1500, 12000, 1500000].map(shortNumber)).toEqual(['950', '1,500', '12K', '1.5M']);
  });
  it('knows the end of each month', () => {
    expect(['2026-12-24', '2028-02-01', '2026-01-31'].map(endOfMonth)).toEqual(['2026-12-31', '2028-02-29', '2026-01-31']);
    expect(monthName(TODAY)).toBe('December 2026');
  });
  it('knows its weekdays', () => {
    expect([weekday('2026-12-21'), weekday('2026-12-27'), startOfWeek('2026-12-27')]).toEqual([0, 6, '2026-12-21']);
  });
});

describe('moving from version 1', () => {
  const old = (): Rows => ({
    products: [{ id: 'p', name: 'Cream', brandId: '', categoryId: '', photoId: 'ph', status: 'active', simple: true, createdAt: 1 }],
    variants: [{ id: 'v', productId: 'p', label: '', sellPrice: 2000, lastCost: 1000, stock: 4, reorderAt: 2, barcode: '', status: 'active', soldCount: 1, lastSoldDay: TODAY, firstStockedDay: TODAY }],
    batches: [
      { id: 'b', variantId: 'v', productId: 'p', qtyIn: 5, qtyLeft: 4, unitCost: 1000, supplier: 'Makola', boughtOn: '2026-12-20', expiresOn: '', origin: 'bought' },
      { id: 'c', variantId: 'v', productId: 'p', qtyIn: 1, qtyLeft: 0, unitCost: 1000, supplier: '', boughtOn: TODAY, expiresOn: '', origin: 'correction' },
    ],
    sales: [{ id: 's', no: 1, kind: 'sale', status: 'done', at: NOW.getTime(), day: TODAY, subtotal: 2000, discount: 0, total: 2000, cost: 1000, cash: 2000, momo: 0, momoNote: '', refSaleId: '', voidedAt: 0 }],
    saleItems: [{ id: 'i', saleId: 's', productId: 'p', variantId: 'v', name: 'Cream', label: '', qty: 1, unitPrice: 2000, discount: 0, total: 2000, cost: 1000, allocations: [{ batchId: 'b', qty: 1, unitCost: 1000 }], returnedQty: 0, day: TODAY, status: 'done' }],
    moneyMoves: [{ id: 'm', day: TODAY, at: NOW.getTime(), method: 'cash', amount: 2000, kind: 'sale', refId: 's' }],
    stockMoves: [], categories: [], brands: [], auditLog: [], settings: [{ key: 'saleNo', value: 1 }], photos: [{ id: 'ph', dataUrl: 'data:,x' }],
  });
  const V1_STORES = {
    products: 'id, status, categoryId, brandId', variants: 'id, productId, barcode', categories: 'id', brands: 'id', photos: 'id',
    batches: 'id, variantId, productId, expiresOn', stockMoves: 'id, variantId, productId, day', sales: 'id, day',
    saleItems: 'id, saleId, productId, variantId, day', moneyMoves: 'id, day, refId', auditLog: 'id', settings: 'key', snapshots: 'day',
  };

  it('updates a real version 1 phone, keeps every record and a safety copy', async () => {
    const v1 = new Dexie('phone');
    v1.version(1).stores(V1_STORES);
    const data = old();
    for (const [t, rows] of Object.entries(data)) await v1.table(t).bulkAdd(rows);
    v1.close();
    const now = new ShopDB('phone');
    expect(await now.sales.toArray()).toMatchObject([{ id: 's', total: 2000, credit: 0, customerName: '' }]);
    expect(await now.photos.count()).toBe(1);
    const [supplier] = await now.suppliers.toArray();
    expect(supplier!.name).toBe('Makola');
    expect(await now.purchases.toArray()).toMatchObject([{ id: 'b', supplierId: supplier!.id, name: 'Cream', total: 5000 }]);
    expect(await now.supplierPayments.toArray()).toMatchObject([{ purchaseId: 'b', amount: 5000, method: 'other' }]);
    expect((await now.batches.get('b'))).not.toHaveProperty('supplier');
    const copy = await readSnapshot((await now.snapshots.get('before-update'))!);
    expect(copy.data.sales).toHaveLength(1);
    now.close();
  });

  it('restores a version 1 backup file', async () => {
    const data = old();
    const text = JSON.stringify(data);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
    const file = JSON.stringify({ app: 'cosmetics-shop', schemaVersion: 1, createdAt: NOW.toISOString(), photosIncluded: true, counts: {}, checksum: hash, data });
    await restoreBackup(await readBackup(file));
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 2000, cash: 2000, grossProfit: 1000 });
    await ops.voidSale('s', NOW);
    expect((await db.variants.get('v'))!.stock).toBe(5);
    expect(toVersion2(old()).purchases).toHaveLength(1);
  });

  it('backs up and restores all the new records', async () => {
    const s = await ledger.saveSupplier({ name: 'Makola', phone: '020', note: '' });
    const { id } = await add('Cream', {}, { supplierId: s, pay: 'owe' });
    const ama = await person();
    await sell(id, 1, 2000, { cash: 500, credit: 1500, customerId: ama, dueOn: '2027-01-01' });
    await ledger.payCustomerCredit(ama, 500, 'momo', 'first', NOW);
    await ledger.addExpense({ day: TODAY, category: 'Rent', amount: 100, method: 'cash', note: '' }, NOW);
    await ledger.saveBundle({ name: 'Two', price: 3000, parts: [{ variantId: id, qty: 2 }] });
    const all = async () => JSON.stringify(await Promise.all(BACKUP_TABLES.filter((t) => t !== 'settings').map((t) => db.table(t).toArray())));
    const before = await all();
    const text = await makeBackup();
    await Promise.all(db.tables.map((t) => t.clear()));
    await restoreBackup(await readBackup(text));
    expect(await all()).toBe(before);
    expect(await creditCsv()).toContain('"Ama","","24/12/2026","Paid","-5","10","","MoMo","first"');
    expect(await expensesCsv()).toContain('"24/12/2026","Rent","1","Cash",""');
    expect(await salesCsv()).toContain('"15","Ama"');
  });
});
