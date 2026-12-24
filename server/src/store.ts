// The post office between the phones. It keeps scrambled changes in the order they came, and decides which
// phone may send and receive. It never sees a product, a price or a name.
// Plain logic over SQLite, so the same code runs on Cloudflare and in the tests.

export type Role = 'owner' | 'family' | 'helper';
type Value = string | number | null;
type Row = Record<string, Value>;
export interface Sql {
  all(query: string, ...values: Value[]): Row[];
  /** all or nothing */
  together<T>(work: () => T): T;
}

/** The phone understands `code`; the words are for people reading logs. */
export class Refusal extends Error {
  constructor(public code: 'bad' | 'setup' | 'unknown' | 'removed' | 'not-allowed' | 'code' | 'gone', public note = '') {
    super(code);
  }
}

export interface Push {
  t: string;
  /** for the owner and family */
  full: string;
  /** for helpers, or '' when there is nothing they may see */
  open: string;
}
export interface Change {
  device: string;
  /** the approved role of the sender, never what the message says */
  helper: boolean;
  t: string;
  box: string;
}
export interface DeviceInfo {
  id: string;
  role: Role;
  tag: number;
  name: string;
  seenAt: number;
  /** removed, but its earlier sales still carry its name */
  gone: boolean;
}
export interface SyncAnswer {
  changes: Change[];
  cursor: number;
  more: boolean;
  /** changes since the last full copy, or -1 when there is no copy yet */
  grown: number;
  devices: DeviceInfo[];
  hasRecovery: boolean;
  now: number;
}

const INVITE_MS = 10 * 60_000;
const DAY = 86_400_000;
const PAGE_ROWS = 200;
const PAGE_CHARS = 3_000_000;
/** SQLite rows on the service hold at most 2 MB */
export const MAX_BOX = 1_800_000;

const TABLES = `
CREATE TABLE IF NOT EXISTS shops (id TEXT PRIMARY KEY, tags INTEGER NOT NULL, base TEXT, recovery TEXT, recovery_box TEXT, trimmed INTEGER NOT NULL DEFAULT 0, ended INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS by_recovery ON shops (recovery);
CREATE TABLE IF NOT EXISTS devices (shop TEXT NOT NULL, id TEXT NOT NULL, token TEXT NOT NULL, role TEXT NOT NULL, tag INTEGER NOT NULL, name TEXT NOT NULL, base TEXT, cursor INTEGER NOT NULL, seen_at INTEGER NOT NULL, removed TEXT, PRIMARY KEY (shop, id));
CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, shop TEXT NOT NULL, device TEXT NOT NULL, helper INTEGER NOT NULL, t TEXT NOT NULL, full TEXT NOT NULL, open TEXT NOT NULL, UNIQUE (shop, device, t));
CREATE INDEX IF NOT EXISTS changes_in_order ON changes (shop, seq);
CREATE TABLE IF NOT EXISTS bases (id TEXT PRIMARY KEY, shop TEXT NOT NULL, kind TEXT NOT NULL, seq INTEGER NOT NULL, parts INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS base_parts (base TEXT NOT NULL, n INTEGER NOT NULL, box TEXT NOT NULL, PRIMARY KEY (base, n));
CREATE TABLE IF NOT EXISTS invites (id TEXT PRIMARY KEY, shop TEXT NOT NULL, role TEXT NOT NULL, expires INTEGER NOT NULL, device TEXT, token TEXT, ask TEXT, answer TEXT);
`;

type Body = Record<string, unknown>;
const str = (b: Body, name: string, max = 400): string => {
  const v = b[name];
  if (typeof v !== 'string' || !v || v.length > max) throw new Refusal('bad', name);
  return v;
};
const int = (b: Body, name: string): number => {
  const v = b[name];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Refusal('bad', name);
  return v;
};

export class Store {
  constructor(private sql: Sql, private setup: string) {
    for (const s of TABLES.split(';')) if (s.trim()) sql.all(s);
  }

  /** `tokenHash` is worked out by the caller from the secret the phone sent. */
  handle(body: Body, tokenHash: string, now: number): { answer: unknown; tell: string | null } {
    return this.sql.together(() => {
      const op = str(body, 'op');
      // Any phone may knock; these three need a code or the owner's set-up word.
      if (op === 'create') return { answer: this.create(body, tokenHash, now), tell: null };
      if (op === 'ask') return { answer: this.ask(body, tokenHash, now), tell: null };
      if (op === 'answer') return { answer: this.answer(body, tokenHash, now), tell: null };
      if (op === 'recoverLook') return { answer: { box: this.shopByRecovery(body).recovery_box }, tell: null };
      if (op === 'recover') return { answer: this.recover(body, tokenHash, now), tell: null };

      const me = this.device(body, tokenHash);
      const shop = String(me.shop);
      if (op === 'sync') {
        const { answer, news } = this.sync(me, body, now);
        return { answer, tell: news ? shop : null };
      }
      if (op === 'getBase') return { answer: this.getBase(me, body), tell: null };
      if (op === 'leave') {
        // The last owner cannot leave by accident and lock everyone out.
        if (me.role === 'owner' && this.owners(shop) < 2) throw new Refusal('not-allowed');
        this.sql.all("UPDATE devices SET removed = '', token = '', base = NULL WHERE shop = ? AND id = ?", shop, me.id!);
        this.trim(shop, now);
        return { answer: {}, tell: null };
      }

      if (me.role !== 'owner') throw new Refusal('not-allowed');
      switch (op) {
        case 'invite': return { answer: this.invite(shop, body, now), tell: null };
        case 'look': return { answer: this.look(shop, body, now), tell: null };
        case 'refuse':
          this.sql.all('DELETE FROM invites WHERE id = ? AND shop = ? AND answer IS NULL', str(body, 'invite'), shop);
          return { answer: {}, tell: null };
        case 'putBase': return { answer: this.putBase(shop, me, body, now), tell: null };
        case 'setBase': return { answer: this.setBase(shop, body, now), tell: null };
        case 'allow': return { answer: this.allow(shop, body, now), tell: shop };
        case 'remove': return { answer: this.remove(shop, me, body, now), tell: shop };
        case 'setRecovery':
          this.sql.all('UPDATE shops SET recovery = ?, recovery_box = ? WHERE id = ?', str(body, 'id'), str(body, 'box', 4000), shop);
          return { answer: {}, tell: null };
        case 'end': return { answer: this.end(shop), tell: null };
      }
      throw new Refusal('bad', 'op');
    });
  }

  /** For the live connection: which shop this phone belongs to, or null. */
  shopOf(shop: string, device: string, tokenHash: string): string | null {
    const [d] = this.sql.all('SELECT shop FROM devices WHERE shop = ? AND id = ? AND token = ? AND removed IS NULL', shop, device, tokenHash);
    return d ? shop : null;
  }

  private device(body: Body, tokenHash: string): Row {
    const [d] = this.sql.all('SELECT * FROM devices WHERE shop = ? AND id = ? AND token = ?', str(body, 'shop'), str(body, 'device'), tokenHash);
    if (!d) throw new Refusal('unknown');
    if (d.removed !== null) throw new Refusal('removed', String(d.removed));
    return d;
  }
  /** 0 when every change was already cleared away */
  private top = (shop: string) => Number(this.sql.all('SELECT MAX(seq) AS n FROM changes WHERE shop = ?', shop)[0]!.n ?? 0);
  private owners(shop: string) {
    return Number(this.sql.all("SELECT COUNT(*) AS n FROM devices WHERE shop = ? AND role = 'owner' AND removed IS NULL", shop)[0]!.n);
  }
  private addDevice(shop: string, b: { id: string; token: string; role: Role; name: string; base: string | null; cursor: number }, now: number): number {
    const tag = Number(this.sql.all('SELECT tags FROM shops WHERE id = ?', shop)[0]!.tags);
    this.sql.all('UPDATE shops SET tags = tags + 1 WHERE id = ?', shop);
    this.sql.all(
      'INSERT INTO devices (shop, id, token, role, tag, name, base, cursor, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      shop, b.id, b.token, b.role, tag, b.name, b.base, b.cursor, now,
    );
    return tag;
  }

  // ---------- Starting a shop ----------

  private create(body: Body, tokenHash: string, now: number) {
    if (!this.setup || str(body, 'setup') !== this.setup) throw new Refusal('setup');
    const shop = str(body, 'shop');
    if (this.sql.all('SELECT id FROM shops WHERE id = ?', shop).length) {
      // The answer to the first try was lost on the way.
      this.device(body, tokenHash);
      return {};
    }
    this.sql.all('INSERT INTO shops (id, tags) VALUES (?, 0)', shop);
    this.addDevice(shop, { id: str(body, 'device'), token: tokenHash, role: 'owner', name: str(body, 'name', 2000), base: null, cursor: 0 }, now);
    return {};
  }

  // ---------- Exchanging changes ----------

  private sync(me: Row, body: Body, now: number): { answer: SyncAnswer; news: boolean } {
    const shop = String(me.shop);
    const pushed = Array.isArray(body.push) ? (body.push as Body[]) : [];
    if (pushed.length > PAGE_ROWS) throw new Refusal('bad', 'push');
    if (pushed.length && me.role === 'family') throw new Refusal('not-allowed');
    let news = false;
    for (const p of pushed) {
      const open = typeof p.open === 'string' && p.open.length <= MAX_BOX ? p.open : '';
      const added = this.sql.all(
        'INSERT INTO changes (shop, device, helper, t, full, open) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (shop, device, t) DO NOTHING RETURNING seq',
        shop, me.id!, me.role === 'helper' ? 1 : 0, str(p, 't', 100), str(p, 'full', MAX_BOX), open,
      );
      if (added.length) news = true;
    }

    // What the phone says it already has, but never less than before or more than there is.
    const top = this.top(shop);
    const from = Math.max(int(body, 'cursor'), Number(me.cursor));
    this.sql.all('UPDATE devices SET cursor = ?, seen_at = ?, base = NULL WHERE shop = ? AND id = ?', Math.min(from, Math.max(top, Number(me.cursor))), now, shop, me.id!);
    this.sql.all('DELETE FROM invites WHERE shop = ? AND device = ? AND answer IS NOT NULL', shop, me.id!);
    if (from > Number(me.cursor) || me.base !== null) this.trim(shop, now);

    const box = me.role === 'helper' ? 'open' : 'full';
    const rows = this.sql.all(`SELECT seq, device, helper, t, ${box} AS box FROM changes WHERE shop = ? AND seq > ? ORDER BY seq LIMIT ?`, shop, from, PAGE_ROWS);
    const changes: Change[] = [];
    let cursor = from;
    let chars = 0;
    let used = 0;
    for (const r of rows) {
      const mine = r.device === me.id || !r.box;
      if (!mine && changes.length && chars + String(r.box).length > PAGE_CHARS) break;
      cursor = Number(r.seq);
      used += 1;
      if (mine) continue;
      chars += String(r.box).length;
      changes.push({ device: String(r.device), helper: r.helper === 1, t: String(r.t), box: String(r.box) });
    }
    const [s] = this.sql.all('SELECT s.recovery, b.seq FROM shops s LEFT JOIN bases b ON b.id = s.base WHERE s.id = ?', shop);
    return {
      news,
      answer: {
        changes, cursor, more: used < rows.length || rows.length === PAGE_ROWS, now,
        grown: s!.seq === null ? -1 : Math.max(0, top - Number(s!.seq)),
        hasRecovery: s!.recovery !== null,
        devices: me.role === 'helper' ? [] : this.sql.all('SELECT id, role, tag, name, seen_at, removed FROM devices WHERE shop = ? ORDER BY tag', shop)
          .map((d) => ({ id: String(d.id), role: d.role as Role, tag: Number(d.tag), name: String(d.name), seenAt: Number(d.seen_at), gone: d.removed !== null })),
      },
    };
  }

  /** Forgets changes that are in the full copy and that every approved phone already has. */
  private trim(shop: string, now: number) {
    const [r] = this.sql.all(
      'SELECT MIN(d.cursor) AS seen, (SELECT b.seq FROM shops s JOIN bases b ON b.id = s.base WHERE s.id = ?1) AS copied FROM devices d WHERE d.shop = ?1 AND d.removed IS NULL', shop,
    );
    if (r && r.copied !== null && r.seen !== null) this.sql.all('DELETE FROM changes WHERE shop = ? AND seq <= ?', shop, Math.min(Number(r.seen), Number(r.copied)));
    // Copies that nobody is waiting for. Fresh ones may still be on their way up.
    const old = this.sql.all(
      'SELECT id FROM bases WHERE shop = ?1 AND at < ?2 AND id NOT IN (SELECT base FROM shops WHERE id = ?1 AND base IS NOT NULL) AND id NOT IN (SELECT base FROM devices WHERE shop = ?1 AND base IS NOT NULL)',
      shop, now - DAY,
    );
    for (const { id } of old) this.dropBase(String(id));
  }
  private dropBase(id: string) {
    this.sql.all('DELETE FROM base_parts WHERE base = ?', id);
    this.sql.all('DELETE FROM bases WHERE id = ?', id);
  }

  // ---------- Full copies, for a phone that joins ----------

  private putBase(shop: string, me: Row, body: Body, now: number) {
    const id = str(body, 'base');
    const kind = str(body, 'kind');
    if (kind !== 'full' && kind !== 'open') throw new Refusal('bad', 'kind');
    const [parts, n, seq] = [int(body, 'parts'), int(body, 'n'), int(body, 'seq')];
    // The copy cannot claim to hold changes that do not exist yet.
    if (parts < 1 || parts > 500 || n >= parts || seq > Math.max(this.top(shop), Number(me.cursor))) throw new Refusal('bad', 'parts');
    const [old] = this.sql.all('SELECT * FROM bases WHERE id = ?', id);
    if (!old) this.sql.all('INSERT INTO bases (id, shop, kind, seq, parts, at) VALUES (?, ?, ?, ?, ?, ?)', id, shop, kind, seq, parts, now);
    else if (old.shop !== shop || old.kind !== kind || old.seq !== seq || old.parts !== parts) throw new Refusal('bad', 'base');
    this.sql.all('INSERT OR REPLACE INTO base_parts (base, n, box) VALUES (?, ?, ?)', id, n, str(body, 'box', MAX_BOX));
    return {};
  }
  private wholeBase(shop: string, id: string, kind: string): Row {
    const [b] = this.sql.all('SELECT b.*, (SELECT COUNT(*) FROM base_parts p WHERE p.base = b.id) AS have FROM bases b WHERE b.id = ? AND b.shop = ? AND b.kind = ?', id, shop, kind);
    if (!b || b.have !== b.parts) throw new Refusal('bad', 'base');
    return b;
  }
  private setBase(shop: string, body: Body, now: number) {
    const id = String(this.wholeBase(shop, str(body, 'base'), 'full').id);
    const before = this.sql.all('SELECT base FROM shops WHERE id = ?', shop)[0]!.base;
    this.sql.all('UPDATE shops SET base = ? WHERE id = ?', id, shop);
    if (before && before !== id && !this.sql.all('SELECT id FROM devices WHERE shop = ? AND base = ?', shop, before).length) this.dropBase(String(before));
    this.trim(shop, now);
    return {};
  }
  private getBase(me: Row, body: Body) {
    const id = str(body, 'base');
    if (me.base !== id) throw new Refusal('gone');
    const [p] = this.sql.all('SELECT box FROM base_parts WHERE base = ? AND n = ?', id, int(body, 'n'));
    if (!p) throw new Refusal('gone');
    return { box: p.box };
  }

  // ---------- Letting a phone in ----------

  private invite(shop: string, body: Body, now: number) {
    const role = str(body, 'role');
    if (role !== 'owner' && role !== 'family' && role !== 'helper') throw new Refusal('bad', 'role');
    this.sql.all('DELETE FROM invites WHERE (answer IS NULL AND expires < ?) OR expires < ?', now, now - DAY);
    const id = str(body, 'invite');
    if (!this.sql.all('INSERT INTO invites (id, shop, role, expires) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id', id, shop, role, now + INVITE_MS).length) throw new Refusal('bad', 'invite');
    return { expires: now + INVITE_MS };
  }
  private openInvite(id: string, now: number): Row {
    const [i] = this.sql.all('SELECT * FROM invites WHERE id = ?', id);
    if (!i || (i.answer === null && Number(i.expires) < now)) throw new Refusal('code');
    return i;
  }
  /** The first phone to use the code takes it; the owner still has to say yes. */
  private ask(body: Body, tokenHash: string, now: number) {
    const i = this.openInvite(str(body, 'invite'), now);
    const device = str(body, 'device');
    if (i.device !== null && (i.device !== device || i.token !== tokenHash)) throw new Refusal('code');
    this.sql.all('UPDATE invites SET device = ?, token = ?, ask = ? WHERE id = ?', device, tokenHash, str(body, 'box', 2000), i.id!);
    return {};
  }
  private look(shop: string, body: Body, now: number) {
    const i = this.openInvite(str(body, 'invite'), now);
    if (i.shop !== shop) throw new Refusal('code');
    return { device: i.device, ask: i.ask };
  }
  private allow(shop: string, body: Body, now: number) {
    const i = this.openInvite(str(body, 'invite'), now);
    // `target` is the phone the owner saw and said yes to.
    if (i.shop !== shop || i.device === null || i.device !== str(body, 'target')) throw new Refusal('code');
    if (i.answer !== null) return {};
    const role = i.role as Role;
    if (this.sql.all('SELECT id FROM devices WHERE shop = ? AND id = ?', shop, i.device).length) throw new Refusal('code');
    const base = this.wholeBase(shop, str(body, 'base'), role === 'helper' ? 'open' : 'full');
    this.addDevice(shop, { id: String(i.device), token: String(i.token), role, name: str(body, 'name', 2000), base: String(base.id), cursor: Number(base.seq) }, now);
    this.sql.all('UPDATE invites SET answer = ? WHERE id = ?', str(body, 'box', 4000), i.id!);
    return {};
  }
  private answer(body: Body, tokenHash: string, now: number) {
    const i = this.openInvite(str(body, 'invite'), now);
    if (i.device !== str(body, 'device') || i.token !== tokenHash) throw new Refusal('code');
    if (i.answer === null) return { box: null };
    return { box: i.answer, ...this.welcome(String(i.shop), String(i.device)) };
  }
  private welcome(shop: string, device: string) {
    const [d] = this.sql.all('SELECT d.role, d.tag, d.base, b.parts, b.seq FROM devices d JOIN bases b ON b.id = d.base WHERE d.shop = ? AND d.id = ? AND d.removed IS NULL', shop, device);
    if (!d) throw new Refusal('code');
    return { role: d.role, tag: d.tag, base: d.base, parts: d.parts, seq: d.seq };
  }

  // ---------- Taking a phone out ----------

  private remove(shop: string, me: Row, body: Body, now: number) {
    const target = str(body, 'target');
    if (target === me.id) throw new Refusal('not-allowed');
    this.sql.all('UPDATE devices SET removed = ?, base = NULL WHERE shop = ? AND id = ?', str(body, 'note', 2000), shop, target);
    this.trim(shop, now);
    return {};
  }
  /** Removed phones stay on the list, so they still hear that they were removed. */
  private end(shop: string) {
    if (Number(this.sql.all('SELECT COUNT(*) AS n FROM devices WHERE shop = ? AND removed IS NULL', shop)[0]!.n) > 1) throw new Refusal('not-allowed');
    for (const { id } of this.sql.all('SELECT id FROM bases WHERE shop = ?', shop)) this.dropBase(String(id));
    this.sql.all('DELETE FROM changes WHERE shop = ?', shop);
    this.sql.all('DELETE FROM invites WHERE shop = ?', shop);
    this.sql.all('DELETE FROM devices WHERE shop = ? AND removed IS NULL', shop);
    this.sql.all('UPDATE shops SET base = NULL, recovery = NULL, recovery_box = NULL, ended = 1 WHERE id = ?', shop);
    return {};
  }

  // ---------- When the owner's phone is lost ----------

  private shopByRecovery(body: Body): Row {
    const [s] = this.sql.all('SELECT * FROM shops WHERE recovery = ?', str(body, 'id'));
    if (!s || s.base === null) throw new Refusal('code');
    return s;
  }
  private recover(body: Body, tokenHash: string, now: number) {
    const s = this.shopByRecovery(body);
    const [shop, device] = [String(s.id), str(body, 'device')];
    const [known] = this.sql.all('SELECT token, base FROM devices WHERE shop = ? AND id = ?', shop, device);
    if (known && (known.token !== tokenHash || known.base === null)) throw new Refusal('code');
    if (!known) {
      const seq = Number(this.sql.all('SELECT seq FROM bases WHERE id = ?', s.base)[0]!.seq);
      this.addDevice(shop, { id: device, token: tokenHash, role: 'owner', name: str(body, 'name', 2000), base: String(s.base), cursor: seq }, now);
    }
    return this.welcome(shop, device);
  }
}
