// Money going out: expenses and suppliers.
import { useState } from 'preact/hooks';
import { addExpense, deleteExpense, deleteSupplier, deleteSupplierPayment, paySupplier, saveSupplier } from '../db/ledger';
import { ShopError, fullName, type PayChoice } from '../db/ops';
import { supplierRows } from '../db/queries';
import { db, type Expense, type PaidWith, type Supplier, type SupplierPayment } from '../db/schema';
import { addDays, endOfMonth, monthName, showDay, startOfMonth } from '../domain/dates';
import { money, parseMoney, plainMoney } from '../domain/money';
import {
  Badge, Chips, DateText, Empty, Field, Icon, MoneyText, NamedPicker, Sheet, Text, Top, ask, attempt, go, toast, useLive, useToday, type NamedChoice,
} from '../ui/kit';

const PAID_WITH: [PaidWith, string][] = [['cash', 'Shop cash'], ['momo', 'Shop MoMo'], ['other', 'My own money']];
const paidWords = (m: PaidWith) => PAID_WITH.find(([k]) => k === m)![1];

// ---------- Expenses ----------

const KINDS = ['Transport', 'Bags & packaging', 'Shop rent', 'Electricity', 'MoMo charges', 'Phone & data', 'Helper’s pay'];

export function Expenses() {
  const today = useToday();
  const [month, setMonth] = useState(startOfMonth(today));
  const [open, setOpen] = useState<'add' | Expense | null>(null);
  const rows = useLive(async () => (await db.expenses.where('day').between(month, endOfMonth(month), true, true).toArray())
    .sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at), [month]);
  const byKind = new Map<string, number>();
  for (const e of rows ?? []) byKind.set(e.category, (byKind.get(e.category) ?? 0) + e.amount);
  return (
    <>
      <button class="btn main full" onClick={() => setOpen('add')}><Icon name="plus" /> Add expense</button>
      <div class="row">
        <button class="btn icon" aria-label="Month before" onClick={() => setMonth(startOfMonth(addDays(month, -1)))}><Icon name="back" /></button>
        <b class="grow" style={{ textAlign: 'center' }}>{monthName(month)}</b>
        <button class="btn icon" aria-label="Month after" disabled={month >= startOfMonth(today)} onClick={() => setMonth(addDays(endOfMonth(month), 1))}><Icon name="next" /></button>
      </div>
      {rows && rows.length === 0 && <Empty title="No expenses this month"><p class="muted">Write down transport, bags, rent and other costs, so you see what you really earn.</p></Empty>}
      {rows && rows.length > 0 && (
        <>
          <section class="card stack tight">
            <div class="row"><span class="grow bold">Spent this month</span><b class="big nowrap">{money(rows.reduce((s, e) => s + e.amount, 0))}</b></div>
            {byKind.size > 1 && [...byKind].sort((a, b) => b[1] - a[1]).map(([k, v]) => <div key={k} class="row small"><span class="grow muted">{k}</span><span>{money(v)}</span></div>)}
          </section>
          <div class="list">
            {rows.map((e) => (
              <button key={e.id} class="item" onClick={() => setOpen(e)}>
                <span class="grow"><span class="bold">{e.category}</span><br /><span class="small muted">{showDay(e.day)} · {paidWords(e.method)}{e.note && ` · ${e.note}`}</span></span>
                <b class="nowrap">{money(e.amount)}</b>
              </button>
            ))}
          </div>
        </>
      )}
      {open === 'add' && <ExpenseSheet onClose={() => setOpen(null)} />}
      {open && open !== 'add' && (
        <Sheet title={open.category} onClose={() => setOpen(null)}>
          <div class="row"><span class="grow">{showDay(open.day)} · {paidWords(open.method)}</span><b class="big nowrap">{money(open.amount)}</b></div>
          {open.note && <p>{open.note}</p>}
          <p class="muted">Is something wrong? Delete it, then add it again.</p>
          <button class="btn danger full" onClick={async () => {
            if (await ask({ title: 'Delete this expense?', body: 'The money goes back into your cash or MoMo count.', yes: 'Delete', no: 'Keep it', danger: true })
              && await attempt(() => deleteExpense(open.id))) { toast('Expense deleted'); setOpen(null); }
          }}>Delete expense</button>
        </Sheet>
      )}
    </>
  );
}

function ExpenseSheet({ onClose }: { onClose: () => void }) {
  const today = useToday();
  const [kind, setKind] = useState('');
  const [other, setOther] = useState('');
  const [text, setText] = useState('');
  const [method, setMethod] = useState<PaidWith>('cash');
  const [day, setDay] = useState(today);
  const [note, setNote] = useState('');
  const save = async () => {
    const ok = await attempt(async () => {
      const amount = parseMoney(text);
      if (amount === null) throw new ShopError('Enter the amount, like 12 or 12.50.');
      await addExpense({ day: day || today, category: kind === '+' ? other : kind, amount, method, note });
    });
    if (ok) { toast('Expense saved'); onClose(); }
  };
  return (
    <Sheet title="Add expense" onClose={onClose}>
      <div class="chips flow" role="group" aria-label="What was it for?">
        {[...KINDS.map((k) => [k, k]), ['+', 'Other']].map(([id, words]) => (
          <button key={id} class="chip" aria-pressed={kind === id} onClick={() => setKind(id!)}>{words}</button>
        ))}
      </div>
      {kind === '+' && <Field label="What was it for?"><Text value={other} onValue={setOther} /></Field>}
      <Field label="How much?"><MoneyText value={text} onValue={setText} /></Field>
      <div class="stack tight"><span class="bold">Paid from</span><Chips flow label="Paid from" value={method} onPick={setMethod} options={PAID_WITH} /></div>
      <button class="btn main full" onClick={save}>Save expense</button>
      <div class="two">
        <Field label="Day"><DateText value={day} onValue={setDay} /></Field>
        <Field label="Note (optional)"><Text value={note} onValue={setNote} /></Field>
      </div>
      <p class="small muted">Do not add stock you bought here: use Restock. For a tester, use “Fix stock” on the product.</p>
    </Sheet>
  );
}

// ---------- Suppliers ----------

/** The supplier chosen in a form, saving a newly typed name first. */
export const supplierIdOf = async (c: NamedChoice): Promise<string> =>
  c.fresh?.trim() ? saveSupplier({ name: c.fresh, phone: '', note: '' }) : c.id;

const PAY_CHOICES: [PayChoice, string][] = [
  ['other', 'My own money, or paid before'], ['cash', 'Shop cash'], ['momo', 'Shop MoMo'], ['owe', 'Not paid yet (I owe)'],
];
export function SupplierFields({ supplier, onSupplier, pay, onPay }: { supplier: NamedChoice; onSupplier: (c: NamedChoice) => void; pay?: PayChoice; onPay?: (p: PayChoice) => void }) {
  const list = useLive(() => db.suppliers.toArray(), []);
  return (
    <>
      <NamedPicker label="Bought from (optional)" list={list ?? []} value={supplier} onValue={onSupplier} />
      {pay && (
        <Field label="Paid with">
          <select class="input" value={pay} onChange={(e) => onPay!(e.currentTarget.value as PayChoice)}>
            {PAY_CHOICES.map(([k, words]) => <option key={k} value={k}>{words}</option>)}
          </select>
        </Field>
      )}
    </>
  );
}

const Owed = ({ value }: { value: number }) =>
  value > 0 ? <Badge kind="warn" icon="warn">You owe {money(value)}</Badge> : value < 0 ? <Badge>Paid {money(-value)} extra</Badge> : <Badge kind="good" icon="check">Nothing owed</Badge>;

export function Suppliers() {
  const rows = useLive(supplierRows, []);
  const [adding, setAdding] = useState(false);
  if (!rows) return null;
  const owed = rows.reduce((s, r) => s + Math.max(0, r.owed), 0);
  return (
    <>
      <button class="btn main full" onClick={() => setAdding(true)}><Icon name="plus" /> Add supplier</button>
      {rows.length === 0 ? (
        <Empty title="No suppliers yet" art="jar"><p class="muted">Add the people you buy from. You will see what you bought, what you paid, and what you still owe.</p></Empty>
      ) : (
        <>
          <div class="card row"><span class="grow">You owe suppliers</span><b class="big nowrap">{money(owed)}</b></div>
          <div class="list">
            {rows.map(({ supplier: s, bought, owed: left }) => (
              <a key={s.id} class="item" href={`#/supplier/${s.id}`}>
                <span class="grow"><span class="bold">{s.name}</span><br /><span class="small muted">Bought {money(bought)} in all</span><br /><Owed value={left} /></span>
                <Icon name="next" size={18} />
              </a>
            ))}
          </div>
        </>
      )}
      {adding && <SupplierSheet onClose={() => setAdding(false)} />}
    </>
  );
}

export function SupplierPage({ id }: { id: string }) {
  const [open, setOpen] = useState<'' | 'pay' | 'edit'>('');
  const data = useLive(async () => {
    const row = (await supplierRows()).find((r) => r.supplier.id === id);
    if (!row) return null;
    const purchases = (await db.purchases.where('supplierId').equals(id).toArray()).sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at);
    const payments = await db.supplierPayments.where('supplierId').equals(id).toArray();
    return { ...row, purchases, payments };
  }, [id]);
  if (data === undefined) return <main class="page" />;
  if (!data) return <main class="page"><Top title="Not found" back="/more/suppliers" /><p>This supplier is no longer in your list.</p></main>;
  const { supplier, bought, owed, purchases, payments } = data;
  const paidNow = new Map(payments.filter((p) => p.purchaseId).map((p) => [p.purchaseId, p]));
  const later = payments.filter((p) => !p.purchaseId).sort((a, b) => b.at - a.at);
  const paid = (m: PaidWith) => payments.reduce((s, p) => s + (p.method === m ? p.amount : 0), 0);
  const remove = async (p: SupplierPayment) => {
    if (await ask({ title: 'Delete this payment?', body: `You will owe ${money(p.amount)} again. Only do this if it was a mistake.`, yes: 'Delete payment', no: 'Keep it', danger: true })
      && await attempt(() => deleteSupplierPayment(p.id))) toast('Payment deleted');
  };
  return (
    <main class="page">
      <Top title={supplier.name} back="/more/suppliers"><button class="btn" onClick={() => setOpen('edit')}>Change</button></Top>
      {supplier.phone && <a class="btn" href={`tel:${supplier.phone.replace(/[^\d+]/g, '')}`}>Call {supplier.phone}</a>}
      {supplier.note && <p>{supplier.note}</p>}
      <section class="card stack tight">
        <div class="row"><span class="grow">Bought in all</span><b>{money(bought)}</b></div>
        {PAID_WITH.map(([m, words]) => paid(m) > 0 && <div key={m} class="row"><span class="grow">Paid with {words.toLowerCase().replace('momo', 'MoMo')}</span><span>{money(paid(m))}</span></div>)}
        <div class="row"><span class="grow bold">{owed < 0 ? 'Paid extra' : 'You still owe'}</span><b class="big nowrap">{money(Math.abs(owed))}</b></div>
        {owed > 0 && <button class="btn main full" onClick={() => setOpen('pay')}>Record payment</button>}
      </section>
      <h2>What you bought</h2>
      {purchases.length === 0 ? <p class="muted">Choose this supplier when you add or restock a product.</p> : (
        <div class="list">
          {purchases.slice(0, 60).map((p) => (
            <a key={p.id} class="item" href={`#/product/${p.productId}`}>
              <span class="grow"><span class="bold">{p.qty} × {fullName(p.name, p.label)}</span><br />
                <span class="small muted">{showDay(p.day)} · {money(p.unitCost)} each{!paidNow.has(p.id) && ' · on credit'}</span></span>
              <b class="nowrap">{money(p.total)}</b>
            </a>
          ))}
        </div>
      )}
      {later.length > 0 && (
        <>
          <h2>Payments made later</h2>
          <div class="list">
            {later.map((p) => (
              <div key={p.id} class="item">
                <span class="grow">{paidWords(p.method)}<br /><span class="small muted">{showDay(p.day)}{p.note && ` · ${p.note}`}</span></span>
                <b class="nowrap">{money(p.amount)}</b>
                <button class="btn icon plain" aria-label={`Delete payment of ${money(p.amount)}`} onClick={() => remove(p)}><Icon name="close" /></button>
              </div>
            ))}
          </div>
        </>
      )}
      {open === 'edit' && <SupplierSheet supplier={supplier} onClose={() => setOpen('')} />}
      {open === 'pay' && <PaySupplierSheet supplier={supplier} owed={owed} onClose={() => setOpen('')} />}
    </main>
  );
}

function PaySupplierSheet({ supplier, owed, onClose }: { supplier: Supplier; owed: number; onClose: () => void }) {
  const [text, setText] = useState('');
  const [method, setMethod] = useState<PaidWith>('cash');
  const [note, setNote] = useState('');
  const value = parseMoney(text);
  const save = async () => {
    const ok = await attempt(async () => {
      if (value === null) throw new ShopError('Enter the amount, like 12 or 12.50.');
      await paySupplier(supplier.id, value, method, note);
    });
    if (ok) { toast(`${money(value!)} paid to ${supplier.name}`); onClose(); }
  };
  return (
    <Sheet title={`Pay ${supplier.name}`} onClose={onClose}>
      <div class="row"><span class="grow">You owe</span><b class="big nowrap">{money(owed)}</b></div>
      <Field label="How much did you pay?"><MoneyText value={text} onValue={setText} /></Field>
      <button class="chip" aria-pressed={value === owed} onClick={() => setText(plainMoney(owed))}>All of it</button>
      <div class="stack tight"><span class="bold">Paid from</span><Chips flow label="Paid from" value={method} onPick={setMethod} options={PAID_WITH} /></div>
      <button class="btn main full" onClick={save}>Save payment</button>
      <Field label="Note (optional)"><Text value={note} onValue={setNote} /></Field>
    </Sheet>
  );
}

function SupplierSheet({ supplier, onClose }: { supplier?: Supplier; onClose: () => void }) {
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [note, setNote] = useState(supplier?.note ?? '');
  return (
    <Sheet title={supplier ? 'Change supplier' : 'New supplier'} onClose={onClose}>
      <Field label="Name"><Text value={name} onValue={setName} /></Field>
      <Field label="Phone (optional)"><Text value={phone} onValue={setPhone} inputMode="tel" /></Field>
      <Field label="Notes (optional)"><Text value={note} onValue={setNote} placeholder="e.g. Stall by the main gate" /></Field>
      <button class="btn main full" onClick={async () => { if (await attempt(() => saveSupplier({ name, phone, note }, supplier?.id))) { toast('Saved'); onClose(); } }}>Save</button>
      {supplier && <button class="btn danger full" onClick={async () => {
        if (await ask({ title: `Delete ${supplier.name}?`, yes: 'Delete', no: 'Keep', danger: true }) && await attempt(() => deleteSupplier(supplier.id))) { onClose(); go('/more/suppliers'); }
      }}>Delete supplier</button>}
    </Sheet>
  );
}

/** Wholesale prices over time for one product, so she can see who sells cheapest. */
export function CostHistory({ productId }: { productId: string }) {
  const rows = useLive(async () => {
    const names = new Map((await db.suppliers.toArray()).map((s) => [s.id, s.name]));
    const list = await db.purchases.where('productId').equals(productId).toArray();
    const best = new Map<string, number>();
    for (const p of list) best.set(p.variantId, Math.min(best.get(p.variantId) ?? Infinity, p.unitCost));
    return list.sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at).slice(0, 40)
      .map((p) => ({ ...p, from: names.get(p.supplierId) ?? '', best: p.unitCost === best.get(p.variantId) }));
  }, [productId]);
  if (!rows || rows.length < 2) return null;
  const varied = rows.some((r) => !r.best);
  return (
    <details class="card">
      <summary>Compare cost prices</summary>
      {rows.map((r) => (
        <div key={r.id} class="row" style={{ padding: '0.4rem 0' }}>
          <span class="grow">{r.from || 'No supplier noted'}{r.label && ` · ${r.label}`}<br /><span class="small muted">{showDay(r.day)} · bought {r.qty}</span></span>
          <span class="stack tight right"><b class="nowrap">{money(r.unitCost)}</b>{varied && r.best && <Badge kind="good" icon="check">Cheapest</Badge>}</span>
        </div>
      ))}
    </details>
  );
}
