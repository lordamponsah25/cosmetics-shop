import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeBackup, readBackup, readSnapshot, restoreBackup } from '../src/db/backup';
import { closeDay, closingNow, deleteLastClose, expectedIn } from '../src/db/closing';
import * as ledger from '../src/db/ledger';
import { getLock, removePin, setHelper, setPin, tryPin } from '../src/db/lock';
import * as ops from '../src/db/ops';
import { dashboard, restockRows } from '../src/db/queries';
import { ShopDB, db } from '../src/db/schema';
import { checkDigitOk, readLine, readPicture, sameCode } from '../src/domain/barcode';
import { changePercent, daysLeft, evening, suggestBuy } from '../src/domain/pace';
import { daySummary } from '../src/domain/summary';

const at = (h: number, day = 24, m = 0) => new Date(2026, 11, day, h, m);
const TODAY = '2026-12-24';
async function add(name = 'Cream', over: Partial<ops.VariantInput> = {}, when = at(8)) {
  const productId = await ops.addProduct({
    name, brandId: '', categoryId: '', simple: true, supplierId: '', pay: 'other',
    variants: [{ label: '', sellPrice: 2000, cost: 1000, qty: 50, expiresOn: '', reorderAt: 2, barcode: '', ...over }],
  }, when);
  return (await db.variants.where('productId').equals(productId).first())!.id;
}
let n = 0;
const sell = (variantId: string, cash: number, momo: number, when: Date, more: Partial<ops.SaleInput> = {}) =>
  ops.recordSale({ id: `c${++n}`, lines: [{ variantId, qty: (cash + momo + (more.credit ?? 0)) / 2000, unitPrice: 2000 }], cash, momo, ...more }, when);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe('closing check', () => {
  const count = { startCash: 0, countedCash: 0, leftCash: 0, countedMomo: null, note: '' };
  it('adds up the cash box and MoMo separately', async () => {
    const id = await add();
    const ama = await ledger.saveCustomer({ ...ledger.BLANK_CUSTOMER, name: 'Ama' });
    await sell(id, 2000, 0, at(9, 23)); // yesterday is not part of the first check
    await sell(id, 4000, 2000, at(9));
    await sell(id, 0, 0, at(10), { credit: 6000, customerId: ama });
    const gone = await sell(id, 2000, 0, at(11));
    await ops.voidSale(gone.id, at(11, 24, 5));
    await ledger.payCustomerCredit(ama, 1000, 'cash', '', at(12));
    await ledger.addExpense({ day: TODAY, category: 'Transport', amount: 500, method: 'cash', note: '' }, at(13));
    await ledger.addExpense({ day: TODAY, category: 'Rent', amount: 900, method: 'other', note: '' }, at(13));
    const now = await closingNow(at(18));
    expect(now).toMatchObject({ last: null, credit: 6000, sales: 12000 });
    expect(now.cash).toEqual({ start: null, sales: 6000, repaid: 1000, givenBack: -2000, expenses: -500, suppliers: 0 });
    expect(now.momo).toMatchObject({ sales: 2000, repaid: 0 });
    const done = await closeDay({ ...count, startCash: 3000, countedCash: 7500, leftCash: 2500, countedMomo: 9000 }, at(18));
    expect(expectedIn(done.cash)).toBe(7500);
    // The next check starts from what was left in the box, even for a sale after closing.
    await sell(id, 2000, 2000, at(19));
    const next = await closingNow(at(18, 25));
    expect(expectedIn(next.cash)).toBe(4500);
    expect(expectedIn(next.momo)).toBe(11000);
    expect(next.credit).toBe(0);
  });
  it('counts an expense written later for an earlier day', async () => {
    await closeDay({ ...count, startCash: 5000, countedCash: 5000, leftCash: 5000 }, at(18));
    await ledger.addExpense({ day: '2026-12-20', category: 'Bags', amount: 700, method: 'cash', note: '' }, at(9, 25));
    expect(expectedIn((await closingNow(at(18, 25))).cash)).toBe(4300);
    expect(expectedIn((await closingNow(at(18, 25))).momo)).toBeNull();
  });
  it('refuses impossible amounts and can undo the newest check', async () => {
    await expect(closeDay({ ...count, countedCash: 100, leftCash: 200 }, at(18))).rejects.toThrow('more in the box');
    await closeDay({ ...count, countedCash: 100, leftCash: 100 }, at(18));
    await deleteLastClose();
    expect(await db.dayCloses.count()).toBe(0);
    expect((await db.auditLog.toArray()).at(-1)!.text).toContain('Closing check deleted');
  });
});

describe('PIN and Helper Mode', () => {
  it('opens with the PIN, never stores it, and slows down guessing', async () => {
    await expect(setPin('123')).rejects.toThrow('4, 5 or 6');
    await setPin('2468');
    expect(JSON.stringify(await getLock())).not.toContain('2468');
    expect(await tryPin('2468')).toBe('ok');
    for (let i = 0; i < 5; i++) expect(await tryPin('1111', 1000)).toBe('wrong');
    await expect(tryPin('2468', 2000)).rejects.toThrow('Wait 29 seconds');
    expect(await tryPin('2468', 32_000)).toBe('ok');
  });
  it('the rescue code removes a forgotten PIN', async () => {
    const code = await setPin('246810');
    expect(code).toMatch(/^\d{8}$/);
    expect(await tryPin(code)).toBe('rescue');
    expect((await getLock()).pin).toBe('');
  });
  it('Helper Mode needs a PIN', async () => {
    await expect(setHelper(true)).rejects.toThrow('Set a PIN first');
    await setPin('2468');
    await setHelper(true);
    expect((await getLock()).helper).toBe(true);
    await removePin();
    expect(await getLock()).toMatchObject({ pin: '', helper: false });
  });
  it('stays on this phone: not in backups, and kept when restoring', async () => {
    await add();
    const before = await makeBackup();
    await setPin('2468');
    const { pin } = await getLock();
    expect(await makeBackup()).not.toContain(pin);
    await restoreBackup(await readBackup(before));
    expect((await getLock()).pin).toBe(pin);
    expect(await db.products.count()).toBe(1);
  });
});

describe('barcodes', () => {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const R = L.map((s) => [...s].map((b) => (b === '1' ? '0' : '1')).join(''));
  const G = R.map((s) => [...s].reverse().join(''));
  const FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const modules = (code: string) => {
    const d = [...code].map(Number);
    if (d.length === 8) return `101${d.slice(0, 4).map((x) => L[x]).join('')}01010${d.slice(4).map((x) => R[x]).join('')}101`;
    const left = d.slice(1, 7).map((x, i) => (FIRST[d[0]!]![i] === 'L' ? L : G)[x]).join('');
    return `101${left}01010${d.slice(7).map((x) => R[x]).join('')}101`;
  };
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  /** A camera-like line: blurred, noisy, darker on one side, with print around the code. */
  const photo = (code: string, { unit = 3, blur = 1.2, noise = 14, width = 640, start = 120 } = {}) => {
    const bits = modules(code);
    const sharp = (x: number) => {
      const m = Math.floor((x - start) / unit);
      if (x < start - unit * 9) return Math.floor(x / 11) % 3 ? 210 : 70;
      return m >= 0 && m < bits.length && bits[m] === '1' ? 40 : 215;
    };
    return Float32Array.from({ length: width }, (_, x) => {
      let sum = 0, weight = 0;
      for (let k = -4; k <= 4; k += 0.5) {
        const w = Math.exp(-(k * k) / (2 * blur * blur));
        sum += w * sharp(x + k);
        weight += w;
      }
      return (sum / weight) * (1 - (0.45 * x) / width) + random() * noise;
    });
  };
  const CODES = ['5901234123457', '4006381333931', '0036000291452', '6034000123455', '96385074', '9780306406157'].filter(checkDigitOk);
  it('reads real codes from a blurred, noisy, shaded line, either way up', () => {
    expect(CODES.length).toBeGreaterThanOrEqual(5);
    for (const code of CODES)
      for (const unit of [2.3, 3, 4.1]) {
        const line = photo(code, { unit, blur: unit * 0.4 });
        expect(readLine(line), `${code} at ${unit}`).toBe(code);
        expect(readLine(Float32Array.from(line).reverse()), `${code} upside down`).toBe(code);
      }
  });
  it('reads a whole picture, and stays silent when there is no code', () => {
    const [w, h] = [640, 120];
    const image = (row: () => Float32Array) => {
      const px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) row().forEach((v, x) => px.fill(v, (y * w + x) * 4, (y * w + x) * 4 + 3));
      return px;
    };
    expect(readPicture(image(() => photo(CODES[0]!)), w, h)).toBe(CODES[0]);
    expect(readPicture(image(() => Float32Array.from({ length: w }, () => 128 + random() * 200)), w, h)).toBeNull();
  });
  it('treats a 12-digit code as the same 13-digit code', () => {
    expect(sameCode('036000291452')).toBe(sameCode(' 0036000291452 '));
    expect(checkDigitOk('5901234123458')).toBe(false);
  });
});

describe('restocking', () => {
  it('works out days left and how many to buy', () => {
    expect([daysLeft(10, 5, 30), daysLeft(3, 0, 30), daysLeft(0, 4, 30)]).toEqual([60, null, 0]);
    expect([suggestBuy(1, 3, 0, 30), suggestBuy(2, 2, 20, 30), suggestBuy(99, 2, 0, 30)]).toEqual([5, 18, 1]);
  });
  it('warns before a fast seller runs out, not only at the set number', async () => {
    const fast = await add('Fast', { qty: 40, reorderAt: 2 }, at(8, 15));
    await add('Calm', { qty: 40, reorderAt: 2 }, at(8, 15));
    await sell(fast, 60000, 0, at(9)); // 30 in 10 days, 10 left
    const rows = await restockRows(TODAY);
    expect(rows.map((r) => [r.item.product.name, r.daysLeft])).toEqual([['Fast', 3]]);
    expect(rows[0]!.buy).toBe(80);
  });
  it('keeps the market trip list, ticks included', async () => {
    const id = await add();
    await ledger.saveTrip([{ variantId: id, qty: 6, got: true }]);
    expect(await ledger.getTrip()).toEqual([{ variantId: id, qty: 6, got: true }]);
  });
});

describe('dashboard', () => {
  it('compares with the days before only when the shop was already open', async () => {
    const id = await add('Cream', {}, at(8, 1));
    await sell(id, 2000, 0, at(9, 12));
    await sell(id, 4000, 0, at(9, 17));
    await sell(id, 6000, 0, at(9, 24));
    const week = await dashboard('2026-12-18', TODAY);
    expect(week.totals.sales).toBe(6000);
    expect(week.before).toMatchObject({ sales: 6000 }); // 11/12 to 17/12; the first sale was on 12/12
    expect((await dashboard('2026-12-10', TODAY)).before).toBeNull();
    expect([changePercent(150, 100), changePercent(50, 100), changePercent(5, 0)]).toEqual([50, -50, null]);
  });
  it('shares sales between categories, and keeps erased products under Other', async () => {
    const cat = await ops.saveNamed('categories', 'Creams');
    const a = await add('A');
    await db.products.toCollection().modify({ categoryId: cat });
    const b = await add('B');
    await sell(a, 4000, 0, at(9));
    await sell(b, 2000, 0, at(9));
    const { categories, totals } = await dashboard(TODAY, TODAY);
    expect(categories.map((c) => [c.name, c.sales])).toEqual([['Creams', 4000], ['Other', 2000]]);
    expect(categories.reduce((s, c) => s + c.sales, 0)).toBe(totals.sales);
  });
  it('writes a day summary to share', () => {
    const text = daySummary({
      shop: 'Glow', day: '24/12/2026', count: 3, sales: 'GH₵ 60.00', cash: 'GH₵ 40.00', momo: 'GH₵ 20.00', credit: '', repaid: '', expenses: 'GH₵ 5.00', net: 'GH₵ 25.00', top: 'Cream', low: 2,
    });
    expect(text).toBe('Glow - 24/12/2026\nSales: GH₵ 60.00 (3 sales)\nCash: GH₵ 40.00\nMoMo: GH₵ 20.00\nExpenses: GH₵ 5.00\nNet profit: GH₵ 25.00\nBest seller: Cream\nTo restock: 2 items');
  });
  it('knows when evening starts and ends', () => {
    expect(evening(at(17))).toEqual({ dark: false, nextChange: new Date(2026, 11, 24, 18, 0, 1) });
    expect(evening(at(23))).toEqual({ dark: true, nextChange: new Date(2026, 11, 25, 6, 0, 1) });
    expect(evening(at(2))).toEqual({ dark: true, nextChange: new Date(2026, 11, 24, 6, 0, 1) });
  });
});

describe('moving from version 2', () => {
  const V2 = {
    products: 'id, status, categoryId, brandId', variants: 'id, productId, barcode', categories: 'id', brands: 'id', photos: 'id',
    batches: 'id, variantId, productId, expiresOn', stockMoves: 'id, variantId, productId, day', sales: 'id, day, customerId',
    saleItems: 'id, saleId, productId, variantId, day', moneyMoves: 'id, day, refId', auditLog: 'id', settings: 'key', snapshots: 'day',
    expenses: 'id, day', suppliers: 'id', purchases: 'id, supplierId, productId, variantId', supplierPayments: 'id, supplierId, purchaseId',
    customers: 'id', creditEntries: 'id, customerId, saleId, day', bundles: 'id',
  };
  it('keeps every record, makes a safety copy, and can close the day', async () => {
    const old = new Dexie('phone2');
    old.version(2).stores(V2);
    const money = { id: 'm', day: TODAY, at: at(9).getTime(), method: 'cash', amount: 2000, kind: 'sale', refId: 's' };
    await old.table('moneyMoves').add(money);
    await old.table('customers').add({ id: 'c', name: 'Ama' });
    await old.table('photos').add({ id: 'p', dataUrl: 'data:,x' });
    old.close();
    const now = new ShopDB('phone2');
    expect(await now.moneyMoves.where('at').above(0).toArray()).toEqual([money]);
    expect([await now.customers.count(), await now.photos.count(), await now.dayCloses.count()]).toEqual([1, 1, 0]);
    const copy = await readSnapshot((await now.snapshots.get('before-update'))!);
    expect(copy.data.customers).toHaveLength(1);
    expect(copy.photosIncluded).toBe(false);
    now.close();
  });
  it('restores a version 2 backup file', async () => {
    await add();
    const file = JSON.parse(await makeBackup());
    delete file.data.dayCloses;
    file.schemaVersion = 2;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(file.data)));
    file.checksum = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
    await restoreBackup(await readBackup(JSON.stringify(file)));
    expect(await db.products.count()).toBe(1);
  });
});
