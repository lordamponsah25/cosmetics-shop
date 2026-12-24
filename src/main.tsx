import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { registerSW } from 'virtual:pwa-register';
import { dailySnapshot } from './db/backup';
import { getSettings, saveSettings } from './db/ops';
import { enterPractice, isPractice, leavePractice } from './db/schema';
import { setCurrency } from './domain/money';
import { CustomerPage, Customers } from './features/customers';
import { InstallGuide, isInstalled, isIos } from './features/install';
import { More, useBackupAge } from './features/more';
import { seedPractice } from './features/practice';
import { ProductForm } from './features/product-form';
import { Reports } from './features/reports';
import { Sell, cartStore } from './features/sell';
import { SupplierPage } from './features/spending';
import { ProductPage, Stock } from './features/stock';
import { AskHost, Field, Icon, SettingsContext, Text, Toast, attempt, createStore, go, useLive, useRoute, useToday, type IconName } from './ui/kit';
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

function Screen({ route: [first, second, third] }: { route: string[] }) {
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
  if (!settings) return null;
  setCurrency(settings.currency);
  return (
    <SettingsContext.Provider value={settings}>
      {isPractice && (
        <div class="banner"><span>Practice shop. Nothing here is real.</span><button class="btn" onClick={() => leavePractice()}>Leave</button></div>
      )}
      {update && cart.lines.length === 0 && (
        <div class="banner"><span>A new version is ready.</span><button class="btn" onClick={() => updateApp(true)}>Update</button></div>
      )}
      {settings.onboarded ? <><Screen route={route} /><Nav current={route[0] === 'product' ? 'stock' : route[0] === 'supplier' ? 'more' : route[0] ?? 'sell'} /></> : <Welcome />}
      <Toast />
      <AskHost />
    </SettingsContext.Provider>
  );
}

function Nav({ current }: { current: string }) {
  const age = useBackupAge();
  return (
    <nav class="nav" aria-label="Main">
      <div>
        {TABS.map(([id, label, icon]) => (
          <a key={id} href={`#/${id}`} aria-current={current === id ? 'page' : undefined}>
            <Icon name={icon} />{label}
            {id === 'more' && age?.late && <span class="dot"><span class="sr">Backup needed</span></span>}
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
