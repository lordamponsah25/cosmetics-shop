import { useState } from 'preact/hooks';
import { fullName, refundSplit, returnItem, voidSale } from '../db/ops';
import { expiringSoon, isLow, loadCatalog, notSelling, periodTotals, type Item } from '../db/queries';
import { db, type Sale, type SaleItem } from '../db/schema';
import { addDays, showDay, showTime } from '../domain/dates';
import { money } from '../domain/money';
import { Badge, Chips, Empty, Icon, Sheet, Stepper, Top, ask, attempt, copyText, go, shareText, toast, useLive, useSettings, useToday } from '../ui/kit';
import { Profit, TopSellers } from './profit';
import { ExpiryBadge, PriceSheet, StockBadge, takeOffShelf } from './stock';

type Tab = 'day' | 'profit' | 'best' | 'slow' | 'low' | 'expiry';
export function Reports({ tab = 'day' }: { tab?: string }) {
  return (
    <main class="page">
      <Top title="Reports" />
      <Chips<Tab>
        even label="Report" value={tab as Tab} onPick={(t) => go(`/reports/${t}`)}
        options={[['day', 'Daily sales'], ['profit', 'Profit & trends'], ['best', 'Top Sellers'], ['low', 'Low Stock'], ['expiry', 'Expiring'], ['slow', 'Not Selling']]}
      />
      {tab === 'profit' ? <Profit /> : tab === 'best' ? <TopSellers /> : tab === 'low' ? <LowStock /> : tab === 'expiry' ? <Expiring /> : tab === 'slow' ? <NotSelling /> : <DayReport />}
    </main>
  );
}

const paidBy = (s: Sale) => [s.cash && 'Cash', s.momo && 'MoMo', s.credit && (s.kind === 'return' ? 'Off credit' : 'Pay later')].filter(Boolean).join(' + ') || 'Cash';

function DayReport() {
  const today = useToday();
  const [picked, setPicked] = useState('');
  const day = picked || today;
  const [open, setOpen] = useState('');
  const data = useLive(async () => {
    const [totals, sales, items] = await Promise.all([
      periodTotals(day, day),
      db.sales.where('day').equals(day).toArray(),
      db.saleItems.where('day').equals(day).toArray(),
    ]);
    return { totals, sales: sales.sort((a, b) => b.at - a.at), items };
  }, [day]);
  return (
    <>
      <div class="row">
        <button class="btn icon" aria-label="Day before" onClick={() => setPicked(addDays(day, -1))}><Icon name="back" /></button>
        <div class="grow" style={{ textAlign: 'center' }}><b>{day === today ? 'Today' : day === addDays(today, -1) ? 'Yesterday' : showDay(day)}</b>{day >= addDays(today, -1) && <div class="small muted">{showDay(day)}</div>}</div>
        <button class="btn icon" aria-label="Day after" disabled={day >= today} onClick={() => setPicked(addDays(day, 1))}><Icon name="next" /></button>
      </div>
      {data && (
        <>
          <div class="stats">
            <Stat label="Total sales" value={money(data.totals.sales)} note={`${data.totals.count} ${data.totals.count === 1 ? 'sale' : 'sales'}`} />
            <Stat label="Gross Profit" value={money(data.totals.grossProfit)} note="Sales minus cost price" />
            <Stat label="Cash" value={money(data.totals.cash)} />
            <Stat label="MoMo" value={money(data.totals.momo)} />
            {data.totals.credit !== 0 && <Stat label="Pay later" value={money(data.totals.credit)} note="Sold on credit" />}
            {data.totals.repaid > 0 && <Stat label="Old credit paid" value={money(data.totals.repaid)} note="Cash and MoMo received" />}
            {data.totals.expenses > 0 && <Stat label="Expenses" value={money(data.totals.expenses)} />}
            {data.totals.losses > 0 && <Stat label="Testers & losses" value={money(data.totals.losses)} note="At cost price" />}
            {data.totals.personal > 0 && <Stat label="Personal use" value={money(data.totals.personal)} note="At cost price" />}
            {data.totals.expenses + data.totals.losses > 0 && <Stat label="Net Profit" value={money(data.totals.netProfit)} note="After expenses" />}
          </div>
          {data.sales.length === 0 ? (
            <Empty title="No sales on this day"><p class="muted">Each sale you make will show here.</p></Empty>
          ) : (
            <div class="list">
              {data.sales.map((s) => {
                const mine = data.items.filter((i) => i.saleId === s.id);
                return (
                  <button key={s.id} class="item" onClick={() => setOpen(s.id)}>
                    <span class={`grow ${s.status === 'void' ? 'void' : ''}`}>
                      <span class="bold">{mine.map((i) => `${Math.abs(i.qty)} ${fullName(i.name, i.label)}`).join(', ')}</span>
                      <br /><span class="small muted">{showTime(s.at)} · {paidBy(s)}{s.customerName && ` · ${s.customerName}`}{s.momoNote && ` · ${s.momoNote}`}</span>
                    </span>
                    <span class="stack tight right">
                      <b class={`nowrap ${s.status === 'void' ? 'void' : ''}`}>{money(s.total)}</b>
                      {s.status === 'void' && <Badge>Cancelled</Badge>}
                      {s.kind === 'return' && <Badge kind="warn">Return</Badge>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
      {open && <SaleSheet id={open} onClose={() => setOpen('')} />}
    </>
  );
}
const Stat = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <div class="card"><div class="small muted">{label}</div><div class="bold" style={{ fontSize: '1.2rem' }}>{value}</div>{note && <div class="small muted">{note}</div>}</div>
);

export function SaleSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [returning, setReturning] = useState<SaleItem | null>(null);
  const data = useLive(async () => ({ sale: await db.sales.get(id), items: await db.saleItems.where('saleId').equals(id).toArray() }), [id]);
  if (!data?.sale) return null;
  const { sale, items } = data;
  const live = sale.kind === 'sale' && sale.status === 'done';
  if (returning) return <ReturnSheet item={returning} onClose={onClose} />;
  const cancel = async () => {
    const yes = await ask({
      title: 'Cancel this sale?',
      body: `The items go back into stock. ${sale.cash + sale.momo ? `${money(sale.cash + sale.momo)} is taken off your cash or MoMo. ` : ''}${sale.credit ? `${sale.customerName} no longer owes ${money(sale.credit)} for it. ` : ''}The sale stays in the list, marked as cancelled.`,
      yes: 'Cancel the sale', no: 'Keep it', danger: true,
    });
    if (yes && (await attempt(() => voidSale(id)))) { toast('Sale cancelled. Stock is back.'); onClose(); }
  };
  return (
    <Sheet title={`${sale.kind === 'return' ? 'Return' : 'Sale'} ${sale.no}`} onClose={onClose}>
      <p class="muted">{showDay(sale.day)} at {showTime(sale.at)}{sale.status === 'void' && ' · Cancelled'}</p>
      <div class="list">
        {items.map((i) => (
          <div key={i.id} class="item wrap">
            <span class="grow"><span class="bold">{Math.abs(i.qty)} × {fullName(i.name, i.label)}</span><br />
              <span class="small muted">{money(i.unitPrice)} each{i.discount > 0 && `, ${money(i.discount)} off`}{i.returnedQty > 0 && ` · ${i.returnedQty} returned`}{i.bundleName && ` · in ${i.bundleName}`}</span></span>
            <b class="nowrap">{money(i.total)}</b>
            {live && i.returnedQty < i.qty && <button class="btn" onClick={() => setReturning(i)}>Return</button>}
          </div>
        ))}
      </div>
      <div class="row"><span class="grow">Total</span><b class="big">{money(sale.total)}</b></div>
      {sale.cash !== 0 && <div class="row"><span class="grow">Cash</span><b>{money(sale.cash)}</b></div>}
      {sale.momo !== 0 && <div class="row"><span class="grow">MoMo{sale.momoNote && ` (${sale.momoNote})`}</span><b>{money(sale.momo)}</b></div>}
      {sale.credit !== 0 && <div class="row"><span class="grow">{sale.kind === 'return' ? 'Taken off credit' : 'Pay later'}</span><b>{money(sale.credit)}</b></div>}
      {sale.customerName && <div class="row"><span class="grow">Customer</span><b>{sale.customerName}</b></div>}
      {live && items.every((i) => i.returnedQty === 0) && <button class="btn danger full" onClick={cancel}>Cancel this sale</button>}
    </Sheet>
  );
}

function ReturnSheet({ item, onClose }: { item: SaleItem; onClose: () => void }) {
  const [qty, setQty] = useState(1);
  const [condition, setCondition] = useState<'good' | 'damaged'>('good');
  const split = useLive(() => refundSplit(item, qty), [item.id, qty]);
  const save = async (by: 'cash' | 'momo') => {
    if (await attempt(() => returnItem(item.id, qty, by, condition))) { toast(split?.giveBack ? `${money(split.giveBack)} given back` : 'Return saved'); onClose(); }
  };
  return (
    <Sheet title={`Return ${fullName(item.name, item.label)}`} onClose={onClose}>
      <div class="row"><span class="grow bold">How many?</span><Stepper name={item.name} qty={qty} onQty={setQty} max={item.qty - item.returnedQty} /></div>
      <Chips label="Condition" value={condition} onPick={setCondition} options={[['good', 'Can be sold again'], ['damaged', 'Damaged or opened']]} />
      {split && split.offDebt > 0 && <div class="row"><span class="grow">Taken off what they owe</span><b>{money(split.offDebt)}</b></div>}
      {split && <div class="row"><span class="grow bold">Give back</span><b class="big">{money(split.giveBack)}</b></div>}
      {split && (split.giveBack > 0 || !split.offDebt ? (
        <div class="row">
          <button class="btn cash pay" onClick={() => save('cash')}><Icon name="cash" /> Cash</button>
          <button class="btn momo pay" onClick={() => save('momo')}><Icon name="momo" /> MoMo</button>
        </div>
      ) : <button class="btn main full" onClick={() => save('cash')}>Save return</button>)}
    </Sheet>
  );
}

const nameOf = (i: Item) => fullName(i.product.name, i.variant.label);

function LowStock() {
  const today = useToday();
  const items = useLive(async () => (await loadCatalog()).items.filter((i) => isLow(i.variant)).sort((a, b) => a.variant.stock - b.variant.stock), []);
  if (!items) return null;
  if (!items.length) return <Empty title="Nothing to restock" art="jar"><p class="muted">Products show here when only a few are left.</p></Empty>;
  const buy = (i: Item) => Math.max(1, i.variant.reorderAt * 2 - i.variant.stock);
  const cost = items.reduce((s, i) => s + buy(i) * i.variant.lastCost, 0);
  const text = [
    `Shopping list ${showDay(today)}`,
    ...items.map((i) => `- ${buy(i)} x ${nameOf(i)} (last cost ${money(i.variant.lastCost)} each)`),
    `About ${money(cost)} in total`,
  ].join('\n').replace(/\u00a0/g, ' ');
  return (
    <>
      <div class="card stack">
        <div class="row"><span class="grow">Money needed, at your last cost prices</span><b class="big nowrap">{money(cost)}</b></div>
        <div class="row">
          <button class="btn main grow" onClick={() => shareText('Shopping list', text)}>Share list</button>
          <button class="btn grow" onClick={() => copyText(text)}>Copy list</button>
        </div>
      </div>
      <div class="list">
        {items.map((i) => (
          <a key={i.id} class="item" href={`#/product/${i.product.id}`}>
            <span class="grow"><span class="bold">{nameOf(i)}</span><br /><span class="small muted">Buy about {buy(i)}</span></span>
            <StockBadge v={i.variant} />
          </a>
        ))}
      </div>
    </>
  );
}

function Expiring() {
  const today = useToday();
  const { expiryFar } = useSettings();
  const rows = useLive(async () => expiringSoon((await loadCatalog()).items, expiryFar, today), [expiryFar, today]);
  if (!rows) return null;
  if (!rows.length) return <Empty title="Nothing expiring soon" art="jar"><p class="muted">Items show here {expiryFar} days before they expire.</p></Empty>;
  return (
    <div class="list">
      {rows.map(({ item, batch }) => (
        <a key={batch.id} class="item" href={`#/product/${item.product.id}`}>
          <span class="grow"><span class="bold">{nameOf(item)}</span><br />
            <span class="small muted">{batch.qtyLeft} left · {showDay(batch.expiresOn)} · cost {money(batch.qtyLeft * batch.unitCost)}</span></span>
          <ExpiryBadge day={batch.expiresOn} />
        </a>
      ))}
    </div>
  );
}

function NotSelling() {
  const today = useToday();
  const [days, setDays] = useState<'30' | '60' | '90'>('30');
  const [price, setPrice] = useState<Item | null>(null);
  const rows = useLive(async () => notSelling((await loadCatalog()).items, Number(days), today), [days, today]);
  return (
    <>
      <Chips label="Period" value={days} onPick={setDays} options={[['30', 'Last 30 days'], ['60', '60 days'], ['90', '90 days']]} />
      {rows && !rows.length && (
        <Empty title="Everything is moving" art="jar"><p class="muted">Items show here when they have been on the shelf for {days} days and hardly sell.</p></Empty>
      )}
      {rows && rows.length > 0 && (
        <>
          <p>Money sitting on the shelf: <b>{money(rows.reduce((s, r) => s + r.tiedUp, 0))}</b></p>
          {rows.map(({ item, pace, sold, tiedUp }) => (
            <section key={item.id} class="card stack">
              <div class="row">
                <div class="grow"><a class="bold" style={{ color: 'inherit' }} href={`#/product/${item.product.id}`}>{nameOf(item)}</a>
                  <div class="small muted">{item.variant.stock} left · {money(tiedUp)} tied up</div></div>
                {pace === 'none' ? <Badge kind="danger" icon="warn">None sold</Badge> : <Badge kind="warn" icon="clock">Slow: {sold} sold</Badge>}
              </div>
              <div class="row wrap">
                <button class="btn grow" onClick={() => setPrice(item)}>Lower price</button>
                <button class="btn grow" onClick={() => takeOffShelf({ productId: item.product.id, variantId: item.product.simple ? undefined : item.id }, nameOf(item), item.variant.stock)}>Take Off Shelf</button>
              </div>
            </section>
          ))}
        </>
      )}
      {price && <PriceSheet item={price} onClose={() => setPrice(null)} />}
    </>
  );
}
