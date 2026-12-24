import Dexie, { type EntityTable, type Table } from 'dexie';
import type { Allocation } from '../domain/batches';
import { dayToDate, type Day } from '../domain/dates';

export type Shelf = 'active' | 'archived';

export interface Product {
  id: string;
  name: string;
  brandId: string;
  categoryId: string;
  photoId: string;
  status: Shelf;
  /** true = one item without shades or sizes; it still has exactly one variant */
  simple: boolean;
  createdAt: number;
}

export interface Variant {
  id: string;
  productId: string;
  label: string;
  sellPrice: number;
  lastCost: number;
  /** cache of the batches' qtyLeft; only syncStock writes it */
  stock: number;
  reorderAt: number;
  barcode: string;
  status: Shelf;
  soldCount: number;
  lastSoldDay: Day | '';
  firstStockedDay: Day;
}

export interface Batch {
  id: string;
  variantId: string;
  productId: string;
  qtyIn: number;
  qtyLeft: number;
  unitCost: number;
  supplierId: string;
  boughtOn: Day;
  expiresOn: Day | '';
  origin: 'bought' | 'correction';
}

export type LossKind = 'tester' | 'damaged' | 'expired';
export type MoveKind = LossKind | 'bought' | 'sale' | 'void' | 'return' | 'personal' | 'correction';
export const LOSS_KINDS: MoveKind[] = ['tester', 'damaged', 'expired'];

export interface StockMove {
  id: string;
  variantId: string;
  productId: string;
  batchId: string;
  qty: number;
  kind: MoveKind;
  unitCost: number;
  day: Day;
  at: number;
  refId: string;
  note: string;
}

export interface Sale {
  id: string;
  no: number;
  /** a "return" has negative amounts, so totals simply add up */
  kind: 'sale' | 'return';
  status: 'done' | 'void';
  at: number;
  day: Day;
  subtotal: number;
  discount: number;
  total: number;
  cost: number;
  cash: number;
  momo: number;
  /** the part the customer still owes at the time of the sale */
  credit: number;
  customerId: string;
  customerName: string;
  momoNote: string;
  refSaleId: string;
  voidedAt: number;
}

export interface SaleItem {
  id: string;
  saleId: string;
  productId: string;
  variantId: string;
  name: string;
  label: string;
  qty: number;
  unitPrice: number;
  discount: number;
  total: number;
  cost: number;
  allocations: Allocation[];
  returnedQty: number;
  /** set when the item was sold inside a gift set */
  bundleId: string;
  bundleName: string;
  day: Day;
  status: 'done' | 'void';
}

export interface MoneyMove {
  id: string;
  day: Day;
  at: number;
  method: 'cash' | 'momo';
  amount: number;
  kind: 'sale' | 'void' | 'refund' | 'expense' | 'supplier' | 'credit';
  refId: string;
}

/** 'other' = her own money, so the shop's cash and MoMo do not change */
export type PaidWith = 'cash' | 'momo' | 'other';

export interface Expense {
  id: string;
  day: Day;
  at: number;
  category: string;
  amount: number;
  method: PaidWith;
  note: string;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  note: string;
}

/** One wholesale purchase. It has the same id as the batch it created, and outlives a purged product. */
export interface Purchase {
  id: string;
  supplierId: string;
  productId: string;
  variantId: string;
  name: string;
  label: string;
  qty: number;
  unitCost: number;
  total: number;
  day: Day;
  at: number;
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  /** set when paid at the time of buying; '' for a later payment */
  purchaseId: string;
  amount: number;
  method: PaidWith;
  day: Day;
  at: number;
  note: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  shades: string;
  skin: string;
  note: string;
  followUpOn: Day | '';
  followUpNote: string;
  createdAt: number;
}

/** The credit book. Sales are positive (they owe more); payments, cancelled sales and returns are negative. */
export interface CreditEntry {
  id: string;
  customerId: string;
  customerName: string;
  day: Day;
  at: number;
  kind: 'sale' | 'payment' | 'void' | 'return';
  amount: number;
  method: 'cash' | 'momo' | '';
  saleId: string;
  dueOn: Day | '';
  note: string;
}

export interface Bundle {
  id: string;
  name: string;
  price: number;
  parts: { variantId: string; qty: number }[];
  soldCount: number;
  createdAt: number;
}

/** What moved in the cash box, or on MoMo, between two closing checks. Money out is negative. */
export interface Till {
  /** null = not known */
  start: number | null;
  sales: number;
  repaid: number;
  givenBack: number;
  expenses: number;
  suppliers: number;
}
export interface DayClose {
  id: string;
  day: Day;
  at: number;
  since: number;
  cash: Till;
  momo: Till;
  countedCash: number;
  leftCash: number;
  countedMomo: number | null;
  credit: number;
  sales: number;
  note: string;
}

export interface Named {
  id: string;
  name: string;
}
export interface Photo {
  id: string;
  dataUrl: string;
}
export interface AuditEntry {
  id: string;
  at: number;
  text: string;
}

export interface Settings {
  shopName: string;
  currency: string;
  onboarded: boolean;
  /** days before expiry: "very soon" and "soon" */
  expiryNear: number;
  expiryFar: number;
  lastBackupAt: number;
  theme: 'light' | 'dark' | 'evening';
  textSize: 'normal' | 'large';
  /** no backup or Home Screen reminder before this time */
  nudgeAfter: number;
}
export const DEFAULT_SETTINGS: Settings = {
  shopName: 'My Cosmetics Shop',
  currency: 'GH₵',
  onboarded: false,
  expiryNear: 30,
  expiryFar: 60,
  lastBackupAt: 0,
  theme: 'light',
  textSize: 'normal',
  nudgeAfter: 0,
};
/** The settings row with the PIN and Helper Mode. It never leaves this phone. */
export const LOCK_KEY = 'lock';

export interface Snapshot {
  day: string;
  at: number;
  /** backup text without photos, gzip-compressed where the phone supports it */
  body: string | ArrayBuffer;
}

export const SCHEMA_VERSION = 3;

type Row = Record<string, unknown>;
export type Rows = Record<string, Row[]>;
const V1_TABLES = [
  'products', 'variants', 'categories', 'brands', 'photos', 'batches', 'stockMoves',
  'sales', 'saleItems', 'moneyMoves', 'auditLog', 'settings',
];

/** Version 1 -> 2. Used both when the app updates and when an old backup is restored. */
export function toVersion2(d: Rows): Rows {
  const suppliers = new Map<string, Row>();
  const products = new Map((d.products ?? []).map((p) => [p.id, p]));
  const variants = new Map((d.variants ?? []).map((v) => [v.id, v]));
  const purchases: Row[] = [];
  const supplierPayments: Row[] = [];
  const batches = (d.batches ?? []).map(({ supplier, ...b }) => {
    const name = String(supplier ?? '').trim();
    const key = name.toLowerCase();
    if (name && !suppliers.has(key)) suppliers.set(key, { id: uid(), name, phone: '', note: '' });
    const supplierId = name ? suppliers.get(key)!.id : '';
    if (b.origin === 'bought') {
      const total = Number(b.qtyIn) * Number(b.unitCost);
      const at = dayToDate(String(b.boughtOn)).getTime();
      purchases.push({
        id: b.id, supplierId, productId: b.productId, variantId: b.variantId, name: products.get(b.productId)?.name ?? '',
        label: variants.get(b.variantId)?.label ?? '', qty: b.qtyIn, unitCost: b.unitCost, total, day: b.boughtOn, at,
      });
      // Version 1 did not ask how stock was paid for, so nothing is owed and no shop money moves.
      supplierPayments.push({ id: uid(), supplierId, purchaseId: b.id, amount: total, method: 'other', day: b.boughtOn, at, note: '' });
    }
    return { ...b, supplierId };
  });
  return {
    ...d, batches, purchases, supplierPayments, suppliers: [...suppliers.values()],
    sales: (d.sales ?? []).map((s) => ({ ...s, credit: 0, customerId: '', customerName: '' })),
    saleItems: (d.saleItems ?? []).map((i) => ({ ...i, bundleId: '', bundleName: '' })),
    expenses: [], customers: [], creditEntries: [], bundles: [],
  };
}

const V2_TABLES = [...V1_TABLES, 'expenses', 'suppliers', 'purchases', 'supplierPayments', 'customers', 'creditEntries', 'bundles'];
/** Version 2 -> 3: only adds the closing checks. */
export const toVersion3 = (d: Rows): Rows => ({ ...d, dayCloses: [] });

export class ShopDB extends Dexie {
  products!: EntityTable<Product, 'id'>;
  variants!: EntityTable<Variant, 'id'>;
  categories!: EntityTable<Named, 'id'>;
  brands!: EntityTable<Named, 'id'>;
  photos!: EntityTable<Photo, 'id'>;
  batches!: EntityTable<Batch, 'id'>;
  stockMoves!: EntityTable<StockMove, 'id'>;
  sales!: EntityTable<Sale, 'id'>;
  saleItems!: EntityTable<SaleItem, 'id'>;
  moneyMoves!: EntityTable<MoneyMove, 'id'>;
  auditLog!: EntityTable<AuditEntry, 'id'>;
  settings!: Table<{ key: string; value: unknown }, string>;
  snapshots!: EntityTable<Snapshot, 'day'>;
  expenses!: EntityTable<Expense, 'id'>;
  suppliers!: EntityTable<Supplier, 'id'>;
  purchases!: EntityTable<Purchase, 'id'>;
  supplierPayments!: EntityTable<SupplierPayment, 'id'>;
  customers!: EntityTable<Customer, 'id'>;
  creditEntries!: EntityTable<CreditEntry, 'id'>;
  bundles!: EntityTable<Bundle, 'id'>;
  dayCloses!: EntityTable<DayClose, 'id'>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      products: 'id, status, categoryId, brandId',
      variants: 'id, productId, barcode',
      categories: 'id',
      brands: 'id',
      photos: 'id',
      batches: 'id, variantId, productId, expiresOn',
      stockMoves: 'id, variantId, productId, day',
      sales: 'id, day',
      saleItems: 'id, saleId, productId, variantId, day',
      moneyMoves: 'id, day, refId',
      auditLog: 'id',
      settings: 'key',
      snapshots: 'day',
    });
    this.version(2)
      .stores({
        sales: 'id, day, customerId',
        expenses: 'id, day',
        suppliers: 'id',
        purchases: 'id, supplierId, productId, variantId',
        supplierPayments: 'id, supplierId, purchaseId',
        customers: 'id',
        creditEntries: 'id, customerId, saleId, day',
        bundles: 'id',
      })
      .upgrade(async (tx) => {
        const data: Rows = { photos: [] };
        for (const t of V1_TABLES) if (t !== 'photos') data[t] = await tx.table(t).toArray();
        // A copy of the records exactly as they were, in case anything about the update goes wrong.
        const body = JSON.stringify({
          app: 'cosmetics-shop', schemaVersion: 1, createdAt: new Date().toISOString(), photosIncluded: false, counts: {}, checksum: '', data,
        });
        await tx.table('snapshots').put({ day: 'before-update', at: Date.now(), body });
        const next = toVersion2(data);
        for (const t of ['batches', 'sales', 'saleItems', 'suppliers', 'purchases', 'supplierPayments']) await tx.table(t).bulkPut(next[t]!);
      });
    this.version(3)
      .stores({ moneyMoves: 'id, day, refId, at', dayCloses: 'id, at' })
      .upgrade(async (tx) => {
        const data: Rows = { photos: [] };
        for (const t of V2_TABLES) if (t !== 'photos') data[t] = await tx.table(t).toArray();
        const body = JSON.stringify({
          app: 'cosmetics-shop', schemaVersion: 2, createdAt: new Date().toISOString(), photosIncluded: false, counts: {}, checksum: '', data,
        });
        await tx.table('snapshots').put({ day: 'before-update', at: Date.now(), body });
      });
  }
}

/** Everything in a backup. Snapshots stay on the phone. */
export const BACKUP_TABLES = [
  'dayCloses',
  'expenses', 'suppliers', 'purchases', 'supplierPayments', 'customers', 'creditEntries', 'bundles',
  'products', 'variants', 'categories', 'brands', 'photos', 'batches', 'stockMoves',
  'sales', 'saleItems', 'moneyMoves', 'auditLog', 'settings',
] as const;
export type BackupTable = (typeof BACKUP_TABLES)[number];

// The practice shop is a separate database, so practice records can never mix with real ones.
const PRACTICE_FLAG = 'practice-shop';
const PRACTICE_DB = 'cosmetics-shop-practice';
const storage = typeof localStorage === 'undefined' ? null : localStorage;
export const isPractice = storage?.getItem(PRACTICE_FLAG) === '1';
export const db = new ShopDB(isPractice ? PRACTICE_DB : 'cosmetics-shop');

export function enterPractice() {
  storage?.setItem(PRACTICE_FLAG, '1');
  location.hash = '#/sell';
  location.reload();
}
export async function leavePractice() {
  if (isPractice) await db.delete();
  storage?.removeItem(PRACTICE_FLAG);
  location.hash = '#/sell';
  location.reload();
}

let last = 0;
/** Unique, and sorts by creation time. */
export function uid(): string {
  last = Math.max(Date.now(), last + 1);
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return last.toString(36).padStart(9, '0') + Array.from(rand, (n) => n.toString(36).padStart(7, '0')).join('');
}
