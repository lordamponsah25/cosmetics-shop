import { createStore } from '../ui/kit';

interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}
// Chrome offers this once, early; keep it until she taps the button.
const offer = createStore<InstallEvent | null>(null);
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  offer.set(e as InstallEvent);
});

/** The name under the picture on the Home Screen (vite.config.ts, index.html). */
const ICON = import.meta.env.VITE_TRIAL ? 'TEST Shop' : 'Nhyira';

export const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
export const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function InstallGuide() {
  const ready = offer.use();
  if (isInstalled()) return <p>The app is on your Home Screen. You are all set.</p>;
  return (
    <div class="stack">
      {isIos ? (
        <>
          <ol class="steps">
            <li>Open this page in <b>Safari</b>.</li>
            <li>Tap the <b>Share</b> button (a square with an arrow pointing up).</li>
            <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Close Safari and open <b>{ICON}</b> from your Home Screen.</li>
          </ol>
          <p class="error">Do this before adding products. On iPhone, the Home Screen app keeps its own records and cannot see products added in Safari.</p>
        </>
      ) : ready ? (
        <button class="btn main full" onClick={() => { void ready.prompt(); offer.set(null); }}>Put it on my Home Screen</button>
      ) : (
        <ol class="steps">
          <li>Open this page in <b>Chrome</b>.</li>
          <li>Tap the <b>⋮</b> menu at the top.</li>
          <li>Tap <b>Add to Home screen</b> or <b>Install app</b>, then <b>Install</b>.</li>
          <li>Open <b>{ICON}</b> from your Home Screen.</li>
        </ol>
      )}
    </div>
  );
}
