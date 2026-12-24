import { useState } from 'preact/hooks';
import {
  BLANK_CUSTOMER, deleteCreditPayment, deleteCustomer, payCustomerCredit, saveCustomer, setDueDate, type CustomerInput,
} from '../db/ledger';
import { ShopError, fullName } from '../db/ops';
import { customerRows, type CustomerRow } from '../db/queries';
import { db, type CreditEntry } from '../db/schema';
import { reminderFor, reminderText, type Debt } from '../domain/credit';
import { addDays, showDay } from '../domain/dates';
import { money, parseMoney, plainMoney } from '../domain/money';
import {
  Badge, Chips, DateText, Empty, Field, Icon, MoneyText, Search, Sheet, Text, Top, ask, attempt, copyText, go, shareText, toast, useLive, useSettings, useToday,
} from '../ui/kit';
import { SaleSheet } from './reports';

export function DueBadge({ day }: { day: string }) {
  const today = useToday();
  if (!day) return <Badge>No due date</Badge>;
  if (day < today) return <Badge kind="danger" icon="warn">Overdue since {showDay(day)}</Badge>;
  if (day === today) return <Badge kind="warn" icon="clock">Due today</Badge>;
  return <Badge kind={day <= addDays(today, 3) ? 'warn' : ''} icon="clock">Due {showDay(day)}</Badge>;
}
const nextDue = (debts: Debt[]) => debts.find((d) => d.dueOn)?.dueOn ?? '';

export function Customers() {
  const today = useToday();
  const rows = useLive(() => customerRows(today), [today]);
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState<'all' | 'owes' | 'overdue'>('all');
  const [adding, setAdding] = useState(false);
  if (!rows) return <main class="page" />;
  const add = <button class="btn main" onClick={() => setAdding(true)}><Icon name="plus" /> Add</button>;
  const sheet = adding && <CustomerSheet onClose={() => setAdding(false)} onSaved={(id) => go(`/customers/${id}`)} />;
  if (!rows.length)
    return (
      <main class="page">
        <Top title="Customers" />
        <Empty title="No customers yet">
          <p class="muted">Add a regular customer to remember their shades, and to keep track of what they owe you.</p>
          <button class="btn main" onClick={() => setAdding(true)}><Icon name="plus" /> Add a customer</button>
        </Empty>
        {sheet}
      </main>
    );
  const owed = rows.reduce((s, r) => s + r.owes, 0);
  const late = rows.filter((r) => r.overdue).length;
  const q = query.trim().toLowerCase();
  const list = rows.filter((r) => (chip === 'all' || (chip === 'owes' ? r.owes > 0 : r.overdue))
    && (!q || r.customer.name.toLowerCase().includes(q) || r.customer.phone.includes(q)));
  return (
    <main class="page">
      <Top title="Customers">{add}</Top>
      <div class="card row">
        <span class="grow">Customers owe you<br />{late > 0 && <Badge kind="danger" icon="warn">{late} overdue</Badge>}</span>
        <b class="big nowrap">{money(owed)}</b>
      </div>
      <Search placeholder="Find a customer" onQuery={setQuery} />
      <Chips label="Filter" value={chip} onPick={setChip} options={[['all', 'All'], ['owes', 'Owes me'], ['overdue', 'Overdue']]} />
      {list.length === 0 ? <p class="muted">Nobody here.</p> : (
        <div class="list">
          {list.map(({ customer: c, owes, debts }) => (
            <a key={c.id} class="item" href={`#/customers/${c.id}`}>
              <span class="grow">
                <span class="bold">{c.name}</span>
                {c.phone && <><br /><span class="small muted">{c.phone}</span></>}
                {owes > 0 && <><br /><DueBadge day={nextDue(debts)} /></>}
                {c.followUpOn && c.followUpOn <= today && <><br /><Badge kind="warn" icon="clock">Follow up</Badge></>}
              </span>
              {owes > 0 && <b class="nowrap">{money(owes)}</b>}
              <Icon name="next" size={18} />
            </a>
          ))}
        </div>
      )}
      {sheet}
    </main>
  );
}

const ENTRY_WORDS: Record<CreditEntry['kind'], string> = {
  sale: 'Bought on credit', payment: 'Paid', void: 'Sale cancelled', return: 'Items returned',
};
type Open = { kind: 'pay' | 'remind' | 'edit' } | { kind: 'due'; debt: Debt } | { kind: 'sale'; id: string } | null;

export function CustomerPage({ id }: { id: string }) {
  const today = useToday();
  const [open, setOpen] = useState<Open>(null);
  const data = useLive(async () => {
    const row = (await customerRows(today)).find((r) => r.customer.id === id);
    if (!row) return null;
    const entries = (await db.creditEntries.where('customerId').equals(id).sortBy('at')).reverse();
    const sales = (await db.sales.where('customerId').equals(id).filter((s) => s.kind === 'sale' && s.status === 'done').sortBy('at')).reverse();
    const items = await db.saleItems.where('saleId').anyOf(sales.slice(0, 20).map((s) => s.id)).toArray();
    return { row, entries, sales, items };
  }, [id, today]);
  if (data === undefined) return <main class="page" />;
  if (!data) return <main class="page"><Top title="Not found" back="/customers" /><p>This customer is no longer in your list.</p></main>;
  const { row, entries, sales, items } = data;
  const { customer: c, owes, debts } = row;
  const notes = [['Favourite shades', c.shades], ['Skin type', c.skin], ['Notes', c.note]].filter(([, v]) => v);
  const close = () => setOpen(null);
  const removePayment = async (e: CreditEntry) => {
    const yes = await ask({
      title: 'Delete this payment?', body: `${money(-e.amount)} will be owed again. Only do this if it was a mistake.`, yes: 'Delete payment', no: 'Keep it', danger: true,
    });
    if (yes && (await attempt(() => deleteCreditPayment(e.id)))) toast('Payment deleted');
  };
  return (
    <main class="page">
      <Top title={c.name} back="/customers"><button class="btn" onClick={() => setOpen({ kind: 'edit' })}>Change</button></Top>
      {c.phone && <a class="btn" href={`tel:${c.phone.replace(/[^\d+]/g, '')}`}>Call {c.phone}</a>}
      <section class="card stack">
        <div class="row"><span class="grow bold">{owes > 0 ? 'Owes you' : 'Owes nothing'}</span><b class="big nowrap">{money(owes)}</b></div>
        {debts.map((d) => (
          <button key={d.saleId} class="item" style={{ padding: 0 }} onClick={() => setOpen({ kind: 'due', debt: d })}>
            <span class="grow"><DueBadge day={d.dueOn} /></span><b class="nowrap">{money(d.left)}</b><Icon name="next" size={18} />
          </button>
        ))}
        {owes > 0 && (
          <div class="row">
            <button class="btn main grow" onClick={() => setOpen({ kind: 'pay' })}>Record payment</button>
            <button class="btn grow" onClick={() => setOpen({ kind: 'remind' })}>Remind</button>
          </div>
        )}
      </section>
      {(notes.length > 0 || c.followUpOn) && (
        <section class="card stack tight">
          {notes.map(([label, value]) => <p key={label}><span class="small muted">{label}</span><br />{value}</p>)}
          {c.followUpOn && (
            <div class="row">
              <p class="grow"><span class="small muted">Follow up on {showDay(c.followUpOn)}</span><br />{c.followUpNote || 'Ask if they need more'}</p>
              {c.followUpOn <= today && <button class="btn" onClick={() => attempt(() => saveCustomer({ ...c, followUpOn: '', followUpNote: '' }, id))}>Done</button>}
            </div>
          )}
        </section>
      )}
      <h2>What they bought</h2>
      {sales.length === 0 ? <p class="muted">Choose this customer in “See sale” when you sell, and it will show here.</p> : (
        <div class="list">
          {sales.slice(0, 20).map((s) => (
            <button key={s.id} class="item" onClick={() => setOpen({ kind: 'sale', id: s.id })}>
              <span class="grow">{items.filter((i) => i.saleId === s.id).map((i) => `${i.qty} ${fullName(i.name, i.label)}`).join(', ')}
                <br /><span class="small muted">{showDay(s.day)}</span></span>
              <b class="nowrap">{money(s.total)}</b>
            </button>
          ))}
        </div>
      )}
      {entries.length > 0 && (
        <details class="card">
          <summary>Credit history</summary>
          {entries.map((e) => (
            <div key={e.id} class="row" style={{ padding: '0.4rem 0' }}>
              <span class="grow">{ENTRY_WORDS[e.kind]}{e.method && ` by ${e.method === 'cash' ? 'Cash' : 'MoMo'}`}
                <br /><span class="small muted">{showDay(e.day)}{e.note && ` · ${e.note}`}</span></span>
              <b class="nowrap">{money(e.amount)}</b>
              {e.kind === 'payment' && <button class="btn icon plain" aria-label={`Delete payment of ${money(-e.amount)}`} onClick={() => removePayment(e)}><Icon name="close" /></button>}
            </div>
          ))}
        </details>
      )}
      {open?.kind === 'pay' && <PaySheet row={row} onClose={close} />}
      {open?.kind === 'remind' && <RemindSheet row={row} onClose={close} />}
      {open?.kind === 'due' && <DueSheet debt={open.debt} onClose={close} />}
      {open?.kind === 'sale' && <SaleSheet id={open.id} onClose={close} />}
      {open?.kind === 'edit' && <CustomerSheet id={id} start={c} onClose={close} />}
    </main>
  );
}

function PaySheet({ row, onClose }: { row: CustomerRow; onClose: () => void }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const value = parseMoney(text);
  const save = async (method: 'cash' | 'momo') => {
    const ok = await attempt(async () => {
      if (value === null) throw new ShopError('Enter the amount, like 12 or 12.50.');
      await payCustomerCredit(row.customer.id, value, method, note);
    });
    if (ok) { toast(`${money(value!)} received from ${row.customer.name}`); onClose(); }
  };
  return (
    <Sheet title={`${row.customer.name} pays`} onClose={onClose}>
      <div class="row"><span class="grow">Owes you</span><b class="big nowrap">{money(row.owes)}</b></div>
      <Field label="How much did they pay?"><MoneyText value={text} onValue={setText} /></Field>
      <button class="chip" aria-pressed={value === row.owes} onClick={() => setText(plainMoney(row.owes))}>All of it</button>
      {value !== null && value > 0 && value <= row.owes && <p class="muted">Left to pay: <b>{money(row.owes - value)}</b></p>}
      <Field label="Note (optional)"><Text value={note} onValue={setNote} /></Field>
      <div class="row">
        <button class="btn cash pay" onClick={() => save('cash')}><Icon name="cash" /> Cash</button>
        <button class="btn momo pay" onClick={() => save('momo')}><Icon name="momo" /> MoMo</button>
      </div>
    </Sheet>
  );
}

function RemindSheet({ row, onClose }: { row: CustomerRow; onClose: () => void }) {
  const today = useToday();
  const { shopName } = useSettings();
  const about = reminderFor(row.debts, today);
  const [text, setText] = useState(() => reminderText({
    name: row.customer.name, shop: shopName, owes: money(about.amount).replace(/\u00a0/g, ' '), dueOn: showDay(about.dueOn), overdue: about.overdue,
  }));
  const phone = row.customer.phone.replace(/[^\d+]/g, '');
  return (
    <Sheet title="Send a reminder" onClose={onClose}>
      <Field label="Message (you can change it)">
        <textarea class="input" rows={6} value={text} onInput={(e) => setText(e.currentTarget.value)} />
      </Field>
      {/* "?&body=" is understood by both Android and iPhone */}
      {phone && <a class="btn main full" href={`sms:${phone}?&body=${encodeURIComponent(text)}`}>Send by SMS</a>}
      <button class={`btn full ${phone ? '' : 'main'}`} onClick={() => shareText('Reminder', text)}>Share (WhatsApp and others)</button>
      <button class="btn full" onClick={() => copyText(text)}>Copy message</button>
    </Sheet>
  );
}

function DueSheet({ debt, onClose }: { debt: Debt; onClose: () => void }) {
  const [day, setDay] = useState(debt.dueOn);
  return (
    <Sheet title={`${money(debt.left)} still to pay`} onClose={onClose}>
      <DuePicker value={day} onValue={setDay} />
      <button class="btn main full" onClick={async () => { if (await attempt(() => setDueDate(debt.saleId, day))) { toast('Saved'); onClose(); } }}>Save date</button>
    </Sheet>
  );
}

export function DuePicker({ value, onValue }: { value: string; onValue: (v: string) => void }) {
  const today = useToday();
  return (
    <>
      <Field label="When will they pay? (optional)"><DateText value={value} onValue={onValue} /></Field>
      <div class="chips">
        {([[7, '1 week'], [14, '2 weeks'], [30, '30 days']] as const).map(([n, words]) => (
          <button key={n} class="chip" aria-pressed={value === addDays(today, n)} onClick={() => onValue(addDays(today, n))}>{words}</button>
        ))}
      </div>
    </>
  );
}

function CustomerSheet({ id, start, onClose, onSaved }: { id?: string; start?: CustomerInput; onClose: () => void; onSaved?: (id: string) => void }) {
  const [c, setC] = useState<CustomerInput>(start ?? BLANK_CUSTOMER);
  const set = (key: keyof CustomerInput) => (value: string) => setC((old) => ({ ...old, [key]: value }));
  const save = async () => {
    let saved = '';
    const { name, phone, shades, skin, note, followUpOn, followUpNote } = c;
    if (!(await attempt(async () => { saved = await saveCustomer({ name, phone, shades, skin, note, followUpOn, followUpNote }, id); }))) return;
    toast(`${name.trim()} saved`);
    onClose();
    onSaved?.(saved);
  };
  const remove = async () => {
    const yes = await ask({ title: `Delete ${c.name}?`, body: 'Their notes are erased. Past sales stay in your reports.', yes: 'Delete', no: 'Keep', danger: true });
    if (yes && (await attempt(() => deleteCustomer(id!)))) { onClose(); go('/customers'); }
  };
  return (
    <Sheet title={id ? 'Change customer' : 'New customer'} onClose={onClose}>
      <Field label="Name"><Text value={c.name} onValue={set('name')} /></Field>
      <Field label="Phone (optional)"><Text value={c.phone} onValue={set('phone')} inputMode="tel" /></Field>
      <Field label="Favourite shades (optional)"><Text value={c.shades} onValue={set('shades')} placeholder="e.g. Red, warm brown" /></Field>
      <Field label="Skin type (optional)"><Text value={c.skin} onValue={set('skin')} placeholder="e.g. Dry, oily" /></Field>
      <Field label="Notes (optional)"><Text value={c.note} onValue={set('note')} /></Field>
      <div class="two">
        <Field label="Follow up on"><DateText value={c.followUpOn} onValue={set('followUpOn')} /></Field>
        <Field label="About what"><Text value={c.followUpNote} onValue={set('followUpNote')} placeholder="e.g. Cream finished" /></Field>
      </div>
      <button class="btn main full" onClick={save}>Save</button>
      {id && <button class="btn danger full" onClick={remove}>Delete customer</button>}
    </Sheet>
  );
}
