import { useState } from 'preact/hooks';
import { deleteBundle, saveBundle } from '../db/ledger';
import { ShopError, fullName } from '../db/ops';
import { loadCatalog, notSelling, quickPick, searchItems, type Item } from '../db/queries';
import { db, type Bundle } from '../db/schema';
import { money, parseMoney, plainMoney } from '../domain/money';
import { Badge, Empty, Field, Icon, MoneyText, Search, Sheet, Stepper, Text, ask, attempt, toast, useLive, useToday } from '../ui/kit';

const nameOf = (i: Item) => fullName(i.product.name, i.variant.label);

export function GiftSets() {
  const [open, setOpen] = useState<Bundle | 'new' | null>(null);
  const data = useLive(async () => ({ catalog: await loadCatalog(), all: await db.bundles.toArray() }), []);
  if (!data) return null;
  const { catalog, all } = data;
  const ready = new Map(catalog.sets.map((s) => [s.bundle.id, s]));
  return (
    <>
      <button class="btn main full" onClick={() => setOpen('new')}><Icon name="plus" /> Make a gift set</button>
      {all.length === 0 ? (
        <Empty title="No gift sets yet"><p class="muted">Put items together for one price. Pair something that is not selling with a favourite. Each item leaves your stock when the set is sold.</p></Empty>
      ) : (
        <div class="list">
          {all.map((b) => {
            const set = ready.get(b.id);
            return (
              <button key={b.id} class="item" onClick={() => setOpen(b)}>
                <span class="grow"><span class="bold">{b.name}</span><br />
                  <span class="small muted">{set ? set.parts.map((p) => `${p.qty} ${nameOf(p.item)}`).join(', ') : 'An item in this set is off the shelf'}</span><br />
                  {!set ? <Badge kind="danger" icon="warn">Cannot be sold</Badge> : set.stock > 0 ? <Badge kind="good" icon="check">Enough for {set.stock}</Badge> : <Badge kind="danger" icon="warn">Not enough stock</Badge>}
                </span>
                <b class="nowrap">{money(b.price)}</b>
              </button>
            );
          })}
        </div>
      )}
      {open && <SetSheet items={catalog.items} set={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </>
  );
}

function SetSheet({ items, set, onClose }: { items: Item[]; set?: Bundle; onClose: () => void }) {
  const today = useToday();
  const [name, setName] = useState(set?.name ?? '');
  const [price, setPrice] = useState(set ? plainMoney(set.price) : '');
  const [query, setQuery] = useState('');
  const [parts, setParts] = useState(() => (set?.parts ?? []).flatMap((p) => {
    const item = items.find((i) => i.id === p.variantId);
    return item ? [{ item, qty: p.qty }] : [];
  }));
  const slow = useLive(async () => (await notSelling(items, 60, today)).map((r) => r.item.id), []);
  const free = items.filter((i) => !parts.some((p) => p.item.id === i.id));
  // Slow items first, then favourites: together they make a good set.
  const ideas = [...free.filter((i) => slow?.includes(i.id)).slice(0, 3), ...quickPick(free.filter((i) => !slow?.includes(i.id)), 5)];
  const shown = query ? searchItems(free, query).slice(0, 8) : ideas;
  const normal = parts.reduce((s, p) => s + p.qty * p.item.variant.sellPrice, 0);
  const cost = parts.reduce((s, p) => s + p.qty * p.item.variant.lastCost, 0);
  const value = parseMoney(price);
  const save = async () => {
    const ok = await attempt(async () => {
      if (value === null) throw new ShopError('Enter the price of the set, like 50 or 50.50.');
      await saveBundle({ name, price: value, parts: parts.map((p) => ({ variantId: p.item.id, qty: p.qty })) }, set?.id);
    });
    if (ok) { toast(`${name.trim()} saved. Find it under Gift Sets when you sell.`); onClose(); }
  };
  return (
    <Sheet title={set ? 'Change gift set' : 'New gift set'} onClose={onClose}>
      <Field label="Name"><Text value={name} onValue={setName} placeholder="e.g. Christmas glow set" /></Field>
      {parts.length > 0 && (
        <div class="list">
          {parts.map((p) => (
            <div key={p.item.id} class="item wrap">
              <span class="grow"><span class="bold">{nameOf(p.item)}</span><br /><span class="small muted">{money(p.item.variant.sellPrice)} each</span></span>
              <Stepper name={nameOf(p.item)} qty={p.qty} min={0} onQty={(qty) => setParts(qty ? parts.map((x) => (x === p ? { ...x, qty } : x)) : parts.filter((x) => x !== p))} />
            </div>
          ))}
        </div>
      )}
      <Search placeholder="Find items to add" onQuery={setQuery} />
      <div class="list">
        {shown.map((i) => (
          <button key={i.id} class="item" onClick={() => setParts([...parts, { item: i, qty: 1 }])}>
            <span class="grow"><span class="bold">{nameOf(i)}</span><br /><span class="small muted">{money(i.variant.sellPrice)} · {i.variant.stock} left</span></span>
            {slow?.includes(i.id) && <Badge kind="warn" icon="clock">Not selling</Badge>}
            <Icon name="plus" />
          </button>
        ))}
      </div>
      {parts.length > 0 && <p>Bought one by one: <b>{money(normal)}</b>. They cost you {money(cost)}.</p>}
      <Field label="Price of the set"><MoneyText value={price} onValue={setPrice} /></Field>
      {value !== null && parts.length > 0 && (value < cost
        ? <p class="error">You lose {money(cost - value)} on each set.</p>
        : <p class="muted">You earn <b>{money(value - cost)}</b>{value < normal && <>, and the customer saves {money(normal - value)}</>}.</p>)}
      <button class="btn main full" onClick={save}>Save gift set</button>
      {set && <button class="btn danger full" onClick={async () => {
        if (await ask({ title: `Delete ${set.name}?`, body: 'The items stay in your stock. Past sales stay the same.', yes: 'Delete', no: 'Keep', danger: true }) && await attempt(() => deleteBundle(set.id))) onClose();
      }}>Delete gift set</button>}
    </Sheet>
  );
}
