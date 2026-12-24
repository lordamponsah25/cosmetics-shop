// Expenses, suppliers, customers and gift sets. Like ops.ts, each function is one atomic transaction.
import { localDay, showDay, type Day } from '../domain/dates';
import { money } from '../domain/money';
import { amount, audit, check, owedBy, payFrom } from './ops';
import { db, uid, type Bundle, type Customer, type PaidWith, type Supplier } from './schema';

const positive = (n: number) => check(Number.isSafeInteger(n) && n > 0, 'Enter an amount, like 12 or 12.50.');
const clean = (s: string) => s.trim().replace(/\s+/g, ' ');

// ---------- Expenses ----------

export interface ExpenseInput {
  day: Day;
  category: string;
  amount: number;
  method: PaidWith;
  note: string;
}
export function addExpense(input: ExpenseInput, at = new Date()): Promise<string> {
  return db.transaction('rw', db.expenses, db.moneyMoves, async () => {
    positive(input.amount);
    const category = clean(input.category);
    check(category, 'Choose what the money was for.');
    check(input.day && input.day <= localDay(at), 'The day cannot be in the future.');
    const id = uid();
    await db.expenses.add({ ...input, id, category, note: input.note.trim(), at: at.getTime() });
    await payFrom(input.method, -input.amount, 'expense', id, at, input.day);
    return id;
  });
}
/** For mistakes: the money movement goes too, and the change log remembers it. */
export function deleteExpense(id: string) {
  return db.transaction('rw', db.expenses, db.moneyMoves, db.auditLog, async () => {
    const e = await db.expenses.get(id);
    if (!e) return;
    await db.expenses.delete(id);
    await db.moneyMoves.where('refId').equals(id).delete();
    await audit(`Expense deleted: ${e.category}, ${money(e.amount)}, ${showDay(e.day)}`);
  });
}

// ---------- Market trip list ----------

export interface TripItem {
  variantId: string;
  qty: number;
  got: boolean;
}
export const getTrip = async () => ((await db.settings.get('trip'))?.value as TripItem[] | undefined) ?? [];
export const saveTrip = (items: TripItem[]) => db.settings.put({ key: 'trip', value: items });

// ---------- Suppliers ----------

export type SupplierInput = Omit<Supplier, 'id'>;
/** A new supplier with a name already in the list is the same supplier. */
export function saveSupplier(input: SupplierInput, id?: string): Promise<string> {
  return db.transaction('rw', db.suppliers, async () => {
    const name = clean(input.name);
    check(name, 'Enter the supplier name.');
    const same = (await db.suppliers.toArray()).find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (same && same.id !== id) {
      check(!id, `"${same.name}" is already in your list.`);
      return same.id;
    }
    const key = id ?? uid();
    await db.suppliers.put({ id: key, name, phone: input.phone.trim(), note: input.note.trim() });
    return key;
  });
}
export function deleteSupplier(id: string) {
  return db.transaction('rw', db.suppliers, db.purchases, db.supplierPayments, async () => {
    const used = (await db.purchases.where('supplierId').equals(id).count()) + (await db.supplierPayments.where('supplierId').equals(id).count());
    check(!used, 'You have bought from this supplier, so the record stays.');
    await db.suppliers.delete(id);
  });
}
export async function owedTo(supplierId: string): Promise<number> {
  const bought = await db.purchases.where('supplierId').equals(supplierId).toArray();
  const paid = await db.supplierPayments.where('supplierId').equals(supplierId).toArray();
  return bought.reduce((s, p) => s + p.total, 0) - paid.reduce((s, p) => s + p.amount, 0);
}
export function paySupplier(supplierId: string, value: number, method: PaidWith, note = '', at = new Date()) {
  return db.transaction('rw', db.purchases, db.supplierPayments, db.moneyMoves, async () => {
    positive(value);
    const owed = await owedTo(supplierId);
    check(value <= owed, `You owe ${money(Math.max(0, owed))}, so the payment cannot be more.`);
    const id = uid();
    await db.supplierPayments.add({ id, supplierId, purchaseId: '', amount: value, method, day: localDay(at), at: at.getTime(), note: note.trim() });
    await payFrom(method, -value, 'supplier', id, at);
  });
}
export function deleteSupplierPayment(id: string) {
  return db.transaction('rw', db.supplierPayments, db.moneyMoves, db.suppliers, db.auditLog, async () => {
    const p = await db.supplierPayments.get(id);
    check(p && !p.purchaseId, 'This payment belongs to a purchase and cannot be deleted.');
    await db.supplierPayments.delete(id);
    await db.moneyMoves.where('refId').equals(id).delete();
    await audit(`Payment to ${(await db.suppliers.get(p.supplierId))?.name ?? 'supplier'} deleted: ${money(p.amount)}, ${showDay(p.day)}`);
  });
}

// ---------- Customers and credit ----------

export type CustomerInput = Omit<Customer, 'id' | 'createdAt'>;
export const BLANK_CUSTOMER: CustomerInput = { name: '', phone: '', shades: '', skin: '', note: '', followUpOn: '', followUpNote: '' };
export function saveCustomer(input: CustomerInput, id?: string): Promise<string> {
  return db.transaction('rw', db.customers, async () => {
    const name = clean(input.name);
    check(name, 'Enter the customer name.');
    const same = (await db.customers.toArray()).find((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase());
    check(!same, `"${name}" is already in your list. Add a surname or a nickname to tell them apart.`);
    const old = id ? await db.customers.get(id) : undefined;
    const key = id ?? uid();
    await db.customers.put({ ...input, name, phone: input.phone.trim(), id: key, createdAt: old?.createdAt ?? Date.now() });
    return key;
  });
}
export function deleteCustomer(id: string) {
  return db.transaction('rw', db.customers, db.creditEntries, async () => {
    check((await owedBy(id)) === 0, 'This customer still owes you money, so the record stays.');
    await db.customers.delete(id);
  });
}
export function payCustomerCredit(customerId: string, value: number, method: 'cash' | 'momo', note = '', at = new Date()) {
  return db.transaction('rw', db.customers, db.creditEntries, db.moneyMoves, async () => {
    positive(value);
    const c = await db.customers.get(customerId);
    check(c, 'This customer is no longer in your list.');
    const owed = await owedBy(customerId);
    check(value <= owed, `${c.name} owes ${money(Math.max(0, owed))}, so the payment cannot be more.`);
    const id = uid();
    await db.creditEntries.add({
      id, customerId, customerName: c.name, day: localDay(at), at: at.getTime(), kind: 'payment', amount: -value, method, saleId: '', dueOn: '', note: note.trim(),
    });
    await payFrom(method, value, 'credit', id, at);
  });
}
export function deleteCreditPayment(id: string) {
  return db.transaction('rw', db.creditEntries, db.moneyMoves, db.auditLog, async () => {
    const e = await db.creditEntries.get(id);
    check(e && e.kind === 'payment', 'Only payments can be deleted here.');
    await db.creditEntries.delete(id);
    await db.moneyMoves.where('refId').equals(id).delete();
    await audit(`Payment from ${e.customerName} deleted: ${money(-e.amount)}, ${showDay(e.day)}`);
  });
}
export function setDueDate(saleId: string, dueOn: Day | '') {
  return db.transaction('rw', db.creditEntries, async () => {
    await db.creditEntries.where('saleId').equals(saleId).filter((e) => e.kind === 'sale').modify({ dueOn });
  });
}

// ---------- Gift sets ----------

export type BundleInput = Pick<Bundle, 'name' | 'price' | 'parts'>;
export function saveBundle(input: BundleInput, id?: string): Promise<string> {
  return db.transaction('rw', db.bundles, db.variants, async () => {
    const name = clean(input.name);
    check(name, 'Give the gift set a name.');
    amount(input.price);
    check(input.parts.reduce((s, p) => s + p.qty, 0) >= 2, 'Put at least two items in the set.');
    check(input.parts.every((p) => Number.isSafeInteger(p.qty) && p.qty > 0), 'Enter a quantity of 1 or more.');
    const found = await db.variants.bulkGet(input.parts.map((p) => p.variantId));
    check(found.every(Boolean), 'One of these items is no longer in the shop.');
    const old = id ? await db.bundles.get(id) : undefined;
    const key = id ?? uid();
    await db.bundles.put({ id: key, name, price: input.price, parts: input.parts, soldCount: old?.soldCount ?? 0, createdAt: old?.createdAt ?? Date.now() });
    return key;
  });
}
/** Past sales keep the set's name, so this never changes old records. */
export const deleteBundle = (id: string) => db.transaction('rw', db.bundles, () => db.bundles.delete(id));
