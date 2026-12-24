import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeBackup, readBackup, readSnapshot, restoreBackup, salesCsv, stockCsv, takeSnapshot, toCsv } from '../src/db/backup';
import * as ops from '../src/db/ops';
import { getSettings, saveSettings } from '../src/db/ops';
import { expiringSoon, loadCatalog, notSelling, periodTotals } from '../src/db/queries';
import { BACKUP_TABLES, db } from '../src/db/schema';

const NOW = new Date(2026, 11, 24, 10);
const TODAY = '2026-12-24';
const variant = (over: Partial<ops.VariantInput> = {}): ops.VariantInput => ({
  label: '', sellPrice: 2000, cost: 1200, qty: 5, expiresOn: '', reorderAt: 2, barcode: '', ...over,
});
async function add(name = 'Shea butter', over: Partial<ops.VariantInput> = {}, at = NOW) {
  const productId = await ops.addProduct({ name, brandId: '', categoryId: '', simple: true, supplierId: '', pay: 'other', variants: [variant(over)] }, at);
  const v = (await db.variants.where('productId').equals(productId).first())!;
  return { productId, id: v.id };
}
let n = 0;
const sell = (id: string, qty: number, unitPrice = 2000, more: Partial<ops.SaleInput> = {}, at = NOW) =>
  ops.recordSale({ id: `sale${++n}`, lines: [{ variantId: id, qty, unitPrice }], cash: qty * unitPrice, momo: 0, ...more }, at);
const stock = async (id: string) => (await db.variants.get(id))!.stock;
const batches = async (id: string) => (await db.batches.where('variantId').equals(id).toArray()).map((b) => b.qtyLeft);
const everything = async () => JSON.stringify(await Promise.all(BACKUP_TABLES.map((t) => db.table(t).toArray())));

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe('the shop’s name', () => {
  it('replaces the old stand-in name, but never a name someone chose', async () => {
    await db.settings.put({ key: 'main', value: { shopName: 'My Cosmetics Shop', onboarded: true } });
    expect(await getSettings()).toMatchObject({ shopName: 'Nhyira Beauty and Care', onboarded: true });
    await saveSettings({ shopName: 'Another name' });
    expect((await getSettings()).shopName).toBe('Another name');
    await db.settings.clear();
  });
});

describe('sales', () => {
  it('starts with an empty shop', async () => {
    expect((await loadCatalog()).items).toEqual([]);
  });

  it('takes stock from the earliest expiry and uses each batch cost', async () => {
    const { id } = await add('Lotion', { qty: 3, cost: 1000, expiresOn: '2027-08-01' });
    await ops.restock(id, { qty: 2, unitCost: 1500, supplierId: '', pay: 'other', boughtOn: TODAY, expiresOn: '2027-02-01' }, NOW);
    const sale = await sell(id, 3);
    expect(sale.cost).toBe(2 * 1500 + 1000);
    expect(await batches(id)).toEqual([2, 0]);
    expect(await stock(id)).toBe(2);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 6000, cost: 4000, grossProfit: 2000, units: 3, count: 1, cash: 6000, momo: 0 });
  });

  it('cancelling restores the exact batches and money', async () => {
    const { id } = await add('Lotion', { qty: 3, expiresOn: '2027-08-01' });
    await ops.restock(id, { qty: 2, unitCost: 1500, supplierId: '', pay: 'other', boughtOn: TODAY, expiresOn: '2027-02-01' }, NOW);
    const sale = await sell(id, 4, 2000, { cash: 5000, momo: 3000, momoNote: 'Ama 4432' });
    await ops.voidSale(sale.id, NOW);
    await ops.voidSale(sale.id, NOW); // a second tap does nothing
    expect(await batches(id)).toEqual([3, 2]);
    expect(await stock(id)).toBe(5);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 0, grossProfit: 0, units: 0, count: 0, cash: 0, momo: 0 });
    expect((await db.sales.get(sale.id))!.status).toBe('void');
    expect(await db.auditLog.count()).toBe(1);
  });

  it('cancelling a day later corrects that day but takes cash from today', async () => {
    const { id } = await add();
    const sale = await sell(id, 1, 2000, {}, new Date(2026, 11, 23, 23, 59));
    await ops.voidSale(sale.id, new Date(2026, 11, 24, 0, 1));
    expect(await periodTotals('2026-12-23', '2026-12-23')).toMatchObject({ sales: 0, cash: 2000 });
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 0, cash: -2000 });
  });

  it('splits payment between cash and MoMo, and refuses amounts that do not add up', async () => {
    const { id } = await add();
    await sell(id, 1, 6500, { cash: 2500, momo: 4000 });
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 6500, cash: 2500, momo: 4000 });
    await expect(sell(id, 1, 6500, { cash: 2500, momo: 3999 })).rejects.toThrow('add up');
  });

  it('a double tap records one sale', async () => {
    const { id } = await add();
    const input = { id: 'same', lines: [{ variantId: id, qty: 1, unitPrice: 2000 }], cash: 2000, momo: 0 };
    await Promise.all([ops.recordSale(input, NOW), ops.recordSale(input, NOW)]);
    expect(await db.sales.count()).toBe(1);
    expect(await stock(id)).toBe(4);
  });

  it('a failed sale changes nothing at all', async () => {
    const { id } = await add();
    const before = await everything();
    const lines = [{ variantId: id, qty: 1, unitPrice: 2000 }, { variantId: 'missing', qty: 1, unitPrice: 0 }];
    await expect(ops.recordSale({ id: 'x', lines, cash: 2000, momo: 0 }, NOW)).rejects.toThrow(ops.ShopError);
    await expect(sell(id, 9)).rejects.toThrow(ops.StockWarning);
    expect(await everything()).toBe(before);
  });

  it('sells beyond the counted stock after a yes, and never goes below zero', async () => {
    const { id } = await add('Lotion', { qty: 1 });
    const sale = await sell(id, 3, 2000, { confirmed: true });
    expect(sale.cost).toBe(3600);
    expect(await stock(id)).toBe(0);
    await ops.voidSale(sale.id, NOW);
    expect(await stock(id)).toBe(3);
  });

  it('warns before selling expired stock', async () => {
    const { id } = await add('Cream', { expiresOn: '2026-12-23' });
    await expect(sell(id, 1)).rejects.toMatchObject({ expired: ['Cream'] });
    await sell(id, 1, 2000, { confirmed: true });
    expect(await stock(id)).toBe(4);
  });

  it('handles returns in good and damaged condition', async () => {
    const { id } = await add('Oil', { qty: 5, cost: 1000 });
    const sale = await sell(id, 3, 2000, { discount: { kind: 'amount', value: 1000 }, cash: 5000 });
    const item = (await db.saleItems.where('saleId').equals(sale.id).first())!;
    await ops.returnItem(item.id, 1, 'cash', 'good', NOW);
    expect(await stock(id)).toBe(3);
    await ops.returnItem(item.id, 2, 'momo', 'damaged', NOW);
    expect(await stock(id)).toBe(3);
    const t = await periodTotals(TODAY, TODAY);
    expect(t).toMatchObject({ sales: 0, cost: 0, units: 0, losses: 2000 });
    expect(t.cash + t.momo).toBe(0);
    await expect(ops.returnItem(item.id, 1, 'cash', 'good', NOW)).rejects.toThrow('Only 0');
    await expect(ops.voidSale(sale.id, NOW)).rejects.toThrow('already returned');
  });
});

describe('removing products', () => {
  it('deletes a mistake completely', async () => {
    const { productId } = await add('Mistake', { barcode: '123' });
    await ops.deleteForever({ productId });
    for (const t of [db.products, db.variants, db.batches, db.stockMoves]) expect(await t.count()).toBe(0);
  });

  it('protects sales history when taken off the shelf, restored and purged', async () => {
    const { productId, id } = await add();
    const sale = await sell(id, 2);
    await ops.removeStock(id, 'tester', 1, '', NOW);
    const totals = await periodTotals(TODAY, TODAY);
    expect(totals.losses).toBe(1200);
    const csv = await salesCsv();
    await expect(ops.deleteForever({ productId })).rejects.toThrow('past sales');
    await expect(ops.purge({ productId })).rejects.toThrow('off the shelf first');

    await ops.setShelf({ productId }, 'archived');
    expect((await loadCatalog()).items).toHaveLength(0);
    expect(await periodTotals(TODAY, TODAY)).toEqual(totals);
    await ops.setShelf({ productId }, 'active');
    expect((await loadCatalog()).items).toHaveLength(1);

    await ops.setShelf({ productId }, 'archived');
    await ops.purge({ productId });
    expect(await db.products.count()).toBe(0);
    expect(await periodTotals(TODAY, TODAY)).toEqual(totals);
    expect(await salesCsv()).toBe(csv);
    await ops.voidSale(sale.id, NOW); // still possible: the money is corrected
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 0, cash: 0 });
  });

  it('removes one shade and keeps the others', async () => {
    const productId = await ops.addProduct({
      name: 'Lipstick', brandId: '', categoryId: '', simple: false, supplierId: '', pay: 'other',
      variants: [variant({ label: 'Red' }), variant({ label: 'Nude' })],
    }, NOW);
    const [red, nude] = await db.variants.where('productId').equals(productId).toArray();
    await sell(red!.id, 1);
    await expect(ops.deleteForever({ productId, variantId: red!.id })).rejects.toThrow();
    await ops.setShelf({ productId, variantId: red!.id }, 'archived');
    expect((await loadCatalog()).items.map((i) => i.id)).toEqual([nude!.id]);
    expect(await stock(nude!.id)).toBe(5);
  });

  it('deleting a category keeps its products', async () => {
    const cat = await ops.saveNamed('categories', 'Creams');
    expect(await ops.saveNamed('categories', ' creams ')).toBe(cat);
    const productId = await ops.addProduct({ name: 'A', brandId: '', categoryId: cat, simple: true, supplierId: '', pay: 'other', variants: [variant()] });
    await ops.deleteNamed('categories', cat);
    expect((await db.products.get(productId))!.categoryId).toBe('');
  });
});

describe('stock', () => {
  it('records testers, personal use, expired items and counts', async () => {
    const { id } = await add('Cream', { qty: 4, cost: 1000, expiresOn: '2027-05-01' });
    await ops.restock(id, { qty: 2, unitCost: 500, supplierId: '', pay: 'other', boughtOn: TODAY, expiresOn: '2026-12-01' }, NOW);
    await ops.removeStock(id, 'expired', 2, '', NOW);
    expect(await batches(id)).toEqual([4, 0]);
    await ops.removeStock(id, 'tester', 1, '', NOW);
    await ops.removeStock(id, 'personal', 1, '', NOW);
    expect(await periodTotals(TODAY, TODAY)).toMatchObject({ sales: 0, losses: 2000, personal: 1000 });
    await ops.correctCount(id, 7, '', NOW);
    expect(await stock(id)).toBe(7);
    await ops.correctCount(id, 1, '', NOW);
    expect(await stock(id)).toBe(1);
    await expect(ops.removeStock(id, 'damaged', 2, '', NOW)).rejects.toThrow('Only 1');
  });

  it('refuses a barcode used by another product', async () => {
    await add('A', { barcode: '600' });
    await expect(add('B', { barcode: '600' })).rejects.toThrow('barcode');
    expect(await db.products.count()).toBe(1);
  });

  it('finds expiring and not-selling items', async () => {
    const old = new Date(2026, 8, 1);
    const idle = await add('Idle', { cost: 700, qty: 3 }, old);
    const busy = await add('Busy', { qty: 20 }, old);
    await add('New today', { expiresOn: '2027-01-23' });
    await add('Later', { expiresOn: '2027-01-24' });
    await sell(busy.id, 10);
    const { items } = await loadCatalog();
    const slow = await notSelling(items, 30, TODAY);
    expect(slow).toMatchObject([{ item: { id: idle.id }, pace: 'none', tiedUp: 2100 }]);
    expect((await expiringSoon(items, 30, TODAY)).map((e) => e.item.product.name)).toEqual(['New today']);
  });
});

describe('backup', () => {
  it('restores every record exactly', async () => {
    const { id } = await add('Crème "Éclat", 50ml', { qty: 9 });
    await db.photos.add({ id: 'p', dataUrl: 'data:image/jpeg;base64,AAAA' });
    const sale = await sell(id, 2);
    await ops.saveSettings({ shopName: 'Maame Beauty' });
    const before = await everything();
    const text = await makeBackup();
    await ops.voidSale(sale.id, NOW);
    await add('Extra');
    const file = await readBackup(text);
    expect(file.counts).toMatchObject({ products: 1, sales: 1, photos: 1 });
    await restoreBackup(file);
    expect((await ops.getSettings()).lastBackupAt).toBe(Date.parse(file.createdAt));
    await ops.saveSettings({ lastBackupAt: 0 });
    expect(await everything()).toBe(before);
    expect((await ops.getSettings()).shopName).toBe('Maame Beauty');
    expect(await db.snapshots.get('before-restore')).toBeTruthy();
  });

  it('refuses damaged, foreign and newer files without touching records', async () => {
    await add();
    const before = await everything();
    const text = await makeBackup();
    await expect(readBackup(text.replace('Shea butter', 'Shea buttre'))).rejects.toThrow('damaged');
    await expect(readBackup(text.slice(0, -40))).rejects.toThrow('not a shop backup');
    await expect(readBackup('{"a":1}')).rejects.toThrow('not a backup');
    await expect(readBackup('null')).rejects.toThrow('not a backup');
    await expect(readBackup(text.replace('"schemaVersion":4', '"schemaVersion":99'))).rejects.toThrow('newer');
    expect(await everything()).toBe(before);
  });

  it('keeps seven daily copies and restores one without losing photos', async () => {
    await add();
    await db.photos.add({ id: 'p', dataUrl: 'data:,x' });
    for (let d = 10; d < 20; d++) await takeSnapshot(`2026-12-${d}`);
    expect(await db.snapshots.count()).toBe(7);
    const snap = (await db.snapshots.get('2026-12-19'))!;
    await db.products.clear();
    await restoreBackup(await readSnapshot(snap));
    expect(await db.products.count()).toBe(1);
    expect(await db.photos.count()).toBe(1);
  });

  it('writes safe spreadsheets', async () => {
    expect(toCsv([['a"b', -5, '=1+1']])).toBe('\uFEFF"a""b","-5","\'=1+1"');
    const { id } = await add('Lotion, big');
    await sell(id, 1);
    expect(await stockCsv()).toContain('"Lotion, big","","","","On shelf","4","12","20","48"');
    expect((await salesCsv()).split('\r\n')).toHaveLength(2);
  });
});
