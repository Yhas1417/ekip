// Meydan'ı kendi bilgisayarında ya da sunucuda çalıştırır. Dış bağımlılık yok; Node.js 22.13+ yeterli.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { createApp, hashPass, setupRanks, SCHEMA } from './core.mjs';

const HERE = import.meta.dirname;
const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || path.join(HERE, 'data');
// Yalnızca öndeki vekil (Caddy vb.) X-Forwarded-For başlığını kendisi yazıyorsa 1 yap.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

fs.mkdirSync(DATA, { recursive: true });
const sqlite = new DatabaseSync(path.join(DATA, 'meydan.db'));
sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
const cache = new Map();
const q = (sql) => cache.get(sql) || (cache.set(sql, sqlite.prepare(sql)), cache.get(sql));
const db = {
  exec: (sql) => sqlite.exec(sql),
  all: (sql, ...a) => q(sql).all(...a),
  run: (sql, ...a) => Number(q(sql).run(...a).lastInsertRowid),
  tx(fn) {
    sqlite.exec('BEGIN IMMEDIATE');
    try { const r = fn(); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  },
};

// İlk sürümde yetkiler kişiye yazılıydı; aynı yetkileri veren rütbeye çevrilir.
function migrate() {
  sqlite.exec(SCHEMA);
  const backup = path.join(DATA, 'yedek-rutbe-oncesi.db');
  if (!fs.existsSync(backup)) sqlite.prepare('VACUUM INTO ?').run(backup);
  db.tx(() => {
    setupRanks(db);
    sqlite.exec('ALTER TABLE users ADD COLUMN rank_id INTEGER REFERENCES ranks(id); ALTER TABLE invites ADD COLUMN rank_id INTEGER REFERENCES ranks(id) ON DELETE CASCADE;');
    const rankFor = (p, t, m) => {
      const r = sqlite.prepare('SELECT id FROM ranks WHERE level>1 AND can_publish=? AND can_take=? AND can_manage=? ORDER BY level').get(p, t, m);
      if (r) return r.id;
      const name = [m && 'yönetir', p && 'görev atar', t && 'görev alır'].filter(Boolean).join(', ');
      if (m) sqlite.exec('UPDATE ranks SET level=level+1 WHERE level>2');
      return db.run('INSERT INTO ranks (name,level,can_publish,can_take,can_manage) VALUES (?,?,?,?,?)', 'Özel: ' + name, m ? 3 : sqlite.prepare('SELECT max(level)+1 n FROM ranks').get().n, p, t, m);
    };
    for (const u of sqlite.prepare('SELECT * FROM users').all())
      sqlite.prepare('UPDATE users SET rank_id=? WHERE id=?').run(rankFor(u.can_publish, u.can_take, u.can_manage), u.id);
    for (const i of sqlite.prepare('SELECT * FROM invites').all())
      sqlite.prepare('UPDATE invites SET rank_id=? WHERE code=?').run(rankFor(i.can_publish, i.can_take, 0), i.code);
    // En eski yönetici (ekibi kuran) Lider olur.
    sqlite.exec('UPDATE users SET rank_id=(SELECT id FROM ranks WHERE level=1) WHERE id=(SELECT id FROM users WHERE active=1 AND can_manage=1 ORDER BY id LIMIT 1)');
    for (const c of ['can_publish', 'can_take', 'can_manage']) sqlite.exec(`ALTER TABLE users DROP COLUMN ${c}`);
    for (const c of ['can_publish', 'can_take']) sqlite.exec(`ALTER TABLE invites DROP COLUMN ${c}`);
  });
}
if (sqlite.prepare("SELECT 1 x FROM pragma_table_info('users') WHERE name='can_publish'").get()) { migrate(); cache.clear(); }

// --- Canlı bağlantılar (SSE) ---
const streams = new Set();
const say = (s, msg) => { try { s.ctl.enqueue(Buffer.from(msg)); } catch { streams.delete(s); } };
const live = {
  kind: 'sse',
  connect(request, userId, hash) {
    let s;
    const body = new ReadableStream({
      start(ctl) { s = { ctl, userId, hash }; streams.add(s); say(s, 'retry: 3000\n\n'); },
      cancel() { streams.delete(s); },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
  },
  broadcast() { for (const s of streams) say(s, 'data: degisti\n\n'); },
  close(userId, exceptHash) {
    for (const s of streams) if (s.userId === userId && s.hash !== exceptHash) { streams.delete(s); s.ctl.close(); }
  },
};

const setupCode = crypto.randomBytes(4).toString('hex');
const app = createApp({ db, live, setupCode, codeHint: 'Kod, programın çalıştığı pencerede yazıyor.', recover: false });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const PUBLIC = path.join(HERE, 'public');
const STATIC = new Map(fs.readdirSync(PUBLIC).filter((f) => TYPES[path.extname(f)]).map((f) => ['/' + f, path.join(PUBLIC, f)]));
STATIC.set('/', STATIC.get('/index.html'));

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) {
    const file = STATIC.get(url.pathname);
    if (!file || req.method !== 'GET') { res.writeHead(404); return res.end('Bulunamadı.'); }
    // public/_headers ile aynı tutulmalı.
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    return res.end(fs.readFileSync(file));
  }
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const request = new Request(url, { method: req.method, headers: Object.entries(req.headers).map(([k, v]) => [k, String(v)]), ...(hasBody && { body: Readable.toWeb(req), duplex: 'half' }) });
  const ip = (TRUST_PROXY && (req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
  const r = await app(request, { ip, secure: req.headers['x-forwarded-proto'] === 'https' });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  const out = Readable.fromWeb(r.body);
  out.on('error', () => res.destroy());
  res.on('close', () => out.destroy());
  out.pipe(res);
}
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); });
});

async function resetPassword(name) {
  const pass = crypto.randomBytes(6).toString('hex');
  const u = db.all('SELECT id FROM users WHERE username=?', name || '')[0];
  if (!u) { console.log('Böyle bir kullanıcı yok:', name || '(ad verilmedi)'); process.exitCode = 1; return; }
  db.run('UPDATE users SET pass=? WHERE id=?', await hashPass(pass), u.id);
  db.run('DELETE FROM sessions WHERE user_id=?', u.id);
  console.log(`${name} için yeni parola: ${pass}`);
}

if (process.argv[2] === '--parola') resetPassword(process.argv[3]);
else {
  setInterval(() => { for (const s of streams) say(s, ': canli\n\n'); }, 25000).unref();
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `${PORT} numaralı port dolu. Program zaten açık olabilir; değilse PORT ile başka port ver.` : e);
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`\nMeydan çalışıyor. Bu pencere açık kaldığı sürece ekip bağlanabilir.\n\n  Bu bilgisayardan:  http://localhost:${PORT}`);
    for (const i of Object.values(os.networkInterfaces()).flat())
      if (i.family === 'IPv4' && !i.internal) console.log(`  Aynı ağdan:        http://${i.address}:${PORT}`);
    if (!db.all('SELECT 1 x FROM users LIMIT 1').length) console.log(`\n  İlk kurulum kodu:  ${setupCode}`);
    console.log('');
  });
}
