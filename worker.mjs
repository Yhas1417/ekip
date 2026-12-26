// Meydan'ı Cloudflare Workers'ta çalıştırır. Bütün veri tek bir Durable Object'in SQLite veritabanındadır.
import { DurableObject } from 'cloudflare:workers';
import { createApp } from './core.mjs';

export class Meydan extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    const code = (env.KURULUM_KODU || '').trim();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.app = createApp({
      db: {
        exec: (s) => { sql.exec(s); },
        all: (s, ...a) => sql.exec(s, ...a).toArray(),
        run: (s, ...a) => { sql.exec(s, ...a); return sql.exec('SELECT last_insert_rowid() id').one().id; },
        tx: (fn) => ctx.storage.transactionSync(fn),
      },
      live: {
        kind: 'ws',
        connect(request, userId, hash) {
          if (request.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
          // Başka bir site, üyenin çerezini kullanarak bağlanamasın.
          if (request.headers.get('Origin') !== new URL(request.url).origin) return new Response(null, { status: 403 });
          const { 0: client, 1: server } = new WebSocketPair();
          ctx.acceptWebSocket(server, ['u' + userId]);
          server.serializeAttachment(hash);
          return new Response(null, { status: 101, webSocket: client });
        },
        broadcast() { for (const ws of ctx.getWebSockets()) try { ws.send('degisti'); } catch { /* kapanıyor */ } },
        close(userId, exceptHash) {
          for (const ws of ctx.getWebSockets('u' + userId)) if (ws.deserializeAttachment() !== exceptHash) try { ws.close(4001, 'oturum bitti'); } catch { /* kapanıyor */ }
        },
      },
      // Kod internete açık bir adreste tahmin edilemesin diye en az 12 karakter olmalı.
      setupCode: code.length >= 12 ? code : null,
      codeHint: 'Kod, Cloudflare’de Settings > Variables and Secrets altındaki KURULUM_KODU değeridir (en az 12 karakter).',
      recover: true,
    });
  }
  fetch(request) {
    return this.app(request, { ip: request.headers.get('CF-Connecting-IP') || '', secure: new URL(request.url).protocol === 'https:' });
  }
  webSocketMessage() {}
  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* zaten kapalı */ } }
}

export default {
  fetch(request, env) {
    return new URL(request.url).pathname.startsWith('/api/')
      ? env.MEYDAN.get(env.MEYDAN.idFromName('ekip')).fetch(request)
      : env.ASSETS.fetch(request);
  },
};
