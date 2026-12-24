import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { registerSW } from 'virtual:pwa-register';
import { dailySnapshot } from './db/backup';
import { getLock } from './db/lock';
import { getSettings, saveSettings } from './db/ops';
import { DEFAULT_SETTINGS, enterPractice, isPractice, leavePractice } from './db/schema';
import { setCurrency } from './domain/money';
import { CustomerPage, Customers } from './features/customers';
import { InstallGuide, isInstalled, isIos } from './features/install';
import { useBackupAge, useLook } from './features/comfort';
import { LockScreen, openStore, useAutoLock } from './features/lock';
import { More } from './features/more';
import { seedPractice } from './features/practice';
import { ProductForm } from './features/product-form';
import { Reports } from './features/reports';
import { Sell, cartStore } from './features/sell';
import { SupplierPage } from './features/spending';
import { ProductPage, Stock } from './features/stock';
import { AskHost, Field, HelperContext, Icon, SettingsContext, Text, Toast, attempt, createStore, go, useLive, useRoute, useToday, type IconName } from './ui/kit';
import './ui/styles.css';

const updateReady = createStore(false);
const updateApp = registerSW({ onNeedRefresh: () => updateReady.set(true) });

const TABS: [string, string, IconName][] = [
  ['sell', 'Sell', 'sell'],
  ['stock', 'Stock', 'stock'],
  ['customers', 'Customers', 'customers'],
  ['reports', 'Reports', 'reports'],
  ['more', 'More', 'more'],
];

const HELPER_TABS = ['sell', 'stock', 'more'];

function Screen({ route: [first, second, third], helper }: { route: string[]; helper: boolean }) {
  // In Helper Mode only selling, looking at stock and a short menu exist.
  if (helper && !(first === 'more' || (first === 'stock' && !second) || (first === 'product' && !third))) return <Sell />;
  if (first === 'stock') return second === 'new' ? <ProductForm key="new" /> : <Stock />;
  if (first === 'product' && second) return third === 'edit' ? <ProductForm key={second} id={second} /> : <ProductPage key={second} id={second} />;
  if (first === 'customers') return second ? <CustomerPage key={second} id={second} /> : <Customers />;
  if (first === 'supplier' && second) return <SupplierPage key={second} id={second} />;
  if (first === 'reports') return <Reports tab={second} />;
  if (first === 'more') return <More page={second} />;
  return <Sell />;
}

function App() {
  const settings = useLive(getSettings, []);
  const lock = useLive(getLock, []);
  const open = openStore.use();
  const started = useRef(false);
  const route = useRoute();
  const today = useToday();
  const update = updateReady.use();
  const cart = cartStore.use();
  useEffect(() => {
    if (isPractice) return;
    // A quiet daily safety copy, once the first screen is up.
    const timer = setTimeout(() => void dailySnapshot().catch(console.error), 4000);
    return () => clearTimeout(timer);
  }, [today]);
  useLook(settings ?? DEFAULT_SETTINGS);
  useAutoLock();
  if (!settings || !lock) return null;
  setCurrency(settings.currency);
  const helper = lock.helper;
  const locked = !!lock.pin && !helper && !open;
  // Nothing of the shop is drawn before the first unlock.
  if (locked && !started.current) return <SettingsContext.Provider value={settings}><LockScreen /><Toast /></SettingsContext.Provider>;
  started.current = true;
  return (
    <SettingsContext.Provider value={settings}><HelperContext.Provider value={helper}>
      {/* Hidden, not removed, while locked: a half-finished sale or form is still there afterwards. */}
      <div hidden={locked}>
      {isPractice && (
        <div class="banner"><span>Practice shop. Nothing here is real.</span><button class="btn" onClick={() => leavePractice()}>Leave</button></div>
      )}
      {update && cart.lines.length === 0 && (
        <div class="banner"><span>A new version is ready.</span><button class="btn" onClick={() => updateApp(true)}>Update</button></div>
      )}
      {settings.onboarded ? <><Screen route={route} helper={helper} /><Nav helper={helper} current={route[0] === 'product' ? 'stock' : route[0] === 'supplier' ? 'more' : route[0] ?? 'sell'} /></> : <Welcome />}
      <AskHost />
      </div>
      <Toast />
      {locked && <LockScreen />}
    </HelperContext.Provider></SettingsContext.Provider>
  );
}

function Nav({ current, helper }: { current: string; helper: boolean }) {
  const age = useBackupAge();
  return (
    <nav class="nav" aria-label="Main">
      <div>
        {TABS.filter(([id]) => !helper || HELPER_TABS.includes(id)).map(([id, label, icon]) => (
          <a key={id} href={`#/${id}`} aria-current={current === id ? 'page' : undefined}>
            <i><Icon name={icon} size={22} /></i>{label}
            {id === 'more' && age?.late && !helper && <span class="dot"><span class="sr">Backup needed</span></span>}
          </a>
        ))}
      </div>
    </nav>
  );
}

function Welcome() {
  const [step, setStep] = useState(isInstalled() ? 1 : 0);
  const [name, setName] = useState('');
  const finish = (path: string) => attempt(async () => {
    await saveSettings({ onboarded: true, ...(name.trim() ? { shopName: name.trim() } : {}) });
    void navigator.storage?.persist?.().catch(() => false);
    go(path);
  });
  return (
    <main class="page" style={{ paddingTop: '2.5rem' }}>
      <img src="./icon.svg" width="72" height="72" alt="" />
      {step === 0 ? (
        <>
          <h1>Akwaaba! First, put the app on your phone</h1>
          <p class="muted">Then it opens like any other app and works without internet.</p>
          <div class="card"><InstallGuide /></div>
          <button class="btn full" onClick={() => setStep(1)}>{isIos ? 'Use it here for now' : 'Continue'}</button>
        </>
      ) : (
        <>
          <h1>Your shop, in your pocket</h1>
          <p class="muted">Add what you buy, tap what you sell, and see what you really earn. Everything stays on this phone.</p>
          <Field label="What is your shop called? (optional)"><Text value={name} onValue={setName} placeholder="e.g. Maame’s Beauty Corner" /></Field>
          <button class="btn main full" onClick={() => finish('/stock/new')}><Icon name="plus" /> Add my first product</button>
          <button class="btn full" onClick={() => finish('/sell')}>Look around first</button>
          <button class="btn plain full" onClick={() => enterPractice()}>Try Practice Data</button>
        </>
      )}
    </main>
  );
}

const start = () => render(<App />, document.getElementById('app')!);
if (isPractice) void seedPractice().catch(console.error).then(start);
else start();
