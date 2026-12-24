import { localDay, showDay, showTime } from '../domain/dates';
import { plainMoney } from '../domain/money';
import { ShopError, getSettings, saleNumber, saveSettings } from './ops';
import { BACKUP_TABLES, LOCK_KEY, SCHEMA_VERSION, db, toVersion2, toVersion3, toVersion4, type BackupTable, type Snapshot } from './schema';

const APP = 'cosmetics-shop';
type Row = Record<string, unknown>;
type Data = Record<BackupTable, Row[]>;

export interface BackupFile {
  app: string;
  schemaVersion: number;
  createdAt: string;
  photosIncluded: boolean;
  counts: Record<string, number>;
  checksum: string;
  data: Data;
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function makeBackup(includePhotos = true): Promise<string> {
  const tables = BACKUP_TABLES.map((t) => db.table(t));
  // One read transaction, so the copy can never catch a sale half-way.
  const data = await db.transaction('r', tables, async () => {
    const out = {} as Data;
    for (const t of BACKUP_TABLES) out[t] = t === 'photos' && !includePhotos ? [] : await db.table(t).toArray();
    out.settings = out.settings.filter((r) => r.key !== LOCK_KEY);
    return out;
  });
  const file: BackupFile = {
    app: APP,
    schemaVersion: SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    photosIncluded: includePhotos,
    counts: Object.fromEntries(BACKUP_TABLES.map((t) => [t, data[t].length])),
    checksum: await sha256(JSON.stringify(data)),
    data,
  };
  return JSON.stringify(file);
}

/** Bring data from an older app version up to date. Add one step per schema version. */
export function upgradeBackup(data: Data, from: number): Data {
  const v2 = from < 2 ? toVersion2(data) : data;
  const v3 = from < 3 ? toVersion3(v2) : v2;
  return (from < 4 ? toVersion4(v3) : v3) as Data;
}

/** Check a backup completely before anything is overwritten. */
export async function readBackup(text: string, madeByUpdate = false): Promise<BackupFile> {
  let file: BackupFile;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, '')) as BackupFile;
  } catch {
    throw new ShopError('This file is not a shop backup, or it is damaged.');
  }
  if (!file || file.app !== APP || !file.data || typeof file.schemaVersion !== 'number')
    throw new ShopError('This file is not a backup from this app.');
  if (file.schemaVersion > SCHEMA_VERSION)
    throw new ShopError('This backup is from a newer version of the app. Update the app first, then try again.');
  // The copy made during an app update never left the phone and has no checksum.
  if (!madeByUpdate && (await sha256(JSON.stringify(file.data))) !== file.checksum)
    throw new ShopError('This backup is damaged or was changed, so it cannot be used. Try another one.');
  const data = upgradeBackup(file.data, file.schemaVersion);
  for (const t of BACKUP_TABLES) {
    const key = t === 'settings' ? 'key' : 'id';
    if (!Array.isArray(data[t]) || data[t].some((r) => !r || typeof r[key] !== 'string'))
      throw new ShopError('This backup is incomplete, so it cannot be used.');
  }
  return { ...file, data };
}

/** Replace everything with the backup, in one step that either finishes or changes nothing. */
export async function restoreBackup(file: BackupFile): Promise<void> {
  if (await db.syncState.get('me')) throw new ShopError('This phone shares its shop with other phones, so an old backup cannot replace the records.');
  await takeSnapshot('before-restore');
  // A backup is written before it is marked as saved, so its own "last backup" date is always out of date.
  const lastBackupAt = file.photosIncluded ? Date.parse(file.createdAt) || 0 : (await getSettings()).lastBackupAt;
  await db.transaction('rw', BACKUP_TABLES.map((t) => db.table(t)), async () => {
    const lock = await db.settings.get(LOCK_KEY);
    for (const t of BACKUP_TABLES) {
      // Daily safety copies hold no photos, so the photos already on the phone stay.
      if (t === 'photos' && !file.photosIncluded) continue;
      await db.table(t).clear();
      await db.table(t).bulkAdd(file.data[t]);
    }
    await saveSettings({ lastBackupAt });
    // The PIN belongs to this phone, whatever the backup says.
    await db.settings.delete(LOCK_KEY);
    if (lock) await db.settings.put(lock);
  });
}

// ---------- Safety copies kept on this phone ----------

const KEEP_DAYS = 7;

async function gzip(text: string): Promise<string | ArrayBuffer> {
  if (typeof CompressionStream === 'undefined') return text;
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}
async function gunzip(body: string | ArrayBuffer): Promise<string> {
  if (typeof body === 'string') return body;
  return new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

export async function takeSnapshot(day: string = localDay()): Promise<void> {
  const body = await gzip(await makeBackup(false));
  await db.transaction('rw', db.snapshots, async () => {
    await db.snapshots.put({ day, at: Date.now(), body });
    const days = (await db.snapshots.toCollection().primaryKeys()).filter((k) => /^\d/.test(k)).sort();
    await db.snapshots.bulkDelete(days.slice(0, -KEEP_DAYS));
  });
}

/** Once a day, when the app opens and there is something to protect. */
export async function dailySnapshot(): Promise<void> {
  const day = localDay();
  if ((await db.snapshots.get(day)) || (await db.products.count()) === 0) return;
  await takeSnapshot(day);
}

export const readSnapshot = async (s: Snapshot) => readBackup(await gunzip(s.body), s.day === 'before-update');

// ---------- Spreadsheets ----------

/** Quotes every value, and stops typed text from running as a formula in Excel. */
export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const text = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
    return `"${text.replace(/"/g, '""')}"`;
  };
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
const cedis = (p: number) => Number(plainMoney(p, ''));

export async function stockCsv(): Promise<string> {
  const [products, variants, batches, categories, brands] = await Promise.all([
    db.products.toArray(), db.variants.toArray(), db.batches.toArray(), db.categories.toArray(), db.brands.toArray(),
  ]);
  const names = new Map([...categories, ...brands].map((n) => [n.id, n.name]));
  const byId = new Map(products.map((p) => [p.id, p]));
  const rows: (string | number)[][] = [[
    'Product', 'Shade or size', 'Brand', 'Category', 'Status', 'In stock', 'Latest cost price', 'Selling price',
    'Stock value at cost', 'Next expiry', 'Warn me at', 'Barcode',
  ]];
  for (const v of variants) {
    const p = byId.get(v.productId);
    if (!p) continue;
    const mine = batches.filter((b) => b.variantId === v.id && b.qtyLeft > 0);
    const expiry = mine.map((b) => b.expiresOn).filter(Boolean).sort()[0] ?? '';
    rows.push([
      p.name, v.label, names.get(p.brandId) ?? '', names.get(p.categoryId) ?? '',
      p.status === 'active' && v.status === 'active' ? 'On shelf' : 'Removed',
      v.stock, cedis(v.lastCost), cedis(v.sellPrice), cedis(mine.reduce((s, b) => s + b.qtyLeft * b.unitCost, 0)),
      showDay(expiry), v.reorderAt, v.barcode,
    ]);
  }
  return toCsv(rows);
}

export async function salesCsv(): Promise<string> {
  const [sales, items] = await Promise.all([db.sales.orderBy('day').toArray(), db.saleItems.toArray()]);
  sales.sort((a, b) => a.at - b.at);
  const bySale = groupBySale(items);
  const rows: (string | number)[][] = [[
    'Sale number', 'Date', 'Time', 'Type', 'Item', 'Shade or size', 'Quantity', 'Unit price', 'Discount', 'Total',
    'Cost', 'Profit', 'Paid cash', 'Paid MoMo', 'On credit', 'Customer', 'MoMo note', 'Gift set',
  ]];
  for (const s of sales) {
    const type = s.status === 'void' ? 'Cancelled' : s.kind === 'return' ? 'Return' : 'Sale';
    // Payments appear once per sale, so adding up the column gives the right answer.
    (bySale.get(s.id) ?? []).forEach((i, n) => rows.push([
      saleNumber(s), showDay(s.day), showTime(s.at), type, i.name, i.label, i.qty, cedis(i.unitPrice), cedis(i.discount), cedis(i.total),
      cedis(i.cost), cedis(i.total - i.cost), n ? '' : cedis(s.cash), n ? '' : cedis(s.momo), n ? '' : cedis(s.credit),
      s.customerName, n ? '' : s.momoNote, i.bundleName,
    ]));
  }
  return toCsv(rows);
}
const PAID: Record<string, string> = { cash: 'Cash', momo: 'MoMo', other: 'Own money', '': '' };

export async function expensesCsv(): Promise<string> {
  const rows = await db.expenses.orderBy('day').toArray();
  return toCsv([['Date', 'Expense', 'Amount', 'Paid with', 'Note'], ...rows.map((e) => [showDay(e.day), e.category, cedis(e.amount), PAID[e.method]!, e.note])]);
}

export async function creditCsv(): Promise<string> {
  const [entries, customers] = await Promise.all([db.creditEntries.toArray(), db.customers.toArray()]);
  const people = new Map(customers.map((c) => [c.id, c]));
  const words = { sale: 'Bought on credit', payment: 'Paid', void: 'Sale cancelled', return: 'Items returned' };
  entries.sort((a, b) => a.customerId.localeCompare(b.customerId) || a.at - b.at);
  const balance = new Map<string, number>();
  return toCsv([
    ['Customer', 'Phone', 'Date', 'What happened', 'Amount', 'Still owes after', 'Due date', 'Paid with', 'Note'],
    ...entries.map((e) => {
      const now = (balance.get(e.customerId) ?? 0) + e.amount;
      balance.set(e.customerId, now);
      const who = people.get(e.customerId);
      return [who?.name ?? e.customerName, who?.phone ?? '', showDay(e.day), words[e.kind], cedis(e.amount), cedis(now), showDay(e.dueOn), PAID[e.method]!, e.note];
    }),
  ]);
}

function groupBySale<T extends { saleId: string }>(items: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const i of items) {
    const group = out.get(i.saleId);
    if (group) group.push(i);
    else out.set(i.saleId, [i]);
  }
  return out;
}

// ---------- Getting files off the phone ----------

export function downloadFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Opens the phone's share sheet. false = not possible here, or she closed it. */
export async function shareFile(name: string, text: string, type: string): Promise<boolean> {
  // Some Android browsers refuse to share .json files but accept the same content as .txt.
  const options = [new File([text], name, { type }), new File([text], `${name}.txt`, { type: 'text/plain' })];
  const file = options.find((f) => navigator.canShare?.({ files: [f] }));
  if (!file) return false;
  try {
    await navigator.share({ files: [file], title: name });
    return true;
  } catch {
    return false;
  }
}

export const backupName = () => `shop-backup-${localDay()}.json`;
export const markBackedUp = () => saveSettings({ lastBackupAt: Date.now() });
