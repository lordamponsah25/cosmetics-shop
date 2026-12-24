// Runs store.ts on Cloudflare: one small always-consistent database, and a live line to each open phone.
import { DurableObject } from 'cloudflare:workers';
import { Refusal, Store } from './store';

interface Env {
  SHOPS: DurableObjectNamespace<Shops>;
  /** only someone who knows this can start a shop here */
  SETUP_CODE: string;
}

const MAX_BODY = 8_000_000;
// Phones prove who they are with a secret in each message, never with cookies, so any page may call this.
const HEADERS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });

async function hashOf(secret: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  return btoa(String.fromCharCode(...bytes));
}

export class Shops extends DurableObject<Env> {
  private store: Store;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store({
      all: (query, ...values) => ctx.storage.sql.exec(query, ...values).toArray() as never,
      together: (work) => ctx.storage.transactionSync(work),
    }, env.SETUP_CODE ?? '');
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') === 'websocket') return this.live(request);
    try {
      const body = JSON.parse(await request.text()) as Record<string, unknown>;
      if (!body || typeof body !== 'object') throw new Refusal('bad');
      const hash = await hashOf(String(body.token ?? ''));
      const { answer, tell } = this.store.handle(body, hash, Date.now());
      if (tell) this.tell(tell, String(body.device));
      return reply({ ok: answer });
    } catch (e) {
      if (e instanceof Refusal) return reply({ no: e.code, note: e.note }, 200);
      if (e instanceof SyntaxError) return reply({ no: 'bad' }, 400);
      console.error(e);
      return reply({ no: 'broken' }, 500);
    }
  }

  /** Only ever says "there is something new". The phone then asks for it in the normal way. */
  private async live(request: Request): Promise<Response> {
    const [word, shop = '', device = '', token = ''] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((s) => s.trim());
    if (word !== 'shop' || !this.store.shopOf(shop, device, await hashOf(token))) return reply({ no: 'unknown' }, 403);
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [shop, `d:${device}`]);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'shop' } });
  }
  private tell(shop: string, from: string) {
    const mine = new Set(this.ctx.getWebSockets(`d:${from}`));
    for (const socket of this.ctx.getWebSockets(shop)) {
      if (mine.has(socket)) continue;
      try {
        socket.send('new');
      } catch {
        // This phone just went away. It asks again when it opens.
      }
    }
  }
  override webSocketMessage() {}
  override webSocketClose(socket: WebSocket) {
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const live = pathname === '/live' && request.headers.get('Upgrade') === 'websocket';
    if (!live && !(pathname === '/shop' && request.method === 'POST')) return reply({ no: 'bad' }, 404);
    if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY) return reply({ no: 'bad' }, 413);
    return env.SHOPS.get(env.SHOPS.idFromName('all')).fetch(request);
  },
} satisfies ExportedHandler<Env>;
