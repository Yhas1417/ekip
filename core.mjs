// Meydan'ın bütün kuralları. Hem Node.js (server.js) hem Cloudflare Workers (worker.mjs) bunu kullanır.
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { promisify } from 'node:util';

const DAY = 86400000;
const SESSION_MS = 30 * DAY;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ranks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, level INTEGER NOT NULL,
  can_publish INTEGER NOT NULL DEFAULT 0, can_take INTEGER NOT NULL DEFAULT 0, can_manage INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, pass TEXT NOT NULL,
  rank_id INTEGER REFERENCES ranks(id),
  active INTEGER NOT NULL DEFAULT 1, last_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
-- Onay bekleyen hesaplar; onaylanınca users tablosuna geçer.
CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, pass TEXT NOT NULL, created_at INTEGER NOT NULL);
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
-- Kaydı olmayan görev herkese açıktır. rank_id bilerek yabancı anahtar değil:
-- rütbe silinirse kısıt kalkıp görev herkese açılmasın.
CREATE TABLE IF NOT EXISTS task_ranks (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, rank_id INTEGER NOT NULL, PRIMARY KEY (task_id, rank_id));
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
CREATE TABLE IF NOT EXISTS tries (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);
`;
const VIEW = `CREATE VIEW IF NOT EXISTS members AS SELECT u.id,u.username,u.name,u.pass,u.active,u.last_read,u.rank_id,
  r.name AS rank,r.level,r.can_publish,r.can_take,r.can_manage FROM users u JOIN ranks r ON r.id=u.rank_id`;
const BACKUP = {
  settings: ['key', 'value'],
  ranks: ['id', 'name', 'level', 'can_publish', 'can_take', 'can_manage'],
  users: ['id', 'username', 'name', 'pass', 'rank_id', 'active', 'last_read', 'created_at'],
  tasks: ['id', 'parent_id', 'title', 'description', 'due', 'urgent', 'status', 'created_by', 'assignee', 'note', 'created_at', 'taken_at', 'done_at'],
  task_ranks: ['task_id', 'rank_id'],
  messages: ['id', 'task_id', 'user_id', 'body', 'created_at'],
  notifs: ['id', 'user_id', 'actor', 'kind', 'task_id', 'text', 'seen', 'created_at'],
};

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


export { hashPass };
const RANKS = [['Lider', 1, 1, 1, 1], ['Yönetici', 2, 1, 1, 1], ['Sorumlu', 3, 1, 1, 0], ['Üye', 4, 0, 1, 0], ['Aday', 5, 0, 0, 0]];
const ADD_RANK = 'INSERT INTO ranks (name,level,can_publish,can_take,can_manage) VALUES (?,?,?,?,?)';
export function setupRanks(db) {
  if (!db.all('SELECT 1 x FROM ranks LIMIT 1').length) for (const r of RANKS) db.run(ADD_RANK, ...r);
}

// db: { exec(sql), all(sql, ...a), run(sql, ...a) -> son eklenen id, tx(fn) }
// live: { kind, connect(request, userId, hash) -> Response, broadcast(), close(userId, exceptHash) }
export function createApp({ db, live, setupCode, codeHint, recover }) {
db.tx(() => { db.exec(SCHEMA); setupRanks(db); db.exec(VIEW); });
let shared = null;
const { all, tx } = db;
const get = (sql, ...a) => all(sql, ...a)[0];
const quiet = db.run;
const run = (sql, ...a) => { shared = null; return db.run(sql, ...a); };
const addRank = (...a) => run(ADD_RANK, ...a);

function checkCode(code) {
  need(setupCode, 503, codeHint);
  need(crypto.timingSafeEqual(Buffer.from(sha(String(code || ''))), Buffer.from(sha(setupCode))), 403, 'Kurulum kodu yanlış. ' + codeHint);
}
function throttle(key) {
  const now = Date.now(), t = get('SELECT * FROM tries WHERE key=?', key);
  if (!t || t.until < now) {
    quiet('DELETE FROM tries WHERE until<?', now);
    quiet('INSERT OR REPLACE INTO tries VALUES (?,1,?)', key, now + 10 * 60000);
    return;
  }
  need(t.n < 10, 429, 'Çok fazla deneme yapıldı. 10 dakika sonra tekrar dene.');
  quiet('UPDATE tries SET n=n+1 WHERE key=?', key);
}

function notify(userIds, actor, kind, task, body) {
  for (const id of new Set(userIds)) {
    if (!id || id === actor.id) continue;
    if (kind === 'message') quiet("DELETE FROM notifs WHERE user_id=? AND kind='message' AND task_id=? AND seen=0", id, task.id);
    quiet('INSERT INTO notifs (user_id,actor,kind,task_id,text,created_at) VALUES (?,?,?,?,?,?)',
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

const ranksOf = (id) => all('SELECT rank_id FROM task_ranks WHERE task_id=? ORDER BY rank_id', id).map((r) => r.rank_id);
const fits = (u, ranks) => !!u.can_take && (!ranks.length || ranks.includes(u.rank_id));
const takers = (id) => { const r = ranksOf(id); return all('SELECT id,rank_id,can_take FROM members WHERE active=1 AND can_take=1').filter((u) => fits(u, r)).map((u) => u.id); };
function setRanks(id, list) {
  const old = ranksOf(id);
  need(Array.isArray(list) && list.length <= 50 && list.every(validId), 400, 'Rütbe seçimi geçersiz.');
  for (const r of new Set(list)) if (!old.includes(r))
    need(get('SELECT 1 x FROM ranks WHERE id=? AND can_take=1', r), 400, 'Seçilen rütbe yok ya da görev alma yetkisi yok.');
  run('DELETE FROM task_ranks WHERE task_id=?', id);
  for (const r of new Set(list)) run('INSERT INTO task_ranks VALUES (?,?)', id, r);
}
// Üstlenen kişinin rütbesi artık göreve uymuyorsa görev ortaya döner.
function releaseMisfit(me, t) {
  if (t.status !== 'taken' || fits(get('SELECT * FROM members WHERE id=?', t.assignee), ranksOf(t.id))) return;
  run("UPDATE tasks SET status='open',assignee=NULL,taken_at=NULL WHERE id=?", t.id);
  notify([t.assignee], me, 'released', t, '');
}

function createTask(me, b) {
  const status = me.can_publish ? 'open' : 'suggested';
  const parent = b.parent_id ?? null;
  checkParent(parent, status);
  const title = text(b.title, 200, 'Başlık');
  const r = run('INSERT INTO tasks (parent_id,title,description,due,urgent,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
    parent, title, text(b.description, 5000, 'Açıklama', false), dueDate(b.due), flag(b.urgent), status, me.id, Date.now());
  const t = task(r);
  setRanks(t.id, b.ranks ?? []);
  if (status === 'open') notify(takers(t.id), me, 'open', t, '');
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
  if (b.ranks === undefined) return;
  const before = takers(t.id);
  setRanks(t.id, b.ranks);
  releaseMisfit(me, t);
  if (task(t.id).status === 'open') notify(takers(t.id).filter((id) => !before.includes(id)), me, 'open', t, '');
}

const actions = {
  approve(me, t) {
    need(me.can_publish, 403, 'Öneri onaylama yetkin yok.');
    need(['suggested', 'rejected'].includes(t.status), 409, 'Bu görev artık öneri değil.');
    checkParent(t.parent_id, 'open');
    run("UPDATE tasks SET status='open',note='' WHERE id=?", t.id);
    notify([t.created_by], me, 'approved', t, '');
    notify(takers(t.id).filter((id) => id !== t.created_by), me, 'open', t, '');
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
    need(fits(me, ranksOf(t.id)), 403, 'Bu görev senin rütbene atanmamış.');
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
    const a = get('SELECT active,can_take,rank_id FROM members WHERE id=?', t.assignee);
    const keep = a && a.active && fits(a, ranksOf(t.id));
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

function withRanks(tasks) {
  const map = new Map(tasks.map((t) => [t.id, { ...t, ranks: [] }]));
  for (const r of all('SELECT * FROM task_ranks')) map.get(r.task_id)?.ranks.push(r.rank_id);
  return [...map.values()];
}
// Herkese aynı giden kısım; bir yazma olana kadar bellekte tutulur ki her üye bütün tabloları yeniden okutmasın.
const sharedState = () => (shared ??= {
  users: all('SELECT * FROM members ORDER BY level, name').map(pub),
  ranks: all('SELECT r.*, (SELECT count(*) FROM users u WHERE u.rank_id=r.id) people FROM ranks r ORDER BY level'),
  tasks: withRanks(all('SELECT t.*, (SELECT count(*) FROM messages m WHERE m.task_id=t.id) msgs FROM tasks t ORDER BY t.id')),
});
function state(me) {
  const notifs = all('SELECT * FROM notifs WHERE user_id=? ORDER BY id DESC LIMIT 60', me.id);
  return {
    team: setting('team'), me: pub(me), live: live.kind,
    ...sharedState(),
    notifs,
    unread: get('SELECT count(*) n FROM (SELECT 1 FROM messages WHERE task_id IS NULL AND id>? AND user_id<>? LIMIT 100)', me.last_read, me.id).n,
    unseen: notifs.filter((n) => !n.seen).length,
    signups: me.can_manage ? all('SELECT id,username,name,created_at FROM signups ORDER BY id') : [],
    invites: me.can_manage ? all('SELECT i.*, r.name rank FROM invites i JOIN ranks r ON r.id=i.rank_id WHERE i.expires>? AND r.level>? ORDER BY i.expires', Date.now(), me.level) : [],
  };
}

function login(ctx, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  quiet('DELETE FROM sessions WHERE expires<?', Date.now());
  quiet('INSERT INTO sessions VALUES (?,?,?)', sha(token), userId, Date.now() + SESSION_MS);
  cookie(ctx, token, SESSION_MS / 1000);
}
function cookie(ctx, value, age) {
  const secure = ctx.secure ? '; Secure' : '';
  ctx.headers.set('Set-Cookie', `meydan=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure}`);
}
function freeName(v) {
  const name = username(v);
  need(!get('SELECT 1 x FROM users WHERE username=? UNION ALL SELECT 1 FROM signups WHERE username=?', name, name), 409, 'Bu kullanıcı adı alınmış.');
  return name;
}
function addUser(b, pass, rankId) {
  const name = freeName(b.username);
  // Yeni üye, katılmadan önceki sohbeti okunmamış görmesin.
  const last = get('SELECT coalesce(max(id),0) n FROM messages').n;
  return run('INSERT INTO users (username,name,pass,rank_id,last_read,created_at) VALUES (?,?,?,?,?,?)',
    name, text(b.name, 60, 'Ad'), pass, rankId, last, Date.now());
}

const open = {
  'GET /api/info': () => ({ team: setting('team') || null, setup: !hasUsers(), recover: !!recover }),
  'POST /api/setup': async (ctx, b) => {
    throttle('setup|' + ctx.ip);
    need(!hasUsers(), 409, 'Kurulum zaten yapılmış.');
    checkCode(b.code);
    const team = text(b.team, 60, 'Ekip adı');
    const pass = await hashPass(password(b.password));
    const id = tx(() => {
      need(!hasUsers(), 409, 'Kurulum zaten yapılmış.');
      run("INSERT OR REPLACE INTO settings VALUES ('team',?)", team);
      return addUser(b, pass, get('SELECT id FROM ranks WHERE level=1').id);
    });
    login(ctx, id);
  },
  // Boş kuruluma yedekten dönme.
  'POST /api/restore': (ctx, b) => {
    throttle('setup|' + ctx.ip);
    need(!hasUsers(), 409, 'Yedek yalnızca boş kuruluma yüklenebilir.');
    checkCode(b.code);
    need(b.backup?.app === 'meydan' && b.backup.version === 1 && b.backup.tables, 400, 'Bu dosya bir Meydan yedeği değil.');
    try {
      tx(() => {
        run('DELETE FROM ranks');
        for (const [table, cols] of Object.entries(BACKUP)) for (const row of b.backup.tables[table] ?? [])
          run(`INSERT INTO ${table} (${cols}) VALUES (${cols.map(() => '?')})`, ...cols.map((c) => row[c] ?? null));
        need(get('SELECT 1 x FROM members WHERE active=1 AND level=1'), 400, 'Yedekte açık bir Lider hesabı yok.');
      });
    } catch (e) { throw e instanceof Fail ? e : new Fail(400, 'Yedek dosyası bozuk; hiçbir şey yüklenmedi.'); }
  },
  'POST /api/recover': async (ctx, b) => {
    throttle('setup|' + ctx.ip);
    need(recover, 404, 'Bulunamadı.');
    checkCode(b.code);
    const u = get('SELECT * FROM members WHERE username=? AND active=1 AND level=1', username(b.username));
    need(u, 404, 'Bu adda açık bir Lider hesabı yok. Diğer üyelerin parolasını Lider ya da Yönetici yeniler.');
    run('UPDATE users SET pass=? WHERE id=?', await hashPass(password(b.password)), u.id);
    quiet('DELETE FROM sessions WHERE user_id=?', u.id);
    live.close(u.id);
    login(ctx, u.id);
  },
  'POST /api/login': async (ctx, b) => {
    const name = String(b.username || '').trim().toLowerCase().slice(0, 40);
    const key = name + '|' + ctx.ip;
    throttle(key);
    const u = get('SELECT * FROM users WHERE username=?', name);
    const waiting = !u && get('SELECT pass FROM signups WHERE username=?', name);
    const ok = await checkPass(String(b.password || '').slice(0, 200), (u || waiting)?.pass || DUMMY);
    need(!(ok && waiting), 403, 'Hesabın henüz onaylanmadı. Yöneticin onaylayınca giriş yapabilirsin.');
    need(ok && u && u.active, 401, 'Kullanıcı adı veya parola yanlış.');
    quiet('DELETE FROM tries WHERE key=?', key);
    login(ctx, u.id);
  },
  'POST /api/signup': async (ctx, b) => {
    throttle('signup|' + ctx.ip);
    const check = () => {
      need(hasUsers(), 409, 'Ekip henüz kurulmamış.');
      need(get('SELECT count(*) n FROM signups').n < 100, 429, 'Şu anda çok fazla bekleyen başvuru var. Daha sonra dene.');
      return [freeName(b.username), text(b.name, 60, 'Ad')];
    };
    check();
    const pass = await hashPass(password(b.password));
    quiet('INSERT INTO signups (username,name,pass,created_at) VALUES (?,?,?,?)', ...check(), pass, Date.now());
    live.broadcast();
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
    live.broadcast();
  },
};

const manage = (me) => need(me.can_manage, 403, 'Rütben bu işleme yetmiyor.');
const lead = (me) => need(me.level === 1, 403, 'Rütbeleri yalnızca en üst rütbe düzenleyebilir.');
const outranks = (me, level) => me.can_manage && (me.level === 1 || level > me.level);
function signup(id) {
  const s = get('SELECT * FROM signups WHERE id=?', id);
  need(s, 404, 'Bu başvuru bulunamadı; başka biri yanıtlamış olabilir.');
  return s;
}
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
  'GET /api/backup': (ctx) => {
    need(ctx.me.level === 1, 403, 'Yedeği yalnızca Lider indirebilir.');
    ctx.headers.set('Content-Disposition', `attachment; filename="meydan-yedek-${new Date().toISOString().slice(0, 10)}.json"`);
    return { app: 'meydan', version: 1, date: new Date().toISOString(),
      tables: Object.fromEntries(Object.entries(BACKUP).map(([t, cols]) => [t, all(`SELECT ${cols} FROM ${t} ORDER BY rowid`)])) };
  },
  'GET /api/state': ({ me }) => state(me),
  'POST /api/logout': (ctx) => { quiet('DELETE FROM sessions WHERE hash=?', ctx.hash); cookie(ctx, '', 0); },
  'POST /api/password': async ({ me, hash }, b) => {
    throttle('pw|' + me.id);
    need(await checkPass(String(b.old || '').slice(0, 200), me.pass), 403, 'Mevcut parola yanlış.');
    run('UPDATE users SET pass=? WHERE id=?', await hashPass(password(b.password)), me.id);
    quiet('DELETE FROM sessions WHERE user_id=? AND hash<>?', me.id, hash);
    live.close(me.id, hash);
  },
  'POST /api/tasks': ({ me }, b) => done(tx(() => createTask(me, b))),
  'PATCH /api/tasks/:id': ({ me, id }, b) => done(tx(() => editTask(me, task(id), b))),
  'DELETE /api/tasks/:id': ({ me, id }) => {
    const t = task(id);
    need(me.can_publish || ownSuggestion(me, t), 403, 'Bu görevi silme yetkin yok.');
    need(me.can_publish || !get('SELECT 1 x FROM tasks WHERE parent_id=? AND created_by<>?', id, me.id), 409, 'Altında başkasının önerisi var; silemezsin.');
    run('DELETE FROM tasks WHERE id=?', id);
    live.broadcast();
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
      // Genel sohbet, ortak durumu (görev başına mesaj sayısını) değiştirmez.
      (t ? run : quiet)('INSERT INTO messages (task_id,user_id,body,created_at) VALUES (?,?,?,?)', t && t.id, me.id, body, Date.now());
      if (t) {
        const who = all('SELECT DISTINCT m.user_id id FROM messages m JOIN users u ON u.id=m.user_id WHERE m.task_id=? AND u.active=1', t.id);
        notify([t.created_by, t.assignee, ...who.map((w) => w.id)], me, 'message', t, body.slice(0, 140));
      }
    });
    live.broadcast();
  },
  'DELETE /api/messages/:id': ({ me, id }) => {
    const m = get('SELECT * FROM messages WHERE id=?', id);
    need(m, 404, 'Mesaj bulunamadı.');
    need(m.user_id === me.id || outranks(me, get('SELECT level FROM members WHERE id=?', m.user_id).level), 403, 'Yalnızca kendi mesajını ya da senden düşük rütbedekilerin mesajını silebilirsin.');
    tx(() => {
      run('DELETE FROM messages WHERE id=?', id);
      if (m.task_id) quiet("DELETE FROM notifs WHERE kind='message' AND task_id=? AND actor=? AND text=?", m.task_id, m.user_id, m.body.slice(0, 140));
    });
    live.broadcast();
  },
  'POST /api/read': ({ me }, b) => {
    if (validId(b.message)) quiet('UPDATE users SET last_read=max(last_read,?) WHERE id=?', b.message, me.id);
    if (validId(b.notif)) quiet('UPDATE notifs SET seen=1 WHERE user_id=? AND id<=?', me.id, b.notif);
    if (validId(b.task)) quiet('UPDATE notifs SET seen=1 WHERE user_id=? AND task_id=?', me.id, b.task);
  },
  'POST /api/signups/:id/approve': ({ me, id }, b) => {
    manage(me);
    const s = signup(id), r = rankOf(b.rank_id);
    need(r.level > me.level, 403, 'Yalnızca kendi rütbenden düşük bir rütbe verebilirsin.');
    tx(() => { quiet('DELETE FROM signups WHERE id=?', id); addUser(s, s.pass, r.id); });
    live.broadcast();
  },
  'DELETE /api/signups/:id': ({ me, id }) => {
    manage(me);
    signup(id);
    quiet('DELETE FROM signups WHERE id=?', id);
    live.broadcast();
  },
  'POST /api/invites': ({ me }, b) => {
    manage(me);
    const r = rankOf(b.rank_id);
    need(r.level > me.level, 403, 'Yalnızca kendi rütbenden düşük bir rütbeye davet edebilirsin.');
    const code = crypto.randomBytes(16).toString('base64url');
    quiet('INSERT INTO invites (code,rank_id,expires) VALUES (?,?,?)', code, r.id, Date.now() + 7 * DAY);
    return { code };
  },
  'POST /api/invites/cancel': ({ me }, b) => { manage(me); quiet('DELETE FROM invites WHERE code=? AND rank_id IN (SELECT id FROM ranks WHERE level>?)', String(b.code), me.level); },
  'PATCH /api/users/:id': ({ me, id }, b) => {
    const u = member(me, id);
    const active = typeof b.active === 'boolean' ? flag(b.active) : u.active;
    const rank = b.rank_id === undefined ? u : rankOf(b.rank_id);
    need(outranks(me, rank.level), 403, 'Yalnızca kendi rütbenden düşük bir rütbe verebilirsin.');
    tx(() => {
      run('UPDATE users SET rank_id=?,active=? WHERE id=?', b.rank_id ?? u.rank_id, active, id);
      need(get('SELECT 1 x FROM members WHERE active=1 AND level=1'), 409, 'En üst rütbede en az bir kişi kalmalı.');
      if (active && b.rank_id !== undefined && b.rank_id !== u.rank_id)
        for (const t of all("SELECT t.* FROM tasks t WHERE t.status='taken' AND t.assignee=? AND EXISTS (SELECT 1 FROM task_ranks r WHERE r.task_id=t.id)", id)) releaseMisfit(me, t);
      if (u.active && !active) {
        quiet('DELETE FROM sessions WHERE user_id=?', id);
        run("UPDATE tasks SET status='open',assignee=NULL,taken_at=NULL WHERE status='taken' AND assignee=?", id);
      }
    });
    if (!active) live.close(id);
    live.broadcast();
  },
  'POST /api/users/:id/password': async ({ me, id }, b) => {
    member(me, id);
    run('UPDATE users SET pass=? WHERE id=?', await hashPass(password(b.password)), id);
    quiet('DELETE FROM sessions WHERE user_id=?', id);
    live.close(id);
  },
  'POST /api/ranks': ({ me }, b) => {
    lead(me);
    addRank(rankName(b.name), get('SELECT max(level)+1 n FROM ranks').n, flag(b.can_publish), flag(b.can_take), flag(b.can_manage));
    live.broadcast();
  },
  'PATCH /api/ranks/:id': ({ me, id }, b) => {
    lead(me);
    const r = rankOf(id), top = r.level === 1;
    run('UPDATE ranks SET name=?,can_publish=?,can_take=?,can_manage=? WHERE id=?', rankName(b.name, id),
      top ? 1 : flag(b.can_publish), top ? 1 : flag(b.can_take), top ? 1 : flag(b.can_manage), id);
    live.broadcast();
  },
  'POST /api/ranks/:id/up': ({ me, id }) => {
    lead(me);
    const r = rankOf(id), above = get('SELECT * FROM ranks WHERE level<? ORDER BY level DESC LIMIT 1', r.level);
    need(above && above.level > 1, 409, 'En üst rütbenin yeri değişmez.');
    tx(() => {
      run('UPDATE ranks SET level=? WHERE id=?', above.level, r.id);
      run('UPDATE ranks SET level=? WHERE id=?', r.level, above.id);
    });
    live.broadcast();
  },
  'DELETE /api/ranks/:id': ({ me, id }) => {
    lead(me);
    need(rankOf(id).level > 1, 409, 'En üst rütbe silinemez.');
    need(!get('SELECT 1 x FROM users WHERE rank_id=?', id), 409, 'Bu rütbede üyeler var. Önce onlara başka rütbe ver (kapalı hesaplar dahil).');
    need(!get("SELECT 1 x FROM task_ranks r JOIN tasks t ON t.id=r.task_id WHERE r.rank_id=? AND t.status IN ('suggested','open','taken')", id), 409, 'Bu rütbeye atanmış, bitmemiş görevler var. Önce o görevleri başka rütbeye ata.');
    run('DELETE FROM ranks WHERE id=?', id);
    live.broadcast();
  },
};
function done(result) { live.broadcast(); return result; }

function match(method, pathname) {
  const direct = `${method} ${pathname}`;
  if (Object.hasOwn(secured, direct)) return { fn: secured[direct] };
  const m = pathname.match(/^\/api\/(tasks|messages|users|ranks|signups)\/(\d+)(?:\/([a-z]+))?$/);
  if (!m) return null;
  const base = `${method} /api/${m[1]}/:id`;
  const key = !m[3] ? base : m[1] === 'tasks' ? `${base}/:action` : `${base}/${m[3]}`;
  return Object.hasOwn(secured, key) ? { fn: secured[key], id: Number(m[2]), action: m[3] } : null;
}

async function body(request, max) {
  need((request.headers.get('content-type') || '').startsWith('application/json'), 415, 'JSON bekleniyor.');
  const chunks = []; let size = 0;
  for await (const c of request.body || []) { need((size += c.length) <= max, 413, 'İstek çok büyük.'); chunks.push(c); }
  let b;
  try { b = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new Fail(400, 'Geçersiz JSON.'); }
  need(b && typeof b === 'object' && !Array.isArray(b), 400, 'Geçersiz istek.');
  return b;
}

async function handle(request, ctx) {
  const url = ctx.url = new URL(request.url);
  const key = `${request.method} ${url.pathname}`;
  let fn = Object.hasOwn(open, key) ? open[key] : null;
  if (!fn) {
    const token = /(?:^|;\s*)meydan=([\w-]+)/.exec(request.headers.get('cookie') || '')?.[1];
    ctx.hash = token ? sha(token) : '';
    ctx.me = token && get('SELECT u.* FROM sessions s JOIN members u ON u.id=s.user_id WHERE s.hash=? AND s.expires>? AND u.active=1', ctx.hash, Date.now());
    need(ctx.me, 401, 'Oturum açman gerekiyor.');
    if (key === 'GET /api/events') return live.connect(request, ctx.me.id, ctx.hash);
    const m = match(request.method, url.pathname);
    need(m, 404, 'Bulunamadı.');
    fn = m.fn; ctx.id = m.id; ctx.action = m.action;
  }
  const out = await fn(ctx, request.method === 'GET' ? {} : await body(request, key === 'POST /api/restore' ? 50e6 : 65536));
  return Response.json(out ?? { ok: true }, { headers: ctx.headers });
}

// ctx: { ip, secure }
return async function app(request, { ip, secure }) {
  const ctx = { ip, secure, headers: new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }) };
  try { return await handle(request, ctx); } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    return Response.json({ error: e instanceof Fail ? e.message : 'Sunucuda beklenmeyen bir hata oldu.' }, { status: e.status || 500, headers: ctx.headers });
  }
};
}
