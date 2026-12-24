// One shop on several phones: the owner's list of phones, letting one in, and joining.
import { encode } from 'uqr';
import { useEffect, useState } from 'preact/hooks';
import type { Role } from '../db/recorder';
import { db, isPractice } from '../db/schema';
import { localDay, showDay, showTime } from '../domain/dates';
import {
  NoAnswer, SHARE_URL, askToJoin, getLink, invitePhone, isAllowed, isRecovery, leaveShop, letIn, newRecoveryCode, openSharedShop, recoverShop, removePhone,
  sendAway, stopSharing, syncNow, watchStatus, whoKnocks, type Asking, type Invite, type Knock, type Link, type Phone, type Status,
} from '../share/engine';
import { showCode } from '../share/seal';
import { Badge, Field, Icon, Sheet, Text, ask, attempt, copyText, go, problem, toast, useLive, useRole, useToday, type IconName } from '../ui/kit';
import { ScanSheet, canScanQr } from '../ui/scanner';

export const canShare = !!SHARE_URL && !isPractice;
export const useLink = () => useLive(getLink, []);
export function useStatus(): Status {
  const [status, setStatus] = useState<Status>('idle');
  useEffect(() => watchStatus(setStatus), []);
  return status;
}

const ROLES: [Role, string, string, IconName, string][] = [
  ['helper', 'Helper', 'Can sell and see stock. Never sees cost prices, profit, suppliers or debts.', 'helper', 'blue'],
  ['family', 'Family', 'Can look at sales, profit, reports and stock. Cannot change anything.', 'customers', 'green'],
  ['owner', 'Owner', 'Can do everything, also adding and removing phones. Only for your own second phone.', 'lock', 'violet'],
];
const roleName = (role: Role) => ROLES.find(([id]) => id === role)![1];

function when(at: number, today: string): string {
  const day = localDay(new Date(at));
  return day === today ? `today at ${showTime(at)}` : `${showDay(day)} at ${showTime(at)}`;
}
const WORDS: Record<Exclude<Status, 'idle'>, string> = {
  busy: 'Sharing now…',
  offline: 'No internet. It is saved here and shared later',
  old: 'Update the app on this phone to go on sharing',
  problem: 'Could not share just now. It will try again',
};
/** One quiet line that says how fresh the numbers are. Nothing when this phone is not sharing. */
export function SyncLine() {
  const link = useLink();
  const status = useStatus();
  const today = useToday();
  if (!link) return null;
  const last = link.lastSync ? `Updated ${when(link.lastSync, today)}` : '';
  return <p class="small muted" role="status">{status === 'idle' || (status === 'busy' && last) ? last : `${WORDS[status as keyof typeof WORDS]}${last && status !== 'busy' ? `. ${last}` : ''}`}</p>;
}
/** Which phone made a sale, when more than one phone sells. */
export const madeOn = (link: Link | null | undefined, by: string) => (link && Object.keys(link.names).length > 1 ? link.names[by] ?? '' : '');

export function Phones() {
  const link = useLink();
  const role = useRole();
  // Just after joining, the role arrives a moment later than the link.
  if (link === undefined || (link && !role)) return null;
  if (!link || !role) return <NotShared />;
  return role === 'owner' ? <OwnerPhones link={link} /> : <Member link={link} role={role} />;
}

function NotShared() {
  const [open, setOpen] = useState<'start' | 'join' | null>(null);
  return (
    <>
      <section class="card stack">
        <div class="row"><span class="ico blue"><Icon name="momo" /></span><h2 class="grow">One shop, many phones</h2></div>
        <p>Your helper can sell on their own phone, and your family can see how the shop is doing. Every sale is counted once.</p>
        <p class="muted">You choose each phone and what it may see. You can remove it at any time. The app still works without internet and shares later.</p>
        <button class="btn main full" onClick={() => setOpen('start')}>Share this shop</button>
      </section>
      <button class="btn full" onClick={() => setOpen('join')}>Join a shop with a code</button>
      {open === 'start' && <StartSheet onClose={() => setOpen(null)} />}
      {open === 'join' && <JoinSheet onClose={() => setOpen(null)} />}
    </>
  );
}

function StartSheet({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [setup, setSetup] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    if (await attempt(() => openSharedShop(setup, name))) { toast('Your shop can now be shared'); onClose(); }
    else setBusy(false);
  };
  return (
    <Sheet title="Share this shop" onClose={() => !busy && onClose()}>
      <p>The records on <b>this phone</b> become the shared shop. They are scrambled before they leave the phone, so the internet service cannot read them.</p>
      <Field label="Name of this phone"><Text value={name} onValue={setName} placeholder="e.g. Maame’s phone" maxLength={40} /></Field>
      <Field label="Set-up word" hint="From the person who set up the sharing service"><Text value={setup} onValue={setSetup} /></Field>
      <button class="btn main full" disabled={busy || !setup.trim()} onClick={start}>{busy ? 'Please wait…' : 'Start sharing'}</button>
    </Sheet>
  );
}

// ---------- The owner's phone ----------

function OwnerPhones({ link }: { link: Link }) {
  const today = useToday();
  const [open, setOpen] = useState<'add' | Phone | null>(null);
  const [paper, setPaper] = useState('');
  const [busy, setBusy] = useState(false);
  const makePaper = async () => {
    if (link.hasRecovery && !(await ask({ title: 'Make a new recovery code?', body: 'The old paper stops working.', yes: 'Make a new one' }))) return;
    setBusy(true);
    await attempt(async () => setPaper(await newRecoveryCode()));
    setBusy(false);
  };
  const stop = async () => {
    const yes = await ask({
      title: 'Stop sharing?', body: 'This phone keeps all your records. The scrambled copy on the internet is deleted, and your recovery code stops working.', yes: 'Stop sharing', no: 'Go on sharing', danger: true,
    });
    if (yes && (await attempt(stopSharing))) toast('Sharing is off. Your records are still here.');
  };
  return (
    <>
      <Health link={link} />
      <div class="list">
        {link.phones.map((p) => {
          const mine = p.id === link.device;
          const [, name, , icon, tone] = ROLES.find(([id]) => id === p.role)!;
          return (
            <button key={p.id} class="item" onClick={() => setOpen(p)}>
              <span class={`ico ${tone}`}><Icon name={icon} size={20} /></span>
              <span class="grow"><span class="bold">{p.name || 'Phone'}</span><br /><span class="small muted">{mine ? 'This phone' : `Last seen ${when(p.seenAt, today)}`}</span></span>
              <Badge>{name}</Badge><Icon name="next" size={18} />
            </button>
          );
        })}
      </div>
      <button class="btn main full" onClick={() => setOpen('add')}><Icon name="plus" /> Add a phone</button>
      <section class="card stack">
        <div class="row"><span class="ico yellow"><Icon name="save" /></span><h2 class="grow">Recovery code</h2>{link.hasRecovery ? <Badge kind="good" icon="check">Made</Badge> : <Badge kind="warn" icon="warn">Not made</Badge>}</div>
        <p class="muted">If this phone is lost or broken, this code on paper brings your shop back on a new phone.</p>
        <button class={`btn full ${link.hasRecovery ? '' : 'main'}`} disabled={busy} onClick={makePaper}>{busy ? 'Please wait…' : link.hasRecovery ? 'Make a new code' : 'Make my recovery code'}</button>
      </section>
      <button class="btn plain full" onClick={stop}>Stop sharing</button>
      {open === 'add' && <AddSheet onClose={() => setOpen(null)} />}
      {open && open !== 'add' && <PhoneSheet phone={open} mine={open.id === link.device} onClose={() => setOpen(null)} />}
      {paper && (
        <Sheet title="Write this down now" onClose={() => setPaper('')}>
          <p>Keep it on paper at home, not on this phone. Anyone who has it can open your whole shop. It is shown only once.</p>
          <p class="code" aria-label="Recovery code">{showCode(paper)}</p>
          <button class="btn main full" onClick={() => { setPaper(''); toast('Keep that paper safe'); }}>I wrote it down</button>
        </Sheet>
      )}
    </>
  );
}

/** Only speaks up when something needs attention. */
function Health({ link }: { link: Link }) {
  const status = useStatus();
  return (
    <section class="card stack">
      <SyncLine />
      {Math.abs(link.clockOff) > 10 * 60_000 && <p class="error">The clock on this phone is wrong. Turn on “Automatic date and time” in the phone’s settings, so sales get the right day.</p>}
      {link.unread > 0 && <p class="error">{link.unread} {link.unread === 1 ? 'change' : 'changes'} from another phone could not be read and {link.unread === 1 ? 'was' : 'were'} left out. Check that your phones show the same numbers.</p>}
      <button class="btn full" disabled={status === 'busy'} onClick={() => void syncNow()}>Share now</button>
    </section>
  );
}

function PhoneSheet({ phone, mine, onClose }: { phone: Phone; mine: boolean; onClose: () => void }) {
  const today = useToday();
  const remove = async () => {
    const yes = await ask({
      title: `Remove ${phone.name}?`,
      body: 'It gets nothing new from now on, and the shop’s records are erased from it the next time it is online. Sales it has not shared yet are lost. Sales it already shared stay.',
      yes: 'Remove this phone', no: 'Keep it', danger: true,
    });
    if (yes && (await attempt(() => removePhone(phone.id)))) { toast(`${phone.name} is removed`); onClose(); }
  };
  return (
    <Sheet title={phone.name || 'Phone'} onClose={onClose}>
      <p><b>{roleName(phone.role)}.</b> {ROLES.find(([id]) => id === phone.role)![2]}</p>
      <p class="muted">Last seen {when(phone.seenAt, today)}.{phone.tag && ` Its sales start with ${phone.tag}.`}</p>
      {mine ? <p class="muted">This is the phone in your hand.</p> : (
        <>
          <p class="small muted">To give it another role, remove it and add it again.</p>
          <button class="btn danger full" onClick={remove}>Remove this phone</button>
        </>
      )}
    </Sheet>
  );
}

/** Looks again every 3 seconds, but only while this step is on the screen. */
function useCheck(on: boolean, look: () => Promise<void>) {
  useEffect(() => {
    if (!on) return;
    let timer = 0;
    let stopped = false;
    const next = async () => {
      await look();
      if (!stopped) timer = window.setTimeout(next, 3000);
    };
    timer = window.setTimeout(next, 1500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [on]);
}

function AddSheet({ onClose }: { onClose: () => void }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [knock, setKnock] = useState<Knock | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pick = async (role: Role) => {
    if (busy) return;
    if (role === 'owner' && !(await ask({ title: 'Add another owner?', body: 'That phone can see everything, change everything, and remove other phones, also this one.', yes: 'Yes, add an owner', danger: true }))) return;
    setBusy(true);
    await attempt(async () => setInvite(await invitePhone(role)));
    setBusy(false);
  };
  useCheck(!!invite && !knock && !message, async () => {
    try {
      setKnock(await whoKnocks(invite!));
    } catch (e) {
      if (!(e instanceof NoAnswer)) setMessage(problem(e));
    }
  });
  const close = () => {
    if (busy) return;
    if (invite) void sendAway(invite);
    onClose();
  };
  const allow = async () => {
    setBusy(true);
    if (await attempt(() => letIn(invite!, knock!))) { toast(`${knock!.name} now shares your shop`); onClose(); }
    else setBusy(false);
  };
  if (!invite)
    return (
      <Sheet title="Who is it for?" onClose={close}>
        <div class="list">
          {ROLES.map(([id, name, words, icon, tone]) => (
            <button key={id} class="item" disabled={busy} onClick={() => pick(id)}>
              <span class={`ico ${tone}`}><Icon name={icon} size={20} /></span>
              <span class="grow"><span class="bold">{name}</span><br /><span class="small muted">{words}</span></span><Icon name="next" size={18} />
            </button>
          ))}
        </div>
      </Sheet>
    );
  if (knock)
    return (
      <Sheet title="Let this phone in?" onClose={close}>
        <p><b>{knock.name}</b> wants to join as <b>{roleName(invite.role)}</b>.</p>
        <p>That phone must show this number now:</p>
        <p class="code">{knock.check}</p>
        <button class="btn main full" disabled={busy} onClick={allow}>{busy ? 'Please wait…' : 'Allow'}</button>
        <button class="btn danger full" disabled={busy} onClick={close}>Do not allow</button>
      </Sheet>
    );
  return (
    <Sheet title={`Add a ${roleName(invite.role).toLowerCase()} phone`} onClose={close}>
      {message ? <p class="error" role="alert">{message}</p> : (
        <>
          <p>On the other phone, open this app, tap <b>Join a shop with a code</b>, and scan or type this:</p>
          <Qr text={invite.code} />
          <p class="code">{showCode(invite.code)}</p>
          <button class="btn full" onClick={() => copyText(showCode(invite.code))}>Copy the code</button>
          <p class="small muted center" role="status">Waiting for the other phone… The code works once, until {showTime(invite.expires)}. Keep this open.</p>
        </>
      )}
    </Sheet>
  );
}

function Qr({ text }: { text: string }) {
  const { size, data } = encode(text, { ecc: 'M', border: 3 });
  const path = data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('');
  // Always black on white, also in dark mode: many cameras cannot read it the other way round.
  return <svg class="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Code to scan" shape-rendering="crispEdges"><path fill="#fff" d={`M0 0h${size}v${size}H0z`} /><path fill="#000" d={path} /></svg>;
}

// ---------- Family and helper phones ----------

function Member({ link, role }: { link: Link; role: Role }) {
  const leave = async () => {
    const yes = await ask({ title: 'Leave this shop?', body: 'The shop’s records are erased from this phone. The owner and the other phones keep everything.', yes: 'Leave and erase', no: 'Stay', danger: true });
    if (yes && (await attempt(leaveShop))) { toast('This phone left the shop'); go('/'); }
  };
  return (
    <>
      <section class="card stack">
        <div class="row"><span class="ico blue"><Icon name="momo" /></span><h2 class="grow">{link.name}</h2><Badge>{roleName(role)}</Badge></div>
        <p>{role === 'helper' ? 'This phone can sell and see stock.' : 'This phone can look at the shop, but not change it.'} Only the owner can change that, from the owner’s phone.</p>
      </section>
      <Health link={link} />
      <button class="btn danger full" onClick={leave}>Leave this shop</button>
    </>
  );
}

// ---------- Joining ----------

export function JoinSheet({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [scan, setScan] = useState(false);
  const [canScan, setCanScan] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => void canScanQr().then(setCanScan), []);
  const done = () => {
    void navigator.storage?.persist?.().catch(() => false);
    toast('This phone now shares the shop');
    onClose();
    go('/');
  };
  const send = async () => {
    setBusy(true);
    await attempt(async () => {
      const recovery = isRecovery(code);
      if ((await db.products.count()) + (await db.sales.count()) > 0 && !(await ask({
        title: 'Replace what is on this phone?',
        body: 'This phone has its own records. The shared shop takes their place. A safety copy is kept on this phone first.',
        yes: 'Yes, replace them', no: 'Stop', danger: true,
      }))) return;
      if (recovery) {
        await recoverShop(code, name);
        done();
      } else setAsking(await askToJoin(code, name));
    });
    setBusy(false);
  };
  useCheck(!!asking && !message, async () => {
    try {
      if (await isAllowed(asking!)) done();
    } catch (e) {
      if (!(e instanceof NoAnswer)) setMessage(problem(e));
    }
  });
  if (scan) return <ScanSheet qr onClose={() => setScan(false)} onCode={(found) => { setCode(found); setScan(false); }} />;
  if (asking)
    return (
      <Sheet title="Waiting for the owner" onClose={onClose}>
        {message ? <p class="error" role="alert">{message}</p> : (
          <>
            <p>The owner’s phone now asks to let you in. It must show this number:</p>
            <p class="code">{asking.check}</p>
            <p class="small muted center" role="status">Keep this open until the owner taps Allow.</p>
          </>
        )}
      </Sheet>
    );
  return (
    <Sheet title="Join a shop" onClose={() => !busy && onClose()}>
      <p class="muted">The owner makes a code on their phone: More, then “Phones that share this shop”, then “Add a phone”.</p>
      {canScan && <button class="btn full" onClick={() => setScan(true)}><Icon name="scan" /> Scan the code</button>}
      <Field label="Code" hint="Your paper recovery code works here too"><Text value={code} onValue={setCode} placeholder="ABCD-EFGH-JKMN" maxLength={40} /></Field>
      <Field label="Name of this phone"><Text value={name} onValue={setName} placeholder="e.g. Kofi’s phone" maxLength={40} /></Field>
      <button class="btn main full" disabled={busy || !code.trim()} onClick={send}>{busy ? 'Please wait…' : 'Ask to join'}</button>
    </Sheet>
  );
}
