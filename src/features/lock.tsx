import { useEffect, useRef, useState } from 'preact/hooks';
import { isPractice, leavePractice } from '../db/schema';
import { getLock, removePin, setHelper, setPin, tryPin } from '../db/lock';
import { Badge, Icon, Sheet, ask, attempt, copyText, createStore, go, problem, toast, useLive, useLookOnly, useSettings } from '../ui/kit';

/** True once the PIN was entered. Starts closed each time the app opens. */
export const openStore = createStore(false);
const AWAY = 2 * 60_000;

/** Locks again after two minutes in the background. */
export function useAutoLock() {
  useEffect(() => {
    let left = 0;
    const on = () => {
      if (document.hidden) left = Date.now();
      else if (left && Date.now() - left > AWAY) openStore.set(false);
    };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
}

/** A number pad. `max` is 8 where the rescue code is allowed. */
function PinPad({ yes, max, onDone }: { yes: string; max: number; onDone: (code: string) => Promise<string | void> }) {
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const press = (d: string) => { setMessage(''); setCode((c) => (c + d).slice(0, max)); };
  const done = async () => {
    if (busy || code.length < 4) return code.length < 4 ? setMessage('Enter at least 4 numbers.') : undefined;
    setBusy(true);
    try {
      setMessage((await onDone(code)) ?? '');
    } catch (e) {
      setMessage(problem(e));
    }
    setCode('');
    setBusy(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') setCode((c) => c.slice(0, -1));
  };
  return (
    <div class="stack" onKeyDown={onKey}>
      <div class="pin" role="status" aria-label={`${code.length} numbers entered`}>
        {Array.from({ length: Math.max(4, code.length) }, (_, i) => <i key={i} class={i < code.length ? 'on' : ''} />)}
      </div>
      <div class="center" role="alert" style={{ minHeight: '1.5rem' }}>{message && <span class="bold" style={{ color: 'var(--danger)' }}>{message}</span>}</div>
      <div class="keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} type="button" class="btn" onClick={() => press(d)}>{d}</button>)}
        <button type="button" class="btn" aria-label="Delete last number" onClick={() => setCode(code.slice(0, -1))}><Icon name="back" /></button>
        <button type="button" class="btn" onClick={() => press('0')}>0</button>
        <button type="button" class="btn main" disabled={busy} onClick={done}>{yes}</button>
      </div>
    </div>
  );
}

async function openWith(code: string): Promise<string | void> {
  const answer = await tryPin(code);
  if (answer === 'wrong') return 'That is not right. Try again.';
  openStore.set(true);
  if (answer === 'rescue') toast('Welcome back. Your old PIN is removed. Set a new one in More.');
}

/** Covers the whole app, so a half-finished sale is still there after unlocking. */
export function LockScreen({ lookOnly }: { lookOnly: boolean }) {
  const { shopName } = useSettings();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    // Some phones close a dialog with the Back button even when it says no.
    const again = () => d.isConnected && !d.open && d.showModal();
    d.addEventListener('close', again);
    return () => {
      d.removeEventListener('close', again);
      d.close();
    };
  }, []);
  const help = async () => {
    if (await attempt(() => setHelper(true))) go('/sell');
  };
  return (
    <dialog ref={ref} class="lock" aria-label="Locked" onCancel={(e) => e.preventDefault()}>
      <div>
        <div class="center stack">
          <img src="./icon.svg" width="64" height="64" alt="" style={{ margin: '0 auto' }} />
          <h1>{shopName}</h1>
          <p class="muted">Enter your PIN</p>
        </div>
        <PinPad yes="Open" max={8} onDone={openWith} />
        {!lookOnly && <button class="btn full" onClick={help}><Icon name="helper" /> Sell in Helper Mode</button>}
        <p class="small muted center">Forgot your PIN? Type your 8-number rescue code instead.</p>
        {isPractice && <button class="btn plain full" onClick={() => leavePractice()}>Leave practice shop</button>}
      </div>
    </dialog>
  );
}

/** The owner's way out of Helper Mode. */
export function LeaveHelper({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="Owner’s PIN" onClose={onClose}>
      <PinPad yes="Open" max={8} onDone={async (code) => {
        const wrong = await openWith(code);
        if (wrong) return wrong;
        await setHelper(false);
        onClose();
      }} />
    </Sheet>
  );
}

function NewPin({ onClose, onSaved }: { onClose: () => void; onSaved: (rescue: string) => void }) {
  const [first, setFirst] = useState('');
  const [differ, setDiffer] = useState(false);
  return (
    <Sheet title={first ? 'Type it once more' : 'Choose a PIN'} onClose={onClose}>
      {differ && !first && <p class="error" role="alert">The two PINs were different. Start again.</p>}
      <p class="muted center">{first ? 'So we know there is no mistake.' : '4, 5 or 6 numbers that you will remember.'}</p>
      <PinPad key={first} yes={first ? 'Save' : 'Next'} max={6} onDone={async (code) => {
        if (!first) return setFirst(code);
        if (code !== first) {
          setDiffer(true);
          return setFirst('');
        }
        openStore.set(true);
        onSaved(await setPin(code));
      }} />
    </Sheet>
  );
}

export function LockPage() {
  const lock = useLive(getLock, []);
  const lookOnly = useLookOnly();
  const [open, setOpen] = useState(false);
  const [rescue, setRescue] = useState('');
  if (!lock) return null;
  const helper = async () => {
    const yes = await ask({
      title: 'Turn on Helper Mode?',
      body: 'Your helper can sell and look at stock. Cost prices, suppliers, profit, customer debts and backups are hidden. Your PIN brings everything back.',
      yes: 'Turn on',
    });
    if (yes && (await attempt(() => setHelper(true)))) go('/sell');
  };
  return (
    <>
      <section class="card stack">
        <div class="row"><span class="ico violet"><Icon name="lock" /></span><h2 class="grow">PIN lock</h2>{lock.pin ? <Badge kind="good" icon="check">On</Badge> : <Badge>Off</Badge>}</div>
        <p class="muted">Asks for your PIN when the app opens, and after 2 minutes away. It hides the app from other people. It does not lock your backup files.</p>
        <button class={`btn full ${lock.pin ? '' : 'main'}`} onClick={() => setOpen(true)}>{lock.pin ? 'Change PIN' : 'Set a PIN'}</button>
        {lock.pin && <button class="btn plain full" onClick={async () => {
          if (await ask({ title: 'Turn off the PIN?', body: 'Anyone holding this phone can then open the app and see your profit.', yes: 'Turn off', no: 'Keep it', danger: true }) && await attempt(removePin)) toast('PIN turned off');
        }}>Turn off PIN</button>}
      </section>
      {!lookOnly && <section class="card stack">
        <div class="row"><span class="ico blue"><Icon name="helper" /></span><h2 class="grow">Helper Mode</h2></div>
        <p class="muted">For when someone else sells for you. They can sell and see stock, but not cost prices, suppliers or profit.</p>
        <button class="btn main full" disabled={!lock.pin} onClick={helper}>Turn on Helper Mode</button>
        {!lock.pin && <p class="small muted">Set a PIN first, so only you can turn it off.</p>}
      </section>}
      {open && <NewPin onClose={() => setOpen(false)} onSaved={(code) => { setOpen(false); setRescue(code); }} />}
      {rescue && (
        <Sheet title="Write this down now" onClose={() => setRescue('')}>
          <p>If you forget your PIN, this rescue code opens the app. Keep it on paper at home. It is shown only once.</p>
          <p class="big center" style={{ letterSpacing: '0.12em' }}>{rescue.slice(0, 4)} {rescue.slice(4)}</p>
          <button class="btn full" onClick={() => copyText(rescue)}>Copy</button>
          <button class="btn main full" onClick={() => { setRescue(''); toast('PIN saved'); }}>I wrote it down</button>
        </Sheet>
      )}
    </>
  );
}
