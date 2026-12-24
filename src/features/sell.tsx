import { useEffect, useState } from 'preact/hooks';
import { StockWarning, fullName, recordSale, voidSale } from '../db/ops';
import { loadCatalog, quickPick, searchItems, type Item } from '../db/queries';
import { uid } from '../db/schema';
import { cartTotals, currency, money, parseMoney, plainMoney, type Discount } from '../domain/money';
import {
  Badge, Chips, Empty, Field, Icon, MoneyText, Search, Sheet, Stepper, Text, ask, attempt, createStore, go, toast, useLive,
} from '../ui/kit';

interface Line {
  item: Item;
  qty: number;
  unitPrice: number;
  discount: Discount | null;
}
interface Cart {
  id: string;
  lines: Line[];
  discount: Discount | null;
}
const emptyCart = (): Cart => ({ id: uid(), lines: [], discount: null });
export const cartStore = createStore<Cart>(emptyCart());

const itemName = (i: Item) => fullName(i.product.name, i.variant.label);
const totalsOf = (c: Cart) =>
  cartTotals(c.lines.map((l) => ({ variantId: l.item.id, qty: l.qty, unitPrice: l.unitPrice, discount: l.discount })), c.discount);

function setLine(id: string, patch: Partial<Line> | null) {
  const c = cartStore.get();
  const lines = patch ? c.lines.map((l) => (l.item.id === id ? { ...l, ...patch } : l)) : c.lines.filter((l) => l.item.id !== id);
  cartStore.set(lines.length ? { ...c, lines } : emptyCart());
}
function addToCart(item: Item) {
  const c = cartStore.get();
  const line = c.lines.find((l) => l.item.id === item.id);
  if (line) setLine(item.id, { qty: line.qty + 1 });
  else cartStore.set({ ...c, lines: [...c.lines, { item, qty: 1, unitPrice: item.variant.sellPrice, discount: null }] });
}

let saving = false;
async function pay(cash: number, momo: number, momoNote = ''): Promise<boolean> {
  if (saving) return false;
  saving = true;
  try {
    const c = cartStore.get();
    const input = {
      id: c.id, discount: c.discount, cash, momo, momoNote,
      lines: c.lines.map((l) => ({ variantId: l.item.id, qty: l.qty, unitPrice: l.unitPrice, discount: l.discount })),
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
    const how = cash && momo ? 'Cash + MoMo' : momo ? 'MoMo' : 'Cash';
    toast(`Sold: ${money(cash + momo)} · ${how}`, {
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
  const [open, setOpen] = useState<'' | 'cart' | 'split'>('');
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

  const inCategory = chip === 'quick' ? catalog.items : catalog.items.filter((i) => i.product.categoryId === chip);
  const found = query ? searchItems(catalog.items, query) : chip === 'quick' ? quickPick(inCategory, 12) : inCategory;
  const totals = totalsOf(cart);
  const count = cart.lines.reduce((s, l) => s + l.qty, 0);
  return (
    <main class={`page ${count ? 'has-bar' : ''}`}>
      <Top0 />
      <Search placeholder="Find a product" onQuery={(q) => { setQuery(q); setLimit(30); }} />
      {!query && (
        <Chips
          label="Categories" value={chip} onPick={(c) => { setChip(c); setLimit(30); }}
          options={[['quick', 'Quick Pick'], ...catalog.categories.map((c): [string, string] => [c.id, c.name])]}
        />
      )}
      {found.length === 0 && <p class="muted">Nothing found. Try a shorter word.</p>}
      <div class="grid">
        {found.slice(0, limit).map((item) => {
          const qty = cart.lines.find((l) => l.item.id === item.id)?.qty;
          return (
            <div key={item.id} class={`tile ${qty ? 'in' : ''}`}>
              <button class="add" onClick={() => addToCart(item)} aria-label={`Add ${itemName(item)}, ${money(item.variant.sellPrice)}${qty ? `, ${qty} in this sale` : ''}`}>
                <span class="bold">{item.product.name}</span>
                {item.variant.label && <span class="small muted">{item.variant.label}</span>}
                <span class="price">{money(item.variant.sellPrice)}</span>
                {!qty && <span class="small muted">{item.variant.stock > 0 ? `${item.variant.stock} left` : 'None left'}</span>}
              </button>
              {qty && <Stepper name={itemName(item)} qty={qty} min={0} onQty={(n) => setLine(item.id, n ? { qty: n } : null)} />}
            </div>
          );
        })}
      </div>
      {found.length > limit && <button class="btn full" onClick={() => setLimit(limit + 30)}>Show more</button>}

      {count > 0 && (
        <div class="bar">
          <div>
            <button class="btn plain full" style={{ justifyContent: 'space-between', padding: '0.25rem' }} onClick={() => setOpen('cart')}>
              <span style={{ textAlign: 'left' }}>{count} {count === 1 ? 'item' : 'items'}<br /><span class="small">See sale &amp; change</span></span>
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
      {open === 'cart' && count > 0 && <CartSheet onClose={() => setOpen('')} onSplit={() => setOpen('split')} />}
      {open === 'split' && count > 0 && <SplitSheet onClose={() => setOpen('')} />}
    </main>
  );
}

const Top0 = () => (
  <header class="top">
    <h1 class="grow">Quick Sale</h1>
  </header>
);

function CartSheet({ onClose, onSplit }: { onClose: () => void; onSplit: () => void }) {
  const cart = cartStore.use();
  const totals = totalsOf(cart);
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
          <div key={l.item.id} style={{ padding: '0.5rem 1rem' }}>
            <div class="row">
              <div class="grow">
                <div class="bold">{itemName(l.item)}</div>
                <div class="small muted">{money(l.unitPrice)} each</div>
              </div>
              <button class="btn icon plain" aria-label={`Remove ${itemName(l.item)}`} onClick={() => setLine(l.item.id, null)}><Icon name="close" /></button>
            </div>
            <div class="row">
              <Stepper name={itemName(l.item)} qty={l.qty} onQty={(qty) => setLine(l.item.id, { qty })} />
              <span class="grow right">
                <b>{money(totals.lines[i]!.total)}</b>
                {totals.lines[i]!.discount > 0 && <span class="small muted"><br />{money(totals.lines[i]!.discount)} off</span>}
              </span>
            </div>
            <details>
              <summary class="small">Discount on this item</summary>
              <DiscountInput value={l.discount} onValue={(discount) => setLine(l.item.id, { discount })} />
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
      {cart.lines.some((l) => l.item.variant.stock < l.qty) && <Badge kind="warn" icon="warn">More than the app counts in stock</Badge>}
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
