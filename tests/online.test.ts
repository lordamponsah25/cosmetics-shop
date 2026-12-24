// Pretend phones sharing one shop through the real service code, with lost messages and dishonest callers.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import Dexie from 'dexie';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Refusal, Store } from '../server/src/store';
import type { Role } from '../src/db/recorder';

const DAY = '2026-12-24';
const at = (minute: number) => new Date(2026, 11, 24, 9, minute);
const SETUP = 'our-word';
type Body = Record<string, unknown>;

class Service {
  file = new DatabaseSync(':memory:');
  store = new Store({
    all: (q, ...v) => this.file.prepare(q).all(...v) as never,
    together: (work) => {
      this.file.exec('BEGIN');
      try {
        const out = work();
        this.file.exec('COMMIT');
        return out;
      } catch (e) {
        this.file.exec('ROLLBACK');
        throw e;
      }
    },
  }, SETUP);
  later = 0;
  /** every message that went in or out */
  wire: { body: Body; answer: string }[] = [];
  /** may change an answer, or lose it */
  meddle: (body: Body, answer: Body) => Body = (_, a) => a;
  before: (body: Body) => void = () => {};
  post(body: Body): Body {
    try {
      const hash = createHash('sha256').update(String(body.token ?? '')).digest('base64');
      return { ok: this.store.handle(body, hash, Date.now() + this.later).answer };
    } catch (e) {
      if (e instanceof Refusal) return { no: e.code, note: e.note };
      throw e;
    }
  }
  fetch = async (_: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body;
    this.before(body);
    const text = JSON.stringify(this.meddle(body, this.post(body)));
    this.wire.push({ body, answer: text });
    return { json: async () => JSON.parse(text) as unknown };
  };
  rows = (q: string, ...v: string[]) => this.file.prepare(q).all(...v) as Body[];
  everything = () => JSON.stringify(['shops', 'devices', 'changes', 'bases', 'base_parts', 'invites'].map((t) => this.rows(`SELECT * FROM ${t}`)));
}
let service: Service;
beforeEach(() => {
  service = new Service();
  vi.stubGlobal('fetch', service.fetch);
  vi.stubEnv('VITE_SHARE_URL', 'https://service.test');
});

async function newPhone(name: string) {
  vi.resetModules();
  Dexie.dependencies.indexedDB = new IDBFactory();
  const [schema, ops, ledger, queries, sharing, recorder, engine, seal, backup] = await Promise.all([
    import('../src/db/schema'), import('../src/db/ops'), import('../src/db/ledger'), import('../src/db/queries'), import('../src/db/sharing'),
    import('../src/db/recorder'), import('../src/share/engine'), import('../src/share/seal'), import('../src/db/backup'),
  ]);
  await schema.db.open();
  let status = '';
  engine.watchStatus((s) => { status = s; });
  const p = { name, db: schema.db, ops, ledger, queries, sharing, engine, seal, backup, tables: recorder.SHARED_TABLES, role: 'owner' as Role, status: () => status };
  return p;
}
type Phone = Awaited<ReturnType<typeof newPhone>>;
const goods = (name: string, over: Body = {}) => ({
  name, brandId: '', categoryId: '', simple: true, supplierId: '', pay: 'other' as const,
  variants: [{ label: '', sellPrice: 2000, cost: 1000, qty: 10, expiresOn: '', reorderAt: 2, barcode: '', ...over }],
});
async function join(owner: Phone, p: Phone, role: Role) {
  const invite = await owner.engine.invitePhone(role);
  expect(await owner.engine.whoKnocks(invite)).toBeNull();
  const asking = await p.engine.askToJoin(p.seal.showCode(invite.code).toLowerCase(), p.name);
  expect(await p.engine.isAllowed(asking)).toBe(false);
  const knock = (await owner.engine.whoKnocks(invite))!;
  expect(knock).toMatchObject({ name: p.name, check: asking.check });
  await owner.engine.letIn(invite, knock);
  expect(await p.engine.isAllowed(asking)).toBe(true);
  p.role = role;
  return p;
}
async function shop(...roles: Role[]) {
  const owner = await newPhone('Owner phone');
  await owner.ops.addProduct(goods('Cream'), at(0));
  const cream = (await owner.db.variants.toArray())[0]!.id;
  await owner.engine.openSharedShop(SETUP, owner.name);
  const phones = [owner];
  for (const role of roles) phones.push(await join(owner, await newPhone(`Kofi ${role}`), role));
  return { owner, cream, phones, others: phones.slice(1) };
}
async function settle(phones: Phone[]) {
  for (let i = 0; i < 4; i++) for (const p of phones) await p.engine.syncNow();
  for (const p of phones) expect([p.name, p.status(), await p.db.changes.count(), (await p.engine.getLink())!.unread]).toEqual([p.name, 'idle', 0, 0]);
}
let n = 0;
const sell = (p: Phone, variantId: string, qty: number, minute = 1, id = `sale${++n}`) =>
  p.ops.recordSale({ id, lines: [{ variantId, qty, unitPrice: 2000 }], cash: qty * 2000, momo: 0, confirmed: true }, at(minute));
const stock = async (p: Phone, id: string) => (await p.db.variants.get(id))?.stock;
async function records(p: Phone) {
  const sorted = (r: object) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
  const out: Record<string, unknown> = {};
  for (const t of p.tables) if (t !== 'settings') out[t] = (await p.db.table(t).toArray()).map(sorted);
  return out;
}
async function allSame(phones: Phone[]) {
  const [first, ...rest] = phones.filter((p) => p.role !== 'helper');
  const want = await records(first!);
  for (const p of rest) expect(await records(p)).toEqual(want);
  for (const h of phones.filter((p) => p.role === 'helper'))
    for (const v of await first!.db.variants.toArray()) expect(await h.db.variants.get(v.id)).toMatchObject({ stock: v.stock, sellPrice: v.sellPrice });
}

describe('sharing through the service', () => {
  it('lets phones in, and every sale reaches everyone once', async () => {
    const { owner, cream, phones, others: [helper, family] } = await shop('helper', 'family');
    await sell(helper!, cream, 3);
    await sell(owner, cream, 2);
    await settle(phones);
    await allSame(phones);
    for (const p of phones) expect(await stock(p, cream)).toBe(5);
    expect(await family!.queries.periodTotals(DAY, DAY)).toMatchObject({ sales: 10000, cost: 5000, count: 2 });
    const link = (await family!.engine.getLink())!;
    expect(link.phones.map((p) => [p.tag, p.name, p.role])).toEqual([['', 'Owner phone', 'owner'], ['A', 'Kofi helper', 'helper'], ['B', 'Kofi family', 'family']]);
    expect((await owner.db.sales.toArray()).map(owner.ops.saleNumber).sort()).toEqual(['1', 'A1']);
  });

  it('the service cannot read anything: no names, products, prices or keys', async () => {
    const { owner, cream, phones, others: [helper] } = await shop('helper');
    await owner.ledger.saveCustomer({ ...owner.ledger.BLANK_CUSTOMER, name: 'Abena', phone: '0241234' });
    await sell(helper!, cream, 1);
    const paper = await owner.engine.newRecoveryCode();
    await settle(phones);
    const seen = service.everything() + JSON.stringify(service.wire);
    const l = (await owner.engine.getLink())!;
    for (const secret of ['Cream', 'Abena', '0241234', 'Kofi', 'Owner phone', 'sellPrice', 'moneyMoves', l.open, l.full, paper]) expect(seen).not.toContain(secret);
    // Secrets that prove who a phone is are kept only as a fingerprint.
    expect(service.everything()).not.toContain(l.token);
  });

  it('a helper phone never gets the cost key or anything with a cost in it', async () => {
    const COST = 987_654;
    const owner = await newPhone('Owner phone');
    await owner.engine.openSharedShop(SETUP, owner.name);
    await owner.ops.addProduct(goods('One', { cost: COST, sellPrice: 2_000_000 }), at(0));
    const helper = await join(owner, await newPhone('Kofi'), 'helper');
    await owner.ops.addProduct(goods('Two', { cost: COST, sellPrice: 2_000_000 }), at(0));
    await owner.ledger.addExpense({ day: DAY, category: 'Rent', amount: 777_111, method: 'cash', note: '' }, at(1));
    await settle([owner, helper]);
    const l = (await helper.engine.getLink())!;
    const full = (await owner.engine.getLink())!.full;
    expect(l.full).toBe('');
    const all = JSON.stringify(await Promise.all(helper.db.tables.map((t) => t.toArray())));
    expect(all).toContain('Two');
    for (const secret of [String(COST), '777111', full]) expect(all).not.toContain(secret);
    // Nor is it hidden in what was sent to that phone: nothing it received was sealed with the cost key.
    const sent = new Set(service.rows('SELECT full FROM changes WHERE helper = 0').map((r) => r.full));
    for (const w of service.wire.filter((x) => x.body.device === l.device && x.body.op === 'sync'))
      for (const c of (JSON.parse(w.answer) as { ok: { changes: { box: string }[] } }).ok.changes) expect(sent.has(c.box)).toBe(false);
  });

  it('sends each change once more when the answer was lost, and still counts it once', async () => {
    const { owner, cream, phones, others: [helper] } = await shop('helper');
    await sell(helper!, cream, 4);
    service.meddle = () => { throw new Error('line dropped'); };
    await helper!.engine.syncNow();
    expect([helper!.status(), await helper!.db.changes.count()]).toEqual(['offline', 4]);
    service.meddle = (_, a) => a;
    await settle(phones);
    expect([await stock(owner, cream), await owner.db.sales.count()]).toEqual([6, 1]);
  });

  it('a helper’s sale that the owner cancelled cannot be cancelled again by the helper', async () => {
    const { owner, cream, phones, others: [helper] } = await shop('helper');
    await sell(helper!, cream, 3, 1, 'twice');
    await settle(phones);
    await owner.ops.voidSale('twice', at(2));
    await settle(phones);
    expect(await stock(helper!, cream)).toBe(10);
    await expect(helper!.ops.voidSale('twice', at(3))).rejects.toThrow('already cancelled');
    await settle(phones);
    expect([await stock(owner, cream), await stock(helper!, cream)]).toEqual([10, 10]);
  });

  it('sends a big shop with photos in parts', async () => {
    const owner = await newPhone('Owner phone');
    for (const name of ['A', 'B', 'C']) await owner.ops.addProduct({ ...goods(name), photo: `data:,${name.repeat(900_000)}` }, at(0));
    await owner.engine.openSharedShop(SETUP, owner.name);
    const p = await join(owner, await newPhone('Kofi'), 'family');
    await allSame([owner, p]);
    expect(Math.max(...service.rows('SELECT MAX(LENGTH(box)) AS n FROM base_parts').map((r) => Number(r.n)))).toBeLessThan(1_800_000);
    await owner.ops.addProduct({ ...goods('D'), photo: `data:,${'D'.repeat(900_000)}` }, at(0));
    await settle([owner, p]);
    await allSame([owner, p]);
  });

  it('forgets old changes once every phone has them, and a new phone still gets everything', async () => {
    const { owner, cream, phones } = await shop('family');
    for (let i = 0; i < 6; i++) await sell(owner, cream, 1);
    await settle(phones);
    const before = service.rows('SELECT * FROM changes').length;
    owner.engine.LIMITS.renewAfter = 3;
    await owner.engine.syncNow();
    await settle(phones);
    expect(before).toBeGreaterThanOrEqual(6);
    expect(service.rows('SELECT * FROM changes').length).toBeLessThan(3);
    // With nothing new, no copy is sent again.
    const copies = service.wire.filter((w) => w.body.op === 'putBase').length;
    await settle(phones);
    expect(service.wire.filter((w) => w.body.op === 'putBase').length).toBe(copies);
    await sell(owner, cream, 1);
    const late = await join(owner, await newPhone('Late'), 'family');
    await settle([...phones, late]);
    await allSame([...phones, late]);
    expect(await stock(late, cream)).toBe(3);
  });

  it('waits instead of misreading records from a newer version of the app', async () => {
    const { owner, cream, others: [family] } = await shop('family');
    const seenBefore = (await family!.engine.getLink())!.seen;
    await sell(owner, cream, 1);
    const l = (await owner.engine.getLink())!;
    const [g] = await owner.sharing.waitingGroups();
    const box = await owner.seal.seal(l.full, { v: 99, g }, ['change', l.shop, l.device, g!.t, 'full'].join('|'));
    service.post({ op: 'sync', shop: l.shop, device: l.device, token: l.token, cursor: 0, push: [{ t: g!.t, full: box, open: '' }] });
    await family!.engine.syncNow();
    expect([family!.status(), (await family!.engine.getLink())!.seen]).toEqual(['old', seenBefore]);
  });
});

describe('who may come in', () => {
  it('needs the set-up word to start a shop', async () => {
    const p = await newPhone('Stranger');
    await expect(p.engine.openSharedShop('guess', 'X')).rejects.toThrow('set-up word');
    expect([await p.sharing.getMe(), await p.engine.getLink()]).toEqual([null, null]);
  });

  it('a code works for one phone, for ten minutes, and only after the owner says yes', async () => {
    const { owner } = await shop();
    const [a, b] = [await newPhone('A'), await newPhone('B')];
    const invite = await owner.engine.invitePhone('family');
    await expect(b.engine.askToJoin('ABCD-EFGH-JKMN', 'B')).rejects.toThrow('does not work');
    await expect(b.engine.askToJoin('ABC', 'B')).rejects.toThrow('not complete');
    const asking = await a.engine.askToJoin(invite.code, 'A');
    await expect(b.engine.askToJoin(invite.code, 'B')).rejects.toThrow('does not work');
    expect(await a.engine.isAllowed(asking)).toBe(false);
    expect(await a.sharing.getMe()).toBeNull();
    await owner.engine.sendAway(invite);
    await expect(a.engine.isAllowed(asking)).rejects.toThrow('does not work');
    const slow = await owner.engine.invitePhone('family');
    service.later = 11 * 60_000;
    await expect(a.engine.askToJoin(slow.code, 'A')).rejects.toThrow('does not work');
    expect(await owner.db.products.count()).toBe(1);
  });

  it('the service refuses what a role may not do, even if the app asked', async () => {
    const { others: [helper, family] } = await shop('helper', 'family');
    for (const p of [helper!, family!]) {
      const l = (await p.engine.getLink())!;
      const who = { shop: l.shop, device: l.device, token: l.token };
      for (const op of [{ op: 'invite', invite: 'x', role: 'owner' }, { op: 'remove', target: 'x', note: 'x' }, { op: 'setRecovery', id: 'x', box: 'x' }, { op: 'end' }, { op: 'putBase' }, { op: 'setBase', base: 'x' }, { op: 'allow' }])
        expect(service.post({ ...who, ...op })).toMatchObject({ no: 'not-allowed' });
      expect(service.post({ ...who, op: 'getBase', base: service.rows("SELECT id FROM bases WHERE kind = 'full'")[0]!.id, n: 0 })).toMatchObject({ no: 'gone' });
      expect(service.post({ ...who, token: 'guess', op: 'sync', cursor: 0 })).toMatchObject({ no: 'unknown' });
    }
    const l = (await family!.engine.getLink())!;
    expect(service.post({ op: 'sync', shop: l.shop, device: l.device, token: l.token, cursor: 0, push: [{ t: 't', full: 'x', open: '' }] })).toMatchObject({ no: 'not-allowed' });
  });

  it('a removed phone gets nothing new and loses the shop, the others go on', async () => {
    const { owner, cream, phones, others: [helper, family] } = await shop('helper', 'family');
    await sell(helper!, cream, 1);
    await settle(phones);
    const l = (await helper!.engine.getLink())!;
    await owner.engine.removePhone(l.device);
    await sell(owner, cream, 1);
    await owner.engine.syncNow();
    expect(service.post({ op: 'sync', shop: l.shop, device: l.device, token: l.token, cursor: 0 })).toMatchObject({ no: 'removed' });
    await helper!.engine.syncNow();
    expect([await helper!.db.products.count(), await helper!.db.stockMoves.count(), await helper!.db.customers.count(), await helper!.sharing.getMe(), await helper!.engine.getLink()]).toEqual([0, 0, 0, null, null]);
    expect((await helper!.db.snapshots.toCollection().primaryKeys())).toEqual(['before-joining']);
    expect((await helper!.ops.getSettings()).onboarded).toBe(false);
    await settle([owner, family!]);
    expect((await owner.engine.getLink())!.phones).toHaveLength(2);
    expect(await family!.db.sales.count()).toBe(2);
    // A phone that joins later still learns whose sales those were.
    const late = await join(owner, await newPhone('Late'), 'family');
    expect((await late.engine.getLink())!.names).toEqual({ '': 'Owner phone', A: 'Kofi helper', B: 'Kofi family', C: 'Late' });
  });

  it('a phone that leaves by itself first sends what it still has', async () => {
    const { owner, cream, others: [helper] } = await shop('helper');
    await sell(helper!, cream, 2);
    await helper!.engine.leaveShop();
    await owner.engine.syncNow();
    expect([await stock(owner, cream), await helper!.db.products.count(), (await owner.engine.getLink())!.phones.length]).toEqual([8, 0, 1]);
  });

  it('nobody is stuck if the service has lost the shop', async () => {
    const { owner, others: [family] } = await shop('family');
    service.file.exec('DELETE FROM devices');
    for (const p of [owner, family!]) {
      await p.engine.syncNow();
      expect([p.status(), await p.db.products.count()]).toEqual(['problem', 1]);
    }
    await family!.engine.leaveShop();
    await owner.engine.stopSharing();
    expect([await family!.db.products.count(), await owner.db.products.count(), await owner.sharing.getMe()]).toEqual([0, 1, null]);
  });

  it('sharing can stop only when no other phone is left, and the owner keeps every record', async () => {
    const { owner, cream, others: [family] } = await shop('family');
    await sell(owner, cream, 1);
    await expect(owner.engine.stopSharing()).rejects.toThrow('Remove the other phones');
    const before = await records(owner);
    await owner.engine.removePhone((await family!.engine.getLink())!.device);
    await owner.engine.stopSharing();
    expect(await records(owner)).toEqual(before);
    expect([await owner.sharing.getMe(), service.rows('SELECT * FROM changes').length, service.rows('SELECT * FROM base_parts').length]).toEqual([null, 0, 0]);
    // The removed phone still hears about it.
    await family!.engine.syncNow();
    expect(await family!.db.products.count()).toBe(0);
    await sell(owner, cream, 1);
    expect(await owner.db.changes.count()).toBe(0);
  });
});

describe('when the owner’s phone is lost', () => {
  it('the paper code brings everything back, and the lost phone can be removed', async () => {
    const { owner, cream, phones, others: [helper] } = await shop('helper', 'family');
    const old = await owner.engine.newRecoveryCode();
    const code = await owner.engine.newRecoveryCode();
    await sell(owner, cream, 1);
    await sell(helper!, cream, 2);
    await settle(phones);
    const before = await records(owner);
    const fresh = await newPhone('New phone');
    await expect(fresh.engine.recoverShop(old, 'New phone')).rejects.toThrow('does not work');
    await fresh.engine.recoverShop(fresh.seal.showCode(code), 'New phone');
    expect(await records(fresh)).toEqual(before);
    expect((await fresh.sharing.getMe())!).toMatchObject({ role: 'owner', tag: 'C' });
    await fresh.engine.removePhone((await owner.engine.getLink())!.device);
    await owner.engine.syncNow();
    expect(await owner.db.products.count()).toBe(0);
    await sell(fresh, cream, 1);
    await settle([fresh, ...phones.slice(1)]);
    await allSame([fresh, ...phones.slice(1)]);
    expect(await stock(fresh, cream)).toBe(6);
  });
});

describe('if the service, or a phone, is dishonest', () => {
  it('a false "you were removed" does not empty the phone', async () => {
    const { owner } = await shop();
    service.meddle = (b, a) => (b.op === 'sync' ? { no: 'removed', note: 'bm90IHRoZSByZWFsIG5vdGU=' } : a);
    await owner.engine.syncNow();
    expect([owner.status(), await owner.db.products.count()]).toEqual(['problem', 1]);
    // Nor does a real note that was meant for another phone.
    const l = (await owner.engine.getLink())!;
    const note = await owner.seal.seal(l.open, 'other', ['removed', l.shop, 'other'].join('|'));
    service.meddle = (b, a) => (b.op === 'sync' ? { no: 'removed', note } : a);
    await owner.engine.syncNow();
    expect(await owner.db.products.count()).toBe(1);
  });

  it('changed, swapped or falsely labelled messages are not used', async () => {
    const { owner, cream, others: [helper, family] } = await shop('helper', 'family');
    await sell(owner, cream, 1);
    await owner.engine.syncNow();
    await sell(helper!, cream, 1);
    await helper!.engine.syncNow();
    type C = { t: string; box: string; helper: boolean; device: string };
    const spoil = (change: (list: C[]) => C[]) => {
      service.meddle = (b, a) => {
        const ok = a.ok as { changes: C[] } | undefined;
        return b.op === 'sync' && ok ? { ok: { ...ok, changes: change(ok.changes) } } : a;
      };
    };
    // Sent by the helper, presented as the owner's; and the owner's put under another time.
    spoil((list) => list.map((c) => (c.helper ? { ...c, helper: false } : { ...c, t: `zzzzzzzzz-000-${c.device}` })));
    await family!.engine.syncNow();
    expect(await family!.db.sales.count()).toBe(0);
    expect((await family!.engine.getLink())!.unread).toBe(2);
  });

  it('a helper phone cannot change prices by sending its own message', async () => {
    const { owner, cream, others: [helper] } = await shop('helper');
    const l = (await helper!.engine.getLink())!;
    const t = `zzzzzzzzz-000-${l.device}`;
    const g = { t, helper: false, edits: [{ k: 'set', table: 'variants', id: cream, f: { sellPrice: 1 } }] };
    const box = await helper!.seal.seal(l.open, { v: 4, g }, ['change', l.shop, l.device, t, 'full'].join('|'));
    expect(service.post({ op: 'sync', shop: l.shop, device: l.device, token: l.token, cursor: 0, push: [{ t, full: box, open: box }] })).toHaveProperty('ok');
    await owner.engine.syncNow();
    expect((await owner.db.variants.get(cream))!.sellPrice).toBe(2000);
  });
});

describe('codes', () => {
  it('forgives small letters, spaces and look-alikes, and hides the key from the service', async () => {
    const { seal } = await newPhone('x');
    expect(seal.readCode(' abcd efgh-jkm0 ')).toBe('ABCDEFGHJKM0');
    expect(seal.readCode('OOOO-IIII-LLLL')).toBe('000011111111');
    expect(() => seal.readCode('ABCD-EFGH-JKMU')).toThrow('not complete');
    const code = seal.newCode(12);
    const [a, b] = [await seal.fromCode(code), await seal.fromCode(code)];
    expect(a).toEqual(b);
    expect(a.id).not.toBe(a.key);
    expect(new Set(Array.from({ length: 200 }, () => seal.newCode(12))).size).toBe(200);
  });
});

describe('mixed work on a bad line', () => {
  const dice = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const [low, high] = (process.env.SEEDS ?? '1-4').split('-').map(Number);
  it.each(Array.from({ length: high! - low! + 1 }, (_, i) => low! + i))('nothing is lost or doubled when a third of the messages fail (%i)', async (seed) => {
    const { owner, phones, others: [second, helper] } = await shop('owner', 'helper', 'family');
    for (const p of phones) p.engine.LIMITS.renewAfter = 15;
    const roll = dice(seed);
    const int = (max: number) => Math.floor(roll() * max);
    const pick = <T>(list: T[]): T | undefined => list[int(list.length)];
    const drop = () => { if (roll() < 0.17) throw new Error('no line'); };
    service.before = drop;
    service.meddle = (_, a) => { drop(); return a; };
    const made = new Set<string>();
    let minute = 1;
    for (let i = 0; i < 90; i++) {
      const p = pick([owner, second!, helper!])!;
      const v = pick(await p.db.variants.toArray());
      const act = int(9);
      try {
        if (act < 4 && v) {
          const id = `r${seed}-${i}`;
          await sell(p, v.id, 1 + int(3), ++minute, id);
          made.add(id);
        } else if (act === 4) await p.ops.voidSale(pick(await p.db.sales.toArray())?.id ?? '', at(++minute));
        else if (act === 5) await p.ops.addProduct(goods(`P${i}`), at(++minute));
        else if (act === 6 && v) await p.ops.restock(v.id, { qty: 1 + int(5), unitCost: 100 + int(900), supplierId: '', pay: 'cash', boughtOn: DAY, expiresOn: '' }, at(++minute));
        else if (act === 7 && v) await p.ops.correctCount(v.id, int(9), '', at(++minute));
        else await p.ops.returnItem(pick(await p.db.saleItems.toArray())?.id ?? '', 1, 'cash', 'good', at(++minute));
      } catch (e) {
        if (!(e instanceof p.ops.ShopError)) throw e;
      }
      if (roll() < 0.4) await pick(phones)!.engine.syncNow();
    }
    service.before = () => {};
    service.meddle = (_, a) => a;
    await settle(phones);
    await allSame(phones);
    const sales = await owner.db.sales.toArray();
    expect(new Set(sales.filter((s) => s.kind === 'sale').map((s) => s.id))).toEqual(made);
    for (const s of sales) expect((await owner.db.saleItems.where('saleId').equals(s.id).toArray()).reduce((t, i) => t + i.cost, 0)).toBe(s.cost);
    const last = await join(owner, await newPhone('Last'), 'family');
    await allSame([owner, last]);
  }, 60_000);
});
