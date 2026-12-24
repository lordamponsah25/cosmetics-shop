import { useEffect, useRef, useState } from 'preact/hooks';
import { ShopError, addProduct, saveNamed, updateProduct, type VariantInput } from '../db/ops';
import { db, type Named } from '../db/schema';
import { money, parseMoney, plainMoney } from '../domain/money';
import { DateText, Field, Icon, MoneyText, NumberText, Photo, Text, Top, attempt, compressPhoto, go, goBack, toast, useLive } from '../ui/kit';

interface Row {
  key: number;
  id?: string;
  label: string;
  cost: string;
  sell: string;
  qty: string;
  expiresOn: string;
  reorder: string;
  barcode: string;
}
let nextKey = 1;
const blank = (from?: Row): Row => ({
  key: nextKey++, label: '', cost: from?.cost ?? '', sell: from?.sell ?? '', qty: '', expiresOn: from?.expiresOn ?? '', reorder: from?.reorder ?? '2', barcode: '',
});
interface NamedChoice {
  id: string;
  /** text of a new name, or null when choosing from the list */
  fresh: string | null;
}

export function ProductForm({ id }: { id?: string }) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState<NamedChoice>({ id: '', fresh: null });
  const [brand, setBrand] = useState<NamedChoice>({ id: '', fresh: null });
  const [supplier, setSupplier] = useState('');
  const [simple, setSimple] = useState(true);
  const [rows, setRows] = useState<Row[]>(() => [blank()]);
  const [photoId, setPhotoId] = useState('');
  const [photo, setPhoto] = useState<string>();
  const [ready, setReady] = useState(!id);
  const nameBox = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const lists = useLive(async () => ({ categories: await db.categories.toArray(), brands: await db.brands.toArray() }), []);

  useEffect(() => {
    if (!id) return;
    void (async () => {
      const p = await db.products.get(id);
      if (!p) return go('/stock');
      const variants = await db.variants.where('productId').equals(id).filter((v) => v.status === 'active').toArray();
      setName(p.name);
      setCategory({ id: p.categoryId, fresh: null });
      setBrand({ id: p.brandId, fresh: null });
      setSimple(p.simple);
      setPhotoId(p.photoId);
      setRows(variants.map((v) => ({
        ...blank(), id: v.id, label: v.label, cost: plainMoney(v.lastCost), sell: plainMoney(v.sellPrice), reorder: String(v.reorderAt), barcode: v.barcode,
      })));
      setReady(true);
    })();
  }, [id]);

  const setRow = (key: number, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = async (another: boolean) => {
    if (saving.current) return;
    saving.current = true;
    const ok = await attempt(async () => {
      const variants = rows.map((r): VariantInput => {
        const who = simple ? '' : ` for ${r.label.trim() || 'each shade or size'}`;
        const cost = parseMoney(r.cost);
        const sellPrice = parseMoney(r.sell);
        if (cost === null) throw new ShopError(`Enter the cost price${who}, like 12 or 12.50.`);
        if (sellPrice === null) throw new ShopError(`Enter the selling price${who}, like 20 or 20.50.`);
        if (!r.id && !r.qty) throw new ShopError(`Enter how many you bought${who}.`);
        return { id: r.id, label: r.label, cost, sellPrice, qty: Number(r.qty || 0), expiresOn: r.expiresOn, reorderAt: Number(r.reorder || 0), barcode: r.barcode };
      });
      if (!name.trim()) throw new ShopError('Enter the product name.');
      const categoryId = category.fresh?.trim() ? await saveNamed('categories', category.fresh) : category.id;
      const brandId = brand.fresh?.trim() ? await saveNamed('brands', brand.fresh) : brand.id;
      const input = { name, categoryId, brandId, photo, simple, supplier, variants };
      if (id) await updateProduct(id, input);
      else await addProduct(input);
      setCategory({ id: categoryId, fresh: null });
      setBrand({ id: brandId, fresh: null });
    });
    saving.current = false;
    if (!ok) return;
    void navigator.storage?.persist?.().catch(() => false);
    toast(`${name.trim()} saved`);
    if (id) return goBack('/stock');
    if (!another) return go('/stock');
    // Category, brand and supplier stay filled in: a wholesale bag is often one kind of thing.
    setName('');
    setPhoto(undefined);
    setSimple(true);
    setRows([blank()]);
    window.scrollTo(0, 0);
    nameBox.current?.querySelector('input')?.focus();
  };

  if (!ready) return <main class="page" />;
  return (
    <main class="page">
      <Top title={id ? 'Change product' : 'Add product'} back="/stock" />
      <div ref={nameBox}><Field label="Product name"><Text value={name} onValue={setName} placeholder="e.g. Cocoa butter lotion" /></Field></div>

      {!(simple && rows[0]?.id) && (
        <label class="check">
          <input type="checkbox" checked={!simple} onChange={(e) => {
            const many = e.currentTarget.checked;
            setSimple(!many);
            if (!many) setRows((r) => r.slice(0, 1));
          }} disabled={!!id && rows.length > 1} />
          Comes in different shades, sizes or scents
        </label>
      )}
      {simple && rows[0]?.id && (
        <button class="btn" onClick={() => { setSimple(false); setRows((r) => [...r, blank(r[0])]); }}><Icon name="plus" /> Add another shade or size</button>
      )}

      {rows.map((r, i) => (
        <VariantFields
          key={r.key} row={r} simple={simple} onChange={(patch) => setRow(r.key, patch)}
          onRemove={!simple && !r.id && rows.length > 1 ? () => setRows(rows.filter((x) => x.key !== r.key)) : undefined} index={i}
        />
      ))}
      {!simple && <button class="btn" onClick={() => setRows([...rows, blank(rows[rows.length - 1])])}><Icon name="plus" /> Add another shade or size</button>}

      <section class="card stack">
        <div class="row">
          {photo ? <img class="photo large" src={photo} alt="" /> : <Photo id={photo === '' ? '' : photoId} name={name || '?'} large />}
          <div class="stack tight grow">
            <label class="btn">
              <Icon name="camera" /> {photo || photoId ? 'Change photo' : 'Add photo'}
              <input
                type="file" accept="image/*" class="sr"
                onChange={(e) => {
                  const box = e.currentTarget;
                  const file = box.files?.[0];
                  if (file) void attempt(async () => setPhoto(await compressPhoto(file)));
                  box.value = '';
                }}
              />
            </label>
            {(photo || (photoId && photo !== '')) && <button class="btn plain" onClick={() => setPhoto('')}>Remove photo</button>}
          </div>
        </div>
        <NamedPicker label="Category (optional)" list={lists?.categories ?? []} value={category} onValue={setCategory} />
        <NamedPicker label="Brand (optional)" list={lists?.brands ?? []} value={brand} onValue={setBrand} />
        {rows.some((r) => !r.id) && <Field label="Bought from (optional)"><Text value={supplier} onValue={setSupplier} placeholder="Supplier name" /></Field>}
      </section>

      <button class="btn main full" onClick={() => save(false)}>Save</button>
      {!id && <button class="btn full" onClick={() => save(true)}>Save &amp; Add Another</button>}
    </main>
  );
}

function VariantFields({ row, simple, index, onChange, onRemove }: { row: Row; simple: boolean; index: number; onChange: (p: Partial<Row>) => void; onRemove?: () => void }) {
  const cost = parseMoney(row.cost);
  const sell = parseMoney(row.sell);
  return (
    <section class="card stack">
      {!simple && (
        <div class="row">
          <div class="grow"><Field label={`Shade, size or scent ${index + 1}`}><Text value={row.label} onValue={(label) => onChange({ label })} placeholder="e.g. Rose, 200ml" /></Field></div>
          {onRemove && <button class="btn icon plain" aria-label="Remove this one" onClick={onRemove}><Icon name="close" /></button>}
        </div>
      )}
      <div class="two">
        {!row.id && <Field label="Cost Price (each)"><MoneyText value={row.cost} onValue={(v) => onChange({ cost: v })} /></Field>}
        <Field label="Selling Price"><MoneyText value={row.sell} onValue={(v) => onChange({ sell: v })} /></Field>
      </div>
      {cost !== null && sell !== null && (
        <p class={`small bold ${sell < cost ? 'error' : 'muted'}`}>
          {sell < cost ? `You lose ${money(cost - sell)} on each one.` : `You earn ${money(sell - cost)} on each one.`}
        </p>
      )}
      {!row.id && (
        <div class="two">
          <Field label="How many bought"><NumberText value={row.qty} onValue={(qty) => onChange({ qty })} /></Field>
          <Field label="Expiry (optional)"><DateText value={row.expiresOn} onValue={(expiresOn) => onChange({ expiresOn })} /></Field>
        </div>
      )}
      <details>
        <summary>Restock warning &amp; barcode</summary>
        <div class="two">
          <Field label="Warn me when left"><NumberText value={row.reorder} onValue={(reorder) => onChange({ reorder })} /></Field>
          <Field label="Barcode"><Text value={row.barcode} onValue={(barcode) => onChange({ barcode })} /></Field>
        </div>
      </details>
    </section>
  );
}

function NamedPicker({ label, list, value, onValue }: { label: string; list: Named[]; value: NamedChoice; onValue: (v: NamedChoice) => void }) {
  const typing = value.fresh !== null || list.length === 0;
  return (
    <Field label={label}>
      {typing ? (
        <div class="row">
          <Text value={value.fresh ?? ''} onValue={(fresh) => onValue({ id: '', fresh })} placeholder="Type a new name" />
          {list.length > 0 && <button type="button" class="btn icon plain" aria-label="Choose from the list" onClick={() => onValue({ id: '', fresh: null })}><Icon name="close" /></button>}
        </div>
      ) : (
        <select class="input" value={value.id} onChange={(e) => onValue(e.currentTarget.value === '+' ? { id: '', fresh: '' } : { id: e.currentTarget.value, fresh: null })}>
          <option value="">None</option>
          {[...list].sort((a, b) => a.name.localeCompare(b.name)).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
          <option value="+">+ Add a new one</option>
        </select>
      )}
    </Field>
  );
}
