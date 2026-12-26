// Varsayılan olarak Node sürümünü, HEDEF=cf ile Cloudflare Workers sürümünü (yerel wrangler) dener.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const CF = process.env.HEDEF === 'cf';
const PORT = CF ? 3978 : 3977, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meydan-'));
let proc, code; const who = {};
async function call(name, method, url, data, raw = {}) {
  const r = await fetch(`http://localhost:${PORT}/api/${url}`, { method, headers: { 'Content-Type': 'application/json', Cookie: who[name] || '', ...raw }, body: method === 'GET' ? undefined : JSON.stringify(data || {}) });
  const c = r.headers.get('set-cookie'); if (c && name) who[name] = c.split(';')[0];
  return { s: r.status, b: await r.json() };
}
const state = async (n) => (await call(n, 'GET', 'state')).b;
const add = async (n, title, parent_id) => (await call(n, 'POST', 'tasks', { title, parent_id })).b.id;
const act = async (n, id, a, d) => (await call(n, 'POST', `tasks/${id}/${a}`, d)).s;
const status = async (id) => (await state('ada')).tasks.find((t) => t.id === id)?.status;
const rank_ = async (name) => (await state('ada')).ranks.find((r) => r.name === name || (name === 'Başkan' && r.level === 1))?.id;
before(async () => {
  const cwd = import.meta.dirname;
  if (CF) {
    code = 'cf-deneme-kodu-123';
    proc = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', PORT, '--persist-to', dir, '--var', 'KURULUM_KODU:' + code], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
    let log = ''; for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { log += d; });
    for (let i = 0; ; i++) {
      if (await fetch(`http://localhost:${PORT}/api/info`).then((r) => r.ok, () => false)) break;
      if (i > 80) throw new Error(log);
      await new Promise((r) => setTimeout(r, 500));
    }
  } else {
    proc = spawn(process.execPath, ['server.js'], { cwd, env: { ...process.env, PORT, DATA_DIR: dir, TRUST_PROXY: '1' } });
    code = await new Promise((ok) => { let s = ''; proc.stdout.on('data', (d) => { s += d; const m = /kodu:\s+(\w+)/.exec(s); if (m) ok(m[1]); }); });
  }
  const p = { password: 'gizli-parola' };
  assert.equal((await call('ada', 'POST', 'setup', { ...p, team: 'Ekip', name: 'Ada', username: 'ada', code: 'x' })).s, 403);
  assert.equal((await call('ada', 'POST', 'setup', { ...p, team: 'Ekip', name: 'Ada', username: 'ada', code })).s, 200);
  for (const [u, rank] of [['can', 'Üye'], ['ece', 'Üye'], ['oya', 'Aday']]) {
    const i = await call('ada', 'POST', 'invites', { rank_id: await rank_(rank) });
    assert.equal((await call(u, 'POST', 'join', { ...p, name: u, username: u, code: i.b.code, rank_id: 1 })).s, 200);
  }
});
after(() => { if (CF) process.kill(-proc.pid); else proc.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

test('davetle katılan kendine yetki veremez', async () => {
  const me = (await state('can')).me;
  assert.deepEqual([me.can_publish, me.can_take, me.can_manage], [false, true, false]);
  assert.equal((await call('can', 'PATCH', `users/${me.id}`, { rank_id: 1 })).s, 403);
  assert.equal((await call('can', 'POST', 'invites', { rank_id: 5 })).s, 403);
  assert.equal((await call('yok', 'GET', 'state')).s, 401);
});
test('yetkisiz önerir, yetkili onaylar, alınır, biter ve bildirilir', async () => {
  const id = await add('oya', 'Afiş');
  assert.equal(await status(id), 'suggested');
  assert.equal(await act('can', id, 'approve'), 403);
  assert.equal(await act('can', id, 'take'), 409);
  assert.equal(await act('ada', id, 'approve'), 200);
  assert.equal(await act('oya', id, 'take'), 403);
  const both = await Promise.all([act('can', id, 'take'), act('ece', id, 'take')]);
  assert.deepEqual(both.sort(), [200, 409]);
  const owner = (await state('can')).tasks.find((t) => t.id === id).assignee === (await state('can')).me.id ? 'can' : 'ece';
  assert.equal(await act('ada', id, 'done'), 409);
  assert.equal(await act(owner, id, 'done', { note: 'bastırdım' }), 200);
  for (const n of ['ada', 'oya']) assert.ok((await state(n)).notifs.some((x) => x.kind === 'done' && x.text === 'bastırdım'));
  assert.equal(await act(owner, id, 'reopen'), 403);
  assert.equal(await act('ada', id, 'reopen', { note: 'eksik' }), 200);
  assert.equal(await status(id), 'taken');
});
test('ağaç kuralları', async () => {
  const a = await add('ada', 'Üst'), b = await add('ada', 'Alt', a), c = await add('ada', 'Alt alt', b);
  const edit = (id, parent_id) => call('ada', 'PATCH', `tasks/${id}`, { title: 'x', parent_id });
  assert.equal((await edit(a, c)).s, 409);
  assert.equal((await edit(a, a)).s, 409);
  await act('can', a, 'take');
  assert.equal(await act('can', a, 'done'), 409);
  for (const id of [c, b]) { await act('can', id, 'take'); assert.equal(await act('can', id, 'done'), 200); }
  assert.equal(await act('can', a, 'done'), 200);
  assert.equal((await call('ada', 'POST', 'tasks', { title: 'geç', parent_id: a })).s, 409);
  assert.equal(await act('ada', c, 'reopen'), 409);
  const s = await add('can', 'Öneri'), s2 = await add('can', 'Alt öneri', s);
  assert.equal(await act('ada', s2, 'approve'), 409);
  assert.equal(await act('ada', s, 'reject'), 200);
  assert.equal(await status(s2), 'rejected');
  assert.equal((await call('can', 'DELETE', `tasks/${a}`)).s, 403);
  assert.equal((await call('ada', 'DELETE', `tasks/${a}`)).s, 200);
  assert.equal(await status(c), undefined);
});
test('göreve atanan rütbeler', async () => {
  const [uye, sorumlu, aday] = await Promise.all(['Üye', 'Sorumlu', 'Aday'].map(rank_));
  const mk = async (ranks, n = 'ada') => call(n, 'POST', 'tasks', { title: 'rütbeli', ranks });
  const edit = (id, d) => call('ada', 'PATCH', `tasks/${id}`, { title: 'rütbeli', ...d });
  const T = async (id) => (await state('ada')).tasks.find((t) => t.id === id);
  for (const bad of [[aday], [999], ['1'], 'x', [null]]) assert.equal((await mk(bad)).s, 400);
  const id = (await mk([sorumlu])).b.id;
  assert.deepEqual((await T(id)).ranks, [sorumlu]);
  assert.equal(await act('can', id, 'take'), 403);
  assert.equal(await act('ada', id, 'take'), 403);
  assert.ok(!(await state('can')).notifs.some((n) => n.task_id === id));
  // İkinci rütbe eklenince yalnızca yeni uygun olanlara haber gider.
  assert.equal((await edit(id, { ranks: [sorumlu, uye, uye] })).s, 200);
  assert.ok((await state('can')).notifs.some((n) => n.task_id === id && n.kind === 'open'));
  assert.equal(await act('can', id, 'take'), 200);
  // rütbe göndermeyen eski istemci kısıtı silmez
  await edit(id, {}); assert.deepEqual((await T(id)).ranks, [uye, sorumlu].sort((a, b) => a - b));
  // kısıt daralınca görev ortaya döner
  await edit(id, { ranks: [sorumlu] }); assert.equal((await T(id)).status, 'open');
  assert.ok((await state('can')).notifs.some((n) => n.task_id === id && n.kind === 'released'));
  // üyenin rütbesi değişince de; kısıtsız görevi kalır
  await edit(id, { ranks: [uye] }); await act('can', id, 'take'); const free = await add('ada', 'serbest'); await act('can', free, 'take');
  const can = (await state('can')).me.id;
  assert.equal((await call('ada', 'PATCH', `users/${can}`, { rank_id: sorumlu })).s, 200);
  assert.equal((await T(id)).status, 'open'); assert.equal((await T(free)).status, 'taken');
  await call('ada', 'PATCH', `users/${can}`, { rank_id: uye });
  // öneride seçilen rütbe onaydan sonra da geçerli
  const s = (await mk([sorumlu], 'oya')).b.id; await act('ada', s, 'approve'); assert.equal(await act('can', s, 'take'), 403);
  // rütbe bitmemiş görevdeyken silinemez; silindikten sonra eski görev herkese açılmaz
  await call('ada', 'POST', 'ranks', { name: 'Geçici', can_take: true }); const g = await rank_('Geçici');
  await edit(id, { ranks: [uye, g] }); assert.equal((await call('ada', 'DELETE', `ranks/${g}`)).s, 409);
  await act('can', id, 'take'); await edit(id, { ranks: [uye, g] }); await act('can', id, 'done');
  assert.equal((await call('ada', 'DELETE', `ranks/${g}`)).s, 200); assert.deepEqual((await T(id)).ranks, [uye, g]);
  assert.ok((await call('ada', 'GET', 'backup')).b.tables.task_ranks.length >= 3);
});
test('hesap açma onaya bağlıdır', async () => {
  const p = { password: 'gizli-parola' }, up = (w, d) => call(w, 'POST', 'signup', { ...p, ...d });
  const login = (w, password = p.password) => call(w, 'POST', 'login', { username: w, password });
  assert.equal((await up('naz', { name: 'Naz', username: 'naz', rank_id: 1 })).s, 200);
  assert.equal(who.naz, undefined);
  assert.equal((await up('x', { name: 'N', username: 'naz' })).s, 409);
  assert.equal((await up('x', { name: 'A', username: 'ada' })).s, 409);
  assert.equal((await up('x', { name: 'A', username: 'kisa', password: '123' })).s, 400);
  assert.equal((await login('naz')).s, 403);
  assert.equal((await login('naz', 'yanlis-parola')).s, 401);
  assert.equal((await call('naz', 'GET', 'state')).s, 401);
  assert.deepEqual((await state('can')).signups, []);
  const s = (await state('ada')).signups; assert.equal(s.length, 1); assert.ok(!('pass' in s[0]));
  const ok = async (w, name) => (await call(w, 'POST', `signups/${s[0].id}/approve`, { rank_id: await rank_(name) })).s;
  assert.equal(await ok('can', 'Aday'), 403);
  assert.equal((await call('can', 'DELETE', `signups/${s[0].id}`)).s, 403);
  assert.equal(await ok('ada', 'Başkan'), 403);
  assert.equal(await ok('ada', 'Yönetici'), 200);
  assert.equal(await ok('ada', 'Yönetici'), 404);
  assert.equal((await login('naz')).s, 200);
  assert.equal((await state('naz')).me.rank, 'Yönetici');
  // Yönetici kendi rütbesini veremez; reddedilen giremez
  await up('x', { name: 'Red', username: 'red' }); const r = (await state('naz')).signups[0];
  assert.equal((await call('naz', 'POST', `signups/${r.id}/approve`, { rank_id: await rank_('Yönetici') })).s, 403);
  assert.equal((await call('naz', 'DELETE', `signups/${r.id}`)).s, 200);
  assert.equal((await login('red')).s, 401);
});
test('mesajlar ve okunmamış sayısı', async () => {
  await call('can', 'POST', 'messages', { body: '<b>selam</b>' });
  const s = await state('ece'); assert.equal(s.unread, 1); assert.equal((await state('can')).unread, 0);
  const m = (await call('ece', 'GET', 'messages')).b.at(-1);
  assert.equal((await call('ece', 'DELETE', `messages/${m.id}`)).s, 403);
  await call('ece', 'POST', 'read', { message: m.id }); assert.equal((await state('ece')).unread, 0);
});
test('rütbe sırası: yönetici kendinden üsttekine ve dengine dokunamaz', async () => {
  const [ada, can, oya] = await Promise.all(['ada', 'can', 'oya'].map(async (n) => (await state(n)).me.id));
  const yon = await rank_('Yönetici'), uye = await rank_('Üye'), aday = await rank_('Aday');
  const set = async (n, id, d) => (await call(n, 'PATCH', `users/${id}`, d)).s;
  assert.equal(await set('ada', can, { rank_id: yon }), 200);
  assert.equal(await set('can', oya, { rank_id: uye }), 200);
  for (const [id, d] of [[oya, { rank_id: yon }], [oya, { rank_id: 1 }], [can, { rank_id: 1 }], [ada, { rank_id: aday }], [ada, { active: false }]]) assert.equal(await set('can', id, d), 403);
  assert.equal((await call('can', 'POST', `users/${ada}/password`, { password: 'ele-gecirme' })).s, 403);
  assert.equal((await call('can', 'POST', 'invites', { rank_id: yon })).s, 403);
  assert.equal((await call('can', 'POST', 'ranks', { name: 'Kral', can_manage: true })).s, 403);
  assert.equal((await call('can', 'PATCH', `ranks/${yon}`, { name: 'x' })).s, 403);
  assert.equal(await set('ada', can, { rank_id: uye }), 200);
  assert.equal(await set('ada', oya, { rank_id: aday }), 200);
});
test('rütbe ekleme, sıralama, silme', async () => {
  const s = async (m, u, d) => (await call('ada', m, u, d)).s;
  assert.equal(await s('POST', 'ranks', { name: 'Usta', can_take: true }), 200);
  assert.equal(await s('POST', 'ranks', { name: 'Usta' }), 409);
  const id = await rank_('Usta');
  assert.equal(await s('POST', `ranks/${id}/up`), 200);
  assert.deepEqual((await state('ada')).ranks.map((r) => r.name), ['Lider', 'Yönetici', 'Sorumlu', 'Üye', 'Usta', 'Aday']);
  assert.equal(await s('POST', `ranks/${await rank_('Yönetici')}/up`), 409);
  assert.equal(await s('DELETE', `ranks/${id}`), 200);
  assert.equal(await s('DELETE', `ranks/${await rank_('Üye')}`), 409);
  assert.equal(await s('DELETE', 'ranks/1'), 409);
  await s('PATCH', 'ranks/1', { name: 'Başkan', can_manage: false });
  assert.equal((await state('ada')).me.can_manage, true);
});
test('hesap kapatılınca oturum biter, görevi ortaya döner; son yönetici korunur', async () => {
  const id = await add('ada', 'Kalan'); await act('ece', id, 'take');
  const ece = (await state('ece')).me.id, ada = (await state('ada')).me.id;
  assert.equal((await call('ada', 'PATCH', `users/${ada}`, { rank_id: await rank_('Üye') })).s, 409);
  assert.equal((await state('ada')).me.can_manage, true);
  assert.equal((await call('ada', 'PATCH', `users/${ece}`, { active: false })).s, 200);
  assert.equal((await call('ece', 'GET', 'state')).s, 401);
  assert.equal(await status(id), 'open');
});
test('bozuk girdiler ve deneme sınırı', async () => {
  for (const d of [{}, { title: 5 }, { title: 'a', due: '2026-02-31' }, { title: 'a', parent_id: 'x' }, { title: 'a', parent_id: 9999 }]) assert.equal((await call('ada', 'POST', 'tasks', d)).s, 400);
  assert.equal((await call('ada', 'POST', 'tasks', { title: 'a' }, { 'Content-Type': 'text/plain' })).s, 415);
  let last; for (let i = 0; i < 11; i++) last = (await call('', 'POST', 'login', { username: 'oya', password: 'yanlis' })).s;
  assert.equal(last, 429);
});
test('vekil arkasında deneme sınırı kişiye özeldir', async () => {
  const join = async (ip) => (await call('', 'POST', 'join', { code: 'yok' }, { 'X-Forwarded-For': '9.9.9.9, ' + ip, 'CF-Connecting-IP': ip })).s;
  let last; for (let i = 0; i < 11; i++) last = await join('10.0.0.1');
  assert.equal(last, 429);
  assert.equal(await join('10.0.0.2'), 403);
});
test('canlı bağlantı: değişiklik duyurulur, oturumsuz ve başka siteden bağlanılamaz', async () => {
  const url = `http://localhost:${PORT}/api/events`;
  assert.equal((await fetch(url)).status, 401);
  if (!CF) {
    const ac = new AbortController(), r = await fetch(url, { headers: { Cookie: who.can }, signal: ac.signal }), rd = r.body.getReader();
    await rd.read(); await add('ada', 'canlı');
    assert.match(Buffer.from((await rd.read()).value).toString(), /degisti/); ac.abort(); return;
  }
  const { WebSocket } = await import('undici').catch(() => globalThis);
  const conn = (origin) => new Promise((ok) => { const ws = new WebSocket(url.replace('http', 'ws'), { headers: { Cookie: who.can, Origin: origin } }); ws.onopen = () => ok(ws); ws.onerror = () => ok(null); });
  assert.equal(await conn('http://kotu.example'), null);
  const ws = await conn(`http://localhost:${PORT}`); assert.ok(ws);
  const next = () => new Promise((ok) => { ws.onmessage = (e) => ok(e.data); });
  let m = next(); ws.send('ping'); assert.equal(await m, 'pong');
  m = next(); await add('ada', 'canlı'); assert.equal(await m, 'degisti');
  const closed = new Promise((ok) => { ws.onclose = (e) => ok(e.code); });
  await call('ada', 'POST', `users/${(await state('can')).me.id}/password`, { password: 'yeni-parola' });
  assert.equal(await closed, 4001);
});
test('yedek yalnızca Lider tarafından alınır; dolu kuruluma yüklenemez', async () => {
  assert.equal((await call('oya', 'GET', 'backup')).s, 403);
  const { b } = await call('ada', 'GET', 'backup');
  assert.ok(b.tables.tasks.length && b.tables.users.length === 5 && !b.tables.sessions);
  assert.equal((await call('', 'POST', 'restore', { code, backup: b })).s, 409);
  const r = await call('kurtar', 'POST', 'recover', { code, username: 'ada', password: 'yepyeni-parola' });
  assert.equal(r.s, CF ? 200 : 404);
  if (CF) { assert.equal((await call('ada', 'GET', 'state')).s, 401); assert.equal((await state('kurtar')).me.level, 1); }
});
