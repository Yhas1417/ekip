'use strict';
// Meydan: ekip görev havuzu. Dış bağımlılık yok; Node.js 22.13+ yeterli.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
// Yalnızca öndeki vekil (Caddy vb.) X-Forwarded-For başlığını kendisi yazıyorsa 1 yap.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const DAY = 86400000;
const SESSION_MS = 30 * DAY;

fs.mkdirSync(DATA, { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'meydan.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ranks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, level INTEGER NOT NULL,
  can_publish INTEGER NOT NULL DEFAULT 0, can_take INTEGER NOT NULL DEFAULT 0, can_manage INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, pass TEXT NOT NULL,
  rank_id INTEGER REFERENCES ranks(id),
  active INTEGER NOT NULL DEFAULT 1, last_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY, rank_id INTEGER REFERENCES ranks(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', due TEXT, urgent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('suggested','open','taken','done','rejected')),
  created_by INTEGER NOT NULL REFERENCES users(id), assignee INTEGER REFERENCES users(id),
  note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, taken_at INTEGER, done_at INTEGER);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_id);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, id);
CREATE TABLE IF NOT EXISTS notifs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id), actor INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE, text TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS notifs_user ON notifs(user_id, id);
`);

const cache = new Map();
const q = (sql) => cache.get(sql) || (cache.set(sql, db.prepare(sql)), cache.get(sql));
const get = (sql, ...a) => q(sql).get(...a);
const all = (sql, ...a) => q(sql).all(...a);
const run = (sql, ...a) => q(sql).run(...a);
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// --- Rütbeler: level 1 en üsttür ve her zaman bütün yetkilere sahiptir ---
const addRank = (name, level, publish, take, manage) => Number(run(
  'INSERT INTO ranks (name,level,can_publish,can_take,can_manage) VALUES (?,?,?,?,?)', name, level, publish, take, manage).lastInsertRowid);
function setupRanks() {
  if (!get('SELECT 1 x FROM ranks LIMIT 1')) {
    addRank('Lider', 1, 1, 1, 1);
    addRank('Yönetici', 2, 1, 1, 1);
    addRank('Sorumlu', 3, 1, 1, 0);
    addRank('Üye', 4, 0, 1, 0);
    addRank('Aday', 5, 0, 0, 0);
  }
}
// İlk sürümde yetkiler kişiye yazılıydı; aynı yetkileri veren rütbeye çevrilir.
function migrate() {
  const backup = path.join(DATA, 'yedek-rutbe-oncesi.db');
  if (!fs.existsSync(backup)) db.prepare('VACUUM INTO ?').run(backup);
  tx(() => {
    setupRanks();
    db.exec('ALTER TABLE users ADD COLUMN rank_id INTEGER REFERENCES ranks(id); ALTER TABLE invites ADD COLUMN rank_id INTEGER REFERENCES ranks(id) ON DELETE CASCADE;');
    const rankFor = (p, t, m) => {
      const r = db.prepare('SELECT id FROM ranks WHERE level>1 AND can_publish=? AND can_take=? AND can_manage=? ORDER BY level').get(p, t, m);
      if (r) return r.id;
      const name = [m && 'yönetir', p && 'görev atar', t && 'görev alır'].filter(Boolean).join(', ');
      if (m) db.exec('UPDATE ranks SET level=level+1 WHERE level>2');
      return addRank('Özel: ' + name, m ? 3 : db.prepare('SELECT max(level)+1 n FROM ranks').get().n, p, t, m);
    };
    for (const u of db.prepare('SELECT * FROM users').all())
      db.prepare('UPDATE users SET rank_id=? WHERE id=?').run(rankFor(u.can_publish, u.can_take, u.can_manage), u.id);
    for (const i of db.prepare('SELECT * FROM invites').all())
      db.prepare('UPDATE invites SET rank_id=? WHERE code=?').run(rankFor(i.can_publish, i.can_take, 0), i.code);
    // En eski yönetici (ekibi kuran) Lider olur.
    db.exec('UPDATE users SET rank_id=(SELECT id FROM ranks WHERE level=1) WHERE id=(SELECT id FROM users WHERE active=1 AND can_manage=1 ORDER BY id LIMIT 1)');
    for (const c of ['can_publish', 'can_take', 'can_manage']) db.exec(`ALTER TABLE users DROP COLUMN ${c}`);
    for (const c of ['can_publish', 'can_take']) db.exec(`ALTER TABLE invites DROP COLUMN ${c}`);
  });
}
if (db.prepare("SELECT 1 x FROM pragma_table_info('users') WHERE name='can_publish'").get()) migrate();
else tx(setupRanks);
cache.clear();
db.exec(`CREATE VIEW IF NOT EXISTS members AS SELECT u.id,u.username,u.name,u.pass,u.active,u.last_read,u.rank_id,
  r.name AS rank,r.level,r.can_publish,r.can_take,r.can_manage FROM users u JOIN ranks r ON r.id=u.rank_id`);

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const need = (ok, status, msg) => { if (!ok) throw new Fail(status, msg); };

// --- Parola ve oturum ---
const scrypt = promisify(crypto.scrypt);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
async function hashPass(p) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + (await scrypt(p, salt, 64)).toString('hex');
}
async function checkPass(p, stored) {
  const [salt, key] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(p, Buffer.from(salt, 'hex'), 64), Buffer.from(key, 'hex'));
}
const DUMMY = '00'.repeat(16) + ':' + '00'.repeat(64);
const tries = new Map();
function throttle(key) {
  const now = Date.now();
  if (tries.size > 5000) for (const [k, v] of tries) if (v.until < now) tries.delete(k);
  const t = tries.get(key);
  if (!t || t.until < now) { tries.set(key, { n: 1, until: now + 10 * 60000 }); return; }
  need(++t.n <= 10, 429, 'Çok fazla deneme yapıldı. 10 dakika sonra tekrar dene.');
}

// --- Girdi denetimi ---
function text(v, max, label, required = true) {
  need(v === undefined || v === null || typeof v === 'string', 400, `${label} geçersiz.`);
  const s = (v || '').trim();
  need(s || !required, 400, `${label} boş olamaz.`);
  need(s.length <= max, 400, `${label} en fazla ${max} karakter olabilir.`);
  return s;
}
function username(v) {
  const s = text(v, 30, 'Kullanıcı adı').toLowerCase();
  need(/^[a-z0-9._-]{2,30}$/.test(s), 400, 'Kullanıcı adı 2-30 karakter olmalı; İngilizce küçük harf, rakam, nokta, tire kullan.');
  return s;
}
function password(v) {
  need(typeof v === 'string' && v.length >= 8 && v.length <= 200, 400, 'Parola en az 8 karakter olmalı.');
  return v;
}
function dueDate(v) {
  if (!v) return null;
  const d = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v + 'T00:00:00Z') : null;
  need(d && !isNaN(d) && d.toISOString().slice(0, 10) === v, 400, 'Tarih geçersiz.');
  return v;
}
const flag = (v) => (v === true ? 1 : 0);
const validId = (v) => Number.isSafeInteger(v) && v > 0;

// --- Canlı bağlantılar ---
const streams = new Set();
function broadcast() { for (const s of streams) s.res.write('data: degisti\n\n'); }
function closeStreams(userId, exceptHash) {
  for (const s of streams) if (s.userId === userId && s.hash !== exceptHash) s.res.end();
}

function notify(userIds, actor, kind, task, body) {
  for (const id of new Set(userIds)) {
    if (!id || id === actor.id) continue;
    if (kind === 'message') run("DELETE FROM notifs WHERE user_id=? AND kind='message' AND task_id=? AND seen=0", id, task.id);
    run('INSERT INTO notifs (user_id,actor,kind,task_id,text,created_at) VALUES (?,?,?,?,?,?)',
      id, actor.id, kind, task.id, body, Date.now());
  }
}
const withPerm = (col) => all(`SELECT id FROM members WHERE active=1 AND ${col}=1`).map((u) => u.id);

// --- Görev kuralları ---
const LIVE = ['open', 'taken'];
function task(id) {
  const t = get('SELECT * FROM tasks WHERE id=?', id);
  need(t, 404, 'Görev bulunamadı; silinmiş olabilir.');
  return t;
}
// Bir görevin, verilen durumla bu üst görevin altında durup duramayacağını denetler.
function checkParent(parentId, status) {
  if (parentId === null) return;
  need(validId(parentId), 400, 'Üst görev geçersiz.');
  const p = get('SELECT status FROM tasks WHERE id=?', parentId);
  need(p, 400, 'Üst görev bulunamadı.');
  if (status === 'done') return;
  need(p.status !== 'done', 409, 'Üst görev tamamlanmış. Önce onu yeniden aç.');
  need(p.status !== 'rejected', 409, 'Üst öneri reddedilmiş.');
  need(p.status !== 'suggested' || !LIVE.includes(status), 409, 'Önce üst öneriyi onayla.');
}
const SUBTREE = `WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT t.id FROM tasks t JOIN sub ON t.parent_id=sub.id)`;

function createTask(me, b) {
  const status = me.can_publish ? 'open' : 'suggested';
  const parent = b.parent_id ?? null;
  checkParent(parent, status);
  const title = text(b.title, 200, 'Başlık');
  const r = run('INSERT INTO tasks (parent_id,title,description,due,urgent,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
    parent, title, text(b.description, 5000, 'Açıklama', false), dueDate(b.due), flag(b.urgent), status, me.id, Date.now());
  const t = task(Number(r.lastInsertRowid));
  if (status === 'open') notify(withPerm('can_take'), me, 'open', t, '');
  else notify(withPerm('can_publish'), me, 'suggested', t, '');
  return { id: t.id, status };
}

const ownSuggestion = (me, t) => t.status === 'suggested' && t.created_by === me.id;
function editTask(me, t, b) {
  need(me.can_publish || ownSuggestion(me, t), 403, 'Bu görevi düzenleme yetkin yok.');
  const parent = b.parent_id ?? null;
  if (parent !== t.parent_id) {
    checkParent(parent, t.status);
    need(parent === null || !get(`${SUBTREE} SELECT 1 x FROM sub WHERE id=?`, t.id, parent), 409, 'Görev kendi alt görevinin altına taşınamaz.');
  }
  run('UPDATE tasks SET title=?,description=?,due=?,urgent=?,parent_id=? WHERE id=?', text(b.title, 200, 'Başlık'),
    text(b.description, 5000, 'Açıklama', false), dueDate(b.due), flag(b.urgent), parent, t.id);
}

const actions = {
  approve(me, t) {
    need(me.can_publish, 403, 'Öneri onaylama yetkin yok.');
    need(['suggested', 'rejected'].includes(t.status), 409, 'Bu görev artık öneri değil.');
    checkParent(t.parent_id, 'open');
    run("UPDATE tasks SET status='open',note='' WHERE id=?", t.id);
    notify([t.created_by], me, 'approved', t, '');
    notify(withPerm('can_take').filter((id) => id !== t.created_by), me, 'open', t, '');
  },
  reject(me, t, b) {
    need(me.can_publish, 403, 'Öneri reddetme yetkin yok.');
    need(t.status === 'suggested', 409, 'Bu görev artık öneri değil.');
    const note = text(b.note, 2000, 'Not', false);
    for (const s of all(`${SUBTREE} SELECT t.* FROM tasks t JOIN sub ON sub.id=t.id WHERE t.status='suggested'`, t.id)) {
      run("UPDATE tasks SET status='rejected',note=? WHERE id=?", s.id === t.id ? note : 'Üst öneri reddedildi.', s.id);
      notify([s.created_by], me, 'rejected', s, s.id === t.id ? note : 'Üst öneri reddedildi.');
    }
  },
  take(me, t) {
    need(me.can_take, 403, 'Görev alma yetkin yok.');
    need(t.status === 'open', 409, 'Bu görev artık ortada değil; başkası almış olabilir.');
    run("UPDATE tasks SET status='taken',assignee=?,taken_at=? WHERE id=?", me.id, Date.now(), t.id);
    notify([t.created_by], me, 'taken', t, '');
  },
  drop(me, t) {
    need(t.status === 'taken', 409, 'Bu görev şu anda kimsede değil.');
    need(t.assignee === me.id || me.can_publish, 403, 'Bu görevi bırakma yetkin yok.');
    run("UPDATE tasks SET status='open',assignee=NULL,taken_at=NULL WHERE id=?", t.id);
    notify([t.created_by, t.assignee], me, 'dropped', t, '');
  },
  done(me, t, b) {
    need(t.status === 'taken' && t.assignee === me.id, 409, 'Yalnızca kendi aldığın görevi bitirebilirsin.');
    const left = get(`${SUBTREE} SELECT count(*) n FROM tasks t JOIN sub ON sub.id=t.id WHERE t.id<>? AND t.status IN ('open','taken')`, t.id, t.id).n;
    need(!left, 409, `Önce ${left} alt görev bitmeli.`);
    const note = text(b.note, 2000, 'Not', false);
    run("UPDATE tasks SET status='done',note=?,done_at=? WHERE id=?", note, Date.now(), t.id);
    notify([t.created_by, ...withPerm('can_publish')], me, 'done', t, note);
  },
  reopen(me, t, b) {
    need(me.can_publish, 403, 'Görevi yeniden açma yetkin yok.');
    need(t.status === 'done', 409, 'Bu görev tamamlanmış değil.');
    checkParent(t.parent_id, 'open');
    const a = get('SELECT active,can_take FROM members WHERE id=?', t.assignee);
    const keep = a && a.active && a.can_take;
    run('UPDATE tasks SET status=?,assignee=?,done_at=NULL,note=? WHERE id=?',
      keep ? 'taken' : 'open', keep ? t.assignee : null, text(b.note, 2000, 'Not', false), t.id);
    notify([t.assignee], me, 'reopened', t, (b.note || '').trim());
  },
};

// --- Uç noktalar ---
const pub = (u) => ({ id: u.id, username: u.username, name: u.name, active: !!u.active, rank_id: u.rank_id, rank: u.rank, level: u.level,
  can_publish: !!u.can_publish, can_take: !!u.can_take, can_manage: !!u.can_manage });
const setting = (k) => get('SELECT value FROM settings WHERE key=?', k)?.value;
const hasUsers = () => !!get('SELECT 1 x FROM users LIMIT 1');
const setupCode = crypto.randomBytes(4).toString('hex');

function state(me) {
  return {
    team: setting('team'), me: pub(me),
    users: all('SELECT * FROM members ORDER BY level, name').map(pub),
    ranks: all('SELECT r.*, (SELECT count(*) FROM users u WHERE u.rank_id=r.id) people FROM ranks r ORDER BY level'),
    tasks: all('SELECT t.*, (SELECT count(*) FROM messages m WHERE m.task_id=t.id) msgs FROM tasks t ORDER BY t.id'),
    notifs: all(`SELECT n.*, t.title FROM notifs n JOIN tasks t ON t.id=n.task_id WHERE n.user_id=? ORDER BY n.id DESC LIMIT 100`, me.id),
    unread: get('SELECT count(*) n FROM messages WHERE task_id IS NULL AND id>? AND user_id<>?', me.last_read, me.id).n,
    unseen: get('SELECT count(*) n FROM notifs WHERE user_id=? AND seen=0', me.id).n,
    invites: me.can_manage ? all('SELECT i.*, r.name rank FROM invites i JOIN ranks r ON r.id=i.rank_id WHERE i.expires>? AND r.level>? ORDER BY i.expires', Date.now(), me.level) : [],
  };
}

function login(ctx, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM sessions WHERE expires<?', Date.now());
  run('INSERT INTO sessions VALUES (?,?,?)', sha(token), userId, Date.now() + SESSION_MS);
  cookie(ctx, token, SESSION_MS / 1000);
}
function cookie({ req, res }, value, age) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `meydan=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure}`);
}
function addUser(b, pass, rankId) {
  const name = username(b.username);
  need(!get('SELECT 1 x FROM users WHERE username=?', name), 409, 'Bu kullanıcı adı alınmış.');
  // Yeni üye, katılmadan önceki sohbeti okunmamış görmesin.
  const last = get('SELECT coalesce(max(id),0) n FROM messages').n;
  return Number(run('INSERT INTO users (username,name,pass,rank_id,last_read,created_at) VALUES (?,?,?,?,?,?)',
    name, text(b.name, 60, 'Ad'), pass, rankId, last, Date.now()).lastInsertRowid);
}

const open = {
  'GET /api/info': () => ({ team: setting('team') || null, setup: !hasUsers() }),
  'POST /api/setup': async (ctx, b) => {
    throttle('setup|' + ctx.ip);
    need(!hasUsers(), 409, 'Kurulum zaten yapılmış.');
    need(b.code === setupCode, 403, 'Kurulum kodu yanlış. Kod, programın çalıştığı pencerede yazıyor.');
    const team = text(b.team, 60, 'Ekip adı');
    const pass = await hashPass(password(b.password));
    const id = tx(() => {
      need(!hasUsers(), 409, 'Kurulum zaten yapılmış.');
      run("INSERT OR REPLACE INTO settings VALUES ('team',?)", team);
      return addUser(b, pass, get('SELECT id FROM ranks WHERE level=1').id);
    });
    login(ctx, id);
  },
  'POST /api/login': async (ctx, b) => {
    const name = String(b.username || '').trim().toLowerCase().slice(0, 40);
    const key = name + '|' + ctx.ip;
    throttle(key);
    const u = get('SELECT * FROM users WHERE username=?', name);
    const ok = await checkPass(String(b.password || '').slice(0, 200), u ? u.pass : DUMMY);
    need(ok && u && u.active, 401, 'Kullanıcı adı veya parola yanlış.');
    tries.delete(key);
    login(ctx, u.id);
  },
  'POST /api/join': async (ctx, b) => {
    throttle('join|' + ctx.ip);
    const valid = () => {
      const i = get('SELECT * FROM invites WHERE code=? AND expires>?', String(b.code || ''), Date.now());
      need(i, 403, 'Davet bağlantısı geçersiz ya da süresi dolmuş. Yöneticinden yenisini iste.');
      return i;
    };
    valid();
    const pass = await hashPass(password(b.password));
    login(ctx, addUser(b, pass, valid().rank_id));
    broadcast();
  },
};

const manage = (me) => need(me.can_manage, 403, 'Rütben bu işleme yetmiyor.');
const lead = (me) => need(me.level === 1, 403, 'Rütbeleri yalnızca en üst rütbe düzenleyebilir.');
const outranks = (me, level) => me.can_manage && (me.level === 1 || level > me.level);
function rankOf(id) {
  const r = validId(id) && get('SELECT * FROM ranks WHERE id=?', id);
  need(r, 404, 'Rütbe bulunamadı.');
  return r;
}
function member(me, id) {
  manage(me);
  const u = get('SELECT * FROM members WHERE id=?', id);
  need(u, 404, 'Üye bulunamadı.');
  need(outranks(me, u.level), 403, 'Yalnızca senden düşük rütbedekileri yönetebilirsin.');
  return u;
}
function rankName(v, id = 0) {
  const name = text(v, 30, 'Rütbe adı');
  need(!get('SELECT 1 x FROM ranks WHERE name=? AND id<>?', name, id), 409, 'Bu adda bir rütbe zaten var.');
  return name;
}
const secured = {
  'GET /api/state': ({ me }) => state(me),
  'POST /api/logout': (ctx) => { run('DELETE FROM sessions WHERE hash=?', ctx.hash); cookie(ctx, '', 0); },
  'POST /api/password': async ({ me, hash }, b) => {
    throttle('pw|' + me.id);
    need(await checkPass(String(b.old || '').slice(0, 200), me.pass), 403, 'Mevcut parola yanlış.');
    run('UPDATE users SET pass=? WHERE id=?', await hashPass(password(b.password)), me.id);
    run('DELETE FROM sessions WHERE user_id=? AND hash<>?', me.id, hash);
    closeStreams(me.id, hash);
  },
  'POST /api/tasks': ({ me }, b) => done(tx(() => createTask(me, b))),
  'PATCH /api/tasks/:id': ({ me, id }, b) => done(tx(() => editTask(me, task(id), b))),
  'DELETE /api/tasks/:id': ({ me, id }) => {
    const t = task(id);
    need(me.can_publish || ownSuggestion(me, t), 403, 'Bu görevi silme yetkin yok.');
    need(me.can_publish || !get('SELECT 1 x FROM tasks WHERE parent_id=? AND created_by<>?', id, me.id), 409, 'Altında başkasının önerisi var; silemezsin.');
    run('DELETE FROM tasks WHERE id=?', id);
    broadcast();
  },
  'POST /api/tasks/:id/:action': ({ me, id, action }, b) => {
    need(Object.hasOwn(actions, action), 404, 'Bilinmeyen işlem.');
    done(tx(() => actions[action](me, task(id), b)));
  },
  'GET /api/messages': ({ url }) => {
    const t = Number(url.searchParams.get('task')) || null;
    const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
    return all('SELECT * FROM messages WHERE task_id IS ? AND id<? ORDER BY id DESC LIMIT 60', t, before).reverse();
  },
  'POST /api/messages': ({ me }, b) => {
    const body = text(b.body, 4000, 'Mesaj');
    const t = b.task_id == null ? null : task(validId(b.task_id) ? b.task_id : 0);
    tx(() => {
      run('INSERT INTO messages (task_id,user_id,body,created_at) VALUES (?,?,?,?)', t && t.id, me.id, body, Date.now());
      if (t) {
        const who = all('SELECT DISTINCT m.user_id id FROM messages m JOIN users u ON u.id=m.user_id WHERE m.task_id=? AND u.active=1', t.id);
        notify([t.created_by, t.assignee, ...who.map((w) => w.id)], me, 'message', t, body.slice(0, 140));
      }
    });
    broadcast();
  },
  'DELETE /api/messages/:id': ({ me, id }) => {
    const m = get('SELECT * FROM messages WHERE id=?', id);
    need(m, 404, 'Mesaj bulunamadı.');
    need(m.user_id === me.id || outranks(me, get('SELECT level FROM members WHERE id=?', m.user_id).level), 403, 'Yalnızca kendi mesajını ya da senden düşük rütbedekilerin mesajını silebilirsin.');
    tx(() => {
      run('DELETE FROM messages WHERE id=?', id);
      if (m.task_id) run("DELETE FROM notifs WHERE kind='message' AND task_id=? AND actor=? AND text=?", m.task_id, m.user_id, m.body.slice(0, 140));
    });
    broadcast();
  },
  'POST /api/read': ({ me }, b) => {
    if (validId(b.message)) run('UPDATE users SET last_read=max(last_read,?) WHERE id=?', b.message, me.id);
    if (validId(b.notif)) run('UPDATE notifs SET seen=1 WHERE user_id=? AND id<=?', me.id, b.notif);
    if (validId(b.task)) run('UPDATE notifs SET seen=1 WHERE user_id=? AND task_id=?', me.id, b.task);
  },
  'POST /api/invites': ({ me }, b) => {
    manage(me);
    const r = rankOf(b.rank_id);
    need(r.level > me.level, 403, 'Yalnızca kendi rütbenden düşük bir rütbeye davet edebilirsin.');
    const code = crypto.randomBytes(16).toString('base64url');
    run('INSERT INTO invites (code,rank_id,expires) VALUES (?,?,?)', code, r.id, Date.now() + 7 * DAY);
    return { code };
  },
  'POST /api/invites/cancel': ({ me }, b) => { manage(me); run('DELETE FROM invites WHERE code=? AND rank_id IN (SELECT id FROM ranks WHERE level>?)', String(b.code), me.level); },
  'PATCH /api/users/:id': ({ me, id }, b) => {
    const u = member(me, id);
    const active = typeof b.active === 'boolean' ? flag(b.active) : u.active;
    const rank = b.rank_id === undefined ? u : rankOf(b.rank_id);
    need(outranks(me, rank.level), 403, 'Yalnızca kendi rütbenden düşük bir rütbe verebilirsin.');
    tx(() => {
      run('UPDATE users SET rank_id=?,active=? WHERE id=?', b.rank_id ?? u.rank_id, active, id);
      need(get('SELECT 1 x FROM members WHERE active=1 AND level=1'), 409, 'En üst rütbede en az bir kişi kalmalı.');
      if (u.active && !active) {
        run('DELETE FROM sessions WHERE user_id=?', id);
        run("UPDATE tasks SET status='open',assignee=NULL,taken_at=NULL WHERE status='taken' AND assignee=?", id);
      }
    });
    if (!active) closeStreams(id);
    broadcast();
  },
  'POST /api/users/:id/password': async ({ me, id }, b) => {
    member(me, id);
    run('UPDATE users SET pass=? WHERE id=?', await hashPass(password(b.password)), id);
    run('DELETE FROM sessions WHERE user_id=?', id);
    closeStreams(id);
  },
  'POST /api/ranks': ({ me }, b) => {
    lead(me);
    addRank(rankName(b.name), get('SELECT max(level)+1 n FROM ranks').n, flag(b.can_publish), flag(b.can_take), flag(b.can_manage));
    broadcast();
  },
  'PATCH /api/ranks/:id': ({ me, id }, b) => {
    lead(me);
    const r = rankOf(id), top = r.level === 1;
    run('UPDATE ranks SET name=?,can_publish=?,can_take=?,can_manage=? WHERE id=?', rankName(b.name, id),
      top ? 1 : flag(b.can_publish), top ? 1 : flag(b.can_take), top ? 1 : flag(b.can_manage), id);
    broadcast();
  },
  'POST /api/ranks/:id/up': ({ me, id }) => {
    lead(me);
    const r = rankOf(id), above = get('SELECT * FROM ranks WHERE level<? ORDER BY level DESC LIMIT 1', r.level);
    need(above && above.level > 1, 409, 'En üst rütbenin yeri değişmez.');
    tx(() => {
      run('UPDATE ranks SET level=? WHERE id=?', above.level, r.id);
      run('UPDATE ranks SET level=? WHERE id=?', r.level, above.id);
    });
    broadcast();
  },
  'DELETE /api/ranks/:id': ({ me, id }) => {
    lead(me);
    need(rankOf(id).level > 1, 409, 'En üst rütbe silinemez.');
    need(!get('SELECT 1 x FROM users WHERE rank_id=?', id), 409, 'Bu rütbede üyeler var. Önce onlara başka rütbe ver (kapalı hesaplar dahil).');
    run('DELETE FROM ranks WHERE id=?', id);
    broadcast();
  },
};
function done(result) { broadcast(); return result; }

function match(method, pathname) {
  const direct = `${method} ${pathname}`;
  if (Object.hasOwn(secured, direct)) return { fn: secured[direct] };
  const m = pathname.match(/^\/api\/(tasks|messages|users|ranks)\/(\d+)(?:\/([a-z]+))?$/);
  if (!m) return null;
  const base = `${method} /api/${m[1]}/:id`;
  const key = !m[3] ? base : m[1] === 'tasks' ? `${base}/:action` : `${base}/${m[3]}`;
  return Object.hasOwn(secured, key) ? { fn: secured[key], id: Number(m[2]), action: m[3] } : null;
}

async function body(req) {
  need((req.headers['content-type'] || '').startsWith('application/json'), 415, 'JSON bekleniyor.');
  const chunks = []; let size = 0;
  for await (const c of req) { need((size += c.length) <= 65536, 413, 'İstek çok büyük.'); chunks.push(c); }
  let b;
  try { b = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new Fail(400, 'Geçersiz JSON.'); }
  need(b && typeof b === 'object' && !Array.isArray(b), 400, 'Geçersiz istek.');
  return b;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const STATIC = new Map(fs.readdirSync(path.join(__dirname, 'public')).filter((f) => TYPES[path.extname(f)])
  .map((f) => ['/' + f, path.join(__dirname, 'public', f)]));
STATIC.set('/', STATIC.get('/index.html'));

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (!url.pathname.startsWith('/api/')) {
    const file = STATIC.get(url.pathname);
    need(file && req.method === 'GET', 404, 'Bulunamadı.');
    res.setHeader('Content-Type', TYPES[path.extname(file)]);
    res.setHeader('Cache-Control', 'no-cache');
    return res.end(fs.readFileSync(file));
  }
  res.setHeader('Cache-Control', 'no-store');
  const ctx = { req, res, url, ip: (TRUST_PROXY && (req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress };
  const key = `${req.method} ${url.pathname}`;
  let fn = Object.hasOwn(open, key) ? open[key] : null;
  if (!fn) {
    const token = /(?:^|;\s*)meydan=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
    ctx.hash = token ? sha(token) : '';
    ctx.me = get('SELECT u.* FROM sessions s JOIN members u ON u.id=s.user_id WHERE s.hash=? AND s.expires>? AND u.active=1', ctx.hash, Date.now());
    need(ctx.me, 401, 'Oturum açman gerekiyor.');
    if (key === 'GET /api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
      res.write('retry: 3000\n\n');
      const s = { res, userId: ctx.me.id, hash: ctx.hash };
      streams.add(s);
      res.on('close', () => streams.delete(s));
      return;
    }
    const m = match(req.method, url.pathname);
    need(m, 404, 'Bulunamadı.');
    fn = m.fn; ctx.id = m.id; ctx.action = m.action;
  }
  const out = await fn(ctx, req.method === 'GET' ? {} : await body(req));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(out ?? { ok: true }));
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!(e instanceof Fail)) console.error(e);
    if (res.headersSent) return res.end();
    res.writeHead(e.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: e instanceof Fail ? e.message : 'Sunucuda beklenmeyen bir hata oldu.' }));
  });
});

async function resetPassword(name) {
  const pass = crypto.randomBytes(6).toString('hex');
  const u = get('SELECT id FROM users WHERE username=?', name || '');
  if (!u) { console.log('Böyle bir kullanıcı yok:', name || '(ad verilmedi)'); process.exitCode = 1; return; }
  run('UPDATE users SET pass=? WHERE id=?', await hashPass(pass), u.id);
  run('DELETE FROM sessions WHERE user_id=?', u.id);
  console.log(`${name} için yeni parola: ${pass}`);
}

if (process.argv[2] === '--parola') resetPassword(process.argv[3]);
else {
  setInterval(() => { for (const s of streams) s.res.write(': canli\n\n'); }, 25000).unref();
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `${PORT} numaralı port dolu. Program zaten açık olabilir; değilse PORT ile başka port ver.` : e);
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`\nMeydan çalışıyor. Bu pencere açık kaldığı sürece ekip bağlanabilir.\n\n  Bu bilgisayardan:  http://localhost:${PORT}`);
    for (const i of Object.values(os.networkInterfaces()).flat())
      if (i.family === 'IPv4' && !i.internal) console.log(`  Aynı ağdan:        http://${i.address}:${PORT}`);
    if (!hasUsers()) console.log(`\n  İlk kurulum kodu:  ${setupCode}`);
    console.log('');
  });
}
