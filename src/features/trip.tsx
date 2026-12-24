import { useState } from 'preact/hooks';
import { getTrip, saveTrip, type TripItem } from '../db/ledger';
import { fullName } from '../db/ops';
import { loadCatalog, paces, searchItems, type Item } from '../db/queries';
import { showDay } from '../domain/dates';
import { money } from '../domain/money';
import { Empty, Icon, Search, Sheet, Stepper, ask, attempt, copyText, shareText, useLive, useToday } from '../ui/kit';

const nameOf = (i: Item) => fullName(i.product.name, i.variant.label);
/** Start the list from everything that needs restocking. */
export const startTrip = (rows: { item: Item; buy: number }[]) => saveTrip(rows.map((r) => ({ variantId: r.item.id, qty: r.buy, got: false })));

/** What to buy at the wholesale market, how much money to carry, and ticks while walking around. */
export function Trip() {
  const today = useToday();
  const [adding, setAdding] = useState(false);
  const data = useLive(async () => {
    const pace = await paces((await loadCatalog()).items, today);
    return { pace, trip: (await getTrip()).filter((t) => pace.has(t.variantId)) };
  }, [today]);
  if (!data) return null;
  const { pace, trip } = data;
  const need = [...pace.values()].filter((r) => r.item.variant.stock <= r.item.variant.reorderAt || (r.daysLeft !== null && r.daysLeft <= 7));
  const save = (items: TripItem[]) => void attempt(() => saveTrip(items));
  const change = (id: string, patch: Partial<TripItem>) => save(trip.map((t) => (t.variantId === id ? { ...t, ...patch } : t)));
  const costOf = (t: TripItem) => t.qty * pace.get(t.variantId)!.item.variant.lastCost;
  const total = trip.reduce((s, t) => s + costOf(t), 0);
  const left = trip.reduce((s, t) => s + (t.got ? 0 : costOf(t)), 0);
  const text = [
    `Market list ${showDay(today)}`,
    ...trip.map((t) => { const { item } = pace.get(t.variantId)!; return `${t.got ? '[x]' : '-'} ${t.qty} x ${nameOf(item)} (last cost ${money(item.variant.lastCost)} each)`; }),
    `About ${money(total)} in total`,
  ].join('\n').replace(/\u00a0/g, ' ');
  const add = adding && <AddSheet items={[...pace.values()].map((r) => r.item).filter((i) => !trip.some((t) => t.variantId === i.id))} onClose={() => setAdding(false)}
    onPick={(i) => save([...trip, { variantId: i.id, qty: pace.get(i.id)!.buy, got: false }])} />;
  if (!trip.length)
    return (
      <>
        <Empty title="Going to the market?" art="jar">
          <p class="muted">Make a list of what to buy. The app works out how many, and how much money to carry.</p>
          {need.length > 0 && <button class="btn main" onClick={() => attempt(() => startTrip(need))}>Start with {need.length} {need.length === 1 ? 'item' : 'items'} running low</button>}
          <button class="btn" onClick={() => setAdding(true)}><Icon name="plus" /> Choose items myself</button>
        </Empty>
        {add}
      </>
    );
  return (
    <>
      <section class="hero">
        <span class="muted">Money to carry</span>
        <span class="huge">{money(total)}</span>
        <span class="small">At your last cost prices. Carry a little extra.{left < total && ` Still to buy: ${money(left)}`}</span>
      </section>
      <div class="list">
        {trip.map((t) => {
          const { item, daysLeft } = pace.get(t.variantId)!;
          return (
            <div key={t.variantId} style={{ padding: '0.5rem 1rem' }}>
              <div class="row">
                <label class="check grow">
                  <input type="checkbox" checked={t.got} onChange={(e) => change(t.variantId, { got: e.currentTarget.checked })} />
                  <span class={t.got ? 'void' : ''}>{nameOf(item)}<br /><span class="small muted">{item.variant.stock} left{daysLeft !== null && ` · about ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}</span></span>
                </label>
                <button class="btn icon plain" aria-label={`Remove ${nameOf(item)}`} onClick={() => save(trip.filter((x) => x !== t))}><Icon name="close" /></button>
              </div>
              <div class="row"><Stepper name={nameOf(item)} qty={t.qty} onQty={(qty) => change(t.variantId, { qty })} /><b class="grow right nowrap">{money(costOf(t))}</b></div>
              {t.got && <a class="btn plain full" href={`#/product/${item.product.id}`}>Add it to your stock</a>}
            </div>
          );
        })}
      </div>
      <button class="btn full" onClick={() => setAdding(true)}><Icon name="plus" /> Add another item</button>
      <div class="row">
        <button class="btn main grow" onClick={() => shareText('Market list', text)}>Share list</button>
        <button class="btn grow" onClick={() => copyText(text)}>Copy list</button>
      </div>
      <button class="btn plain full" onClick={async () => { if (await ask({ title: 'Clear the list?', body: 'Your stock stays the same.', yes: 'Clear list', no: 'Keep it' })) save([]); }}>Clear list</button>
      {add}
    </>
  );
}

function AddSheet({ items, onPick, onClose }: { items: Item[]; onPick: (i: Item) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  return (
    <Sheet title="Add to the list" onClose={onClose}>
      <Search placeholder="Find a product" onQuery={setQuery} />
      <div class="list">
        {searchItems(items, query).slice(0, 12).map((i) => (
          <button key={i.id} class="item" onClick={() => onPick(i)}><span class="grow"><span class="bold">{nameOf(i)}</span><br /><span class="small muted">{i.variant.stock} left</span></span><Icon name="plus" /></button>
        ))}
      </div>
      <button class="btn main full" onClick={onClose}>Done</button>
    </Sheet>
  );
}
