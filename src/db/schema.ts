import Dexie, { type EntityTable, type Table } from 'dexie';
import type { Allocation } from '../domain/batches';
import type { Day } from '../domain/dates';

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
  supplier: string;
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
  day: Day;
  status: 'done' | 'void';
}

export interface MoneyMove {
  id: string;
  day: Day;
  at: number;
  method: 'cash' | 'momo';
  amount: number;
  kind: 'sale' | 'void' | 'refund';
  refId: string;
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
}
export const DEFAULT_SETTINGS: Settings = {
  shopName: 'My Cosmetics Shop',
  currency: 'GH₵',
  onboarded: false,
  expiryNear: 30,
  expiryFar: 60,
  lastBackupAt: 0,
};

export interface Snapshot {
  day: string;
  at: number;
  /** backup text without photos, gzip-compressed where the phone supports it */
  body: string | ArrayBuffer;
}

export const SCHEMA_VERSION = 1;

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
  }
}

/** Everything in a backup. Snapshots stay on the phone. */
export const BACKUP_TABLES = [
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
