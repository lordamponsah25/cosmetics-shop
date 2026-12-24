import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import {
  backupName, creditCsv, downloadFile, expensesCsv, makeBackup, markBackedUp, readBackup, readSnapshot, restoreBackup, salesCsv, shareFile, stockCsv, type BackupFile,
} from '../db/backup';
import { ShopError, deleteNamed, fullName, purge, saveNamed, saveSettings, setShelf } from '../db/ops';
import { DEFAULT_SETTINGS, db, enterPractice, isPractice, leavePractice, type Named } from '../db/schema';
import { localDay, showDay, showTime } from '../domain/dates';
import { Badge, Empty, Field, Icon, NumberText, Sheet, Text, Top, ask, attempt, toast, useHelper, useLive, useRole, useSettings, useToday, type IconName } from '../ui/kit';
import { Closing } from './closing';
import { Comfort, useBackupAge } from './comfort';
import { GiftSets } from './gift-sets';
import { InstallGuide } from './install';
import { LeaveHelper, LockPage } from './lock';
import { Phones, SyncLine, canShare, useLink } from './phones';
import { Expenses, Suppliers } from './spending';
import { Trip } from './trip';

type Page = [title: string, page: () => ComponentChildren, icon: IconName, tone: string];
const GROUPS: [string, Record<string, Page>][] = [
  ['Every day', {
    closing: ['Closing check', Closing, 'check', 'green'],
    expenses: ['Expenses', Expenses, 'cash', 'orange'],
    trip: ['Market list', Trip, 'list', 'blue'],
  }],
  ['Your shop', {
    phones: ['Phones that share this shop', Phones, 'momo', 'blue'],
    suppliers: ['Suppliers', Suppliers, 'truck', 'violet'],
    sets: ['Gift sets', GiftSets, 'gift', 'red'],
    lists: ['Categories & brands', Lists, 'tag', 'yellow'],
    removed: ['Removed / Past Products', Removed, 'stock', 'blue'],
    history: ['Changes & cancelled sales', Changes, 'clock', 'orange'],
  }],
  ['Comfort & safety', {
    look: ['Text size & dark mode', Comfort, 'sun', 'yellow'],
    lock: ['PIN & Helper Mode', LockPage, 'lock', 'violet'],
    shop: ['Shop details', Shop, 'shop', 'red'],
    install: ['Put on Home Screen', InstallGuide, 'momo', 'green'],
  }],
];
const PAGES: Record<string, Page> = Object.assign({}, ...GROUPS.map(([, pages]) => pages));
if (!canShare) {
  delete GROUPS[1]![1].phones;
  delete PAGES.phones;
}
const HELPER_PAGES = ['look', 'install'];
const FAMILY_PAGES = ['phones', 'look', 'lock', 'install'];

export function More({ page }: { page?: string }) {
  const helper = useHelper();
  const role = useRole();
  // The page about phones is not for someone who borrowed the owner's phone in Helper Mode.
  const few = role === 'helper' ? ['phones', ...HELPER_PAGES] : helper ? HELPER_PAGES : role === 'family' ? FAMILY_PAGES : null;
  if (page === 'backup' && !isPractice && !few) return <Backup />;
  if (page && PAGES[page] && (!few || few.includes(page))) {
    const [title, Body] = PAGES[page]!;
    return <main class="page"><Top title={title} back="/more" /><Body /></main>;
  }
  return few ? <ShortMenu pages={few} /> : <Menu />;
}

const MenuLink = ({ id }: { id: string }) => {
  const [title, , icon, tone] = PAGES[id]!;
  return <a class="item" href={`#/more/${id}`}><span class={`ico ${tone}`}><Icon name={icon} size={20} /></span><span class="grow bold">{title}</span><Icon name="next" size={18} /></a>;
};

function ShortMenu({ pages }: { pages: string[] }) {
  const [open, setOpen] = useState(false);
  const shared = pages.includes('phones');
  return (
    <main class="page">
      <Top title="More" />
      {shared ? <SyncLine /> : <section class="card stack">
        <div class="row"><span class="ico blue"><Icon name="helper" /></span><span class="grow"><span class="bold">Helper Mode is on</span><br /><span class="small muted">You can sell and see stock.</span></span></div>
        <button class="btn main full" onClick={() => setOpen(true)}><Icon name="lock" /> Owner: open everything</button>
      </section>}
      <nav class="list" aria-label="More">{pages.map((id) => <MenuLink key={id} id={id} />)}</nav>
      {open && <LeaveHelper onClose={() => setOpen(false)} />}
    </main>
  );
}

function Menu() {
  const age = useBackupAge();
  const practice = async () => {
    const yes = await ask({
      title: 'Try the practice shop?',
      body: 'It opens a separate shop with pretend products. Your real shop is not touched, and one tap removes the practice shop.',
      yes: 'Open practice shop',
    });
    if (yes) enterPractice();
  };
  return (
    <main class="page">
      <Top title="More" />
      {!isPractice && (
        <a class="card row" style={{ color: 'inherit', textDecoration: 'none' }} href="#/more/backup">
          <span class={`ico ${age?.late ? 'yellow' : 'green'}`}><Icon name="save" /></span>
          <span class="grow"><span class="bold">Save Backup</span><br /><span class="small muted">Keep your records safe if the phone is lost</span>
            {age && <><br /><Badge kind={age.late ? 'warn' : 'good'} icon={age.late ? 'warn' : 'check'}>{age.text}</Badge></>}</span>
          <Icon name="next" size={18} />
        </a>
      )}
      {GROUPS.map(([title, pages]) => (
        <>
          <h2 class="group">{title}</h2>
          <nav class="list" aria-label={title}>{Object.keys(pages).map((id) => <MenuLink key={id} id={id} />)}</nav>
        </>
      ))}
      {isPractice
        ? <button class="btn full" onClick={() => leavePractice()}>Leave and remove practice shop</button>
        : <button class="btn full" onClick={practice}>Try Practice Data</button>}
    </main>
  );
}

// ---------- Backup ----------

function Backup() {
  const link = useLink();
  const age = useBackupAge();
  const today = useToday();
  const [found, setFound] = useState<BackupFile | null>(null);
  const [safe, setSafe] = useState<{ persisted: boolean; full: number }>();
  const snapshots = useLive(async () => (await db.snapshots.toArray()).sort((a, b) => b.at - a.at).map(({ day, at }) => ({ day, at })), []);
  useEffect(() => {
    void (async () => {
      const persisted = (await navigator.storage?.persisted?.()) ?? false;
      const use = await navigator.storage?.estimate?.();
      setSafe({ persisted, full: use?.quota ? (use.usage ?? 0) / use.quota : 0 });
    })().catch(() => undefined);
  }, []);

  const save = (share: boolean) => attempt(async () => {
    const text = await makeBackup();
    if (share) {
      if (!(await shareFile(backupName(), text, 'application/json'))) return toast('Not shared. Try “Save to this phone” instead.');
    } else downloadFile(backupName(), text, 'application/json');
    await markBackedUp();
    toast(share ? 'Backup shared' : 'Backup saved. Look in your Downloads or Files.');
  });
  const csv = (name: string, make: () => Promise<string>) => attempt(async () => downloadFile(`${name}-${today}.csv`, await make(), 'text/csv'));
  const choose = (file: File | undefined) => file && attempt(async () => {
    if (file.size > 300_000_000) throw new ShopError('This file is too big to be a shop backup.');
    setFound(await readBackup(await file.text()));
  });
  return (
    <main class="page">
      <Top title="Backup" back="/more" />
      <section class="card stack">
        {age && <div><Badge kind={age.late ? 'warn' : 'good'} icon={age.late ? 'warn' : 'check'}>{age.text}</Badge></div>}
        <p>{link ? 'Your shop is on every phone that shares it. A backup file is an extra copy that you keep yourself.' : 'Your records live only on this phone. Save a backup every week, and send one to a family member you trust.'}</p>
        <button class="btn main full" onClick={() => save(true)}>Send backup to someone</button>
        <button class="btn full" onClick={() => save(false)}><Icon name="save" /> Save to this phone</button>
        <p class="small muted">Anyone with the file can read your shop records.</p>
        {safe && safe.full > 0.8 && <p class="error">Phone storage for this app is almost full. Save a backup, then free some space.</p>}
        {safe && !safe.persisted && <p class="small muted">Tip: open the app from your Home Screen so the phone keeps your records longer.</p>}
      </section>
      {link ? <p class="card muted">While phones share this shop, an old backup cannot be put back, because it would undo what the other phones recorded. If a phone is lost, use your recovery code.</p> : <section class="card stack">
        <h2>Bring back a backup</h2>
        <label class="btn">Choose a backup file<input type="file" class="sr" onChange={(e) => { const box = e.currentTarget; void choose(box.files?.[0]); box.value = ''; }} /></label>
        {!!snapshots?.length && (
          <details>
            <summary>Copies kept on this phone</summary>
            <p class="small muted">Made once a day. Useful after a mistake, but not if the phone is lost.</p>
            {snapshots.map((s) => (
              <button key={s.day} class="item" style={{ padding: '0.5rem 0' }} onClick={() => attempt(async () => {
                const row = await db.snapshots.get(s.day);
                if (row) setFound(await readSnapshot(row));
              })}>
                <span class="grow">{s.day === 'before-restore' ? 'Before the last restore' : s.day === 'before-joining' ? 'Before joining the shared shop' : s.day === 'before-update' ? 'Before the app update' : showDay(s.day)}</span>
                <span class="small muted">{showDay(localDay(new Date(s.at)))} {showTime(s.at)}</span><Icon name="next" size={18} />
              </button>
            ))}
          </details>
        )}
      </section>}
      <section class="card stack">
        <h2>Lists for Excel or Sheets</h2>
        <div class="row wrap">
          <button class="btn grow" onClick={() => csv('stock', stockCsv)}>Stock list</button>
          <button class="btn grow" onClick={() => csv('sales', salesCsv)}>Sales list</button>
          <button class="btn grow" onClick={() => csv('expenses', expensesCsv)}>Expenses</button>
          <button class="btn grow" onClick={() => csv('customer-credit', creditCsv)}>Customer credit</button>
        </div>
      </section>
      {found && <RestoreSheet file={found} onClose={() => setFound(null)} />}
    </main>
  );
}

function RestoreSheet({ file, onClose }: { file: BackupFile; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const now = useLive(async () => ({ products: await db.products.count(), sales: await db.sales.count(), customers: await db.customers.count() }), []);
  const made = new Date(file.createdAt);
  const run = async () => {
    setBusy(true);
    if (await attempt(() => restoreBackup(file))) { toast('Your records are back'); onClose(); }
    else setBusy(false);
  };
  return (
    <Sheet title="Use this backup?" onClose={() => !busy && onClose()}>
      <p>Made on <b>{showDay(localDay(made))} at {showTime(made.getTime())}</b>. The file is complete.</p>
      <div class="list">
        <div class="item bold"><span class="grow" /><span style={{ width: '5rem' }} class="right">Backup</span><span style={{ width: '5rem' }} class="right">Now</span></div>
        {(['products', 'sales', 'customers'] as const).map((k) => (
          <div key={k} class="item"><span class="grow">{{ products: 'Products', sales: 'Sales', customers: 'Customers' }[k]}</span>
            <span style={{ width: '5rem' }} class="right">{file.data[k].length}</span><span style={{ width: '5rem' }} class="right">{now?.[k]}</span></div>
        ))}
      </div>
      <p class="error">Everything in the app now will be replaced. A copy of today’s records is kept on this phone first.</p>
      <button class="btn danger full" disabled={busy} onClick={run}>{busy ? 'Please wait…' : 'Replace with this backup'}</button>
      <button class="btn plain full" disabled={busy} onClick={onClose}>Keep what I have</button>
    </Sheet>
  );
}

// ---------- Small pages ----------

function Shop() {
  const s = useSettings();
  const [name, setName] = useState(s.shopName);
  const [symbol, setSymbol] = useState(s.currency);
  const [near, setNear] = useState(String(s.expiryNear));
  const [far, setFar] = useState(String(s.expiryFar));
  const save = () => attempt(async () => {
    const [a, b] = [Number(near), Number(far)];
    if (!a || b < a) throw new ShopError('The second warning must be the same as the first, or more days.');
    await saveSettings({ shopName: name.trim() || DEFAULT_SETTINGS.shopName, currency: symbol.trim() || 'GH₵', expiryNear: a, expiryFar: b });
    toast('Saved');
  });
  return (
    <div class="stack">
      <Field label="Shop name"><Text value={name} onValue={setName} /></Field>
      <Field label="Money sign"><Text value={symbol} onValue={setSymbol} maxLength={5} /></Field>
      <div class="two">
        <Field label="Urgent expiry warning" hint="Days before"><NumberText value={near} onValue={setNear} /></Field>
        <Field label="Early expiry warning" hint="Days before"><NumberText value={far} onValue={setFar} /></Field>
      </div>
      <button class="btn main full" onClick={save}>Save</button>
    </div>
  );
}

function Lists() {
  const data = useLive(async () => ({ categories: await db.categories.orderBy('id').toArray(), brands: await db.brands.orderBy('id').toArray() }), []);
  return data ? <><NamedList table="categories" title="Categories" list={data.categories} /><NamedList table="brands" title="Brands" list={data.brands} /></> : null;
}
function NamedList({ table, title, list }: { table: 'categories' | 'brands'; title: string; list: Named[] }) {
  const [fresh, setFresh] = useState('');
  const [edit, setEdit] = useState<Named | null>(null);
  return (
    <section class="card stack">
      <h2>{title}</h2>
      {list.map((n) => <button key={n.id} class="item" style={{ padding: 0 }} onClick={() => setEdit(n)}><span class="grow">{n.name}</span><span class="small muted">Change</span></button>)}
      <div class="row">
        <Text value={fresh} onValue={setFresh} placeholder="New name" />
        <button class="btn" onClick={() => attempt(async () => { await saveNamed(table, fresh); setFresh(''); })}>Add</button>
      </div>
      {edit && (
        <Sheet title="Change name" onClose={() => setEdit(null)}>
          <Text value={edit.name} onValue={(name) => setEdit({ ...edit, name })} />
          <button class="btn main full" onClick={async () => { if (await attempt(() => saveNamed(table, edit.name, edit.id))) setEdit(null); }}>Save</button>
          <button class="btn danger full" onClick={async () => {
            if (await ask({ title: `Delete ${edit.name}?`, body: 'Your products stay. They just lose this label.', yes: 'Delete', danger: true }) && await attempt(() => deleteNamed(table, edit.id))) setEdit(null);
          }}>Delete</button>
        </Sheet>
      )}
    </section>
  );
}

function Removed() {
  const rows = useLive(async () => {
    const products = new Map((await db.products.toArray()).map((p) => [p.id, p]));
    const variants = await db.variants.where('productId').anyOf([...products.keys()]).filter((v) => v.status === 'archived').toArray();
    return [
      ...[...products.values()].filter((p) => p.status === 'archived').map((p) => ({ key: p.id, name: p.name, target: { productId: p.id } })),
      ...variants.filter((v) => products.get(v.productId)!.status === 'active')
        .map((v) => ({ key: v.id, name: fullName(products.get(v.productId)!.name, v.label), target: { productId: v.productId, variantId: v.id } })),
    ];
  }, []);
  if (!rows) return null;
  if (!rows.length) return <Empty title="Nothing removed" art="jar"><p class="muted">Products you take off the shelf wait here in case you buy them again.</p></Empty>;
  return (
    <>
      {rows.map(({ key, name, target }) => (
        <section key={key} class="card stack">
          <a class="bold link" href={`#/product/${target.productId}`}>{name}</a>
          <div class="row wrap">
            <button class="btn main grow" onClick={() => attempt(async () => { await setShelf(target, 'active'); toast(`${name} is back on the shelf`); })}>Put back</button>
            <button class="btn danger grow" onClick={async () => {
              if (await ask({ title: `Erase ${name}?`, body: 'The product and its stock are erased for good. Past sales and profit stay the same.', yes: 'Erase forever', no: 'Keep it', danger: true })) await attempt(() => purge(target));
            }}>Erase</button>
          </div>
        </section>
      ))}
    </>
  );
}

function Changes() {
  const [limit, setLimit] = useState(50);
  const rows = useLive(() => db.auditLog.orderBy('id').reverse().limit(limit).toArray(), [limit]);
  if (!rows) return null;
  if (!rows.length) return <Empty title="No changes yet"><p class="muted">Cancelled sales, returns and price changes are written here.</p></Empty>;
  return (
    <>
      <div class="list">
        {rows.map((r) => <div key={r.id} class="item"><span class="grow">{r.text}<br /><span class="small muted">{showDay(localDay(new Date(r.at)))} {showTime(r.at)}</span></span></div>)}
      </div>
      {rows.length === limit && <button class="btn full" onClick={() => setLimit(limit + 50)}>Show more</button>}
    </>
  );
}
