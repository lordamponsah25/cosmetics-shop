import { useState } from 'preact/hooks';
import {
  ShopError, correctCount, deleteForever, fullName, hasHistory, removeStock, restock, setPrice, setShelf, updateBatch, type PayChoice,
} from '../db/ops';
import { isLow, loadCatalog, paces, searchItems, type Item } from '../db/queries';
import { sameCode } from '../domain/barcode';
import { ScanSheet } from '../ui/scanner';
import { db, type Batch, type LossKind, type MoveKind, type Variant } from '../db/schema';
import { isExpired } from '../domain/batches';
import { daysBetween, showDay, showTime } from '../domain/dates';
import { money, parseMoney, plainMoney } from '../domain/money';
import {
  Badge, Chips, DateText, Empty, Field, Icon, MoneyText, NO_CHOICE, NumberText, Photo, Search, Sheet, Text, Top, ask, attempt, go, toast, useHelper, useLive, useLookOnly, useSettings, useToday,
} from '../ui/kit';
import { SaleSheet } from './reports';
import { CostHistory, SupplierFields, supplierIdOf } from './spending';

export function ExpiryBadge({ day }: { day: string }) {
  const today = useToday();
  const { expiryNear, expiryFar } = useSettings();
  if (!day) return null;
  const left = daysBetween(today, day);
  if (left < 0) return <Badge kind="danger" icon="warn">Expired {showDay(day)}</Badge>;
  if (left <= expiryNear) return <Badge kind="danger" icon="clock">{left === 0 ? 'Expires today' : `${left} ${left === 1 ? 'day' : 'days'} left`}</Badge>;
  if (left <= expiryFar) return <Badge kind="warn" icon="clock">{left} days left</Badge>;
  return <Badge>Expires {showDay(day)}</Badge>;
}

export function StockBadge({ v }: { v: Variant }) {
  if (v.oversold > 0) return <Badge kind="danger" icon="warn">{v.stock} left, count again</Badge>;
  if (v.stock <= 0) return <Badge kind="danger" icon="warn">None left</Badge>;
  if (isLow(v)) return <Badge kind="warn" icon="warn">{v.stock} left</Badge>;
  return <Badge kind="good" icon="check">{v.stock} left</Badge>;
}

export function Stock() {
  const catalog = useLive(loadCatalog, []);
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState('all');
  const [limit, setLimit] = useState(40);
  const [scan, setScan] = useState(false);
  const noAdd = [useHelper(), useLookOnly()].includes(true);
  if (!catalog) return <main class="page" />;
  const add = !noAdd && <button class="btn main" onClick={() => go('/stock/new')}><Icon name="plus" /> Add product</button>;
  if (!catalog.items.length)
    return (
      <main class="page">
        <Top title="My Stock" />
        <Empty title="No products yet" art="jar">
          <p class="muted">Each time you buy goods, add them here with the price you paid and the price you sell for.</p>
          {add}
        </Empty>
      </main>
    );
  const [group, key] = [chip.slice(0, 2), chip.slice(2)];
  const list = searchItems(catalog.items, query).filter((i) =>
    group === 'c:' ? i.product.categoryId === key : group === 'b:' ? i.product.brandId === key : chip === 'low' ? isLow(i.variant) : true);
  return (
    <main class="page">
      <Top title="My Stock">{add}</Top>
      <Search placeholder="Find a product" onQuery={(q) => { setQuery(q); setLimit(40); }} onScan={() => setScan(true)} />
      {scan && <ScanSheet onClose={() => setScan(false)} onCode={(code) => {
        setScan(false);
        const hit = catalog.items.find((i) => i.variant.barcode && sameCode(i.variant.barcode) === sameCode(code));
        if (hit) go(`/product/${hit.product.id}`);
        else toast('No product has this barcode yet.');
      }} />}
      <Chips
        label="Filter" value={chip} onPick={(c) => { setChip(c); setLimit(40); }}
        options={[
          ['all', 'All'], ['low', 'Low stock'],
          ...catalog.categories.map((c): [string, string] => [`c:${c.id}`, c.name]),
          ...catalog.brands.map((b): [string, string] => [`b:${b.id}`, b.name]),
        ]}
      />
      {list.length === 0 ? <p class="muted">Nothing here.</p> : (
        <div class="list">
          {list.slice(0, limit).map((i) => (
            <a key={i.id} class="item" href={`#/product/${i.product.id}`}>
              <Photo id={i.product.photoId} name={i.product.name} />
              <span class="grow">
                <span class="bold">{i.product.name}</span>
                {i.variant.label && <span class="muted"> · {i.variant.label}</span>}
                <br /><span class="small muted">{money(i.variant.sellPrice)}</span>
              </span>
              <StockBadge v={i.variant} />
            </a>
          ))}
        </div>
      )}
      {list.length > limit && <button class="btn full" onClick={() => setLimit(limit + 40)}>Show more</button>}
    </main>
  );
}

/** Offers "delete" for mistakes and "take off shelf" for items with past sales. Returns true when it is gone. */
export async function takeOffShelf(target: { productId: string; variantId?: string }, name: string, stock: number): Promise<boolean> {
  const sold = await hasHistory(target);
  if (!sold) {
    const erase = await ask({
      title: `Delete ${name}?`,
      body: 'It has no past sales, so it will disappear completely. This cannot be undone.',
      yes: 'Delete forever', no: 'Keep it', danger: true,
    });
    return erase && (await attempt(() => deleteForever(target))) && (toast(`${name} deleted`), true);
  }
  const yes = await ask({
    title: `Take ${name} off the shelf?`,
    body: `${stock > 0 ? `The app still counts ${stock} in stock. ` : ''}It will leave your stock and selling screens. Past sales and profit stay the same. You can put it back later from More.`,
    yes: 'Take Off Shelf', no: 'Keep it',
  });
  if (!yes || !(await attempt(() => setShelf(target, 'archived')))) return false;
  toast(`${name} taken off the shelf`, { label: 'Undo', run: () => void attempt(() => setShelf(target, 'active')) });
  return true;
}

type Open = { kind: 'restock' | 'adjust'; variant: Variant } | { kind: 'batch'; batch: Batch } | null;

/** What a helper may see: prices, stock and expiry. */
function HelperProduct({ id }: { id: string }) {
  const data = useLive(async () => {
    const product = await db.products.get(id);
    const variants = await db.variants.where('productId').equals(id).filter((v) => v.status === 'active').toArray();
    const batches = await db.batches.where('productId').equals(id).filter((b) => b.qtyLeft > 0).sortBy('expiresOn');
    return { product, variants, batches };
  }, [id]);
  if (!data?.product) return <main class="page" />;
  const { product, variants, batches } = data;
  return (
    <main class="page">
      <Top title={product.name} back="/stock" />
      <Photo id={product.photoId} name={product.name} large />
      {variants.map((v) => (
        <section key={v.id} class="card stack">
          <div class="row"><div class="grow">{v.label && <h2>{v.label}</h2>}<div class="bold">Sells for {money(v.sellPrice)}</div></div><StockBadge v={v} /></div>
          {batches.filter((b) => b.variantId === v.id && b.expiresOn).map((b) => <div key={b.id} class="row"><span class="grow">{b.qtyLeft} of these</span><ExpiryBadge day={b.expiresOn} /></div>)}
        </section>
      ))}
    </main>
  );
}

export const ProductPage = ({ id }: { id: string }) => (useHelper() ? <HelperProduct id={id} /> : <OwnerProduct id={id} />);

/** Also the family's view, without the buttons that change something. */
function OwnerProduct({ id }: { id: string }) {
  const lookOnly = useLookOnly();
  const today = useToday();
  const [open, setOpen] = useState<Open>(null);
  const data = useLive(async () => {
    const product = await db.products.get(id);
    if (!product) return null;
    const [variants, batches, brand, category, suppliers] = await Promise.all([
      db.variants.where('productId').equals(id).filter((v) => v.status === 'active').toArray(),
      db.batches.where('productId').equals(id).filter((b) => b.qtyLeft > 0).toArray(),
      db.brands.get(product.brandId), db.categories.get(product.categoryId), db.suppliers.toArray(),
    ]);
    batches.sort((a, b) => (a.expiresOn || '9999').localeCompare(b.expiresOn || '9999') || a.boughtOn.localeCompare(b.boughtOn));
    const pace = await paces(variants.map((variant) => ({ id: variant.id, product, variant, text: '' })), today);
    return { product, variants, batches, pace, from: new Map(suppliers.map((s) => [s.id, s.name])), about: [brand?.name, category?.name].filter(Boolean).join(' · ') };
  }, [id, today]);
  if (data === undefined) return <main class="page" />;
  if (!data) return <main class="page"><Top title="Not found" back="/stock" /><p>This product is no longer here.</p></main>;
  const { product, variants, batches, pace, from, about } = data;
  const total = variants.reduce((s, v) => s + v.stock, 0);
  return (
    <main class="page">
      <Top title={product.name} back="/stock">{!lookOnly && <a class="btn" href={`#/product/${id}/edit`}>Change</a>}</Top>
      <div class="row">
        <Photo id={product.photoId} name={product.name} large />
        <div class="stack tight">
          {about && <span class="muted">{about}</span>}
          {product.status === 'archived' && <Badge kind="warn">Off the shelf</Badge>}
        </div>
      </div>
      {variants.map((v) => {
        const mine = batches.filter((b) => b.variantId === v.id);
        return (
          <section key={v.id} class="card stack">
            <div class="row">
              <div class="grow">
                {v.label && <h2>{v.label}</h2>}
                <div class="bold">Sells for {money(v.sellPrice)}</div>
                <div class="small muted">Last cost {money(v.lastCost)}</div>
                {v.stock > 0 && (pace.get(v.id)?.daysLeft ?? 999) < 90 && <div class="small muted">About {pace.get(v.id)!.daysLeft} days of stock left</div>}
              </div>
              <StockBadge v={v} />
            </div>
            {!lookOnly && <div class="row">
              <button class="btn main grow" onClick={() => setOpen({ kind: 'restock', variant: v })}><Icon name="plus" /> Restock</button>
              <button class="btn grow" onClick={() => setOpen({ kind: 'adjust', variant: v })}>Fix stock</button>
            </div>}
            {v.oversold > 0 && !lookOnly && <p class="error">Two phones sold more of this than the app had counted. Count the shelf, then use “Fix stock”.</p>}
            {mine.length > 0 && (
              <div>
                <p class="small muted">Sell oldest first:</p>
                {mine.map((b) => (
                  <button key={b.id} class="item" style={{ padding: '0.5rem 0' }} disabled={lookOnly} onClick={() => setOpen({ kind: 'batch', batch: b })}>
                    <span class="grow">
                      <span class="bold">{b.qtyLeft} left</span> <span class="small muted">of {b.qtyIn}, cost {money(b.unitCost)}</span>
                      <br /><span class="small muted">{b.origin === 'correction' ? 'Counted' : 'Bought'} {showDay(b.boughtOn)}{b.supplierId && ` from ${from.get(b.supplierId)}`}</span>
                    </span>
                    <ExpiryBadge day={b.expiresOn} />
                    {!lookOnly && <Icon name="next" size={18} />}
                  </button>
                ))}
              </div>
            )}
            {!lookOnly && mine.some((b) => isExpired(b, today)) && <p class="error">Some of this has expired. Use “Fix stock” to take it out.</p>}
            {variants.length > 1 && !lookOnly && (
              <button class="btn plain" onClick={() => takeOffShelf({ productId: id, variantId: v.id }, fullName(product.name, v.label), v.stock)}>Remove {v.label}</button>
            )}
          </section>
        );
      })}
      <CostHistory productId={id} />
      <History productId={id} />
      {product.status === 'active' && !lookOnly && (
        <button class="btn danger full" onClick={async () => { if (await takeOffShelf({ productId: id }, product.name, total)) go('/stock'); }}>
          Remove product
        </button>
      )}
      {open?.kind === 'restock' && <RestockSheet variant={open.variant} name={fullName(product.name, open.variant.label)} onClose={() => setOpen(null)} />}
      {open?.kind === 'adjust' && <AdjustSheet variant={open.variant} name={fullName(product.name, open.variant.label)} onClose={() => setOpen(null)} />}
      {open?.kind === 'batch' && <BatchSheet batch={open.batch} onClose={() => setOpen(null)} />}
    </main>
  );
}

const MOVE_WORDS: Record<MoveKind, string> = {
  bought: 'Bought', sale: 'Sold', void: 'Sale cancelled', return: 'Customer return', tester: 'Opened as tester',
  damaged: 'Damaged or broken', expired: 'Expired', personal: 'Personal use', correction: 'Count corrected',
};
function History({ productId }: { productId: string }) {
  const [open, setOpen] = useState(false);
  const moves = useLive(async () => (open ? (await db.stockMoves.where('productId').equals(productId).sortBy('at')).reverse().slice(0, 40) : []), [productId, open]);
  return (
    <details class="card" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Stock history</summary>
      {moves?.map((m) => (
        <div key={m.id} class="row small" style={{ padding: '0.4rem 0' }}>
          <span class="grow">{MOVE_WORDS[m.kind]}<br /><span class="muted">{showDay(m.day)} {showTime(m.at)}{m.note && ` · ${m.note}`}</span></span>
          <b>{m.qty > 0 ? `+${m.qty}` : m.qty}</b>
        </div>
      ))}
    </details>
  );
}

function RestockSheet({ variant, name, onClose }: { variant: Variant; name: string; onClose: () => void }) {
  const today = useToday();
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState(plainMoney(variant.lastCost));
  const [sell, setSell] = useState(plainMoney(variant.sellPrice));
  const [supplier, setSupplier] = useState(NO_CHOICE);
  const [pay, setPay] = useState<PayChoice>('other');
  const [boughtOn, setBoughtOn] = useState(today);
  const [expiresOn, setExpiresOn] = useState('');
  const save = async () => {
    const ok = await attempt(async () => {
      const unitCost = parseMoney(cost);
      const sellPrice = parseMoney(sell);
      if (unitCost === null || sellPrice === null) throw new ShopError('Enter prices like 12 or 12.50.');
      await restock(variant.id, { qty: Number(qty), unitCost, supplierId: await supplierIdOf(supplier), pay, boughtOn: boughtOn || today, expiresOn });
      if (sellPrice !== variant.sellPrice) await setPrice(variant.id, sellPrice);
    });
    if (ok) { toast(`${qty} added to ${name}`); onClose(); }
  };
  return (
    <Sheet title={`Restock ${name}`} onClose={onClose}>
      <div class="two">
        <Field label="How many bought"><NumberText value={qty} onValue={setQty} /></Field>
        <Field label="Cost Price (each)"><MoneyText value={cost} onValue={setCost} /></Field>
        <Field label="Selling Price"><MoneyText value={sell} onValue={setSell} /></Field>
        <Field label="Expiry (optional)"><DateText value={expiresOn} onValue={setExpiresOn} /></Field>
        <Field label="Bought on"><DateText value={boughtOn} onValue={setBoughtOn} /></Field>
      </div>
      <SupplierFields supplier={supplier} onSupplier={setSupplier} pay={pay} onPay={setPay} />
      <button class="btn main full" onClick={save}>Add to stock</button>
    </Sheet>
  );
}

function BatchSheet({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const [cost, setCost] = useState(plainMoney(batch.unitCost));
  const [expiresOn, setExpiresOn] = useState(batch.expiresOn);
  const [supplier, setSupplier] = useState({ ...NO_CHOICE, id: batch.supplierId });
  const save = async () => {
    const ok = await attempt(async () => {
      const unitCost = parseMoney(cost);
      if (unitCost === null) throw new ShopError('Enter the cost price, like 12 or 12.50.');
      await updateBatch(batch.id, { unitCost, expiresOn, supplierId: await supplierIdOf(supplier) });
    });
    if (ok) { toast('Saved'); onClose(); }
  };
  return (
    <Sheet title={`Bought ${showDay(batch.boughtOn)}`} onClose={onClose}>
      <p class="muted">Fix a mistake here. Sales already made keep the cost they were saved with.</p>
      <Field label="Cost Price (each)"><MoneyText value={cost} onValue={setCost} /></Field>
      <Field label="Expiry (optional)"><DateText value={expiresOn} onValue={setExpiresOn} /></Field>
      {batch.origin === 'bought' && <SupplierFields supplier={supplier} onSupplier={setSupplier} />}
      <button class="btn main full" onClick={save}>Save</button>
    </Sheet>
  );
}

type Reason = LossKind | 'personal' | 'count' | 'return';
const REASONS: [Reason, string, string][] = [
  ['tester', 'Opened as tester', 'For customers to try'],
  ['damaged', 'Damaged or broken', 'Cannot be sold'],
  ['expired', 'Expired', 'Takes out the oldest expiry first'],
  ['return', 'Customer return', 'Give the money back'],
  ['personal', 'Personal use', 'You or family took it'],
  ['count', 'Correct the count', 'The shelf and the app do not match'],
];
function AdjustSheet({ variant, name, onClose }: { variant: Variant; name: string; onClose: () => void }) {
  const [reason, setReason] = useState<Reason | null>(null);
  const [qty, setQty] = useState('1');
  const [note, setNote] = useState('');
  const [saleId, setSaleId] = useState('');
  const sold = useLive(async () => (await db.saleItems.where('variantId').equals(variant.id)
    .filter((i) => i.status === 'done' && i.qty > i.returnedQty).sortBy('day')).reverse().slice(0, 20), [variant.id]);
  if (saleId) return <SaleSheet id={saleId} onClose={onClose} />;
  const words = REASONS.find(([r]) => r === reason)?.[1];
  const save = async () => {
    const ok = await attempt(async () => {
      if (qty === '') throw new ShopError('Enter how many.');
      if (reason === 'count') await correctCount(variant.id, Number(qty), note);
      else await removeStock(variant.id, reason as LossKind | 'personal', Number(qty), note);
    });
    if (ok) { toast('Stock updated'); onClose(); }
  };
  return (
    <Sheet title={reason ? words! : `Fix stock: ${name}`} onClose={onClose}>
      {!reason && (
        <div class="list">
          {REASONS.map(([r, title, hint]) => (
            <button key={r} class="item" onClick={() => { setReason(r); setQty(r === 'count' ? String(variant.stock) : '1'); }}>
              <span class="grow"><span class="bold">{title}</span><br /><span class="small muted">{hint}</span></span>
              <Icon name="next" size={18} />
            </button>
          ))}
        </div>
      )}
      {reason === 'return' && (sold?.length ? (
        <>
          <p>Which sale is it from?</p>
          <div class="list">
            {sold.map((i) => (
              <button key={i.id} class="item" onClick={() => setSaleId(i.saleId)}>
                <span class="grow">{showDay(i.day)}</span><span>{i.qty} for {money(i.total)}</span><Icon name="next" size={18} />
              </button>
            ))}
          </div>
        </>
      ) : <p>No past sale of this item was found. Use “Correct the count” to put it back.</p>)}
      {reason && reason !== 'return' && (
        <>
          <p class="muted">The app counts {variant.stock} now.</p>
          <Field label={reason === 'count' ? 'How many are really on the shelf?' : 'How many?'}><NumberText value={qty} onValue={setQty} /></Field>
          <Field label="Note (optional)"><Text value={note} onValue={setNote} /></Field>
          <button class="btn main full" onClick={save}>Save</button>
        </>
      )}
      {reason && <button class="btn plain full" onClick={() => setReason(null)}>Choose another reason</button>}
    </Sheet>
  );
}

/** A lower price that clears stock without going below what it cost. */
export function clearancePrice(v: Variant): number {
  const lower = Math.ceil((v.sellPrice * 0.85) / 50) * 50;
  return Math.min(v.sellPrice, Math.max(lower, v.lastCost));
}
export function PriceSheet({ item, onClose }: { item: Item; onClose: () => void }) {
  const v = item.variant;
  const hint = clearancePrice(v);
  const [price, setText] = useState(plainMoney(hint));
  const value = parseMoney(price);
  const save = async () => {
    const ok = await attempt(async () => {
      if (value === null) throw new ShopError('Enter a price, like 12 or 12.50.');
      await setPrice(v.id, value);
    });
    if (ok) { toast('New price saved'); onClose(); }
  };
  return (
    <Sheet title={`Lower the price: ${fullName(item.product.name, v.label)}`} onClose={onClose}>
      <p class="muted">Now {money(v.sellPrice)}. It cost you {money(v.lastCost)}.{hint < v.sellPrice && ' Suggested price is filled in.'}</p>
      <Field label="New Selling Price"><MoneyText value={price} onValue={setText} /></Field>
      {value !== null && value < v.lastCost && <p class="error">You lose {money(v.lastCost - value)} on each one.</p>}
      <button class="btn main full" onClick={save}>Save new price</button>
    </Sheet>
  );
}
