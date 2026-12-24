// Look, text size, and the gentle reminders on the Sell screen.
import { useEffect } from 'preact/hooks';
import { saveSettings } from '../db/ops';
import { db, isPractice, type Settings } from '../db/schema';
import { evening } from '../domain/pace';
import { localDay, daysBetween } from '../domain/dates';
import { Chips, Icon, attempt, go, useLive, useRole, useSettings, useToday } from '../ui/kit';
import { isInstalled, isIos } from './install';

/** Applies the look. In "evening" it waits for the next change instead of checking all the time. */
export function useLook({ theme, textSize }: Settings) {
  useEffect(() => {
    document.documentElement.dataset.text = textSize;
  }, [textSize]);
  useEffect(() => {
    let timer = 0;
    const apply = () => {
      clearTimeout(timer);
      const { dark, nextChange } = evening(new Date());
      const on = theme === 'dark' || (theme === 'evening' && dark);
      document.documentElement.dataset.theme = on ? 'dark' : 'light';
      document.querySelector('meta[name=theme-color]')?.setAttribute('content', on ? '#140c1a' : '#7a2058');
      if (theme === 'evening') timer = window.setTimeout(apply, nextChange.getTime() - Date.now());
    };
    apply();
    document.addEventListener('visibilitychange', apply);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', apply);
    };
  }, [theme]);
}

export function Comfort() {
  const s = useSettings();
  return (
    <>
      <section class="card stack">
        <h2>Text size</h2>
        <Chips label="Text size" even value={s.textSize} onPick={(textSize) => attempt(() => saveSettings({ textSize }))} options={[['normal', 'Normal'], ['large', 'Large']]} />
        <p>This is how your words and prices will look.</p>
      </section>
      <section class="card stack">
        <h2>Light or dark</h2>
        <Chips label="Light or dark" flow value={s.theme} onPick={(theme) => attempt(() => saveSettings({ theme }))} options={[['light', 'Light'], ['dark', 'Dark'], ['evening', 'Dark in the evening']]} />
        <p class="muted">Light is easiest to read in the sun. Dark is softer on your eyes at night, from 6 pm to 6 am.</p>
      </section>
    </>
  );
}

/** null = nothing to back up yet */
export function useBackupAge(): { text: string; late: boolean } | null {
  const { lastBackupAt } = useSettings();
  const today = useToday();
  const products = useLive(() => db.products.count(), []);
  if (!products || isPractice) return null;
  if (!lastBackupAt) return { text: 'No backup saved yet', late: true };
  const days = daysBetween(localDay(new Date(lastBackupAt)), today);
  return { text: `Last backup: ${days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}`, late: days >= 7 };
}

const isPhone = isIos || /Android/.test(navigator.userAgent);
/** At most one reminder at a time, never during a sale, and "Later" means two days. */
export function Nudge() {
  const { nudgeAfter, lastBackupAt } = useSettings();
  const shared = useRole() !== '';
  const age = useBackupAge();
  const sales = useLive(() => db.sales.count(), []) ?? 0;
  if (isPractice || Date.now() < nudgeAfter) return null;
  const backup = age?.late && (lastBackupAt > 0 || sales >= 5);
  const install = !backup && isPhone && !isInstalled();
  if (!backup && !install) return null;
  return (
    <aside class="card stack" aria-label="Reminder">
      <div class="row">
        <span class={`ico ${backup ? 'yellow' : 'blue'}`}><Icon name={backup ? 'save' : 'momo'} /></span>
        <p class="grow">{backup
          ? <><b>{age.text}.</b> {shared ? 'Keep an extra copy of your own.' : 'Your records are only on this phone. Send a copy to someone you trust.'}</>
          : <><b>Put the app on your Home Screen.</b> {isIos ? 'On iPhone, records in Safari can be erased after some days.' : 'It opens faster and keeps your records safer.'}</>}</p>
      </div>
      <div class="row">
        <button class="btn main grow" onClick={() => go(backup ? '/more/backup' : '/more/install')}>{backup ? 'Save Backup' : 'Show me how'}</button>
        <button class="btn grow" onClick={() => attempt(() => saveSettings({ nudgeAfter: Date.now() + 2 * 86_400_000 }))}>Later</button>
      </div>
    </aside>
  );
}
