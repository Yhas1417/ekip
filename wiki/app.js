'use strict';
/* Sayfalar pages.js içinden gelir; tarayıcıdaki düzenlemeler localStorage'da
   üstüne yazılır. "Yayın dosyasını indir" ikisini birleştirip yeni pages.js üretir. */
const $ = id => document.getElementById(id);
const main = $('main'), side = $('side'), nav = $('pages'), searchBox = $('search');
const HOME = 'ana-sayfa';
// github.io altındaki depolar aynı localStorage'ı paylaşır; anahtarı yola göre ayır.
const KEY = 'wiki:' + location.pathname.replace(/index\.html$/, '');
const published = Object.assign(Object.create(null), window.WIKI_PAGES);
let local = Object.create(null);
let editor = null; // { dirty(), slug }

try { Object.assign(local, JSON.parse(localStorage.getItem(KEY) || '{}')); }
catch { toast('Tarayıcıdaki yerel değişiklikler okunamadı.'); }

/* ---------- Depo ---------- */
const getPage = slug => slug in local ? local[slug] : published[slug] || null;
function allPages() {
  return [...new Set([...Object.keys(published), ...Object.keys(local)])]
    .map(slug => ({ slug, ...getPage(slug), exists: !!getPage(slug) }))
    .filter(p => p.exists)
    .sort((a, b) => (b.slug === HOME) - (a.slug === HOME) || a.title.localeCompare(b.title, 'tr'));
}
function commitLocal(changes) {
  const next = Object.assign(Object.create(null), local, changes);
  for (const slug of Object.keys(next)) {
    const a = next[slug], b = published[slug];
    if (a ? b && a.title === b.title && a.content === b.content : !b) delete next[slug];
  }
  try { localStorage.setItem(KEY, JSON.stringify(next)); }
  catch { toast('Kaydedilemedi: tarayıcı depolaması dolu veya kapalı.'); return false; }
  local = next;
  drawNav();
  return true;
}
const store = (slug, title, content) => commitLocal({
  [slug]: { title, content, updated: new Date().toISOString(), base: published[slug]?.updated || null },
});
function slugify(s) {
  return s.toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'sayfa';
}
function freeSlug(title) {
  const base = slugify(title);
  let slug = base;
  for (let i = 2; getPage(slug); i++) slug = `${base}-${i}`;
  return slug;
}
function findPage(name) {
  const slug = slugify(name);
  return allPages().find(p => slugify(p.title) === slug)?.slug || (getPage(slug) ? slug : null);
}

/* ---------- Markdown ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
marked.use({ gfm: true });
marked.use(markedKatex({ throwOnError: false }));
marked.use(markedFootnote({ description: 'Dipnotlar', backRefLabel: '{0}. dipnotun metindeki yerine dön' }));
marked.use({
  extensions: [{
    name: 'wikilink', level: 'inline',
    start: src => src.indexOf('[['),
    tokenizer(src) {
      const m = /^\[\[([^\[\]|\n]+)(?:\|([^\[\]\n]+))?\]\]/.exec(src);
      if (m) return { type: 'wikilink', raw: m[0], target: m[1].trim(), text: (m[2] || m[1]).trim() };
    },
    renderer({ target, text }) {
      const slug = findPage(target);
      return slug
        ? `<a href="#/s/${encodeURIComponent(slug)}">${esc(text)}</a>`
        : `<a class="missing" title="Bu sayfa henüz yok, oluşturmak için tıklayın" href="#/yeni/${encodeURIComponent(target)}">${esc(text)}</a>`;
    },
  }, {
    name: 'mark', level: 'inline',
    start: src => src.indexOf('=='),
    tokenizer(src) {
      const m = /^==(?=\S)([^\n]*?\S)==(?!=)/.exec(src);
      if (m) return { type: 'mark', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
    },
    renderer(token) { return `<mark>${this.parser.parseInline(token.tokens)}</mark>`; },
  }],
  renderer: {
    code({ text, lang }) {
      const name = (lang || '').trim().split(/\s+/)[0];
      if (name === 'mermaid') return `<div class="mermaid">${esc(text)}</div>`;
      const html = hljs.getLanguage(name) ? hljs.highlight(text, { language: name }).value : esc(text);
      return `<div class="code"><div class="code-bar"><span>${esc(name || 'metin')}</span></div><pre><code>${html}</code></pre></div>`;
    },
  },
});

const CALLOUTS = { NOTE: 'Not', TIP: 'İpucu', IMPORTANT: 'Önemli', WARNING: 'Uyarı', CAUTION: 'Dikkat' };

function renderInto(box, source, slug) {
  let html;
  try { html = marked.parse(source); }
  catch (e) { html = `<p class="error">${esc(e.message)}</p>`; }
  // Bütün çıktı temizlenir: içe aktarılan .md dosyaları güvenilmeyen HTML içerebilir.
  const frag = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select'],
  });

  const seen = new Set();
  const toc = [];
  for (const h of frag.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    if (h.closest('.footnotes')) continue;
    const text = (h.querySelector('annotation') ? withoutMath(h) : h.textContent).trim();
    const base = slugify(text);
    let id = base;
    for (let i = 2; seen.has(id); i++) id = `${base}-${i}`;
    seen.add(id);
    h.id = 'b-' + id;
    toc.push({ id, text, level: +h.tagName[1] });
    if (slug) {
      const a = Object.assign(document.createElement('a'), { className: 'anchor', textContent: '#' });
      a.href = `#/s/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
      a.setAttribute('aria-label', `"${text}" bölümünün bağlantısı`);
      h.append(a);
    }
  }
  for (const q of frag.querySelectorAll('blockquote')) {
    const p = q.firstElementChild, first = p?.firstChild;
    const m = first?.nodeType === 3 && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*([^\n]*)\n?/i.exec(first.data);
    if (!m) continue;
    const type = m[1].toUpperCase();
    first.data = first.data.slice(m[0].length);
    if (!p.textContent.trim() && !p.children.length) p.remove();
    const div = document.createElement('div');
    div.className = 'callout ' + type.toLowerCase();
    const title = document.createElement('strong');
    title.textContent = m[2].trim() || CALLOUTS[type];
    div.append(title, ...q.childNodes);
    q.replaceWith(div);
  }
  for (const t of frag.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'table';
    t.replaceWith(wrap);
    wrap.append(t);
  }
  for (const bar of frag.querySelectorAll('.code-bar')) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Kopyala' });
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(bar.parentNode.querySelector('code').textContent); toast('Kod kopyalandı.'); }
      catch { toast('Tarayıcı kopyalamaya izin vermedi.'); }
    };
    bar.append(b);
  }
  for (const a of frag.querySelectorAll('a[href]')) {
    if (/^(https?:)?\/\//i.test(a.getAttribute('href'))) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  }
  box.replaceChildren(frag);
  drawDiagrams(box);
  return toc;
}
function withoutMath(h) {
  const c = h.cloneNode(true);
  c.querySelectorAll('.katex-html').forEach(e => e.remove());
  c.querySelectorAll('.katex').forEach(e => { e.textContent = e.querySelector('annotation')?.textContent || ''; });
  return c.textContent;
}

/* Mermaid büyük olduğundan yalnızca diyagram içeren sayfada yüklenir. */
let mermaidReady, diagramNo = 0;
const diagramCache = new Map();
function loadMermaid() {
  return mermaidReady ||= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'lib/mermaid.min.js';
    s.onload = ok;
    s.onerror = () => { mermaidReady = null; s.remove(); fail(new Error('lib/mermaid.min.js yüklenemedi')); };
    document.head.append(s);
  });
}
async function drawDiagrams(box) {
  for (const el of box.querySelectorAll('.mermaid')) {
    const source = el.textContent, dark = document.documentElement.dataset.theme === 'dark';
    const key = dark + source;
    if (!diagramCache.has(key)) {
      try {
        await loadMermaid();
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: dark ? 'dark' : 'neutral' });
        const { svg } = await mermaid.render('diyagram' + ++diagramNo, source);
        if (diagramCache.size > 100) diagramCache.clear();
        diagramCache.set(key, svg);
      } catch (e) {
        el.innerHTML = `<div class="error">Diyagram çizilemedi: ${esc(e.message || e)}</div>`;
        continue;
      }
    }
    el.innerHTML = diagramCache.get(key);
  }
}

/* ---------- Kenar çubuğu ---------- */
let current = null;
function drawNav() {
  const q = searchBox.value.trim().toLocaleLowerCase('tr');
  let html = '';
  for (const p of allPages()) {
    let snippet = '';
    if (q) {
      const i = p.content.toLocaleLowerCase('tr').indexOf(q);
      if (i < 0 && !p.title.toLocaleLowerCase('tr').includes(q)) continue;
      if (i >= 0) snippet = `<small>…${esc(p.content.slice(Math.max(0, i - 25), i + q.length + 45).replace(/\s+/g, ' '))}…</small>`;
    }
    html += `<a href="#/s/${encodeURIComponent(p.slug)}"${p.slug === current ? ' aria-current="page"' : ''}><span${p.slug in local ? ' class="draft"' : ''}>${esc(p.title)}</span>${snippet}</a>`;
  }
  nav.innerHTML = html || `<p>${q ? 'Eşleşen sayfa yok.' : 'Henüz sayfa yok.'}</p>`;
  const n = Object.keys(local).length;
  $('pending').hidden = !n;
  $('pending').textContent = `${n} değişiklik yalnızca bu tarayıcıda. Yayımlamak için dosyayı indirip depodaki pages.js ile değiştirin.`;
}
function toggleMenu(open) {
  side.classList.toggle('open', open);
  $('menu').setAttribute('aria-expanded', String(open));
}

/* ---------- Görünümler ---------- */
function showPage(slug, section) {
  const p = getPage(slug);
  current = slug;
  if (!p) {
    document.title = 'Sayfa bulunamadı · Wiki';
    main.innerHTML = `<div class="view"><article><div class="page-head"><h1>Sayfa bulunamadı</h1></div>
      <p>“${esc(slug)}” adında bir sayfa yok.</p><a class="btn primary" href="#/yeni/${encodeURIComponent(slug === HOME ? 'Ana Sayfa' : slug)}">Bu sayfayı oluştur</a></article></div>`;
    return;
  }
  document.title = p.title + ' · Wiki';
  const date = new Date(p.updated);
  main.innerHTML = `<div class="view"><article>
    <div class="page-head"><div><h1>${esc(p.title)}</h1>${isNaN(date) ? '' : `<p>Son düzenleme: ${date.toLocaleString('tr-TR', { dateStyle: 'long', timeStyle: 'short' })}</p>`}</div>
      <div class="actions"><a class="btn" href="#/duzenle/${encodeURIComponent(slug)}">Düzenle</a><button data-a="md">.md indir</button><button data-a="del" class="danger">Sil</button></div></div>
    <div class="md"></div></article><nav class="toc" aria-label="İçindekiler"></nav></div>`;
  const article = main.querySelector('article'), body = main.querySelector('.md');

  if (slug in local && published[slug]) {
    const changed = p.base !== published[slug].updated;
    const n = document.createElement('div');
    n.className = 'notice';
    n.innerHTML = `<span>${changed ? 'Yayındaki sürüm siz düzenledikten sonra değişti; burada kendi sürümünüzü görüyorsunuz.' : 'Bu sayfanın yerel, yayımlanmamış bir sürümünü görüyorsunuz.'}</span><button>Yayındakine dön</button>`;
    n.querySelector('button').onclick = () => {
      if (confirm('Bu sayfadaki yerel değişiklikler silinsin mi?') && commitLocal({ [slug]: { ...published[slug] } })) showPage(slug);
    };
    body.before(n);
  }
  const toc = renderInto(body, p.content, slug).filter(h => h.level <= 3);
  if (toc.length > 1) {
    main.querySelector('.toc').innerHTML = '<strong>Bu sayfada</strong>' + toc.map(h =>
      `<a class="l${h.level}" href="#/s/${encodeURIComponent(slug)}/${encodeURIComponent(h.id)}">${esc(h.text)}</a>`).join('');
  }
  const back = allPages().filter(o => o.slug !== slug &&
    [...o.content.matchAll(/\[\[([^\[\]|\n]+)/g)].some(m => findPage(m[1].replace(/\\$/, '')) === slug));
  if (back.length) {
    article.insertAdjacentHTML('beforeend', `<div class="back">Buraya bağlanan sayfalar: ${back.map(o => `<a href="#/s/${encodeURIComponent(o.slug)}">${esc(o.title)}</a>`).join('')}</div>`);
  }
  main.querySelector('[data-a=md]').onclick = () => download(slug + '.md', p.content, 'text/markdown');
  main.querySelector('[data-a=del]').onclick = () => {
    if (confirm(`“${p.title}” sayfası silinsin mi?`) && commitLocal({ [slug]: null })) { toast('Sayfa silindi.'); location.hash = '#/'; route(); }
  };
  const target = section && document.getElementById('b-' + section);
  if (target) target.scrollIntoView(); else scrollTo(0, 0);
}

const TOOLS = [
  ['Başlık', 'Başlık', t => t.lines('## ')],
  ['<b>K</b>', 'Kalın (Ctrl+B)', t => t.wrap('**', '**', 'kalın')],
  ['<i>İ</i>', 'İtalik (Ctrl+I)', t => t.wrap('*', '*', 'italik')],
  ['<s>Ü</s>', 'Üstü çizili', t => t.wrap('~~', '~~', 'metin')],
  ['Vurgu', 'Vurgula', t => t.wrap('==', '==', 'vurgu')],
  ['Bağlantı', 'Bağlantı (Ctrl+K)', t => t.wrap('[', '](https://)', 'metin')],
  ['[[Sayfa]]', 'Wiki bağlantısı', t => t.wrap('[[', ']]', 'Sayfa adı')],
  ['Görsel', 'Görsel', t => t.wrap('![', '](https://)', 'açıklama')],
  ['Liste', 'Madde listesi', t => t.lines('- ')],
  ['Görev', 'Görev listesi', t => t.lines('- [ ] ')],
  ['Alıntı', 'Alıntı', t => t.lines('> ')],
  ['Kod', 'Kod bloğu', t => t.block('```js\n', '\n```', 'kod')],
  ['Tablo', 'Tablo', t => t.block('', '', '| Sütun | Sütun |\n| --- | --- |\n| Hücre | Hücre |')],
  ['Kutu', 'Bilgi kutusu', t => t.block('> [!NOTE]\n> ', '', 'Bilgi metni')],
  ['Formül', 'Matematik formülü', t => t.block('$$\n', '\n$$', 'E = mc^2')],
  ['Diyagram', 'Mermaid diyagramı', t => t.block('```mermaid\n', '\n```', 'graph LR\n  A[Başla] --> B[Bitir]')],
];
function textTools(ta) {
  const put = (from, to, text, selFrom, selTo) => {
    ta.focus();
    ta.setSelectionRange(from, to);
    // execCommand eski olsa da Ctrl+Z geçmişini koruyan tek yol.
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, from, to, 'end');
      ta.dispatchEvent(new Event('input'));
    }
    ta.setSelectionRange(selFrom, selTo);
  };
  const t = {
    wrap(a, b, sample) {
      const s = ta.selectionStart, e = ta.selectionEnd, text = ta.value.slice(s, e) || sample;
      put(s, e, a + text + b, s + a.length, s + a.length + text.length);
    },
    lines(prefix) {
      const s = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1, e = ta.selectionEnd;
      const text = ta.value.slice(s, e).split('\n').map(l => prefix + l).join('\n');
      put(s, e, text, s + text.length, s + text.length);
    },
    block(a, b, sample) {
      const s = ta.selectionStart, e = ta.selectionEnd, before = ta.value.slice(0, s);
      const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      const text = ta.value.slice(s, e) || sample, start = s + lead.length + a.length;
      put(s, e, lead + a + text + b + '\n', start, start + text.length);
    },
    insert(text) { const s = ta.selectionStart; put(s, ta.selectionEnd, text, s + text.length, s + text.length); },
  };
  return t;
}

function showEditor(slug, newTitle = '') {
  const p = slug ? getPage(slug) : { title: newTitle, content: '' };
  if (!p) return showPage(slug);
  current = slug;
  document.title = (slug ? 'Düzenle: ' + p.title : 'Yeni sayfa') + ' · Wiki';
  main.innerHTML = `<form class="editor">
    <div class="edit-head"><input id="title" aria-label="Sayfa başlığı" placeholder="Sayfa başlığı" required autocomplete="off">
      <div class="actions"><button type="button" class="tabs" aria-pressed="false">Önizleme</button><a class="btn" href="${slug ? '#/s/' + encodeURIComponent(slug) : '#/'}">Vazgeç</a><button class="primary" title="Ctrl+S">Kaydet</button></div></div>
    <div class="tools" role="toolbar" aria-label="Biçimlendirme">${TOOLS.map((t, i) => `<button type="button" data-i="${i}" title="${t[1]}" aria-label="${t[1]}">${t[0]}</button>`).join('')}</div>
    <div class="panes"><textarea aria-label="Markdown metni" spellcheck="false" placeholder="Markdown yazın…"></textarea><div class="md" aria-label="Önizleme"></div></div></form>`;
  const form = main.querySelector('form'), title = $('title'), ta = main.querySelector('textarea'), out = main.querySelector('.md');
  title.value = p.title;
  ta.value = p.content;
  const initialTitle = title.value, initial = ta.value; // textarea satır sonlarını normalleştirir
  const tools = textTools(ta);
  editor = { dirty: () => title.value !== initialTitle || ta.value !== initial };

  let timer;
  ta.oninput = () => { clearTimeout(timer); timer = setTimeout(() => renderInto(out, ta.value), 180); };
  renderInto(out, ta.value);
  ta.onscroll = () => {
    const room = ta.scrollHeight - ta.clientHeight;
    if (room > 0) out.scrollTop = ta.scrollTop / room * (out.scrollHeight - out.clientHeight);
  };
  main.querySelector('.tools').onclick = e => {
    const b = e.target.closest('button');
    if (b) { form.classList.remove('preview'); tab.setAttribute('aria-pressed', 'false'); TOOLS[b.dataset.i][2](tools); }
  };
  const tab = main.querySelector('.tabs');
  tab.onclick = () => tab.setAttribute('aria-pressed', String(form.classList.toggle('preview')));
  form.onkeydown = e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); form.requestSubmit(); }
    const tool = e.target === ta && { b: 1, i: 2, k: 5 }[k];
    if (tool) { e.preventDefault(); TOOLS[tool][2](tools); }
  };
  ta.onkeydown = e => {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.isComposing || ta.selectionStart !== ta.selectionEnd) return;
    const s = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1, line = ta.value.slice(s, ta.selectionStart);
    const m = /^(\s*)([-*+]|(\d+)\.)( \[[ xX]\])? /.exec(line);
    if (!m) return;
    e.preventDefault();
    if (line === m[0]) { ta.setSelectionRange(s, ta.selectionStart); tools.insert('\n'); return; }
    tools.insert(`\n${m[1]}${m[3] ? +m[3] + 1 + '.' : m[2]}${m[4] ? ' [ ]' : ''} `);
  };
  form.onsubmit = e => {
    e.preventDefault();
    const name = title.value.trim();
    if (!name) { title.value = ''; title.reportValidity(); return; }
    const id = slug || freeSlug(name);
    if (!store(id, name, ta.value)) return;
    editor = null;
    toast('Kaydedildi (bu tarayıcıda).');
    location.hash = '#/s/' + encodeURIComponent(id);
  };
  (p.title ? ta : title).focus();
  ta.setSelectionRange(0, 0);
  scrollTo(0, 0);
}

/* ---------- Yönlendirme ---------- */
let lastHash = location.hash;
function route() {
  if (editor) {
    if (location.hash === lastHash) return;
    if (editor.dirty() && !confirm('Kaydedilmemiş değişiklikler kaybolacak. Çıkılsın mı?')) {
      history.replaceState(null, '', lastHash || '#/');
      return;
    }
  }
  editor = null;
  lastHash = location.hash;
  let parts;
  try { parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); } catch { parts = ['']; }
  const [view, arg, section] = parts;
  if (view === 'yeni') showEditor(null, arg || '');
  else if (view === 'duzenle' && arg) showEditor(arg);
  else showPage(view === 's' && arg ? arg : HOME, section);
  drawNav();
  toggleMenu(false);
}

/* ---------- Dosyalar ---------- */
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('export').onclick = () => {
  const out = {};
  for (const { slug, title, content, updated } of allPages()) out[slug] = { title, updated, content };
  download('pages.js', 'window.WIKI_PAGES = ' + JSON.stringify(out, null, 2) + ';\n', 'text/javascript');
  toast('pages.js indirildi. Depodaki wiki/pages.js ile değiştirin.');
};
$('import').onclick = () => $('file').click();
$('file').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  let last, count = 0;
  for (const f of files) {
    const text = (await f.text()).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const h1 = /^\s*# +(.+?)(?: +#+)?[ \t]*(?:\n+|$)/.exec(text);
    const title = h1 ? h1[1] : f.name.replace(/\.[^.]+$/, '');
    const slug = freeSlug(title);
    if (!store(slug, title, h1 ? text.slice(h1[0].length) : text)) break;
    last = slug;
    count++;
  }
  if (count) { toast(`${count} sayfa içe aktarıldı.`); location.hash = '#/s/' + encodeURIComponent(last); }
};

/* ---------- Genel olaylar ---------- */
let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 3500);
}
$('theme').onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('wiki-tema', root.dataset.theme); } catch { /* yalnızca bu oturum */ }
  if (!editor) route();
  else main.querySelector('textarea').dispatchEvent(new Event('input'));
};
$('menu').onclick = () => toggleMenu(!side.classList.contains('open'));
searchBox.oninput = drawNav;
main.addEventListener('click', e => {
  toggleMenu(false);
  // Dipnot gibi sayfa içi bağlantılar adres yönlendirmesine karışmasın.
  const a = e.target.closest('.md a[href^="#"]');
  if (!a || a.getAttribute('href').startsWith('#/')) return;
  e.preventDefault();
  let id = a.getAttribute('href').slice(1);
  try { id = decodeURIComponent(id); } catch { /* olduğu gibi kullan */ }
  const box = a.closest('.md');
  [...box.querySelectorAll('[id]')].find(el => el.id === id || el.id === 'b-' + id)?.scrollIntoView({ block: 'center' });
});
addEventListener('hashchange', route);
addEventListener('beforeunload', e => { if (editor?.dirty()) e.preventDefault(); });
// Başka sekmede yapılan kayıtları gör; yoksa bu sekmenin kaydı onları ezer.
addEventListener('storage', e => {
  if (e.key !== KEY) return;
  try { local = Object.assign(Object.create(null), JSON.parse(e.newValue || '{}')); } catch { return; }
  if (editor) drawNav(); else route();
});
commitLocal({}); // yayımlanmış değişiklikleri yerelden temizle
route();
