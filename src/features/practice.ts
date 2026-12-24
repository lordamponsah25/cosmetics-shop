import { addExpense, payCustomerCredit, saveBundle, saveCustomer, saveSupplier } from '../db/ledger';
import { addProduct, recordSale, restock, saveNamed, saveSettings } from '../db/ops';
import { db, uid } from '../db/schema';
import { addDays, dayToDate, localDay } from '../domain/dates';

/** Fills the separate practice shop. Only ever runs in the practice database. */
export async function seedPractice() {
  if (await db.products.count()) return;
  await saveSettings({ shopName: 'Practice Shop', onboarded: true });
  const today = localDay();
  const ago = (n: number) => dayToDate(addDays(today, -n));
  const [creams, makeup, hair] = await Promise.all(['Creams', 'Make-up', 'Hair'].map((n) => saveNamed('categories', n)));
  const [makola, kejetia] = [
    await saveSupplier({ name: 'Practice supplier A', phone: '0200000001', note: '' }), await saveSupplier({ name: 'Practice supplier B', phone: '', note: '' }),
  ];
  const add = (name: string, categoryId: string, days: number, variants: [label: string, cost: number, sell: number, qty: number, expiresIn: number][]) =>
    addProduct({
      name, categoryId, brandId: '', simple: variants.length === 1, supplierId: makola, pay: 'other',
      variants: variants.map(([label, cost, sellPrice, qty, inDays]) => ({
        label, cost, sellPrice, qty, reorderAt: 3, barcode: '', expiresOn: inDays ? addDays(today, inDays) : '',
      })),
    }, ago(days));
  const ids = [
    await add('Shea body cream', creams!, 100, [['', 1800, 2800, 20, 200]]),
    await add('Cocoa lotion', creams!, 95, [['', 2200, 3500, 12, 45]]),
    await add('Matte lipstick', makeup!, 90, [['Red', 900, 1500, 10, 0], ['Nude', 900, 1500, 10, 0]]),
    await add('Face powder', makeup!, 90, [['', 2500, 4000, 6, 20]]),
    await add('Hair oil', hair!, 40, [['', 1200, 2000, 8, 300]]),
  ];
  const first = async (i: number) => (await db.variants.where('productId').equals(ids[i]!).first())!;
  const cream = await first(0);
  await restock(cream.id, { qty: 6, unitCost: 2000, supplierId: kejetia, pay: 'owe', boughtOn: addDays(today, -5), expiresOn: addDays(today, 90) }, ago(5));
  const ama = await saveCustomer({ name: 'Ama (practice)', phone: '0200000002', shades: 'Red, warm brown', skin: 'Dry', note: '', followUpOn: addDays(today, 2), followUpNote: 'Cream may be finished' });
  await recordSale({
    id: uid(), lines: [{ variantId: cream.id, qty: 2, unitPrice: 2800 }], cash: 1000, momo: 0, credit: 4600, customerId: ama, dueOn: addDays(today, -3),
  }, ago(17));
  await payCustomerCredit(ama, 1500, 'momo', '', ago(5));
  await addExpense({ day: addDays(today, -5), category: 'Transport', amount: 2500, method: 'cash', note: 'Trotro to market' }, ago(5));
  await addExpense({ day: addDays(today, -2), category: 'Bags & packaging', amount: 800, method: 'momo', note: '' }, ago(2));
  await saveBundle({ name: 'Glow gift set', price: 4000, parts: [{ variantId: cream.id, qty: 1 }, { variantId: (await first(2)).id, qty: 1 }] });
  for (const [i, qty, days, momo] of [[0, 2, 9, 0], [1, 1, 8, 1], [2, 1, 6, 0], [0, 1, 4, 1], [4, 2, 3, 0], [1, 1, 2, 0], [0, 3, 1, 1], [2, 1, 1, 0], [4, 4, 1, 1]] as const) {
    const v = await first(i);
    const total = qty * v.sellPrice;
    await recordSale({ id: uid(), lines: [{ variantId: v.id, qty, unitPrice: v.sellPrice }], cash: momo ? 0 : total, momo: momo ? total : 0 }, ago(days));
  }
}
