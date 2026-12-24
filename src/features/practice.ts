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
  const add = (name: string, categoryId: string, days: number, variants: [label: string, cost: number, sell: number, qty: number, expiresIn: number][]) =>
    addProduct({
      name, categoryId, brandId: '', simple: variants.length === 1, supplier: 'Practice supplier',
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
  await restock(cream.id, { qty: 6, unitCost: 2000, supplier: 'Practice supplier', boughtOn: addDays(today, -5), expiresOn: addDays(today, 90) }, ago(5));
  for (const [i, qty, days, momo] of [[0, 2, 9, 0], [1, 1, 8, 1], [2, 1, 6, 0], [0, 1, 4, 1], [4, 2, 3, 0], [1, 1, 2, 0], [0, 3, 1, 1], [2, 1, 1, 0], [4, 4, 1, 1]] as const) {
    const v = await first(i);
    const total = qty * v.sellPrice;
    await recordSale({ id: uid(), lines: [{ variantId: v.id, qty, unitPrice: v.sellPrice }], cash: momo ? 0 : total, momo: momo ? total : 0 }, ago(days));
  }
}
