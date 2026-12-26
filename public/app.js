'use strict';
const $ = (id) => document.getElementById(id);
// Kullanıcı verisi yalnızca metin düğümü olarak eklenir; HTML olarak yorumlanmaz.
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value' || k === 'checked') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
const btn = (label, onclick, cls) => h('button', { type: 'button', class: cls, onclick }, label);
const badge = (n) => (n ? h('span', { class: 'n' }, n > 99 ? '99+' : n) : null);

async function api(method, url, data) {
  let r;
  try {
    r = await fetch('/api/' + url, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data && JSON.stringify(data) });
  } catch { throw new Error('Sunucuya ulaşılamadı. Bağlantını kontrol et.'); }
  const out = await r.json().catch(() => ({}));
  if (r.status === 401 && S) { location.reload(); }
  if (!r.ok) throw new Error(out.error || 'Bir hata oldu.');
  return out;
}
const post = (url, data = {}) => api('POST', url, data);

let S = null, view = 'gorevler', filter = 'agac', maxNotif = null, maxSignup = 0, detail = null;
const folded = new Set();
const LABEL = { suggested: 'Öneri', open: 'Ortada', taken: 'Yapılıyor', done: 'Bitti', rejected: 'Reddedildi' };
const user = (id) => S.users.find((u) => u.id === id);
const nameOf = (id) => user(id)?.name || 'Bilinmeyen';
const outranks = (level) => S.me.can_manage && (S.me.level === 1 || level > S.me.level);
const fits = (t) => S.me.can_take && (!t.ranks.length || t.ranks.includes(S.me.rank_id));
const rankNames = (t) => t.ranks.map((id) => S.ranks.find((r) => r.id === id)?.name || 'Silinmiş rütbe').join(', ');
const taskOf = (id) => S.tasks.find((t) => t.id === id);
const kidsOf = (id) => S.tasks.filter((t) => t.parent_id === id);
const when = (ms) => {
  const d = new Date(ms), today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString('tr-TR', today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dueText = (s) => new Date(s + 'T00:00').toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', ...(s.slice(0, 4) !== today().slice(0, 4) && { year: 'numeric' }) });

// --- Bildirim baloncuğu ve pencereler ---
function toast(msg, onclick) {
  const b = btn(msg, () => { b.remove(); onclick?.(); });
  const box = $('toasts');
  box.replaceChildren(b); // Yığılıp düğmeleri kapatmasın: yalnızca en yenisi görünür.
  // Açık pencerenin üstünde de görünsün.
  if (box.showPopover) { box.popover = 'manual'; if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); }
  setTimeout(() => { b.remove(); if (!box.children.length && box.hidePopover && box.matches(':popover-open')) box.hidePopover(); }, 6000);
}
function dialog(title, ...content) {
  const d = h('dialog', { 'aria-label': title },
    h('div', { class: 'stack' }, h('div', { class: 'head' }, h('h2', {}, title), btn('Kapat', () => d.close(), 'quiet')), content));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}
function form(fields, label, submit, cls = 'main') {
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const go = h('button', { class: cls }, label);
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const f = e.target, v = {};
    for (const el of f.elements) if (el.name) v[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    go.disabled = true; err.hidden = true;
    try { await submit(v); } catch (x) { err.textContent = x.message; err.hidden = false; }
    go.disabled = false;
  } }, fields, err, h('div', {}, go));
}
const field = (label, name, props = {}, tag = 'input') => h('label', {}, label, h(tag, { name, id: 'f-' + name, ...props }));
const check = (label, name, checked, props = {}) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked, ...props }), label);
function ask(title, text, label, action, noteLabel, cls = 'main') {
  const d = dialog(title, text && h('p', {}, text),
    form(noteLabel ? [field(noteLabel, 'note', { rows: 3, maxlength: 2000 }, 'textarea')] : [], label, async (v) => { await action(v); d.close(); refresh(); }, cls));
}
async function act(fn) { try { await fn(); await refresh(); } catch (e) { toast(e.message); refresh(); } }

// --- Giriş, kurulum, davet ---
const setupCode = (info) => field(info.recover ? 'Kurulum kodu (Cloudflare’deki KURULUM_KODU)' : 'Kurulum kodu (programın penceresinde yazıyor)', 'code', { type: 'password', required: true, autocomplete: 'off', id: 'f-code' });
function restore(info) {
  const file = h('input', { type: 'file', accept: '.json,application/json', required: true, id: 'f-file' });
  const d = dialog('Yedekten geri yükle', h('p', {}, 'Hesaplar, görevler ve mesajlar yedekteki haline döner. Sonra eski kullanıcı adın ve parolanla giriş yaparsın.'),
    form([h('label', {}, 'Yedek dosyası', file), setupCode(info)], 'Geri yükle', async (v) => {
      let backup;
      try { backup = JSON.parse(await file.files[0].text()); } catch { throw new Error('Bu dosya okunamadı.'); }
      await post('restore', { code: v.code, backup });
      d.close(); toast('Yedek yüklendi. Giriş yapabilirsin.'); gate();
    }));
}
function recover(info) {
  const d = dialog('Lider parolasını sıfırla', form([field('Lider kullanıcı adı', 'username', { required: true, autocapitalize: 'none', id: 'f-lider' }),
    field('Yeni parola (en az 8 karakter)', 'password', { type: 'password', required: true, autocomplete: 'new-password', id: 'f-yeni' }), setupCode(info)],
  'Parolayı değiştir', async (v) => { await post('recover', v); d.close(); start(); }));
}
async function gate() {
  const info = await api('GET', 'info');
  const code = /^#davet=([\w-]+)$/.exec(location.hash)?.[1];
  $('gate').hidden = false; $('app').hidden = true;
  const enter = (url, extra) => async (v) => { await post(url, { ...v, ...extra }); history.replaceState(null, '', '/'); start(); };
  const who = field('Kullanıcı adı', 'username', { required: true, autocomplete: 'username', autocapitalize: 'none' });
  const pass = (ac) => field(ac === 'new-password' ? 'Parola (en az 8 karakter)' : 'Parola', 'password', { type: 'password', required: true, autocomplete: ac });
  const name = field('Adın', 'name', { required: true, maxlength: 60, autocomplete: 'name' });
  const signupBox = () => [h('h1', {}, 'Hesap aç'), h('p', {}, `${info.team} ekibine katılmak için başvur. Yönetici onaylayınca giriş yapabilirsin.`),
    form([name, who, pass('new-password')], 'Başvur', async (v) => {
      await post('signup', v);
      $('gate').replaceChildren(h('div', {}, h('h1', {}, 'Başvurun alındı'), h('p', {}, `Yönetici onaylayınca “${v.username.trim().toLowerCase()}” kullanıcı adı ve belirlediğin parolayla giriş yapabilirsin.`), h('div', {}, btn('Giriş ekranına dön', gate))));
    }), btn('Zaten hesabım var', gate, 'quiet')];
  let box;
  if (info.setup) box = [h('h1', {}, 'Ekibini kur'), h('p', {}, 'İlk hesap Lider olur. Ekibi sonra davet edersin.'),
    form([field('Ekip adı', 'team', { required: true, maxlength: 60 }), name, who, pass('new-password'),
      setupCode(info)], 'Kurulumu bitir', enter('setup')), btn('Yedekten geri yükle', () => restore(info), 'quiet')];
  else if (code) box = [h('h1', {}, info.team), h('p', {}, 'Ekibe katılmak için hesabını oluştur.'),
    form([name, who, pass('new-password')], 'Ekibe katıl', enter('join', { code })),
    btn('Zaten hesabım var', () => { history.replaceState(null, '', '/'); gate(); }, 'quiet')];
  else box = [h('h1', {}, info.team), form([who, pass('current-password')], 'Giriş yap', enter('login')),
    btn('Hesap aç', () => $('gate').replaceChildren(h('div', {}, signupBox())), ''),
    h('p', { class: 'soft' }, 'Parolanı unuttuysan yöneticine yaz.'), info.recover && btn('Lider parolasını sıfırla', () => recover(info), 'quiet')];
  $('gate').replaceChildren(h('div', {}, box));
}

// --- Mesajlaşma (genel sohbet ve görev altı) ---
function thread(taskId, onNewest) {
  let list = [], more = false;
  const box = h('div', { class: 'msgs', tabindex: 0, role: 'log', 'aria-label': 'Mesajlar' });
  const input = h('textarea', { rows: 1, maxlength: 4000, placeholder: taskId ? 'Bu görev hakkında yaz' : 'Ekibe yaz', 'aria-label': 'Mesaj' });
  const send = h('form', { class: 'send', onsubmit: async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body || input.disabled) return;
    input.disabled = true;
    try { await post('messages', { body, task_id: taskId }); input.value = ''; grow(); await load(true); } catch (x) { toast(x.message); }
    input.disabled = false; input.focus();
  } }, input, h('button', { class: 'main' }, 'Gönder'));
  const grow = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 2 + 'px'; };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send.requestSubmit(); } });
  const url = (before) => `messages?task=${taskId || ''}${before ? '&before=' + before : ''}`;
  function draw() {
    box.replaceChildren(...[
      more && btn('Eski mesajları göster', async () => {
        const old = box.scrollHeight;
        try { const older = await api('GET', url(list[0].id)); more = older.length === 60; list = [...older, ...list]; draw(); box.scrollTop = box.scrollHeight - old; } catch (e) { toast(e.message); }
      }),
      !list.length && h('p', { class: 'soft' }, taskId ? 'Bu görevde henüz mesaj yok.' : 'Henüz mesaj yok. İlk mesajı sen yaz.'),
      ...list.map((m) => {
        const mine = m.user_id === S.me.id;
        return h('div', { class: 'msg' + (mine ? ' mine' : '') },
          h('div', { class: 'soft' }, mine ? '' : `${nameOf(m.user_id)} (${user(m.user_id)?.rank}) · `, when(m.created_at),
            (mine || outranks(user(m.user_id)?.level)) && btn('Sil', () => ask('Mesajı sil', 'Bu mesaj herkes için silinecek.', 'Sil', () => api('DELETE', 'messages/' + m.id, {}), null, 'danger'))),
          h('div', { class: 'text' }, m.body));
      })].filter(Boolean));
  }
  let seq = 0;
  async function load(bottom) {
    const my = ++seq, near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const fresh = await api('GET', url());
    if (my !== seq) return;
    // Yüklenmiş eski sayfaları koru, son sayfayı yenile.
    const kept = fresh.length === 60 ? list.filter((m) => m.id < fresh[0].id) : [];
    if (!kept.length) more = fresh.length === 60;
    const next = [...kept, ...fresh];
    if (next.length !== list.length || next.at(-1)?.id !== list.at(-1)?.id || !box.children.length) {
      const top = box.scrollTop;
      list = next; draw();
      box.scrollTop = bottom || near ? box.scrollHeight : top;
    }
    seen();
  }
  const seen = () => { if (list.length && box.offsetParent && !document.hidden) onNewest?.(list.at(-1).id); };
  return { nodes: [box, send], load: (b) => load(b).catch(() => {}), seen, bottom: () => { box.scrollTop = box.scrollHeight; } };
}
let chat = null, sentRead = 0;
async function markRead(id) {
  if (!S.unread || id <= sentRead) return;
  sentRead = id;
  try { await post('read', { message: id }); S.unread = 0; drawNav(); } catch { sentRead = 0; }
}

// --- Görev listesi ---
const FILTERS = [
  ['agac', 'Ağaç', () => true],
  ['ortada', 'Ortada', (t) => t.status === 'open'],
  ['bende', 'Bende', (t) => t.status === 'taken' && t.assignee === S.me.id],
  ['yapilan', 'Yapılıyor', (t) => t.status === 'taken'],
  ['oneri', 'Öneriler', (t) => t.status === 'suggested'],
  ['biten', 'Bitenler', (t) => t.status === 'done' || t.status === 'rejected'],
];
function pathOf(t) { const p = []; while ((t = taskOf(t.parent_id))) p.unshift(t.title); return p.join(' / '); }
function progress(id) {
  let n = 0, d = 0;
  (function walk(x) { for (const k of kidsOf(x)) { if (['open', 'taken', 'done'].includes(k.status)) { n++; if (k.status === 'done') d++; } walk(k.id); } })(id);
  return n ? `${d}/${n} alt görev bitti` : '';
}
function quick(t) {
  if (t.status === 'open' && fits(t)) return btn('Görevi al', () => act(() => post(`tasks/${t.id}/take`)), 'main');
  if (t.status === 'taken' && t.assignee === S.me.id) return btn('Bitirdim', () => finish(t), 'main');
  if (t.status === 'suggested' && S.me.can_publish) return btn('Onayla', () => act(() => post(`tasks/${t.id}/approve`)));
  return null;
}
const finish = (t) => ask('Görevi bitir', t.title, 'Bittiğini bildir', (v) => post(`tasks/${t.id}/done`, v), 'Ne yaptın? (isteğe bağlı)');
function taskRow(t, depth, tree) {
  const kids = tree ? kidsOf(t.id) : [];
  const late = t.due && t.due < today() && ['open', 'taken'].includes(t.status);
  const info = [tree ? '' : pathOf(t), t.assignee ? nameOf(t.assignee) : t.status === 'suggested' ? 'Öneren: ' + nameOf(t.created_by) : '',
    ['suggested', 'open'].includes(t.status) && t.ranks.length ? 'Yalnızca ' + rankNames(t) : '', progress(t.id), t.msgs ? t.msgs + ' mesaj' : ''].filter(Boolean).join(' · ');
  const row = h('div', { class: 'task ' + t.status },
    tree && (kids.length ? h('button', { class: 'fold', type: 'button', 'aria-expanded': String(!folded.has(t.id)), 'aria-label': t.title + ' alt görevleri',
      onclick: () => { folded.has(t.id) ? folded.delete(t.id) : folded.add(t.id); drawTasks(); } }, folded.has(t.id) ? '▸' : '▾') : h('span', { class: 'fold' })),
    h('button', { class: 'open', type: 'button', onclick: () => showTask(t.id) }, h('b', {}, t.title),
      h('span', { class: 'soft' }, t.urgent ? h('span', { class: 'late' }, 'Acil', info || t.due ? ' · ' : '') : null,
        t.due && h('span', { class: late ? 'late' : '' }, (late ? 'Gecikti: ' : 'Son gün: ') + dueText(t.due), info ? ' · ' : ''), info)),
    h('span', { class: 'tag ' + t.status }, LABEL[t.status]), quick(t));
  row.style.setProperty('--d', depth);
  return row;
}
const EMPTY = { ortada: 'Ortada bekleyen görev yok.', bende: 'Üzerinde görev yok. Ortadakilerden birini alabilirsin.', yapilan: 'Şu anda yapılan görev yok.', oneri: 'Bekleyen öneri yok.', biten: 'Henüz biten görev yok.' };
function drawTasks() {
  $('new').textContent = S.me.can_publish ? 'Görev ekle' : 'Görev öner';
  $('filters').replaceChildren(...FILTERS.map(([id, label, test]) => h('button', { type: 'button', 'aria-pressed': String(filter === id),
    onclick: () => { filter = id; drawTasks(); } }, label, ['agac', 'biten'].includes(id) ? null : badge(S.tasks.filter(test).length))));
  const find = $('search').value.trim().toLocaleLowerCase('tr');
  const rows = [];
  if (filter === 'agac' && !find) {
    (function walk(parent, depth) {
      const kids = kidsOf(parent).filter((t) => t.status !== 'rejected');
      kids.sort((a, b) => (a.status === 'done') - (b.status === 'done') || b.urgent - a.urgent || a.id - b.id);
      for (const t of kids) { rows.push(taskRow(t, depth, true)); if (!folded.has(t.id)) walk(t.id, depth + 1); }
    })(null, 0);
  } else {
    const test = FILTERS.find((f) => f[0] === filter)[2];
    const list = S.tasks.filter((t) => test(t) && (!find || (t.title + ' ' + t.description).toLocaleLowerCase('tr').includes(find)));
    if (filter === 'biten') list.sort((a, b) => (b.done_at || b.created_at) - (a.done_at || a.created_at));
    else list.sort((a, b) => (filter === 'ortada' && !!fits(b) - !!fits(a)) || b.urgent - a.urgent || (a.due || '9').localeCompare(b.due || '9') || a.id - b.id);
    rows.push(...list.map((t) => taskRow(t, 0, false)));
  }
  $('tasks').replaceChildren(...(rows.length ? rows : [h('div', { class: 'empty' },
    h('h2', {}, find ? 'Aramana uyan görev yok.' : EMPTY[filter] || 'Henüz görev yok.'),
    !find && filter === 'agac' && h('p', {}, S.me.can_publish ? 'İlk görevi ekle; yetkisi olanlar üstlenebilsin.' : 'Bir görev öner; onaylanınca ortaya düşer.'))]));
}

function editTask(t, parentId) {
  const banned = new Set();
  if (t) (function walk(id) { banned.add(id); kidsOf(id).forEach((k) => walk(k.id)); })(t.id);
  const cur = t ? t.parent_id : parentId ?? null;
  const live = t ? ['open', 'taken'].includes(t.status) : S.me.can_publish;
  const fits = (p) => !banned.has(p.id) && (p.id === cur || ['open', 'taken'].includes(p.status) || (p.status === 'suggested' && !live) || (t?.status === 'done' && p.status === 'done'));
  const parent = h('select', { name: 'parent_id', id: 'f-parent' }, h('option', { value: '' }, 'Yok, ana görev'));
  (function walk(id, depth) { for (const p of kidsOf(id)) { if (fits(p)) parent.append(h('option', { value: p.id }, '\u2003'.repeat(depth) + p.title)); walk(p.id, depth + 1); } })(null, 0);
  parent.value = cur ?? '';
  // Yeni alt görev, üst görevin rütbeleriyle başlar.
  const chosen = t ? t.ranks : taskOf(cur)?.ranks || [];
  const options = [...S.ranks.filter((r) => r.can_take || t?.ranks.includes(r.id)), ...(t?.ranks || []).filter((id) => !S.ranks.some((r) => r.id === id)).map((id) => ({ id, name: 'Silinmiş rütbe' }))];
  const d = dialog(t ? 'Görevi düzenle' : S.me.can_publish ? 'Görev ekle' : 'Görev öner',
    !t && !S.me.can_publish && h('p', { class: 'soft' }, 'Önerin, görev atma yetkisi olan biri onaylayınca ortaya düşer.'),
    form([field('Başlık', 'title', { required: true, maxlength: 200, value: t?.title || '' }),
      field('Açıklama', 'description', { rows: 4, maxlength: 5000, value: t?.description || '' }, 'textarea'),
      h('label', {}, 'Üst görev', parent),
      field('Son gün', 'due', { type: 'date', value: t?.due || '' }), check('Acil', 'urgent', !!t?.urgent),
      h('fieldset', {}, h('legend', {}, 'Kimler yapabilsin?'), h('p', { class: 'soft' }, 'Hiçbirini seçmezsen görev alma yetkisi olan herkes yapabilir.'),
        h('div', { class: 'row picks' }, options.map((r) => check(r.name, 'rank_' + r.id, chosen.includes(r.id)))))],
    t ? 'Kaydet' : S.me.can_publish ? 'Ortaya at' : 'Öner', async (v) => {
      v.parent_id = v.parent_id ? Number(v.parent_id) : null;
      v.ranks = options.filter((r) => v['rank_' + r.id]).map((r) => r.id);
      await (t ? api('PATCH', 'tasks/' + t.id, v) : post('tasks', v));
      d.close(); refresh();
      if (!t) toast(S.me.can_publish ? 'Görev ortaya atıldı.' : 'Önerin gönderildi.');
    }));
  d.querySelector('input').focus();
}

function showTask(id) {
  if (!taskOf(id)) return toast('Bu görev silinmiş.');
  detail?.d.close();
  const body = h('div', { class: 'stack' }), msgs = thread(id);
  const d = h('dialog', { 'aria-label': 'Görev' }, h('div', { class: 'stack' }, body, h('h3', {}, 'Mesajlar'), h('div', {}, msgs.nodes)));
  const me = { id, d, msgs, draw() {
    const t = taskOf(id);
    if (!t) { d.close(); toast('Bu görev silindi.'); return; }
    const p = S.me.can_publish, own = t.status === 'suggested' && t.created_by === S.me.id, up = taskOf(t.parent_id), kids = kidsOf(id);
    const call = (a) => () => act(() => post(`tasks/${id}/${a}`));
    body.replaceChildren(...[
      h('div', { class: 'head' }, h('div', {}, up && btn('Üst görev: ' + up.title, () => showTask(up.id), 'quiet'), h('h2', {}, t.title)), btn('Kapat', () => d.close(), 'quiet')),
      h('div', { class: 'row' }, h('span', { class: 'tag ' + t.status }, LABEL[t.status]), t.urgent ? h('span', { class: 'late' }, 'Acil') : null,
        t.due && h('span', {}, 'Son gün: ' + dueText(t.due)), t.assignee && h('span', {}, (t.status === 'done' ? 'Yapan: ' : 'Üstlenen: ') + nameOf(t.assignee)),
        h('span', { class: 'soft' }, `${nameOf(t.created_by)}, ${when(t.created_at)}`)),
      t.ranks.length ? h('p', {}, h('b', {}, 'Yapabilecek rütbeler: '), rankNames(t)) : null,
      t.status === 'open' && S.me.can_take && !fits(t) && h('p', { class: 'soft' }, 'Bu görev senin rütbene atanmamış.'),
      t.description && h('p', { class: 'text' }, t.description),
      t.note && h('div', { class: 'said' }, h('h3', {}, t.status === 'done' ? 'Bitirme notu' : t.status === 'rejected' ? 'Ret nedeni' : 'Geri gönderme notu'), h('p', { class: 'text' }, t.note)),
      h('div', { class: 'row' }, quick(t),
        t.status === 'suggested' && p && btn('Reddet', () => ask('Öneriyi reddet', t.title, 'Reddet', (v) => post(`tasks/${id}/reject`, v), 'Neden? (isteğe bağlı)')),
        t.status === 'rejected' && p && btn('Yine de onayla', call('approve')),
        t.status === 'taken' && (t.assignee === S.me.id || p) && btn(t.assignee === S.me.id ? 'Bırak' : 'Ortaya geri al', call('drop')),
        t.status === 'done' && p && btn('Geri gönder', () => ask('Görevi geri gönder', t.title, 'Geri gönder', (v) => post(`tasks/${id}/reopen`, v), 'Ne eksik? (isteğe bağlı)')),
        !['done', 'rejected'].includes(t.status) && !(p && t.status === 'suggested') && btn(p ? 'Alt görev ekle' : 'Alt görev öner', () => editTask(null, id)),
        (p || own) && btn('Düzenle', () => editTask(t)),
        (p || own) && btn('Sil', () => ask('Görevi sil', kids.length ? 'Görev, bütün alt görevleri ve mesajlarıyla kalıcı olarak silinecek.' : 'Görev, mesajlarıyla birlikte kalıcı olarak silinecek.', 'Sil', () => api('DELETE', 'tasks/' + id, {}), null, 'danger'), 'danger')),
      kids.length ? h('div', {}, h('h3', {}, 'Alt görevler'), kids.map((k) => taskRow(k, 0, false))) : null,
    ].filter(Boolean));
  } };
  detail = me;
  d.addEventListener('close', () => { d.remove(); if (detail === me) detail = null; });
  document.body.append(d);
  me.draw(); d.showModal(); msgs.load(true);
  if (S.notifs.some((n) => n.task_id === id && !n.seen)) post('read', { task: id }).then(refresh, () => {});
}

// --- Bildirimler ---
const SAY = { open: 'ortaya yeni görev attı', suggested: 'görev önerdi', approved: 'önerini onayladı', rejected: 'önerini reddetti', taken: 'görevi üstlendi', dropped: 'görevi ortaya geri bıraktı', released: 'rütbeleri değiştirdi, görev senden ortaya döndü', done: 'görevi bitirdi', reopened: 'görevi geri gönderdi', message: 'göreve mesaj yazdı' };
const sayNotif = (n) => `${nameOf(n.actor)} ${SAY[n.kind]}: ${taskOf(n.task_id)?.title || ''}`;
function drawNotifs() {
  $('notifs').replaceChildren(...(S.notifs.length ? [
    S.unseen ? h('div', { class: 'bar' }, btn('Hepsini okundu say', () => act(() => post('read', { notif: S.notifs[0].id })))) : '',
    ...S.notifs.map((n) => h('button', { type: 'button', class: 'note' + (n.seen ? '' : ' new'), onclick: () => showTask(n.task_id) },
      h('div', {}, sayNotif(n)), n.text && h('div', { class: 'text' }, n.text), h('div', { class: 'soft' }, when(n.created_at))))]
    : [h('div', { class: 'empty' }, h('h2', {}, 'Bildirim yok.'), h('p', {}, 'Görev alındığında, bittiğinde ya da önerin yanıtlandığında burada görürsün.'))]));
}

// --- Ekip ---
const PERMS = [['can_publish', 'Görev atar'], ['can_take', 'Görev alır'], ['can_manage', 'Yönetir']];
const powers = (r) => PERMS.filter(([k]) => r[k]).map((x) => x[1]).join(', ') || 'Yalnızca önerir';
function rankSelect(u) {
  const s = h('select', { 'aria-label': u.name + ' rütbesi', class: 'rank', onchange: () => act(() => api('PATCH', 'users/' + u.id, { rank_id: Number(s.value) })) },
    S.ranks.filter((r) => outranks(r.level)).map((r) => h('option', { value: r.id }, r.name)));
  s.value = u.rank_id;
  return s;
}
function editRank(r) {
  const top = r?.level === 1;
  const d = dialog(r ? 'Rütbeyi düzenle' : 'Rütbe ekle', form([field('Rütbe adı', 'name', { required: true, maxlength: 30, value: r?.name || '' }),
    top ? h('p', { class: 'soft' }, 'En üst rütbe her zaman bütün yetkilere sahiptir.') : PERMS.map(([k, label]) => check(label, k, !!r?.[k]))],
  'Kaydet', async (v) => { await (r ? api('PATCH', 'ranks/' + r.id, v) : post('ranks', v)); d.close(); refresh(); }));
}
function rankPick() {
  const lower = S.ranks.filter((r) => r.level > S.me.level);
  if (!lower.length) { toast('Senden düşük rütbe yok. Önce bir rütbe ekle.'); return null; }
  const pick = h('select', { name: 'rank_id', id: 'f-rank' }, lower.map((r) => h('option', { value: r.id }, `${r.name} (${powers(r).toLocaleLowerCase('tr')})`)));
  pick.value = (lower.find((r) => r.can_take && !r.can_publish && !r.can_manage) || lower.at(-1)).id;
  return pick;
}
function approve(s) {
  const pick = rankPick();
  if (!pick) return;
  const d = dialog('Hesabı onayla', h('p', {}, `${s.name} (${s.username}) ekibe katılacak.`), form([h('label', {}, 'Rütbesi', pick)], 'Onayla', async (v) => {
    await post(`signups/${s.id}/approve`, { rank_id: Number(v.rank_id) }); d.close(); refresh();
  }));
}
function rankRows() {
  const lead = S.me.level === 1;
  return [h('div', { class: 'bar ranks' }, h('h2', {}, 'Rütbeler'), lead && btn('Rütbe ekle', () => editRank())),
    ...S.ranks.map((r, i) => h('div', { class: 'person' }, h('div', {}, h('b', {}, r.name), h('div', { class: 'soft' }, `${powers(r)} · ${r.people} kişi`)),
      lead && [i > 1 && btn('Yukarı taşı', () => act(() => post(`ranks/${r.id}/up`)), 'quiet'), btn('Düzenle', () => editRank(r), 'quiet'),
        i > 0 && !r.people && btn('Sil', () => ask('Rütbeyi sil', `${r.name} rütbesi ve bu rütbeye ait davetler silinecek.`, 'Sil', () => api('DELETE', 'ranks/' + r.id, {}), null, 'danger'), 'quiet')]))];
}
function drawPeople() {
  const m = S.me.can_manage;
  $('invite').hidden = !m;
  $('people').replaceChildren(
    ...(S.signups.length ? [h('div', { class: 'wait' }, h('h2', {}, 'Onay bekleyenler'), S.signups.map((s) => h('div', { class: 'person' },
      h('div', {}, h('b', {}, s.name), h('div', { class: 'soft' }, `${s.username} · ${when(s.created_at)}`)), btn('Onayla', () => approve(s), 'main'),
      btn('Reddet', () => ask('Başvuruyu reddet', `${s.name} (${s.username}) ekibe katılamayacak.`, 'Reddet', () => api('DELETE', 'signups/' + s.id, {}), null, 'danger')))))] : []),
    ...S.users.filter((u) => u.active || m).map((u) => h('div', { class: 'person' },
      h('div', {}, h('b', {}, u.name), u.id === S.me.id ? ' (sen)' : '', h('div', { class: 'soft' }, u.username + (u.active ? '' : ' · hesabı kapalı'))),
      outranks(u.level) && u.active ? rankSelect(u) : h('span', { class: 'tag' }, u.rank),
      outranks(u.level) && u.id !== S.me.id && (u.active ? [btn('Parola ver', () => {
        const d = dialog(u.name + ' için yeni parola', h('p', {}, 'Açık oturumları kapanır. Yeni parolayı kendisine sen ilet.'),
          form([field('Yeni parola (en az 8 karakter)', 'password', { required: true, minlength: 8, autocomplete: 'off' })], 'Parolayı değiştir', async (v) => { await post(`users/${u.id}/password`, v); d.close(); toast('Parola değişti.'); }));
      }, 'quiet'), btn('Hesabı kapat', () => ask('Hesabı kapat', `${u.name} artık giriş yapamayacak. Üstündeki görevler ortaya dönecek.`, 'Hesabı kapat', () => api('PATCH', 'users/' + u.id, { active: false }), null, 'danger'), 'quiet')]
        : btn('Hesabı aç', () => act(() => api('PATCH', 'users/' + u.id, { active: true })), 'quiet')))),
    ...(m && S.invites.length ? [h('h2', {}, 'Geçerli davetler'), ...S.invites.map((i) => h('div', { class: 'person' },
      h('div', {}, h('b', {}, i.rank), h('div', { class: 'soft' }, when(i.expires) + ' tarihine kadar')),
      btn('Bağlantıyı göster', () => showInvite(i.code)), btn('İptal et', () => act(() => post('invites/cancel', { code: i.code })), 'quiet')))] : []), ...rankRows());
}
function showInvite(code) {
  const box = h('input', { readonly: true, value: `${location.origin}/#davet=${code}`, 'aria-label': 'Davet bağlantısı', onfocus: (e) => e.target.select() });
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  dialog('Davet bağlantısı', h('p', {}, 'Bu bağlantıyı ekibe gönder. 7 gün geçerli; aynı bağlantıyla birden fazla kişi katılabilir.'),
    local && h('p', { class: 'err' }, 'Bu adres yalnızca bu bilgisayarda açılır. Ekibe göndermeden önce Meydan’ı ağ adresinden aç (program penceresinde yazıyor).'), box,
    h('div', {}, btn('Kopyala', async () => {
      box.select();
      try { await navigator.clipboard.writeText(box.value); toast('Kopyalandı.'); } catch { toast(document.execCommand('copy') ? 'Kopyalandı.' : 'Bağlantı seçili; elle kopyala.'); }
    }, 'main')));
}

// --- Çerçeve ---
const VIEWS = [['gorevler', 'Görevler'], ['sohbet', 'Sohbet'], ['bildirimler', 'Bildirimler'], ['ekip', 'Ekip']];
function drawNav() {
  const n = { sohbet: S.unread, bildirimler: S.unseen, ekip: S.signups.length }, sum = S.unread + S.unseen + S.signups.length;
  $('nav').replaceChildren(...VIEWS.map(([id, label]) => h('button', { type: 'button', 'aria-current': view === id && 'page', onclick: () => { location.hash = id; } }, label, badge(n[id]))));
  document.title = (sum ? `(${sum}) ` : '') + S.team;
}
function route() {
  if (!S) return;
  const v = location.hash.slice(1);
  view = VIEWS.some((x) => x[0] === v) ? v : 'gorevler';
  $('app').dataset.view = view;
  drawNav(); chat.bottom(); chat.seen();
}
function draw() {
  $('team').textContent = S.team; $('account').textContent = S.me.name;
  drawNav(); drawTasks(); drawNotifs(); drawPeople(); detail?.draw();
}
let busy = false, again = false;
async function refresh() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    S = await api('GET', 'state');
    const top = S.notifs[0]?.id || 0;
    if (maxNotif !== null) S.notifs.filter((n) => n.id > maxNotif && !n.seen && n.task_id !== detail?.id).slice(0, 1).forEach((n) => toast(sayNotif(n), () => showTask(n.task_id)));
    const last = S.signups.at(-1);
    if (last && last.id > maxSignup) { if (maxNotif !== null) toast(`${last.name} hesap açmak istiyor`, () => { location.hash = 'ekip'; }); maxSignup = last.id; }
    maxNotif = Math.max(maxNotif || 0, top);
    // Klavye odağı, liste yeniden çizilince kaybolmasın.
    const a = document.activeElement, box = a?.closest?.('#tasks,#people,#notifs,#filters,#nav'), i = box ? [...box.querySelectorAll('button,input,select')].indexOf(a) : -1;
    draw();
    if (i >= 0) box.querySelectorAll('button,input,select')[i]?.focus({ preventScroll: true });
    chat.load(); detail?.msgs.load();
  } finally { busy = false; if (again) { again = false; refresh().catch(() => {}); } }
}
$('new').onclick = () => editTask();
$('search').oninput = drawTasks;
$('invite').onclick = () => {
  const pick = rankPick();
  if (!pick) return;
  const d = dialog('Ekibe davet et', h('p', { class: 'soft' }, 'Bu bağlantıyla gelenler onay beklemeden katılır.'), form([h('label', {}, 'Katılanların rütbesi', pick),
    h('p', { class: 'soft' }, 'Rütbeyi sonra kişi kişi değiştirebilirsin.')], 'Bağlantı oluştur', async (v) => {
    const r = await post('invites', { rank_id: Number(v.rank_id) }); d.close(); refresh(); showInvite(r.code);
  }));
};
$('account').onclick = () => {
  const d = dialog(S.me.name, h('h3', {}, 'Parolanı değiştir'), form([field('Mevcut parola', 'old', { type: 'password', required: true, autocomplete: 'current-password' }),
    field('Yeni parola (en az 8 karakter)', 'password', { type: 'password', required: true, autocomplete: 'new-password' })], 'Değiştir', async (v) => { await post('password', v); d.close(); toast('Parolan değişti.'); }),
  S.me.level === 1 && h('div', { class: 'stack' }, h('h3', {}, 'Yedek'), h('p', { class: 'soft' }, 'Bütün görev, mesaj ve hesaplar bu dosyada olur; güvenli bir yerde sakla.'), h('div', {}, h('a', { class: 'button', href: '/api/backup', download: true }, 'Yedek indir'))),
  h('div', {}, btn('Çıkış yap', async () => { try { await post('logout'); location.reload(); } catch (e) { toast(e.message); } })));
};
addEventListener('hashchange', () => { if (S) route(); else gate(); });
document.addEventListener('visibilitychange', () => { if (S && !document.hidden) refresh().catch(() => {}); });

async function start() {
  const r = await fetch('/api/state');
  if (!r.ok) return gate();
  S = await r.json();
  $('gate').hidden = true; $('app').hidden = false;
  chat = thread(null, markRead);
  $('chat').replaceChildren(...chat.nodes);
  route();
  await refresh();
  chat.load(true);
  let timer;
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => refresh().catch(() => {}), 60); };
  const up = () => { $('offline').hidden = true; refresh().catch(() => {}); };
  const down = () => { $('offline').hidden = false; };
  if (S.live === 'ws') return listen(changed, up, down);
  const es = new EventSource('/api/events');
  es.onmessage = changed; es.onopen = up;
  es.onerror = () => { down(); if (es.readyState === 2) refresh().catch(() => {}); };
}
// WebSocket kendiliğinden yeniden bağlanmaz; artan aralıklarla dener.
function listen(changed, up, down) {
  let wait = 1000;
  (function connect() {
    const ws = new WebSocket(location.origin.replace('http', 'ws') + '/api/events');
    let alive = true;
    const ping = setInterval(() => { if (!alive) return ws.close(); if (ws.readyState === 1) { alive = false; ws.send('ping'); } }, 40000);
    ws.onopen = () => { wait = 1000; up(); };
    ws.onmessage = (e) => { alive = true; if (e.data !== 'pong') changed(); };
    ws.onclose = (e) => {
      clearInterval(ping); down();
      if (e.code === 4001) return refresh().catch(() => {});
      setTimeout(connect, wait + Math.random() * 1000); wait = Math.min(wait * 2, 60000);
    };
  })();
}
start().catch(() => { $('gate').hidden = false; $('gate').replaceChildren(h('div', {}, h('h1', {}, 'Sunucuya ulaşılamadı'), btn('Yeniden dene', () => location.reload(), 'main'))); });
