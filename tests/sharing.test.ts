// Several pretend phones, each with its own database and its own copy of the app, sharing one shop.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import Dexie from 'dexie';
import { describe, expect, it, vi } from 'vitest';
import type { Group, Role } from '../src/db/recorder';
import type { SaleInput } from '../src/db/ops';

const DAY = '2026-12-24';
const at = (minute: number) => new Date(2026, 11, 24, 9, minute);

async function newPhone(name: string) {
  vi.resetModules();
  Dexie.dependencies.indexedDB = new IDBFactory();
  const [schema, ops, ledger, closing, queries, backup, sharing, recorder] = await Promise.all([
    import('../src/db/schema'), import('../src/db/ops'), import('../src/db/ledger'), import('../src/db/closing'),
    import('../src/db/queries'), import('../src/db/backup'), import('../src/db/sharing'), import('../src/db/recorder'),
  ]);
  await schema.db.open();
  return { name, db: schema.db, ops, ledger, closing, queries, backup, sharing, tables: recorder.SHARED_TABLES, role: 'owner' as Role, seen: 0 };
}
type Phone = Awaited<ReturnType<typeof newPhone>>;
const wire = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Stands in for the online service: keeps every change in the order it came, and hands each phone what it missed. */
class Service {
  log: Group[] = [];
  async sync(p: Phone) {
    const mine = await p.sharing.waitingGroups();
    this.log.push(...wire(mine));
    await p.sharing.markSent(mine.map((g) => g.t));
    const news = this.log.slice(p.seen).flatMap((g) => (p.role === 'helper' ? p.sharing.forHelper(g) ?? [] : g));
    p.seen = this.log.length;
    await p.sharing.mergeGroups(wire(news));
  }
  async settle(phones: Phone[]) {
    for (let i = 0; i < 4; i++) for (const p of phones) await this.sync(p);
    for (const p of phones) expect(await p.sharing.waitingGroups()).toEqual([]);
  }
  async join(owner: Phone, p: Phone, role: Role, tag: string) {
    await this.sync(owner);
    p.role = role;
    p.seen = this.log.length;
    await p.sharing.joinShop(wire(await owner.sharing.shopState(role)), { tag, role });
  }
}

async function shop(...roles: Role[]) {
  const service = new Service();
  const owner = await newPhone('owner');
  await owner.sharing.startSharing();
  const productId = await owner.ops.addProduct({
    name: 'Cream', brandId: '', categoryId: '', simple: true, supplierId: '', pay: 'other',
    variants: [{ label: '', sellPrice: 2000, cost: 1000, qty: 10, expiresOn: '', reorderAt: 2, barcode: '' }],
  }, at(0));
  const cream = (await owner.db.variants.toArray())[0]!.id;
  const phones = [owner];
  for (const [i, role] of roles.entries()) {
    const p = await newPhone(role);
    await service.join(owner, p, role, 'ABCDE'[i]!);
    phones.push(p);
  }
  return { service, owner, productId, cream, phones, others: phones.slice(1) };
}
let n = 0;
const sell = (p: Phone, variantId: string, qty: number, minute = 1, more: Partial<SaleInput> = {}) =>
  p.ops.recordSale({ id: `sale${++n}`, lines: [{ variantId, qty, unitPrice: 2000 }], cash: qty * 2000, momo: 0, ...more }, at(minute));
const item = async (p: Phone, saleId: string) => (await p.db.saleItems.where('saleId').equals(saleId).first())!;
const stock = async (p: Phone, id: string) => (await p.db.variants.get(id))!.stock;
const box = async (p: Phone) => (await p.db.moneyMoves.toArray()).reduce((s, m) => s + m.amount, 0);
/** Every shared record on this phone, in a fixed order. */
async function records(p: Phone) {
  const out: Record<string, unknown[]> = {};
  const sorted = (r: object) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
  for (const t of p.tables) if (t !== 'settings') out[t] = (await p.db.table(t).toArray()).map(sorted);
  const { shopName, currency, expiryNear, expiryFar } = await p.ops.getSettings();
  return { ...out, settings: [{ shopName, currency, expiryNear, expiryFar }], trip: await p.ledger.getTrip() };
}
async function allSame(phones: Phone[]) {
  const [first, ...rest] = phones.filter((p) => p.role !== 'helper');
  const want = await records(first!);
  for (const p of rest) expect(await records(p)).toEqual(want);
  for (const h of phones.filter((p) => p.role === 'helper'))
    for (const v of await first!.db.variants.toArray())
      expect(await h.db.variants.get(v.id)).toMatchObject({ stock: v.stock, oversold: v.oversold, sellPrice: v.sellPrice, soldCount: v.soldCount, status: v.status });
}

describe('one shop on several phones', () => {
  it('a sale on the helper phone counts once everywhere, with its cost and profit', async () => {
    const { service, owner, cream, phones, others: [helper, family] } = await shop('helper', 'family');
    const a = await sell(helper!, cream, 3, 1);
    const b = await sell(owner, cream, 2, 2);
    await service.settle(phones);
    await allSame(phones);
    for (const p of phones) expect(await stock(p, cream)).toBe(5);
    for (const p of [owner, family!])
      expect(await p.queries.periodTotals(DAY, DAY)).toMatchObject({ sales: 10000, cost: 5000, grossProfit: 5000, cash: 10000, count: 2, units: 5 });
    expect([a, b].map(owner.ops.saleNumber)).toEqual(['A1', '1']);
  });

  it('receiving the same change again changes nothing', async () => {
    const { service, owner, cream, phones, others: [family] } = await shop('family');
    const s = await sell(owner, cream, 2);
    await owner.ops.returnItem((await item(owner, s.id)).id, 1, 'cash', 'good', at(2));
    await service.settle(phones);
    const before = await records(family!);
    for (let i = 0; i < 3; i++) await family!.sharing.mergeGroups(wire(service.log));
    expect(await records(family!)).toEqual(before);
    expect(await stock(family!, cream)).toBe(9);
  });

  it('two phones selling the last ones offline keep both sales and ask for a count', async () => {
    const { service, owner, cream, phones, others: [helper] } = await shop('helper', 'family');
    await sell(owner, cream, 8, 1);
    await sell(helper!, cream, 5, 2);
    await service.settle(phones);
    await allSame(phones);
    expect(await owner.db.variants.get(cream)).toMatchObject({ stock: 0, oversold: 3 });
    expect(owner.queries.isLow((await owner.db.variants.get(cream))!)).toBe(true);
    expect((await owner.queries.periodTotals(DAY, DAY)).sales).toBe(26000);
    await owner.ops.correctCount(cream, 4, '', at(5));
    await service.settle(phones);
    await allSame(phones);
    expect(await helper!.db.variants.get(cream)).toMatchObject({ stock: 4, oversold: 0 });
  });

  it('a sale cancelled on two phones at once is cancelled once', async () => {
    const { service, owner, cream, phones, others: [second] } = await shop('owner');
    const s = await sell(owner, cream, 4);
    await service.settle(phones);
    await owner.ops.voidSale(s.id, at(3));
    await second!.ops.voidSale(s.id, at(4));
    await service.settle(phones);
    await allSame(phones);
    expect([await stock(owner, cream), await box(owner)]).toEqual([10, 0]);
  });

  it('cancelled on one phone and returned on another: the stock and the money go back once', async () => {
    const { service, owner, cream, phones, others: [helper, family] } = await shop('helper', 'family');
    const ama = await owner.ledger.saveCustomer({ ...owner.ledger.BLANK_CUSTOMER, name: 'Ama' });
    await service.settle(phones);
    const s = await sell(helper!, cream, 4, 1, { cash: 3000, credit: 5000, customerId: ama });
    await service.settle(phones);
    await owner.ops.returnItem((await item(owner, s.id)).id, 3, 'cash', 'damaged', at(2));
    await helper!.ops.voidSale(s.id, at(3));
    await service.settle(phones);
    await allSame(phones);
    expect([await stock(owner, cream), await box(owner), await owner.ops.owedBy(ama)]).toEqual([10, 0, 0]);
    expect(await family!.queries.periodTotals(DAY, DAY)).toMatchObject({ sales: 0, cost: 0, losses: 0, cash: 0, units: 0 });
    expect((await family!.queries.customerRows(DAY))[0]!.debts).toEqual([]);
  });

  it('the same return written down on two phones counts once', async () => {
    const { service, owner, cream, phones, others: [second] } = await shop('owner', 'family');
    const s = await sell(owner, cream, 2);
    await service.settle(phones);
    const id = (await item(owner, s.id)).id;
    await owner.ops.returnItem(id, 2, 'cash', 'good', at(2));
    await second!.ops.returnItem(id, 2, 'cash', 'good', at(3));
    await service.settle(phones);
    await allSame(phones);
    expect([await stock(owner, cream), await box(owner), (await owner.db.saleItems.get(id))!.returnedQty]).toEqual([10, 0, 2]);
  });

  it('changes to different details are both kept, and the last change to the same one wins', async () => {
    const { service, owner, productId, cream, phones, others: [second] } = await shop('owner');
    await owner.ops.setPrice(cream, 2500);
    await second!.ops.setShelf({ productId }, 'archived');
    await service.settle(phones);
    expect([(await second!.db.variants.get(cream))!.sellPrice, (await owner.db.products.get(productId))!.status]).toEqual([2500, 'archived']);
    await second!.ops.setPrice(cream, 2600);
    await new Promise((r) => setTimeout(r, 3));
    await owner.ops.setPrice(cream, 2700);
    await service.settle(phones);
    await allSame(phones);
    expect((await second!.db.variants.get(cream))!.sellPrice).toBe(2700);
  });

  it('erasing a product on one phone keeps a sale made on another', async () => {
    const { service, owner, productId, cream, phones, others: [second] } = await shop('owner');
    await sell(second!, cream, 1);
    await owner.ops.deleteForever({ productId });
    await service.settle(phones);
    await allSame(phones);
    expect(await owner.db.products.count()).toBe(0);
    expect(await owner.queries.periodTotals(DAY, DAY)).toMatchObject({ sales: 2000, cost: 1000, cash: 2000 });
  });

  it('a customer deleted on one phone comes back if another phone gave them credit', async () => {
    const { service, owner, cream, phones, others: [second] } = await shop('owner', 'family');
    const ama = await owner.ledger.saveCustomer({ ...owner.ledger.BLANK_CUSTOMER, name: 'Ama', phone: '020' });
    await service.settle(phones);
    await owner.ledger.deleteCustomer(ama);
    await sell(second!, cream, 1, 1, { cash: 0, credit: 2000, customerId: ama });
    await service.settle(phones);
    await allSame(phones);
    expect((await owner.queries.customerRows(DAY))[0]).toMatchObject({ customer: { name: 'Ama', phone: '020' }, owes: 2000 });
  });

  it('the same category typed on two phones becomes one', async () => {
    const { service, owner, phones, others: [second] } = await shop('owner');
    const add = async (p: Phone, name: string) => p.ops.addProduct({
      name, brandId: '', categoryId: await p.ops.saveNamed('categories', 'Soap'), simple: true, supplierId: '', pay: 'other',
      variants: [{ label: '', sellPrice: 500, cost: 300, qty: 1, expiresOn: '', reorderAt: 0, barcode: '' }],
    }, at(1));
    await add(owner, 'Dove');
    await add(second!, 'Key');
    await service.settle(phones);
    await allSame(phones);
    const [soap, ...more] = await owner.db.categories.toArray();
    expect(more).toEqual([]);
    expect(await second!.db.products.where('categoryId').equals(soap!.id).count()).toBe(2);
  });

  it('settings of the shop are shared, but the look of each phone is not', async () => {
    const { service, owner, phones, others: [family] } = await shop('family');
    await owner.ops.saveSettings({ shopName: 'Glow', theme: 'dark' });
    await family!.db.settings.put({ key: 'lock', value: { salt: 'x' } });
    await service.settle(phones);
    expect(await family!.ops.getSettings()).toMatchObject({ shopName: 'Glow', theme: 'light', onboarded: true });
    expect(JSON.stringify(service.log)).not.toContain('dark');
    expect(await owner.db.settings.get('lock')).toBeUndefined();
  });

  it('a sale that arrives after the closing check belongs to that check, not the next', async () => {
    const { service, owner, cream, phones, others: [helper] } = await shop('helper');
    await sell(helper!, cream, 1, 5);
    await sell(owner, cream, 1, 6);
    await owner.closing.closeDay({ startCash: 0, countedCash: 4000, leftCash: 1000, countedMomo: null, note: '' }, at(30));
    await service.settle(phones);
    const [close] = await owner.db.dayCloses.toArray();
    const now = await owner.closing.recheck(close!);
    expect([now.late, owner.closing.expectedIn(now.cash)]).toEqual([true, 4000]);
    const next = await owner.closing.closingNow(at(40));
    expect(owner.closing.expectedIn(next.cash)).toBe(1000);
  });
});

describe('what each phone may do and see', () => {
  it('never sends costs, suppliers or debts to a helper phone', async () => {
    const service = new Service();
    const owner = await newPhone('owner');
    await owner.sharing.startSharing();
    const COST = 987_654;
    const make = async (name: string) => {
      const supplierId = await owner.ledger.saveSupplier({ name: `Makola${name}`, phone: '0209999', note: '' });
      await owner.ops.addProduct({
        name, brandId: '', categoryId: '', simple: true, supplierId, pay: 'owe',
        variants: [{ label: '', sellPrice: 2_000_000, cost: COST, qty: 7, expiresOn: '', reorderAt: 2, barcode: '' }],
      }, at(0));
      const v = (await owner.db.variants.toArray()).at(-1)!;
      const ama = await owner.ledger.saveCustomer({ ...owner.ledger.BLANK_CUSTOMER, name: `Ama${name}`, phone: '0208888', note: 'private' });
      const s = await owner.ops.recordSale({ id: `x${name}`, lines: [{ variantId: v.id, qty: 1, unitPrice: 2_000_000 }], cash: 0, momo: 0, credit: 2_000_000, customerId: ama }, at(1));
      await owner.ops.returnItem((await item(owner, s.id)).id, 1, 'cash', 'damaged', at(2));
      await owner.ops.restock(v.id, { qty: 1, unitCost: COST, supplierId, pay: 'cash', boughtOn: DAY, expiresOn: '' }, at(2));
      await owner.ledger.addExpense({ day: DAY, category: 'Rent', amount: 777_111, method: 'cash', note: '' }, at(3));
      return v.id;
    };
    await make('One');
    const helper = await newPhone('helper');
    await service.join(owner, helper, 'helper', 'A');
    const two = await make('Two');
    await service.settle([owner, helper]);
    await helper.ops.recordSale({ id: 'h', lines: [{ variantId: two, qty: 2, unitPrice: 2_000_000 }], cash: 4_000_000, momo: 0 }, at(9));
    await service.settle([owner, helper]);
    expect((await owner.db.sales.get('h'))!.cost).toBe(2 * COST);
    const everything = JSON.stringify(await Promise.all(helper.db.tables.map((t) => t.toArray())));
    for (const secret of [String(COST), String(2 * COST), '777111', 'Makola', '0208888', '0209999', 'private']) expect(everything).not.toContain(secret);
    expect(everything).toContain('AmaTwo');
    for (const t of ['suppliers', 'purchases', 'supplierPayments', 'expenses', 'dayCloses']) expect(await helper.db.table(t).count()).toBe(0);
  });

  it('a helper phone can sell and cancel, but nothing else is saved', async () => {
    const { service, owner, productId, cream, phones, others: [helper] } = await shop('helper');
    const h = helper!;
    const before = await records(h);
    const no = 'Only the owner can change this.';
    await expect(h.ops.setPrice(cream, 1)).rejects.toThrow(no);
    await expect(h.ops.removeStock(cream, 'personal', 1, '', at(1))).rejects.toThrow(no);
    await expect(h.ops.setShelf({ productId }, 'archived')).rejects.toThrow(no);
    await expect(h.ops.deleteForever({ productId })).rejects.toThrow(no);
    await expect(h.ledger.addExpense({ day: DAY, category: 'Rent', amount: 1, method: 'cash', note: '' }, at(1))).rejects.toThrow(no);
    expect(await records(h)).toEqual(before);
    const s = await sell(h, cream, 12, 1, { confirmed: true });
    await h.ops.voidSale(s.id, at(2));
    await service.settle(phones);
    await allSame(phones);
    expect(await owner.queries.periodTotals(DAY, DAY)).toMatchObject({ sales: 0, cash: 0 });
  });

  it('refuses a change that a helper phone should not have sent', async () => {
    const { owner, cream } = await shop();
    const t = 'zzzzzzzzz-000-bad';
    await owner.sharing.mergeGroups([
      { t, helper: true, edits: [{ k: 'set', table: 'variants', id: cream, f: { sellPrice: 1 } }] },
      { t, helper: true, edits: [{ k: 'del', table: 'variants', id: cream }] },
    ]);
    expect((await owner.db.variants.get(cream))!.sellPrice).toBe(2000);
  });

  it('a family phone can look at everything but change nothing', async () => {
    const { cream, owner, others: [family] } = await shop('family');
    await expect(sell(family!, cream, 1)).rejects.toThrow('not change it');
    await expect(family!.ops.setPrice(cream, 1)).rejects.toThrow('not change it');
    await family!.ops.saveSettings({ theme: 'dark' });
    expect(await family!.queries.shelfValue()).toEqual(await owner.queries.shelfValue());
    expect(await family!.sharing.waitingGroups()).toEqual([]);
  });
});

describe('starting and joining', () => {
  it('a phone that is not sharing writes nothing extra', async () => {
    const p = await newPhone('alone');
    await p.ledger.saveCustomer({ ...p.ledger.BLANK_CUSTOMER, name: 'Ama' });
    expect([await p.db.changes.count(), await p.db.stamps.count(), await p.sharing.getMe()]).toEqual([0, 0, null]);
  });

  it('a joining phone gives up its own records after a safety copy, and cannot restore over the shop', async () => {
    const { service, owner, cream } = await shop();
    await sell(owner, cream, 1);
    const p = await newPhone('joining');
    await p.ledger.saveCustomer({ ...p.ledger.BLANK_CUSTOMER, name: 'Old friend' });
    const file = await p.backup.readBackup(await p.backup.makeBackup());
    await service.join(owner, p, 'family', 'A');
    await allSame([owner, p]);
    const copy = await p.backup.readSnapshot((await p.db.snapshots.get('before-joining'))!);
    expect(copy.data.customers).toHaveLength(1);
    await expect(p.backup.restoreBackup(file)).rejects.toThrow('shares its shop');
    expect(await p.db.customers.count()).toBe(0);
  });

  it('a failed change is not shared', async () => {
    const { service, owner, cream } = await shop();
    await service.sync(owner);
    await expect(sell(owner, cream, 11)).rejects.toThrow('check the stock');
    expect(await owner.sharing.waitingGroups()).toEqual([]);
  });
});

describe('weeks of mixed work, partly without internet', () => {
  /** The same "random" choices every time, so a failure can be repeated. */
  const dice = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // SEEDS=9-40 runs other mixes.
  const [low, high] = (process.env.SEEDS ?? '1-8').split('-').map(Number);
  it.each(Array.from({ length: high! - low! + 1 }, (_, i) => low! + i))('every phone ends the same and nothing is lost or counted twice (%i)', async (seed) => {
    const { service, owner, phones, others: [second, helper, helper2, family] } = await shop('owner', 'helper', 'helper', 'family');
    const roll = dice(seed);
    const int = (max: number) => Math.floor(roll() * max);
    const pick = <T>(list: T[]): T | undefined => list[int(list.length)];
    const first = wire(await owner.sharing.shopState('family'));
    const start = service.log.length;
    const made = new Set<string>();
    let minute = 1;
    let done = 0;
    const acts: ((p: Phone) => Promise<unknown>)[] = [
      ...Array<(p: Phone) => Promise<unknown>>(6).fill(async (p) => {
        const v = pick(await p.db.variants.toArray());
        if (!v) return;
        const qty = 1 + int(4);
        const total = qty * v.sellPrice;
        const customer = roll() < 0.4 ? pick(await p.db.customers.toArray()) : undefined;
        const credit = customer ? int(total + 1) : 0;
        const momo = int(total - credit + 1);
        const id = `r${seed}-${++n}`;
        const lines = [{ variantId: v.id, qty, unitPrice: v.sellPrice }];
        await p.ops.recordSale({ id, lines, cash: total - credit - momo, momo, credit, customerId: customer?.id ?? '', confirmed: true }, at(++minute));
        made.add(id);
      }),
      async (p) => p.ops.voidSale(pick(await p.db.sales.toArray())?.id ?? '', at(++minute)),
      async (p) => p.ledger.saveCustomer({ ...p.ledger.BLANK_CUSTOMER, name: `C${int(6)}` }),
      async (p) => p.ops.returnItem(pick(await p.db.saleItems.toArray())?.id ?? '', 1 + int(2), 'cash', roll() < 0.5 ? 'good' : 'damaged', at(++minute)),
      async (p) => p.ops.setPrice(pick(await p.db.variants.toArray())?.id ?? '', 100 + int(5000)),
      async (p) => p.ops.restock(pick(await p.db.variants.toArray())?.id ?? '', { qty: 1 + int(9), unitCost: 50 + int(900), supplierId: '', pay: 'cash', boughtOn: DAY, expiresOn: '' }, at(++minute)),
      async (p) => p.ops.addProduct({
        name: `P${++n}`, brandId: await p.ops.saveNamed('brands', `B${int(3)}`), categoryId: '', simple: true, supplierId: '', pay: 'other',
        variants: [{ label: '', sellPrice: 500 + int(900), cost: 300, qty: int(8), expiresOn: '', reorderAt: 1, barcode: '' }],
      }, at(++minute)),
      async (p) => p.ops.correctCount(pick(await p.db.variants.toArray())?.id ?? '', int(12), '', at(++minute)),
      async (p) => p.ops.removeStock(pick(await p.db.variants.toArray())?.id ?? '', 'tester', 1, '', at(++minute)),
      async (p) => p.ledger.payCustomerCredit(pick(await p.db.customers.toArray())?.id ?? '', 1 + int(400), 'momo', '', at(++minute)),
      async (p) => p.ledger.deleteCreditPayment(pick(await p.db.creditEntries.filter((e) => e.kind === 'payment').toArray())?.id ?? ''),
      async (p) => p.ledger.deleteCustomer(pick(await p.db.customers.toArray())?.id ?? ''),
      async (p) => p.ledger.addExpense({ day: DAY, category: 'Bags', amount: 1 + int(300), method: 'cash', note: '' }, at(++minute)),
      async (p) => p.ledger.deleteExpense(pick(await p.db.expenses.toArray())?.id ?? ''),
      async (p) => p.ops.updateBatch(pick(await p.db.batches.toArray())?.id ?? '', { unitCost: 50 + int(900), expiresOn: '', supplierId: '' }),
      async (p) => {
        const productId = pick(await p.db.products.toArray())?.id ?? '';
        await p.ops.setShelf({ productId }, 'archived');
        if (roll() < 0.3) await p.ops.purge({ productId });
      },
    ];
    for (let i = 0; i < 140; i++) {
      const p = pick([owner, owner, second!, helper!, helper2!])!;
      try {
        await pick(acts)!(p);
        done++;
      } catch (e) {
        // Refusals in plain words are part of normal use. Anything else is a real fault.
        if (!(e instanceof p.ops.ShopError)) throw e;
      }
      if (roll() < 0.15) await service.sync(pick(phones)!);
    }
    expect(done).toBeGreaterThan(60);
    await service.settle(phones);
    await allSame(phones);

    // Nothing lost, nothing twice.
    const sales = await owner.db.sales.toArray();
    expect(new Set(sales.filter((s) => s.kind === 'sale').map((s) => s.id))).toEqual(made);
    // The money that moved is the money the records explain.
    const live = sales.filter((s) => s.status === 'done').reduce((s, x) => s + x.cash + x.momo, 0);
    const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((s, x) => s + f(x), 0);
    const paid = -sum(await owner.db.creditEntries.filter((e) => e.kind === 'payment').toArray(), (e) => e.amount);
    const spent = sum(await owner.db.expenses.toArray(), (e) => e.amount) + sum(await owner.db.supplierPayments.filter((p) => p.method !== 'other').toArray(), (p) => p.amount);
    expect(await box(owner)).toBe(live + paid - spent);
    // What customers owe is what the live sales say, less what they paid.
    expect(sum(await owner.db.creditEntries.toArray(), (e) => e.amount)).toBe(sum(sales.filter((s) => s.status === 'done'), (s) => s.credit) - paid);
    // Costs are complete, and each sale is the sum of its items.
    for (const s of sales) {
      const items = await owner.db.saleItems.where('saleId').equals(s.id).toArray();
      expect(sum(items, (i) => i.cost)).toBe(s.cost);
      for (const i of items) {
        expect(sum(i.allocations, (a) => a.qty * a.unitCost)).toBe(Math.abs(i.cost));
        expect(i.returnedQty).toBeLessThanOrEqual(Math.max(0, i.qty));
        expect(i.status).toBe(s.status);
      }
    }
    // Stock is what came in less what went out.
    for (const v of await owner.db.variants.toArray())
      expect(v.stock - v.oversold).toBe(sum(await owner.db.stockMoves.where('variantId').equals(v.id).toArray(), (m) => m.qty));

    // A family phone that gets everything in the wrong order, and twice, still ends up the same.
    const mixed = service.log.slice(start).flatMap((g) => [g, g]).map((g) => ({ g, r: roll() })).sort((a, b) => a.r - b.r).map((x) => x.g);
    const late = await newPhone('late');
    late.role = 'family';
    await late.sharing.joinShop(first, { tag: 'Z', role: 'family' });
    while (mixed.length) await late.sharing.mergeGroups(wire(mixed.splice(0, 1 + int(20))));
    await allSame([owner, late]);
    // And so does a phone that joins at the very end.
    const last = await newPhone('last');
    await service.join(owner, last, 'family', 'Y');
    await allSame([owner, last]);
    expect(family!.role).toBe('family');
  }, 60_000);
});

describe('moving from version 3', () => {
  const V3 = {
    products: 'id, status, categoryId, brandId', variants: 'id, productId, barcode', categories: 'id', brands: 'id', photos: 'id',
    batches: 'id, variantId, productId, expiresOn', stockMoves: 'id, variantId, productId, day', sales: 'id, day, customerId',
    saleItems: 'id, saleId, productId, variantId, day', moneyMoves: 'id, day, refId, at', auditLog: 'id', settings: 'key', snapshots: 'day',
    expenses: 'id, day', suppliers: 'id', purchases: 'id, supplierId, productId, variantId', supplierPayments: 'id, supplierId, purchaseId',
    customers: 'id', creditEntries: 'id, customerId, saleId, day', bundles: 'id', dayCloses: 'id, at',
  };
  it('keeps every record, stock count and total, makes a safety copy, and can then be shared', async () => {
    const maker = await newPhone('maker');
    const productId = await maker.ops.addProduct({
      name: 'Cream', brandId: '', categoryId: '', simple: true, supplierId: '', pay: 'cash', photo: 'data:,x',
      variants: [{ label: '', sellPrice: 2000, cost: 1000, qty: 10, expiresOn: '', reorderAt: 2, barcode: '' }],
    }, at(0));
    const v = (await maker.db.variants.toArray())[0]!.id;
    const s = await sell(maker, v, 4);
    await maker.ops.returnItem((await item(maker, s.id)).id, 1, 'cash', 'good', at(2));
    const totals = await maker.queries.periodTotals(DAY, DAY);
    // Take away everything version 4 added, and one movement, as if an old record were incomplete.
    const drop = (row: Record<string, unknown>, ...names: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !names.includes(k)));
    const old: Record<string, unknown[]> = {};
    for (const t of Object.keys(V3)) old[t] = await maker.db.table(t).toArray();
    old.variants = old.variants!.map((r) => drop(r as never, 'oversold'));
    old.sales = old.sales!.map((r) => drop(r as never, 'by'));
    old.saleItems = old.saleItems!.map((r) => drop(r as never, 'refItemId'));
    old.stockMoves = old.stockMoves!.filter((m) => (m as { kind: string }).kind !== 'bought');
    old.bundles = [{ id: 'g', name: 'Set', price: 1, parts: [], soldCount: 3, createdAt: 1 }];

    vi.resetModules();
    Dexie.dependencies.indexedDB = new IDBFactory();
    const v3 = new Dexie('cosmetics-shop');
    v3.version(3).stores(V3);
    for (const [t, rows] of Object.entries(old)) await v3.table(t).bulkAdd(rows);
    v3.close();
    const [schema, ops, queries, backup, sharing] = await Promise.all([
      import('../src/db/schema'), import('../src/db/ops'), import('../src/db/queries'), import('../src/db/backup'), import('../src/db/sharing'),
    ]);
    const { db } = schema;
    expect(await queries.periodTotals(DAY, DAY)).toEqual(totals);
    expect([(await db.variants.get(v))!.stock, await db.photos.count(), await db.changes.count()]).toEqual([7, 1, 0]);
    expect(await db.bundles.get('g')).not.toHaveProperty('soldCount');
    expect((await backup.readSnapshot((await db.snapshots.get('before-update'))!)).data.sales).toHaveLength(2);
    await sharing.startSharing();
    expect(await db.variants.get(v)).toMatchObject({ stock: 7, oversold: 0 });
    const bought = (await db.saleItems.toArray()).find((i) => i.qty > 0)!;
    expect((await db.saleItems.where('refItemId').equals(bought.id).toArray()).map((i) => i.qty)).toEqual([-1]);
    await ops.returnItem(bought.id, 3, 'cash', 'good', at(9));
    expect((await db.variants.get(v))!.stock).toBe(10);
    expect(await db.products.get(productId)).toBeTruthy();
  });
});
