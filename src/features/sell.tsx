import { useEffect, useState } from 'preact/hooks';
import { ShopError, StockWarning, fullName, recordSale, voidSale } from '../db/ops';
import { saveCustomer, BLANK_CUSTOMER } from '../db/ledger';
import { loadCatalog, quickPick, searchItems, type GiftSet, type Item } from '../db/queries';
import { db, uid } from '../db/schema';
import { cartTotals, currency, money, parseMoney, plainMoney, type Discount } from '../domain/money';
import {
  Badge, Chips, Empty, Field, Icon, MoneyText, NO_CHOICE, NamedPicker, Photo, Search, Sheet, Stepper, Text, ask, attempt, createStore, go, toast, useHelper,
  useLive, useToday,
} from '../ui/kit';
import { ScanSheet } from '../ui/scanner';
import { sameCode } from '../domain/barcode';
import { localDay } from '../domain/dates';
import { Nudge } from './comfort';
import { DuePicker } from './customers';
import { codeStore } from './product-form';

/** Anything with a price tag: one product, or a gift set. */
interface Thing {
  key: string;
  variantId: string;
  bundleId?: string;
  name: string;
  label: string;
  price: number;
  stock: number;
  photoId: string;
}
const ofItem = (i: Item): Thing => ({
  key: i.id, variantId: i.id, name: i.product.name, label: i.variant.label, price: i.variant.sellPrice, stock: i.variant.stock, photoId: i.product.photoId,
});
const ofSet = ({ bundle, parts, stock }: GiftSet): Thing => ({
  key: bundle.id, variantId: '', bundleId: bundle.id, name: bundle.name, price: bundle.price, stock, photoId: '',
  label: parts.map((p) => `${p.qty > 1 ? `${p.qty} ` : ''}${fullName(p.item.product.name, p.item.variant.label)}`).join(' + '),
});

interface Line {
  item: Thing;
  qty: number;
  unitPrice: number;
  discount: Discount | null;
}
interface Cart {
  id: string;
  lines: Line[];
  discount: Discount | null;
  /** optional, for the customer's purchase history */
  customerId: string;
}
const emptyCart = (): Cart => ({ id: uid(), lines: [], discount: null, customerId: '' });
export const cartStore = createStore<Cart>(emptyCart());

const itemName = (i: Thing) => (i.bundleId ? i.name : fullName(i.name, i.label));
const lineInput = (l: Line) => ({ variantId: l.item.variantId, bundleId: l.item.bundleId, qty: l.qty, unitPrice: l.unitPrice, discount: l.discount });
const totalsOf = (c: Cart) =>
  cartTotals(c.lines.map(lineInput), c.discount);

function setLine(id: string, patch: Partial<Line> | null) {
  const c = cartStore.get();
  const lines = patch ? c.lines.map((l) => (l.item.key === id ? { ...l, ...patch } : l)) : c.lines.filter((l) => l.item.key !== id);
  cartStore.set(lines.length ? { ...c, lines } : emptyCart());
}
function addToCart(item: Thing) {
  const c = cartStore.get();
  const line = c.lines.find((l) => l.item.key === item.key);
  if (line) setLine(item.key, { qty: line.qty + 1 });
  else cartStore.set({ ...c, lines: [...c.lines, { item, qty: 1, unitPrice: item.price, discount: null }] });
}

let saving = false;
async function pay(cash: number, momo: number, momoNote = '', later?: { credit: number; dueOn: string; customerId: string }): Promise<boolean> {
  if (saving) return false;
  saving = true;
  try {
    const c = cartStore.get();
    const input = {
      id: c.id, discount: c.discount, cash, momo, momoNote, customerId: c.customerId, lines: c.lines.map(lineInput), ...later,
    };
    let goBack = false;
    const done = await attempt(async () => {
      try {
        await recordSale(input);
      } catch (e) {
        if (!(e instanceof StockWarning)) throw e;
        const yes = await ask({
          title: 'Please check the stock',
          body: (
            <div class="stack">
              {e.short.map((s) => <p key={s.name}><b>{s.name}</b>: the app counts {s.have}, but you are selling {s.want}.</p>)}
              {e.expired.map((name) => <p key={name}><b>{name}</b>: only expired stock is left.</p>)}
            </div>
          ),
          yes: 'Sell anyway',
          no: 'Go back',
        });
        if (!yes) {
          goBack = true;
          return;
        }
        await recordSale({ ...input, confirmed: true });
      }
    });
    if (!done || goBack) return false;
    cartStore.set(emptyCart());
    navigator.vibrate?.(30);
    const how = [cash && 'Cash', momo && 'MoMo', later && 'Pay later'].filter(Boolean).join(' + ') || 'Cash';
    toast(`Sold: ${money(cash + momo + (later?.credit ?? 0))} · ${how}`, {
      label: 'Undo',
      run: () => void attempt(() => voidSale(input.id)).then((ok) => ok && toast('Sale cancelled. Stock is back.')),
    });
    return true;
  } finally {
    saving = false;
  }
}

export function Sell() {
  const catalog = useLive(loadCatalog, []);
  const cart = cartStore.use();
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState('quick');
  const [limit, setLimit] = useState(30);
  const [open, setOpen] = useState<'' | 'cart' | 'split' | 'later' | 'scan'>('');
  const [code, setCode] = useState({ text: '', n: 0 });
  const helper = useHelper();
  const filled = cart.lines.length > 0;
  useEffect(() => {
    // Messages sit above the payment buttons and never cover them.
    document.documentElement.style.setProperty('--bar', filled ? '9rem' : '0rem');
    return () => document.documentElement.style.removeProperty('--bar');
  }, [filled]);
  if (!catalog) return <main class="page" />;

  if (!catalog.items.length)
    return (
      <main class="page">
        <Top0 />
        <Empty title="Your shelf is ready">
          <p class="muted">Add the first product you bought. Then you can sell it here with two taps.</p>
          <button class="btn main" onClick={() => go('/stock/new')}><Icon name="plus" /> Add my first product</button>
        </Empty>
      </main>
    );

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found: Thing[] = query
    ? [...catalog.sets.filter((s) => words.every((w) => s.bundle.name.toLowerCase().includes(w))).map(ofSet), ...searchItems(catalog.items, query).map(ofItem)]
    : chip === 'sets' ? catalog.sets.map(ofSet)
      : (chip === 'quick' ? quickPick(catalog.items, 12) : catalog.items.filter((i) => i.product.categoryId === chip)).map(ofItem);
  const scanned = async (text: string) => {
    setOpen('');
    const hits = catalog.items.filter((i) => i.variant.barcode && sameCode(i.variant.barcode) === sameCode(text));
    if (hits.length === 1) {
      addToCart(ofItem(hits[0]!));
      return toast(`${itemName(ofItem(hits[0]!))} added`);
    }
    if (hits.length) {
      const shared = hits[0]!.variant.barcode.toLowerCase();
      setCode({ text: shared, n: code.n + 1 });
      setQuery(shared);
      return toast('More than one item has this barcode. Tap the right one.');
    }
    if (helper) return toast('This barcode is not in the shop. Find the item by name.');
    const yes = await ask({
      title: 'New barcode', body: <><p>No product has the barcode <b>{text}</b> yet.</p><p>If you already sell it, open the product, tap Change, and scan it there.</p></>, yes: 'Add as a new product', no: 'Go back',
    });
    if (yes) {
      codeStore.set(text);
      go('/stock/new');
    }
  };
  const totals = totalsOf(cart);
  const count = cart.lines.reduce((s, l) => s + l.qty, 0);
  return (
    <main class={`page ${count ? 'has-bar' : ''}`}>
      <Top0 />
      {count === 0 && !query && !helper && <Nudge />}
      <Search key={code.n} start={code.text} placeholder="Find a product" onQuery={(q) => { setQuery(q); setLimit(30); }} onScan={() => setOpen('scan')} />
      {!query && (
        <Chips
          label="Categories" value={chip} onPick={(c) => { setChip(c); setLimit(30); }}
          options={[['quick', 'Quick Pick'], ...(catalog.sets.length ? [['sets', 'Gift Sets'] as [string, string]] : []), ...catalog.categories.map((c): [string, string] => [c.id, c.name])]}
        />
      )}
      {found.length === 0 && <p class="muted">Nothing found. Try a shorter word.</p>}
      <div class="grid">
        {found.slice(0, limit).map((item) => {
          const qty = cart.lines.find((l) => l.item.key === item.key)?.qty;
          return (
            <div key={item.key} class={`tile ${qty ? 'in' : ''}`}>
              <button class="add" onClick={() => addToCart(item)} aria-label={`Add ${itemName(item)}, ${money(item.price)}${qty ? `, ${qty} in this sale` : ''}`}>
                <span class="head"><Photo mini id={item.photoId} name={item.name} /><span class="price">{money(item.price)}</span></span>
                <span class="bold">{item.name}</span>
                {item.label && <span class="small muted">{item.label}</span>}
                {!qty && <span class="small muted">{item.stock > 0 ? `${item.stock} left` : 'None left'}</span>}
              </button>
              {qty && <Stepper name={itemName(item)} qty={qty} min={0} onQty={(n) => setLine(item.key, n ? { qty: n } : null)} />}
            </div>
          );
        })}
      </div>
      {found.length > limit && <button class="btn full" onClick={() => setLimit(limit + 30)}>Show more</button>}

      {count > 0 && (
        <div class="bar">
          <div>
            <button class="btn plain full" style={{ justifyContent: 'space-between', padding: '0.25rem' }} onClick={() => setOpen('cart')}>
              <span style={{ textAlign: 'left' }}>{count} {count === 1 ? 'item' : 'items'}<br /><span class="small">Change or pay later</span></span>
              <span class="big nowrap">{money(totals.total)}</span>
            </button>
            <div class="row">
              <button class="btn cash pay" onClick={() => pay(totals.total, 0)}><Icon name="cash" /> Cash</button>
              <button class="btn momo pay" onClick={() => pay(0, totals.total)}><Icon name="momo" /> MoMo</button>
              <button class="btn pay both" aria-label="Both: part cash, part MoMo" onClick={() => setOpen('split')}>Both</button>
            </div>
          </div>
        </div>
      )}
      {open === 'scan' && <ScanSheet onCode={scanned} onClose={() => setOpen('')} />}
      {open === 'cart' && count > 0 && <CartSheet onClose={() => setOpen('')} onSplit={() => setOpen('split')} onLater={() => setOpen('later')} />}
      {open === 'split' && count > 0 && <SplitSheet onClose={() => setOpen('')} />}
      {open === 'later' && count > 0 && <LaterSheet onClose={() => setOpen('')} />}
    </main>
  );
}

const Top0 = () => (
  <header class="top">
    <h1 class="grow">Quick Sale</h1>
    <TodayPill />
  </header>
);
function TodayPill() {
  const today = useToday();
  const helper = useHelper();
  const total = useLive(async () => (await db.sales.where('day').equals(localDay()).filter((s) => s.status === 'done').toArray()).reduce((s, x) => s + x.total, 0), [today]);
  return helper || total === undefined ? null : <a class="pill" href="#/reports/day"><small>Today</small>{money(total)}</a>;
}

function CartSheet({ onClose, onSplit, onLater }: { onClose: () => void; onSplit: () => void; onLater: () => void }) {
  const cart = cartStore.use();
  const totals = totalsOf(cart);
  const customers = useLive(() => db.customers.toArray(), []);
  const [given, setGiven] = useState('');
  const [note, setNote] = useState('');
  const cashGiven = parseMoney(given);
  // Less cash than the total: the rest can only come from MoMo, so that is what gets saved.
  const partCash = cashGiven !== null && cashGiven > 0 && cashGiven < totals.total ? cashGiven : 0;
  const finish = async (cash: number, momo: number) => {
    if (await pay(cash, momo, note)) onClose();
  };
  return (
    <Sheet title="This sale" onClose={onClose}>
      <div class="list">
        {cart.lines.map((l, i) => (
          <div key={l.item.key} style={{ padding: '0.5rem 1rem' }}>
            <div class="row">
              <div class="grow">
                <div class="bold">{itemName(l.item)}</div>
                <div class="small muted">{money(l.unitPrice)} each</div>
              </div>
              <button class="btn icon plain" aria-label={`Remove ${itemName(l.item)}`} onClick={() => setLine(l.item.key, null)}><Icon name="close" /></button>
            </div>
            <div class="row">
              <Stepper name={itemName(l.item)} qty={l.qty} onQty={(qty) => setLine(l.item.key, { qty })} />
              <span class="grow right">
                <b>{money(totals.lines[i]!.total)}</b>
                {totals.lines[i]!.discount > 0 && <span class="small muted"><br />{money(totals.lines[i]!.discount)} off</span>}
              </span>
            </div>
            <details>
              <summary class="small">Discount on this item</summary>
              <DiscountInput value={l.discount} onValue={(discount) => setLine(l.item.key, { discount })} />
            </details>
          </div>
        ))}
      </div>
      <details>
        <summary>Discount on the whole sale</summary>
        <DiscountInput value={cart.discount} onValue={(discount) => cartStore.set({ ...cartStore.get(), discount })} />
      </details>
      <div class="row">
        <div class="grow bold">
          To pay
          {totals.discount > 0 && <div class="small muted">{money(totals.discount)} off {money(totals.subtotal)}</div>}
        </div>
        <span class="big nowrap">{money(totals.total)}</span>
      </div>

      <Field label="Cash the customer gives (optional)"><MoneyText value={given} onValue={setGiven} /></Field>
      <div class="chips">
        {[5, 10, 20, 50, 100, 200].filter((n) => n * 100 >= totals.total).map((n) => (
          <button key={n} class="chip" aria-pressed={cashGiven === n * 100} onClick={() => setGiven(String(n))}>{n}</button>
        ))}
      </div>
      {cashGiven !== null && (
        <div class="change row" role="status">
          <span class="grow bold">{cashGiven >= totals.total ? 'Change to give' : 'Still to pay'}</span>
          <span class="big nowrap">{money(Math.abs(cashGiven - totals.total))}</span>
        </div>
      )}
      <Field label="MoMo note (optional)"><Text value={note} onValue={setNote} placeholder="Sender name or last digits" /></Field>
      {partCash ? (
        <button class="btn momo pay full" onClick={() => finish(partCash, totals.total - partCash)}>
          <Icon name="momo" /> <span>Rest by MoMo: <span class="nowrap">{money(totals.total - partCash)}</span></span>
        </button>
      ) : (
        <div class="row">
          <button class="btn cash pay" onClick={() => finish(totals.total, 0)}><Icon name="cash" /> Cash</button>
          <button class="btn momo pay" onClick={() => finish(0, totals.total)}><Icon name="momo" /> MoMo</button>
          <button class="btn pay both" aria-label="Both: part cash, part MoMo" onClick={onSplit}>Both</button>
        </div>
      )}
      {totals.total > 0 && <button class="btn full" onClick={onLater}><Icon name="clock" /> Pay later (credit)</button>}
      {!!customers?.length && (
        <Field label="Regular customer (optional)">
          <select class="input" value={cart.customerId} onChange={(e) => cartStore.set({ ...cartStore.get(), customerId: e.currentTarget.value })}>
            <option value="">None</option>
            {customers.sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      )}
      {cart.lines.some((l) => l.item.stock < l.qty) && <Badge kind="warn" icon="warn">More than the app counts in stock</Badge>}
      <button class="btn plain full" onClick={() => { cartStore.set(emptyCart()); onClose(); }}>Clear this sale</button>
    </Sheet>
  );
}

/** Part cash, part MoMo. Typing one part fills in the other. */
function SplitSheet({ onClose }: { onClose: () => void }) {
  const total = totalsOf(cartStore.use()).total;
  const [cash, setCash] = useState('');
  const [momo, setMomo] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const cashPart = parseMoney(cash);
  const momoPart = parseMoney(momo);
  const ok = cashPart !== null && momoPart !== null && cashPart > 0 && momoPart > 0 && cashPart + momoPart === total;
  const type = (text: string, set: (v: string) => void, setOther: (v: string) => void) => {
    set(text);
    const value = parseMoney(text);
    setOther(value !== null && value <= total ? plainMoney(total - value) : '');
  };
  return (
    <Sheet title="Part cash, part MoMo" onClose={onClose}>
      <div class="row"><span class="grow bold">To pay</span><span class="big nowrap">{money(total)}</span></div>
      <div class="two">
        <Field label="Cash part"><MoneyText value={cash} onValue={(t) => type(t, setCash, setMomo)} /></Field>
        <Field label="MoMo part"><MoneyText value={momo} onValue={(t) => type(t, setMomo, setCash)} /></Field>
      </div>
      {tried && !ok && <p class="error" role="alert">Enter the cash the customer gave. It must be less than {money(total)}.</p>}
      <button class="btn main pay full" onClick={async () => {
        setTried(true);
        if (ok && (await pay(cashPart, momoPart, note))) onClose();
      }}>Save sale</button>
      <Field label="MoMo note (optional)"><Text value={note} onValue={setNote} placeholder="Sender name or last digits" /></Field>
    </Sheet>
  );
}

/** Credit: who owes, how much they pay now, and when they will pay the rest. */
function LaterSheet({ onClose }: { onClose: () => void }) {
  const cart = cartStore.use();
  const total = totalsOf(cart).total;
  const customers = useLive(() => db.customers.toArray(), []);
  const [who, setWho] = useState({ ...NO_CHOICE, id: cart.customerId });
  const [phone, setPhone] = useState('');
  const [now, setNow] = useState('');
  const [method, setMethod] = useState<'cash' | 'momo'>('cash');
  const [dueOn, setDueOn] = useState('');
  const paid = now.trim() ? parseMoney(now) : 0;
  const isNew = who.fresh !== null || customers?.length === 0;
  const save = async () => {
    let customerId = who.id;
    const ok = await attempt(async () => {
      if (paid === null || paid >= total) throw new ShopError(`Enter what they pay now. It must be less than ${money(total)}.`);
      if (!customerId && !who.fresh?.trim()) throw new ShopError('Choose who will pay later, or type a new name.');
      if (!customerId) {
        customerId = await saveCustomer({ ...BLANK_CUSTOMER, name: who.fresh!, phone });
        setWho({ id: customerId, fresh: null });
      }
    });
    if (!ok) return;
    const later = { credit: total - paid!, dueOn, customerId };
    if (await pay(method === 'cash' ? paid! : 0, method === 'momo' ? paid! : 0, '', later)) onClose();
  };
  return (
    <Sheet title="Pay later" onClose={onClose}>
      <NamedPicker label="Who will pay later?" none="Choose a customer" list={customers ?? []} value={who} onValue={setWho} />
      {isNew && <Field label="Phone (optional)"><Text value={phone} onValue={setPhone} inputMode="tel" /></Field>}
      <Field label="Paying now (optional)"><MoneyText value={now} onValue={setNow} /></Field>
      {!!paid && <Chips label="Paying now with" value={method} onPick={setMethod} options={[['cash', 'Cash'], ['momo', 'MoMo']]} />}
      <DuePicker value={dueOn} onValue={setDueOn} />
      <div class="row"><span class="grow bold">Will owe you</span><span class="big nowrap">{money(Math.max(0, total - (paid ?? 0)))}</span></div>
      <button class="btn main pay full" onClick={save}>Save sale</button>
    </Sheet>
  );
}

function DiscountInput({ value, onValue }: { value: Discount | null; onValue: (d: Discount | null) => void }) {
  const [kind, setKind] = useState<Discount['kind']>(value?.kind ?? 'amount');
  const [text, setText] = useState(value ? (value.kind === 'amount' ? String(value.value / 100) : String(value.value)) : '');
  const update = (k: Discount['kind'], t: string) => {
    setKind(k);
    setText(t);
    const n = k === 'amount' ? parseMoney(t) : /^\d{1,3}$/.test(t.trim()) ? Number(t) : null;
    onValue(n ? { kind: k, value: k === 'percent' ? Math.min(n, 100) : n } : null);
  };
  return (
    <div class="row">
      <input class="input grow" inputMode="decimal" aria-label="Discount" placeholder="0" value={text} onInput={(e) => update(kind, e.currentTarget.value)} />
      <button class="chip" aria-pressed={kind === 'amount'} onClick={() => update('amount', text)}>{currency()}</button>
      <button class="chip" aria-pressed={kind === 'percent'} aria-label="Percent" onClick={() => update('percent', text)}>%</button>
    </div>
  );
}
