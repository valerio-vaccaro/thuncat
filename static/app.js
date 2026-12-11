'use strict';

/* ---------- utilità ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euro = n => n == null ? '?' :new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(Number(n));
const dataIt = s => s ? new Date(s + 'T00:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const oggi = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const orDefault = (v, fallback) => (v === undefined ? fallback : (v ?? ''));
const plur = (n, uno, molti) => `${n} ${n === 1 ? uno : molti}`;
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const misureTesto = it => {
  const parti = [];
  const dim = [it.height_cm, it.width_cm, it.depth_cm];
  if (dim.some(x => x != null)) {
    parti.push(`${dim.map(x => x == null ? '–' : x.toLocaleString('it-IT', { maximumFractionDigits: 2 })).join(' × ')} cm`);
  }
  if (it.weight_g != null) {
    parti.push(it.weight_g >= 1000
      ? `${(it.weight_g / 1000).toLocaleString('it-IT', { maximumFractionDigits: 3 })} kg`
      : `${it.weight_g.toLocaleString('it-IT', { maximumFractionDigits: 1 })} g`);
  }
  return parti.join(' · ');
};
// Miniatura leggera di una foto (per liste e griglie); la foto intera resta per dettaglio, zoom e modifica.
const mini = url => url ? `${url}${url.includes('?') ? '&' : '?'}m=1` : url;
const dataOra = s => s ? new Date(s.replace(' ', 'T')).toLocaleString('it-IT', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

const ICON = {
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4a6 6 0 104.5 10l5 5 1.4-1.4-5-5A6 6 0 0010 4zm0 2a4 4 0 110 8 4 4 0 010-8z"/></svg>',
};

/* ---------- API ---------- */
const PAGINE_ACCESSO = /^#\/(accedi|registrati)/;
async function api(path, options = {}) {
  const res = await fetch(path, options);
  const body = res.status === 204 ? null : await res.json().catch(() => ({}));
  // Sessione assente o scaduta: torna alla schermata di accesso.
  if (res.status === 401 && !PAGINE_ACCESSO.test(location.hash)) {
    state.user = null;
    location.hash = '#/accedi';
  }
  if (!res.ok) throw new Error(body?.error || `Errore ${res.status}`);
  return body;
}

/* ---------- stato ---------- */
const state = {
  q: '',
  coll: null,           // filtro rapido per collezione (null = tutte, '' = senza collezione)
  colore: null,         // filtro rapido per colore (null = tutti, '' = senza colore)
  nome: null,           // filtro rapido per nome (null = tutti)
  brand: null,          // filtro rapido per brand (null = tutti)
  tags: [],             // filtro per etichette: nomi in minuscolo (vuoto = nessun filtro)
  tagModo: 'any',       // 'any' = almeno una delle etichette scelte, 'all' = tutte
  tagsModulo: [],       // etichette del pezzo nel modulo di modifica
  pannello: null,       // pannello filtri aperto: 'brand' | 'coll' | 'colore' | 'nome' | null
  ultimaLista: null,    // hash della vista elenco da cui si è aperto un pezzo
  scrollLista: null,    // { hash, y }: posizione di scorrimento da ripristinare al ritorno
  suggestions: null,
  photos: [],           // foto del pezzo in modifica, nell'ordine scelto: { id, url } se salvata, { blob } se nuova
  removedPhotoIds: [],  // id delle foto da eliminare al salvataggio
  previewUrls: [],
  pagina: 1,            // pagina della collezione/archivio
  firmaPagina: '',      // vista e filtri a cui si riferisce `pagina`: se cambiano si torna alla prima
};

// Pezzi per pagina nella collezione: scelta ricordata nel browser (0 = tutti).
const PER_PAGINA_SCELTE = [25, 50, 100, 200, 0];
let perPagina = 100;
try {
  const v = Number(localStorage.getItem('perPagina'));
  if (localStorage.getItem('perPagina') !== null && PER_PAGINA_SCELTE.includes(v)) perPagina = v;
} catch { /* ignora */ }

// I filtri dell'elenco restano salvati per la sessione del browser.
const CHIAVI_FILTRI = ['q', 'brand', 'coll', 'colore', 'nome', 'tags', 'tagModo'];
try { Object.assign(state, JSON.parse(sessionStorage.getItem('filtri') || '{}')); } catch { /* ignora */ }
if (!Array.isArray(state.tags)) state.tags = [];
const salvaFiltri = () => {
  try { sessionStorage.setItem('filtri', JSON.stringify(Object.fromEntries(CHIAVI_FILTRI.map(k => [k, state[k]])))); } catch { /* ignora */ }
};

function revokePreviews() {
  state.previewUrls.forEach(URL.revokeObjectURL);
  state.previewUrls = [];
}

/* ---------- etichette ---------- */
const chiaveTag = nome => nome.trim().toLocaleLowerCase('it');
const tagHtml = (t, extra = '') => `<span class="tag" style="--tag:${esc(t.colour)}"${extra}>${esc(t.name)}</span>`;
// Etichette in fondo alla foto: le prime `max`, poi «+N».
const tagsFoto = (tags, max = 4) => !tags?.length ? '' : tags.slice(0, max).map(t => tagHtml(t)).join('')
  + (tags.length > max ? `<span class="tag tag-more" title="${esc(tags.slice(max).map(t => t.name).join(', '))}">+${tags.length - max}</span>` : '');

/* ---------- avvisi ---------- */
function toast(msg, tipo = 'ok') {
  const t = document.createElement('div');
  t.className = `toast ${tipo}`;
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.classList.add('out'), 2200);
  setTimeout(() => t.remove(), 2600);
}

function render(html) {
  $('#app').innerHTML = html;
  window.scrollTo({ top: 0 });
}

/* ---------- ridimensionamento foto prima dell'upload ---------- */
async function ridimensiona(file, max = 1600) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { return file; }
  const scala = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scala);
  c.height = Math.round(bmp.height * scala);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise(res => c.toBlob(b => res(b || file), 'image/jpeg', 0.85));
}

/* ---------- router (hash) ---------- */
async function route() {
  revokePreviews();
  const [a, b] = location.hash.replace(/^#\/?/, '').split('/');

  if (!state.user) {
    try { state.user = await api('/api/me'); } catch { state.user = null; }
  }
  if (!state.user) {
    setChrome(false);
    if (a === 'accedi' || a === 'registrati') return renderAuth(a);
    location.hash = '#/accedi';
    return;
  }
  if (a === 'accedi' || a === 'registrati') {
    location.hash = '#/pezzi/collezione';
    return;
  }
  setChrome(true);
  // Le viste elenco (schede, tabella, riepilogo) sono la destinazione di "Indietro".
  if (!a || a === 'pezzi' || a === 'tabella' || a === 'riepilogo') state.ultimaLista = location.hash || '#/pezzi/collezione';

  const navKey = (a === 'pacchi' || a === 'pacco') ? 'pacchi' : a === 'riepilogo' ? 'riepilogo' : (a === 'pezzi' && b === 'archivio') ? 'archivio' : (a === 'pezzi' || !a) ? 'collezione' : null;
  document.querySelectorAll('.nav a').forEach(el => el.classList.toggle('on', el.dataset.r === navKey));

  try {
    if (!a || a === 'pezzi') return await lista(b === 'archivio' ? 'archive' : 'collection');
    if (a === 'riepilogo') return await riepilogo();
    if (a === 'pacchi') return await listaPacchi();
    if (a === 'pacco' && b) return await moduloPacco(b.startsWith('nuovo') ? null : b);
    if (a === 'tabella') return await tabella(b === 'archivio' ? 'archive' : 'collection');
    if (a === 'pezzo' && b) return await dettaglio(b);
    if (a === 'nuovo') return await moduloPezzo(null);
    if (a === 'modifica' && b) return await moduloPezzo(b);
    location.hash = '#/pezzi/collezione';
  } catch (err) {
    render(`<div class="empty"><span class="big">⚠️</span>${esc(err.message)}</div>`);
  }
}

/* ---------- elenco ---------- */
let cercaTimer;

async function lista(filtro) {
  const titolo = filtro === 'archive' ? 'Archivio' : 'Collezione';
  const sottotitolo = filtro === 'archive' ? 'Pezzi venduti e prenotati' : 'Pezzi in collezione';
  render(`
    <header class="page-head">
      <div>
        <p class="eyebrow">${sottotitolo}</p>
        <h1>${titolo}</h1>
      </div>
      <div class="head-side">
        <a class="btn soft small solo-pc" href="#/tabella/${filtro === 'archive' ? 'archivio' : 'collezione'}">Vista tabella</a>
        <p id="conteggio" class="muted small"></p>
      </div>
    </header>
    <div class="search combo">${ICON.search}
      <input id="cerca" type="search" placeholder="Cerca per nome, brand, colore, collezione…" autocomplete="off"
        role="combobox" aria-autocomplete="list" aria-controls="cerca-sugg" aria-expanded="false" value="${esc(state.q)}">
      <ul id="cerca-sugg" class="combo-list" role="listbox" hidden></ul>
    </div>
    <div id="filtri-bar" class="filtri-bar" role="toolbar" aria-label="Filtri"></div>
    <div id="filtro-pannello" class="filtro-pannello" hidden></div>
    <div id="griglia" class="grid"><div class="loading">Caricamento…</div></div>
    <nav id="paginazione" class="paginazione" aria-label="Pagine"></nav>`);

  $('#paginazione').addEventListener('click', e => {
    const b = e.target.closest('[data-pagina]');
    if (!b || b.disabled) return;
    state.pagina = Number(b.dataset.pagina);
    mostraLista(filtro);
    $('#griglia').scrollIntoView({ block: 'start' });
  });
  $('#paginazione').addEventListener('change', e => {
    if (!e.target.matches('#per-pagina')) return;
    perPagina = Number(e.target.value);
    try { localStorage.setItem('perPagina', String(perPagina)); } catch { /* ignora */ }
    state.pagina = 1;
    mostraLista(filtro);
  });
  $('#cerca').addEventListener('input', e => {
    state.q = e.target.value;
    salvaFiltri();
    clearTimeout(cercaTimer);
    cercaTimer = setTimeout(() => caricaLista(filtro), 220);
  });
  suggerimentiRicerca(filtro);
  $('#filtri-bar').addEventListener('click', e => {
    const x = e.target.closest('[data-togli]');
    if (x) {
      if (x.dataset.togli === 'tags') state.tags = []; else state[x.dataset.togli] = null;
    } else if (e.target.closest('[data-azzera]')) {
      state.brand = state.coll = state.colore = state.nome = null;
      state.tags = [];
      state.pannello = null;
    } else {
      const b = e.target.closest('[data-apri]');
      if (!b) return;
      state.pannello = state.pannello === b.dataset.apri ? null : b.dataset.apri;
    }
    salvaFiltri();
    mostraLista(filtro);
  });
  $('#filtro-pannello').addEventListener('click', e => {
    // Etichette: selezione multipla, il pannello resta aperto.
    const t = e.target.closest('[data-tag]');
    const modo = e.target.closest('[data-modo]');
    if (t || modo) {
      if (modo) state.tagModo = modo.dataset.modo;
      else if (t.dataset.tag === '*') state.tags = [];
      else state.tags = state.tags.includes(t.dataset.tag) ? state.tags.filter(x => x !== t.dataset.tag) : [...state.tags, t.dataset.tag];
      salvaFiltri();
      mostraLista(filtro);
      return;
    }
    const b = e.target.closest('[data-val]');
    if (!b) return;
    state[state.pannello] = b.dataset.val === '*' ? null : b.dataset.val;
    state.pannello = null;  // scelta fatta: il pannello si chiude
    salvaFiltri();
    mostraLista(filtro);
  });
  // Ricerca dentro il pannello, utile quando le voci sono tante (es. i nomi).
  $('#filtro-pannello').addEventListener('input', e => {
    if (!e.target.matches('.pannello-cerca')) return;
    const q = e.target.value.trim().toLocaleLowerCase('it');
    const wrap = e.currentTarget.querySelector('.chips-wrap');
    const chips = [...wrap.querySelectorAll('.chip[data-val]')];
    chips.forEach(c => { c.hidden = c.dataset.val !== '*' && !!q && !c.dataset.label.includes(q); });
    // Prima le voci che iniziano con il testo, poi le altre; a parità vale l'ordine per frequenza.
    const peso = c => (c.dataset.val === '*' ? -1 : !q ? 0 : pertinenza(c.dataset.label, q));
    chips.sort((a, b) => peso(a) - peso(b) || a.dataset.ord - b.dataset.ord).forEach(c => wrap.append(c));
  });
  // Ricorda da dove si apre un pezzo, per il bottone "Indietro" del dettaglio.
  $('#griglia').addEventListener('click', e => {
    if (e.target.closest('a.card')) state.scrollLista = { hash: location.hash, y: window.scrollY };
  });
  const scroll = state.scrollLista?.hash === location.hash ? state.scrollLista.y : 0;
  await caricaLista(filtro);
  if (scroll) window.scrollTo({ top: scroll });
  state.scrollLista = null;
}

let ultimiPezzi = [];

async function caricaLista(filtro) {
  const q = encodeURIComponent(state.q.trim());
  ultimiPezzi = await api(`/api/items?filter=${filtro}&q=${q}`);
  mostraLista(filtro);
}

// Chiavi dei filtri rapidi: la collezione esatta, il colore senza distinguere maiuscole.
const chiaveColl = it => (it.collection || '').trim();
const chiaveBrand = it => (it.brand || '').trim().toLocaleLowerCase('it');
const chiaveColore = it => (it.colour || '').trim().toLocaleLowerCase('it');
const chiaveNome = it => (it.name || '').trim().toLocaleLowerCase('it');

const FILTRI_RAPIDI = {
  brand: { titolo: 'Brand', chiave: chiaveBrand, etichetta: it => it.brand.trim(), tutti: 'Tutti i brand', vuoto: 'Senza brand' },
  coll: { titolo: 'Collezione', chiave: chiaveColl, etichetta: it => it.collection.trim(), tutti: 'Tutte le collezioni', vuoto: 'Senza collezione' },
  colore: { titolo: 'Colore', chiave: chiaveColore, etichetta: it => it.colour.trim(), tutti: 'Tutti i colori', vuoto: 'Senza colore' },
  nome: { titolo: 'Nome', chiave: chiaveNome, etichetta: it => it.name.trim(), tutti: 'Tutti i nomi', vuoto: 'Senza nome' },
};

// Voci di un filtro con il numero di pezzi, ordinate (le vuote in fondo).
function vociFiltro(pezzi, f, selezionato) {
  const voci = new Map();  // chiave -> { label, n }
  for (const it of pezzi) {
    const k = f.chiave(it);
    const v = voci.get(k) || { label: k === '' ? f.vuoto : f.etichetta(it), n: 0 };
    v.n++;
    voci.set(k, v);
  }
  if (selezionato != null && !voci.has(selezionato)) voci.set(selezionato, { label: selezionato || f.vuoto, n: 0 });
  // Dalla più frequente; le vuote in fondo.
  return [...voci].sort(([a, va], [b, vb]) => (a === '') - (b === '') || vb.n - va.n || a.localeCompare(b, 'it'));
}

// 0 = inizia con il testo, 1 = una parola inizia con il testo, 2 = lo contiene, 3 = no.
function pertinenza(valore, q) {
  const v = valore.toLocaleLowerCase('it');
  if (v.startsWith(q)) return 0;
  if (v.split(/[\s\-'’/.,]+/).some(w => w.startsWith(q))) return 1;
  return v.includes(q) ? 2 : 3;
}

/* Suggerimenti nella ricerca delle schede: i valori più probabili di nome, brand,
   collezione e colore. Sceglierne uno attiva il filtro rapido corrispondente. */
const CAMPI_RICERCA = [
  { campo: 'name', filtro: 'nome', titolo: 'Nome', chiave: v => v.trim().toLocaleLowerCase('it') },
  { campo: 'brand', filtro: 'brand', titolo: 'Brand', chiave: v => v.trim().toLocaleLowerCase('it') },
  { campo: 'collection', filtro: 'coll', titolo: 'Collezione', chiave: v => v.trim() },
  { campo: 'colour', filtro: 'colore', titolo: 'Colore', chiave: v => v.trim().toLocaleLowerCase('it') },
];
function suggerimentiRicerca(filtro) {
  const input = $('#cerca'), list = $('#cerca-sugg');
  let items = [], active = -1;
  const chiudi = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const mostra = () => {
    const q = input.value.trim().toLocaleLowerCase('it');
    const tutti = [];
    for (const c of CAMPI_RICERCA) {
      for (const x of state.suggestions?.ranked?.[c.campo] ?? []) {
        const p = q ? pertinenza(x.value, q) : 0;
        if (p < 3 && state[c.filtro] !== c.chiave(x.value)) tutti.push({ ...c, value: x.value, count: x.count, p });
      }
    }
    // Più pertinenti, poi più frequenti, poi più corti.
    tutti.sort((a, b) => a.p - b.p || b.count - a.count || a.value.length - b.value.length);
    items = tutti.slice(0, q ? 8 : 6);
    active = -1;
    list.innerHTML = (q ? '' : '<li class="combo-head" aria-hidden="true">Più frequenti</li>') + items.map((x, i) =>
      `<li role="option" id="cs-${i}" data-i="${i}"><span><span class="combo-tag">${x.titolo}</span>${esc(x.value)}</span><span class="cnt">×${x.count}</span></li>`).join('');
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!list.hidden));
  };
  const scegli = i => {
    const x = items[i];
    if (!x) return;
    state[x.filtro] = x.chiave(x.value);
    state.q = '';
    input.value = '';
    salvaFiltri();
    chiudi();
    input.blur();
    caricaLista(filtro);
  };
  const evidenzia = () => {
    list.querySelectorAll('li[data-i]').forEach((li, i) => li.classList.toggle('active', i === active));
    if (active >= 0) input.setAttribute('aria-activedescendant', `cs-${active}`); else input.removeAttribute('aria-activedescendant');
  };
  input.addEventListener('focus', mostra);
  input.addEventListener('input', mostra);
  input.addEventListener('blur', chiudi);
  input.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); evidenzia(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, -1); evidenzia(); }
    else if (e.key === 'Enter') { if (active >= 0) { e.preventDefault(); scegli(active); } else chiudi(); }
    else if (e.key === 'Escape') chiudi();
  });
  list.addEventListener('mousedown', e => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    e.preventDefault();
    scegli(Number(li.dataset.i));
  });
  // I suggerimenti vengono da tutti i pezzi; si aggiornano a ogni apertura dell'elenco.
  api('/api/suggestions').then(sugg => { state.suggestions = sugg; if (document.activeElement === input) mostra(); }).catch(() => {});
}

function mostraLista(filtro) {
  const griglia = $('#griglia');
  if (!griglia) return;
  const passaTag = it => {
    if (!state.tags.length) return true;
    const suoi = new Set((it.tags || []).map(t => chiaveTag(t.name)));
    return state.tagModo === 'all' ? state.tags.every(k => suoi.has(k)) : state.tags.some(k => suoi.has(k));
  };
  const passa = (it, salta) => (salta === 'tags' || passaTag(it)) && Object.entries(FILTRI_RAPIDI)
    .every(([k, f]) => k === salta || state[k] == null || f.chiave(it) === state[k]);

  // Etichette presenti nei pezzi (con gli altri filtri applicati), dalla più usata.
  const vociTag = new Map();  // chiave -> { name, colour, n }
  for (const it of ultimiPezzi.filter(x => passa(x, 'tags'))) {
    for (const t of it.tags || []) {
      const v = vociTag.get(chiaveTag(t.name)) || { name: t.name, colour: t.colour, n: 0 };
      v.n++;
      vociTag.set(chiaveTag(t.name), v);
    }
  }
  for (const k of state.tags) {  // una scelta resta visibile anche se ora non ha pezzi
    if (!vociTag.has(k)) {
      const nota = state.suggestions?.tags?.find(t => chiaveTag(t.name) === k);
      vociTag.set(k, { name: nota?.name ?? k, colour: nota?.colour ?? '#7e6d5f', n: 0 });
    }
  }
  const tagOrdinati = [...vociTag].sort(([a, va], [b, vb]) => vb.n - va.n || a.localeCompare(b, 'it'));

  // Barra: un bottone per filtro; se attivo mostra il valore scelto e la ✕ per toglierlo.
  const voci = {};
  for (const [k, f] of Object.entries(FILTRI_RAPIDI)) {
    voci[k] = vociFiltro(ultimiPezzi.filter(it => passa(it, k)), f, state[k]);  // conta sugli altri filtri
  }
  const attivi = Object.keys(FILTRI_RAPIDI).filter(k => state[k] != null);
  if (state.tags.length) attivi.push('tags');
  const apertoTag = state.pannello === 'tags';
  const bottoneTag = !state.tags.length
    ? (vociTag.size ? `<button type="button" class="filtro-btn ${apertoTag ? 'aperto' : ''}" data-apri="tags" aria-expanded="${apertoTag}">
        Etichette <span class="caret" aria-hidden="true">▾</span></button>` : '')
    : `<span class="filtro-btn attivo ${apertoTag ? 'aperto' : ''}">
      <button type="button" data-apri="tags" aria-expanded="${apertoTag}"><span class="muted-on">Etichette${state.tags.length > 1 ? (state.tagModo === 'all' ? ' (tutte)' : ' (almeno una)') : ''}:</span>
        ${state.tags.map(k => esc(vociTag.get(k)?.name ?? k)).join(', ')}</button>
      <button type="button" class="togli" data-togli="tags" aria-label="Togli filtro etichette">✕</button>
    </span>`;
  $('#filtri-bar').innerHTML = bottoneTag + Object.entries(FILTRI_RAPIDI).map(([k, f]) => {
    const aperto = state.pannello === k;
    if (state[k] == null) {
      return `<button type="button" class="filtro-btn ${aperto ? 'aperto' : ''}" data-apri="${k}" aria-expanded="${aperto}">
        ${f.titolo} <span class="caret" aria-hidden="true">▾</span></button>`;
    }
    const label = voci[k].find(([c]) => c === state[k])?.[1].label ?? state[k];
    return `<span class="filtro-btn attivo ${aperto ? 'aperto' : ''}">
      <button type="button" data-apri="${k}" aria-expanded="${aperto}"><span class="muted-on">${f.titolo}:</span> ${esc(label)}</button>
      <button type="button" class="togli" data-togli="${k}" aria-label="Togli filtro ${f.titolo.toLowerCase()}">✕</button>
    </span>`;
  }).join('') + (attivi.length > 1 ? '<button type="button" class="filtro-azzera" data-azzera>Azzera</button>' : '');

  // Pannello del filtro aperto: le voci vanno a capo, con ricerca se sono tante.
  const pannello = $('#filtro-pannello');
  const k = state.pannello;
  if (!k) {
    pannello.hidden = true;
    pannello.innerHTML = '';
  } else if (k === 'tags') {
    let ord = 0;
    const totale = ultimiPezzi.filter(it => passa(it, 'tags')).length;
    pannello.hidden = false;
    pannello.innerHTML = `
      ${vociTag.size > 10 ? '<input type="search" class="pannello-cerca" placeholder="Cerca etichetta…" autocomplete="off" aria-label="Cerca etichetta">' : ''}
      <div class="tag-modo" role="group" aria-label="Come combinare le etichette scelte">
        <span class="muted small">Mostra i pezzi con</span>
        <button type="button" class="chip ${state.tagModo !== 'all' ? 'on' : ''}" data-modo="any" aria-pressed="${state.tagModo !== 'all'}">almeno una</button>
        <button type="button" class="chip ${state.tagModo === 'all' ? 'on' : ''}" data-modo="all" aria-pressed="${state.tagModo === 'all'}">tutte</button>
        <span class="muted small">le etichette scelte</span>
      </div>
      <div class="chips-wrap" role="group" aria-label="Filtra per etichette">
        <button type="button" class="chip ${state.tags.length ? '' : 'on'}" data-tag="*" data-val="*" data-ord="${ord++}" data-label="" aria-pressed="${!state.tags.length}">Tutte le etichette <span class="n">${totale}</span></button>
        ${tagOrdinati.map(([c, v]) => {
          const on = state.tags.includes(c);
          return `<button type="button" class="chip chip-tag ${on ? 'on' : ''}" style="--tag:${esc(v.colour)}" data-tag="${esc(c)}" data-val="${esc(c)}" data-ord="${ord++}" data-label="${esc(c)}" aria-pressed="${on}"><span class="pallino-tag" aria-hidden="true"></span>${esc(v.name)} <span class="n">${v.n}</span></button>`;
        }).join('')}
      </div>`;
  } else {
    const f = FILTRI_RAPIDI[k];
    const totale = ultimiPezzi.filter(it => passa(it, k)).length;
    let ord = 0;
    const chip = (val, label, n, attivo) =>
      `<button type="button" class="chip ${attivo ? 'on' : ''}" data-ord="${ord++}" data-val="${esc(val)}" data-label="${esc(label.toLocaleLowerCase('it'))}" aria-pressed="${attivo}">${esc(label)} <span class="n">${n}</span></button>`;
    pannello.hidden = false;
    pannello.innerHTML = `
      ${voci[k].length > 10 ? `<input type="search" class="pannello-cerca" placeholder="Cerca ${f.titolo.toLowerCase()}…" autocomplete="off" aria-label="Cerca ${f.titolo.toLowerCase()}">` : ''}
      <div class="chips-wrap" role="group" aria-label="Filtra per ${f.titolo.toLowerCase()}">
        ${chip('*', f.tutti, totale, state[k] == null)}
        ${voci[k].map(([c, v]) => chip(c, v.label, v.n, state[k] === c)).join('')}
      </div>`;
  }

  const items = ultimiPezzi.filter(it => passa(it));
  $('#conteggio').textContent = plur(items.length, 'pezzo', 'pezzi');
  // Cambiati vista o filtri: si riparte dalla prima pagina (tornando da un pezzo invece la pagina resta).
  const firma = JSON.stringify([filtro, state.q.trim(), ...CHIAVI_FILTRI.map(k => state[k])]);
  if (firma !== state.firmaPagina) { state.firmaPagina = firma; state.pagina = 1; }
  const pagine = perPagina ? Math.max(1, Math.ceil(items.length / perPagina)) : 1;
  state.pagina = Math.min(Math.max(1, state.pagina), pagine);
  renderPaginazione(items.length, pagine);
  if (!items.length) {
    const nessuno = state.q.trim() || attivi.length
      ? 'Nessun pezzo corrisponde ai filtri.'
      : (filtro === 'archive' ? 'Nessun pezzo archiviato. Un pezzo venduto finisce qui.' : 'La collezione è ancora vuota. Aggiungi il primo pezzo!');
    griglia.innerHTML = `<div class="empty"><span class="big">🏺</span>${nessuno}</div>`;
    return;
  }
  const da = perPagina ? (state.pagina - 1) * perPagina : 0;
  griglia.innerHTML = (perPagina ? items.slice(da, da + perPagina) : items).map(cardPezzo).join('');
}

// Barra sotto la griglia: pezzi per pagina, intervallo mostrato e numeri di pagina.
function renderPaginazione(totale, pagine) {
  const nav = $('#paginazione');
  if (!nav) return;
  if (!totale) { nav.innerHTML = ''; return; }
  const p = state.pagina;
  const da = perPagina ? (p - 1) * perPagina + 1 : 1;
  const a = perPagina ? Math.min(totale, p * perPagina) : totale;
  // Numeri visibili: prima, ultima e le vicine a quella attuale; i salti diventano «…».
  const numeri = [...new Set([1, p - 1, p, p + 1, pagine])].filter(n => n >= 1 && n <= pagine).sort((x, y) => x - y);
  const bottoni = [];
  numeri.forEach((n, i) => {
    if (i && n - numeri[i - 1] > 1) bottoni.push('<span class="pag-salto" aria-hidden="true">…</span>');
    bottoni.push(`<button type="button" class="chip ${n === p ? 'on' : ''}" data-pagina="${n}"${n === p ? ' aria-current="page"' : ''} aria-label="Pagina ${n}">${n}</button>`);
  });
  nav.innerHTML = `
    <label class="per-pagina muted small">Pezzi per pagina
      <select id="per-pagina" class="select">${PER_PAGINA_SCELTE.map(n =>
        `<option value="${n}"${n === perPagina ? ' selected' : ''}>${n || 'Tutti'}</option>`).join('')}</select>
    </label>
    <span class="muted small">${da}–${a} di ${totale}</span>
    ${pagine > 1 ? `<span class="pag-numeri">
      <button type="button" class="chip" data-pagina="${p - 1}"${p === 1 ? ' disabled' : ''} aria-label="Pagina precedente">‹</button>
      ${bottoni.join('')}
      <button type="button" class="chip" data-pagina="${p + 1}"${p === pagine ? ' disabled' : ''} aria-label="Pagina successiva">›</button>
    </span>` : ''}`;
}

function cardPezzo(it) {
  const img = it.photos[0]
    ? `<img src="${esc(mini(it.photos[0].url))}" alt="${esc(it.name)}" loading="lazy">`
    : '<div class="placeholder">🏺</div>';
  const est = it.latest_estimate;
  const sottotitolo = [it.collection, it.colour].filter(Boolean).join(' · ') || ' ';
  return `<a class="card ${it.sold ? 'is-sold' : ''}" href="#/pezzo/${it.id}">
    <div class="card-img">
      ${img}
      ${it.sold ? '<span class="ribbon">Venduto</span>' : it.reserved ? '<span class="ribbon reserved">Prenotato</span>' : ''}
      ${it.article_count > 1 ? `<span class="copies-badge" title="Pezzi di questo articolo">×${it.article_count}</span>` : ''}
      ${it.tags?.length || it.photos.length > 1 ? `<div class="card-bottom">
        <div class="card-tags">${tagsFoto(it.tags, 3)}</div>
        ${it.photos.length > 1 ? `<span class="count">${it.photos.length} foto</span>` : ''}
      </div>` : ''}
    </div>
    <div class="card-body">
      <h3>${esc(it.name)}</h3>
      <div class="sub">${esc(sottotitolo)}</div>
      <div class="card-foot">
        ${est ? `<span class="price">${euro(est.price)}</span> <span class="muted small">stima</span>` : '<span class="price">?</span> <span class="muted small">stima</span>'}
      </div>
    </div>
  </a>`;
}

/* ---------- dettaglio ---------- */
const nomePaccoPezzo = pk => pk.name ? `pacco «${esc(pk.name)}»` : `pacco n. ${pk.id}`;

async function dettaglio(id) {
  const it = await api(`/api/items/${id}`);
  const galleria = it.photos.length
    ? `<div class="gallery" id="galleria">${it.photos.map((p, i) =>
        `<img src="${esc(p.url)}" alt="${esc(it.name)} – foto ${i + 1}" loading="lazy">`).join('')}</div>
       ${it.photos.length > 1 ? `<p class="gallery-count" id="contatore">1 / ${it.photos.length}</p>` : ''}`
    : '<div class="hero-empty">🏺<span>Nessuna foto</span></div>';

  const storico = [...it.estimates].reverse();
  const storicoHtml = storico.length
    ? `<ol class="timeline">${storico.map(e => `
        <li><strong>${euro(e.price)}</strong><span class="muted small">${dataIt(e.date)}</span></li>`).join('')}</ol>`
    : '<p class="muted">Nessuna stima ancora.</p>';

  const sameN = it.copies.filter(c => c.same_colour).length + 1;
  const diffN = it.copies.length - (sameN - 1);
  const copiesHtml = it.copies.length ? `
    <section class="panel">
      <h2>Altri pezzi di questo articolo</h2>
      <p class="muted small">${plur(it.copies.length + 1, 'pezzo', 'pezzi')} in totale: ${sameN} dello stesso colore (incluso questo) e ${diffN} di colore diverso.</p>
      <ul class="copies-list">${it.copies.map(c => `
        <li><a href="#/pezzo/${c.id}">
          <span class="thumb-sm">${c.photo ? `<img src="${esc(mini(c.photo))}" alt="" loading="lazy">` : '🏺'}</span>
          <span class="cinfo">
            <strong>${esc(c.colour) || 'Colore non indicato'}</strong>
            <span class="muted small">${esc(c.collection) || 'Senza collezione'}${c.estimate != null ? ` · stima ${euro(c.estimate)}` : ''}</span>
          </span>
          <span class="pills-col">
            <span class="pill ${c.same_colour ? 'box' : ''}">${c.same_colour ? 'Stesso colore' : 'Colore diverso'}</span>
            <span class="pill ${c.sold ? 'sold-pill' : ''}">${c.sold ? 'Venduto' : 'In collezione'}</span>
          </span>
        </a></li>`).join('')}</ul>
    </section>` : '';

  const notesHtml = it.notes.length
    ? `<ul class="notes">${it.notes.map(n => `
        <li class="note"><p>${esc(n.text)}</p>
          <footer><span>${dataOra(n.created_at)}</span><button class="del" type="button" data-del-nota="${n.id}">Elimina</button></footer>
        </li>`).join('')}</ul>`
    : '<p class="muted">Nessuna nota.</p>';

  const vendita = it.sold ? `
    <section class="panel panel-sold">
      <h2>Vendita</h2>
      <dl class="kv">
        <dt>Data</dt><dd>${dataIt(it.sale.date)}</dd>
        <dt>Venduto a</dt><dd>${euro(it.sale.price)}</dd>
        <dt>Ricevuto da</dt><dd>${esc(it.sale.buyer) || '—'}</dd>
        <dt>Margine</dt><dd>${it.sale.price != null && it.acquisition_price != null ? euro(it.sale.price - it.acquisition_price) : '?'}</dd>
      </dl>
    </section>` : '';

  const indietro = state.ultimaLista || (it.sold || it.reserved ? '#/pezzi/archivio' : '#/pezzi/collezione');
  render(`
    <a class="btn soft small back-btn" href="${esc(indietro)}">← Indietro</a>
    <div class="detail-top">
      <div>
        <p class="eyebrow">${[it.brand, it.collection || 'Senza collezione'].filter(Boolean).map(esc).join(' · ')}</p>
        <h1>${esc(it.name)}</h1>
      </div>
      <span class="badge ${it.sold ? 'sold' : it.reserved ? 'reserved' : ''}">${it.sold ? 'Archiviato · venduto' : it.reserved ? 'Archiviato · prenotato' : 'In collezione'}</span>
    </div>
    <div class="hero-wrap">
      ${galleria}
      ${it.tags.length ? `<div class="hero-tags">${it.tags.map(t => tagHtml(t)).join('')}</div>` : ''}
    </div>
    <div class="stack" style="margin-top:18px">
      ${copiesHtml}
      <section class="panel">
        <h2>Stato e posizione</h2>
        <div class="badges">
          ${it.condition
            ? `<span class="pill cond-${esc(it.condition.replace(/ /g, '-'))}">${esc(it.condition)}</span>`
            : '<span class="pill">Stato non indicato</span>'}
          <span class="pill ${it.has_box ? 'box' : 'nobox'}">${it.has_box ? '📦 Con scatola' : 'Senza scatola'}</span>
        </div>
        <p class="loc-line">📍 ${it.location ? `Posizione: <strong>${esc(it.location)}</strong>` : 'Posizione non indicata'}</p>
        <p class="loc-line">📏 ${misureTesto(it) || 'Misure e peso non indicati'}</p>
      </section>
      <section class="panel">
        <h2>Acquisto</h2>
        <dl class="kv">
          <dt>Colore</dt><dd>${esc(it.colour) || '—'}</dd>
          <dt>Data</dt><dd>${dataIt(it.acquired_on)}</dd>
          <dt>Prezzo</dt><dd>${euro(it.acquisition_price)}</dd>
          <dt>Acquistato da</dt><dd>${esc(it.seller) || '—'}</dd>
        </dl>
      </section>
      ${vendita}
      ${it.reserved ? `
      <section class="panel panel-reserved">
        <h2>Prenotato</h2>
        <p>È nel <a href="#/pacco/${it.package.id}"><strong>${nomePaccoPezzo(it.package)}</strong></a>, preparato e non ancora spedito${it.package.price != null ? `, con prezzo di tentata vendita ${euro(it.package.price)}` : ''}.</p>
        <p class="hint">Per questo è in archivio. Diventa venduto quando confermi la spedizione del pacco.</p>
      </section>` : !it.sold && it.package ? `
      <section class="panel">
        <h2>In un pacco</h2>
        <p>È nel <a href="#/pacco/${it.package.id}"><strong>${nomePaccoPezzo(it.package)}</strong></a>, in preparazione${it.package.price != null ? `, con prezzo di tentata vendita ${euro(it.package.price)}` : ''}.</p>
        <p class="hint">Resta in collezione finché il pacco non è «Preparato»: da lì diventa prenotato e passa in archivio.</p>
      </section>` : it.sold && it.package ? `
      <p class="hint">Venduto con il <a href="#/pacco/${it.package.id}">pacco n. ${it.package.id}</a>.</p>` : ''}
      <section class="panel">
        <h2>Stime</h2>
        ${storicoHtml}
      </section>
      <section class="panel">
        <h2>Note</h2>
        ${notesHtml}
        <form id="nota-form" class="note-form">
          <textarea name="text" maxlength="2000" placeholder="Scrivi una nota: difetti, provenienza, dettagli…"></textarea>
          <button class="btn primary small" type="submit">Aggiungi nota</button>
        </form>
      </section>
      <div class="actions">
        <a class="btn primary" href="#/modifica/${it.id}">Modifica</a>
        ${!it.sold && !it.package ? `<a class="btn soft" href="#/pacco/nuovo?pezzo=${it.id}">Prenota</a>` : ''}
        <button class="btn danger" id="elimina" type="button">Elimina</button>
      </div>
    </div>`);

  const g = $('#galleria');
  g?.addEventListener('click', e => {
    const img = e.target.closest('img');
    if (img) apriZoom(img.src, img.alt);
  });
  if (g && it.photos.length > 1) {
    g.addEventListener('scroll', () => {
      const idx = Math.round(g.scrollLeft / (g.firstElementChild.offsetWidth + 12));
      $('#contatore').textContent = `${idx + 1} / ${it.photos.length}`;
    }, { passive: true });
  }

  $('#nota-form').addEventListener('submit', async e => {
    e.preventDefault();
    const testo = e.target.elements.text.value.trim();
    if (!testo) { toast('Scrivi il testo della nota.', 'errore'); return; }
    try {
      await api(`/api/items/${it.id}/notes`, json('POST', { text: testo }));
      toast('Nota aggiunta');
      dettaglio(it.id);
    } catch (err) {
      toast(err.message, 'errore');
    }
  });

  document.querySelectorAll('[data-del-nota]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('Eliminare questa nota?')) return;
    try {
      await api(`/api/notes/${btn.dataset.delNota}`, { method: 'DELETE' });
      dettaglio(it.id);
    } catch (err) {
      toast(err.message, 'errore');
    }
  }));

  $('#elimina').addEventListener('click', async () => {
    if (!confirm(`Eliminare "${it.name}" e tutte le sue foto? L'operazione non si può annullare.`)) return;
    try {
      await api(`/api/items/${it.id}`, { method: 'DELETE' });
      toast('Pezzo eliminato');
      location.hash = '#/pezzi/collezione';
    } catch (err) {
      toast(err.message, 'errore');
    }
  });
}

/* ---------- modulo nuovo / modifica ---------- */
async function moduloPezzo(id) {
  const [it, sugg] = await Promise.all([
    id ? api(`/api/items/${id}`) : Promise.resolve(null),
    api('/api/suggestions'),
  ]);
  state.suggestions = sugg;
  state.conditions = sugg.conditions;
  state.photos = it ? it.photos.map(p => ({ id: p.id, url: p.url })) : [];
  state.tagsModulo = it ? it.tags.map(t => t.name) : [];
  state.removedPhotoIds = [];

  const est = it?.latest_estimate;
  const s = it?.sale;
  const v = (campo, fallback = '') => esc(it ? (it[campo] ?? '') : fallback);


  render(`
    <header class="page-head">
      <div>
        <p class="eyebrow">${it ? 'Modifica pezzo' : 'Nuovo pezzo'}</p>
        <h1>${it ? esc(it.name) : 'Aggiungi un pezzo'}</h1>
      </div>
    </header>

    <form id="modulo" class="stack" novalidate>
      <section class="panel">
        <h2>Foto</h2>
        <div id="foto" class="photo-grid"></div>
        <div class="photo-actions">
          <label class="btn soft">📷 Scatta foto
            <input type="file" id="fotoCamera" accept="image/*" capture="environment" hidden>
          </label>
          <label class="btn soft">🖼️ Dalla galleria
            <input type="file" id="fotoGalleria" accept="image/*" multiple hidden>
          </label>
        </div>
        <p class="hint">Tocca una foto per ritagliarla, regolarne luce e colore, o scriverci sopra. La × la rimuove. Le frecce (o il trascinamento) cambiano l'ordine: la prima foto è la copertina.</p>
      </section>

      <section class="panel">
        <h2>Pezzo</h2>
        <div class="grid-2">
          <label class="field full">Nome *
            <input name="name" type="text" required autocomplete="off" value="${v('name')}">
          </label>
          <label class="field">Brand
            <input name="brand" type="text" autocomplete="off" value="${v('brand', sugg.default_brand || '')}">
          </label>
          <label class="field">Colore
            <input name="colour" type="text" autocomplete="off" value="${v('colour')}">
          </label>
          <label class="field full">Collezione
            <input name="collection" type="text" autocomplete="off" value="${v('collection')}">
          </label>
        </div>
        <p id="copie-hint" class="hint"></p>
      </section>

      <section class="panel">
        <h2>Etichette</h2>
        <input type="hidden" name="tags_present" value="1">
        <div class="tag-editor" id="tag-editor">
          <span id="tag-chips" class="tag-chips"></span>
          <span class="tag-input-wrap">
            <input id="tag-input" type="text" autocomplete="off" maxlength="40" placeholder="Aggiungi etichetta…"
              role="combobox" aria-autocomplete="list" aria-controls="tag-sugg" aria-expanded="false" aria-label="Nuova etichetta">
            <ul id="tag-sugg" class="combo-list" role="listbox" hidden></ul>
          </span>
        </div>
        <p class="hint">Scrivi un'etichetta e premi Invio (o la virgola). Quelle già usate vengono suggerite; ogni etichetta ha il suo colore.</p>
      </section>

      <section class="panel">
        <h2>Stato e posizione</h2>
        <div class="grid-2">
          <label class="field">Stato del pezzo
            <select name="condition" class="select">
              <option value="">— non indicato —</option>
              ${state.conditions.map(c => `<option value="${esc(c)}" ${it?.condition === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </label>
          <label class="field">Posizione (dove è conservato)
            <input name="location" type="text" autocomplete="off" placeholder="es. Vetrina salotto, scatola 3" value="${v('location')}">
          </label>
          <label class="switch full">
            <input type="checkbox" name="has_box" ${it?.has_box ? 'checked' : ''}>
            <span class="track"></span>
            <span>Ha la scatola originale</span>
          </label>
          <label class="field">Altezza (cm)
            <input name="height_cm" type="number" inputmode="decimal" step="0.1" min="0" value="${esc(it?.height_cm ?? '')}">
          </label>
          <label class="field">Larghezza (cm)
            <input name="width_cm" type="number" inputmode="decimal" step="0.1" min="0" value="${esc(it?.width_cm ?? '')}">
          </label>
          <label class="field">Profondità (cm)
            <input name="depth_cm" type="number" inputmode="decimal" step="0.1" min="0" value="${esc(it?.depth_cm ?? '')}">
          </label>
          <label class="field">Peso (grammi)
            <input name="weight_g" type="number" inputmode="decimal" step="1" min="0" value="${esc(it?.weight_g ?? '')}">
          </label>
        </div>
      </section>

      <section class="panel">
        <h2>Acquisto</h2>
        <div class="grid-2">
          <label class="field">Data di acquisto
            <input name="acquired_on" type="date" value="${orDefault(it?.acquired_on, oggi())}">
          </label>
          <label class="field">Prezzo di acquisto (€)
            <input name="acquisition_price" type="number" inputmode="decimal" step="0.01" min="0" value="${v('acquisition_price')}">
          </label>
          <label class="field full">Acquistato da (venditore)
            <input name="seller" type="text" autocomplete="off" value="${v('seller')}">
          </label>
        </div>
      </section>

      <section class="panel">
        <h2>Stima</h2>
        <div class="grid-2">
          <label class="field">Valore stimato (€)
            <input name="estimated_price" type="number" inputmode="decimal" step="0.01" min="0" value="${esc(est?.price ?? '')}">
          </label>
          <label class="field">Data della stima
            <input name="estimated_on" type="date" value="${est ? est.date : oggi()}">
          </label>
        </div>
        <p class="hint">Ogni modifica di prezzo o data viene salvata nello storico delle stime.</p>
      </section>

      <section class="panel">
        <label class="switch">
          <input type="checkbox" name="sold" id="venduto" ${it?.sold ? 'checked' : ''}>
          <span class="track"></span>
          <span>Pezzo venduto (passa all'archivio)</span>
        </label>
        <div id="vendita" class="sale-fields grid-2" ${it?.sold ? '' : 'hidden'}>
          <label class="field">Venduto a (€)
            <input name="sale_price" type="number" inputmode="decimal" step="0.01" min="0" value="${esc(s?.price ?? '')}">
          </label>
          <label class="field">Data di vendita
            <input name="sale_date" type="date" value="${orDefault(s?.date, oggi())}">
          </label>
          <label class="field full">Ricevuto da (acquirente)
            <input name="buyer" type="text" autocomplete="off" value="${esc(s?.buyer ?? '')}">
          </label>
        </div>
      </section>

      <div class="form-bar">
        <a class="btn ghost" href="${id ? `#/pezzo/${id}` : '#/pezzi/collezione'}">Annulla</a>
        <button class="btn primary" type="submit" id="salva">Salva pezzo</button>
      </div>
    </form>`);

  renderFoto();
  bindModulo(id);
  bindEtichette();
}

// Editor delle etichette del pezzo: chip con ×, campo con suggerimenti delle etichette già usate.
function coloreTag(nome) {
  return state.suggestions?.tags?.find(t => chiaveTag(t.name) === chiaveTag(nome))?.colour ?? null;
}
function renderEtichette() {
  $('#tag-chips').innerHTML = state.tagsModulo.map((nome, i) => {
    const colore = coloreTag(nome);
    return `<span class="tag tag-edit ${colore ? '' : 'tag-nuova'}" ${colore ? `style="--tag:${esc(colore)}"` : 'title="Etichetta nuova: il colore viene assegnato al salvataggio"'}>
      ${esc(nome)}<button type="button" data-togli-tag="${i}" aria-label="Togli l'etichetta ${esc(nome)}">×</button></span>`;
  }).join('');
}
function aggiungiEtichetta(testo) {
  const nome = testo.replace(/,/g, ' ').split(/\s+/).filter(Boolean).join(' ').slice(0, 40);
  if (!nome) return false;
  if (state.tagsModulo.some(t => chiaveTag(t) === chiaveTag(nome))) return false;
  // Un'etichetta già esistente mantiene la sua grafia.
  const nota = state.suggestions?.tags?.find(t => chiaveTag(t.name) === chiaveTag(nome));
  state.tagsModulo.push(nota?.name ?? nome);
  renderEtichette();
  return true;
}
function bindEtichette() {
  const input = $('#tag-input'), list = $('#tag-sugg');
  let items = [], active = -1;
  renderEtichette();
  const chiudi = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const mostra = () => {
    const q = chiaveTag(input.value);
    const gia = new Set(state.tagsModulo.map(chiaveTag));
    items = (state.suggestions?.tags ?? [])
      .filter(t => !gia.has(chiaveTag(t.name)) && (!q || chiaveTag(t.name).includes(q)))
      .sort((a, b) => (q ? pertinenza(a.name, q) - pertinenza(b.name, q) : 0) || b.count - a.count)
      .slice(0, COMBO_MAX);
    active = -1;
    list.innerHTML = items.map((t, i) => `<li role="option" data-i="${i}"><span>${tagHtml(t)}</span><span class="cnt">×${t.count}</span></li>`).join('');
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!list.hidden));
  };
  const scegli = i => { if (items[i]) { aggiungiEtichetta(items[i].name); input.value = ''; mostra(); } };
  input.addEventListener('focus', mostra);
  input.addEventListener('input', () => {
    if (input.value.includes(',')) {  // la virgola chiude l'etichetta
      const parti = input.value.split(',');
      parti.slice(0, -1).forEach(aggiungiEtichetta);
      input.value = parti.at(-1);
    }
    mostra();
  });
  input.addEventListener('blur', () => { chiudi(); if (input.value.trim()) { aggiungiEtichetta(input.value); input.value = ''; } });
  input.addEventListener('keydown', e => {
    const evidenzia = () => list.querySelectorAll('li').forEach((li, i) => li.classList.toggle('active', i === active));
    if (e.key === 'ArrowDown' && !list.hidden) { e.preventDefault(); active = Math.min(active + 1, items.length - 1); evidenzia(); }
    else if (e.key === 'ArrowUp' && !list.hidden) { e.preventDefault(); active = Math.max(active - 1, 0); evidenzia(); }
    else if (e.key === 'Enter') {
      e.preventDefault();  // non invia il modulo
      if (active >= 0) scegli(active);
      else if (aggiungiEtichetta(input.value) || input.value.trim()) { input.value = ''; mostra(); }
    } else if (e.key === 'Backspace' && !input.value && state.tagsModulo.length) {
      state.tagsModulo.pop();
      renderEtichette();
      mostra();
    } else if (e.key === 'Escape') chiudi();
  });
  list.addEventListener('mousedown', e => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    e.preventDefault();
    scegli(Number(li.dataset.i));
  });
  $('#tag-chips').addEventListener('click', e => {
    const b = e.target.closest('[data-togli-tag]');
    if (!b) return;
    state.tagsModulo.splice(Number(b.dataset.togliTag), 1);
    renderEtichette();
  });
  // Toccando lo spazio vuoto dell'editor si scrive una nuova etichetta.
  $('#tag-editor').addEventListener('click', e => { if (e.target.id === 'tag-editor') input.focus(); });
}

/* Campo con suggerimenti ordinati per frequenza (dal più usato al meno usato).
   Il testo digitato è sempre valido: si può salvare anche un valore nuovo. */
const COMBO_MAX = 8;
function attachCombo(input, field) {
  const label = input.closest('label');
  label.classList.add('combo');
  const list = document.createElement('ul');
  list.className = 'combo-list';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  label.append(list);

  let items = [];
  let active = -1;
  const render = () => {
    items = suggerimenti(field, input.value);
    active = -1;
    list.innerHTML = items.map((x, i) =>
      `<li role="option" data-i="${i}"><span>${esc(x.value)}</span><span class="cnt">×${x.count}</span></li>`).join('');
    list.hidden = !items.length;
  };
  const choose = i => {
    if (!items[i]) return;
    input.value = items[i].value;
    list.hidden = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const highlight = () => {
    list.querySelectorAll('li').forEach((li, i) => li.classList.toggle('active', i === active));
  };

  input.addEventListener('focus', render);
  input.addEventListener('input', render);
  input.addEventListener('blur', () => { list.hidden = true; });
  input.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); highlight(); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { list.hidden = true; }
  });
  // mousedown (non click) e preventDefault: l'input non perde il focus prima della scelta
  list.addEventListener('mousedown', e => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    choose(Number(li.dataset.i));
  });
}

// Valori suggeriti per un campo, dal più usato, filtrati per il testo digitato.
// Con il nome dell'articolo, colore e collezione già usati per quel nome vengono per primi.
function suggerimenti(field, testo, nomeArticolo = '') {
  const q = testo.trim().toLowerCase();
  let valori = (state.suggestions?.ranked?.[field] ?? []).filter(x => !q || x.value.toLowerCase().includes(q));
  const noto = nomeArticolo && state.suggestions?.names.find(n => n.name.trim().toLowerCase() === nomeArticolo.trim().toLowerCase());
  if (noto && (field === 'colour' || field === 'collection' || field === 'brand')) {
    const preferiti = new Set((field === 'colour' ? noto.colours : [noto[field]]).filter(Boolean).map(v => v.toLowerCase()));
    valori = [...valori.filter(x => preferiti.has(x.value.toLowerCase())), ...valori.filter(x => !preferiti.has(x.value.toLowerCase()))];
  }
  return valori.filter(x => x.value.toLowerCase() !== q).slice(0, COMBO_MAX);
}

/* Menu di suggerimenti condiviso dalla vista tabella: uno solo per tutta la pagina,
   posizionato sopra la cella attiva (la tabella scorre, quindi non può stare dentro). */
const CAMPI_COMBO = ['name', 'brand', 'colour', 'collection', 'seller', 'buyer', 'location'];
let chiudiComboTabella = null;
function comboTabella(corpo) {
  chiudiComboTabella?.();
  const fine = new AbortController();
  const list = document.createElement('ul');
  list.className = 'combo-list combo-float';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  document.body.append(list);
  chiudiComboTabella = () => { fine.abort(); list.remove(); chiudiComboTabella = null; };
  // Lasciata la tabella, menu e ascoltatori vengono rimossi.
  window.addEventListener('hashchange', () => chiudiComboTabella?.(), { signal: fine.signal });

  let input = null, items = [], active = -1;
  const posiziona = () => {
    if (!input || list.hidden) return;
    const r = input.getBoundingClientRect();
    const sotto = window.innerHeight - r.bottom;
    list.style.left = `${r.left}px`;
    list.style.minWidth = `${Math.max(r.width, 200)}px`;
    if (sotto < 220 && r.top > sotto) { list.style.top = ''; list.style.bottom = `${window.innerHeight - r.top + 4}px`; }
    else { list.style.bottom = ''; list.style.top = `${r.bottom + 4}px`; }
  };
  // All'ingresso nella cella mostra tutte le alternative; mentre si scrive, filtra.
  const mostra = (filtra = true) => {
    const nome = input.closest('tr').querySelector('[data-f="name"]').value;
    items = suggerimenti(input.dataset.f, filtra ? input.value : '', input.dataset.f === 'name' ? '' : nome);
    active = -1;
    list.innerHTML = items.map((x, i) =>
      `<li role="option" data-i="${i}"><span>${esc(x.value)}</span><span class="cnt">×${x.count}</span></li>`).join('');
    list.hidden = !items.length;
    posiziona();
  };
  const chiudi = () => { list.hidden = true; };
  const scegli = i => {
    if (!items[i]) return;
    const tr = input.closest('tr');
    input.value = items[i].value;
    // Un nome conosciuto completa colore e collezione se sono vuoti.
    if (input.dataset.f === 'name') {
      const noto = state.suggestions?.names.find(n => n.name.trim().toLowerCase() === input.value.trim().toLowerCase());
      for (const [f, val] of [['brand', noto?.brand], ['colour', noto?.colour], ['collection', noto?.collection]]) {
        const el = tr.querySelector(`[data-f="${f}"]`);
        if (val && !el.value.trim()) el.value = val;
      }
    }
    chiudi();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const campo = el => el?.matches?.('input[data-f]') && CAMPI_COMBO.includes(el.dataset.f);

  corpo.addEventListener('focusin', e => { if (campo(e.target)) { input = e.target; mostra(false); } });
  corpo.addEventListener('input', e => { if (e.target === input) mostra(); });
  corpo.addEventListener('focusout', e => { if (e.target === input) chiudi(); });
  corpo.addEventListener('keydown', e => {
    if (e.target !== input || list.hidden) return;
    const evidenzia = () => list.querySelectorAll('li').forEach((li, i) => li.classList.toggle('active', i === active));
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); evidenzia(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); evidenzia(); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); scegli(active); }
    else if (e.key === 'Escape') chiudi();
  });
  list.addEventListener('mousedown', e => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    scegli(Number(li.dataset.i));
  });
  $('.table-wrap').addEventListener('scroll', posiziona, { passive: true });
  window.addEventListener('scroll', posiziona, { passive: true, signal: fine.signal });
  window.addEventListener('resize', posiziona, { signal: fine.signal });
}

function renderFoto() {
  revokePreviews();
  const n = state.photos.length;
  $('#foto').innerHTML = state.photos.map((p, i) => {
    let url = p.url ? mini(p.url) : null;
    if (!url) { url = URL.createObjectURL(p.blob); state.previewUrls.push(url); }
    return `<div class="photo-tile" draggable="true" data-pos="${i}">
      <button type="button" class="tile-open" data-modifica="${i}" aria-label="Modifica foto ${i + 1}"><img src="${esc(url)}" alt="" draggable="false"></button>
      <button type="button" class="x" data-rimuovi="${i}" aria-label="Rimuovi foto ${i + 1}">×</button>
      ${i === 0 && n > 1 ? '<span class="cover-badge">Copertina</span>' : ''}
      ${n > 1 ? `<div class="tile-move">
        <button type="button" data-sposta="${i}" data-verso="-1" aria-label="Sposta la foto ${i + 1} prima" ${i === 0 ? 'disabled' : ''}>‹</button>
        <button type="button" data-sposta="${i}" data-verso="1" aria-label="Sposta la foto ${i + 1} dopo" ${i === n - 1 ? 'disabled' : ''}>›</button>
      </div>` : ''}
    </div>`;
  }).join('');
}

function spostaFoto(da, a) {
  if (da === a || a < 0 || a >= state.photos.length) return;
  const [foto] = state.photos.splice(da, 1);
  state.photos.splice(a, 0, foto);
  renderFoto();
}

function bindModulo(id) {
  const form = $('#modulo');
  for (const field of ['name', 'brand', 'colour', 'collection', 'seller', 'buyer', 'location']) {
    attachCombo(form.elements[field], field);
  }

  const aggiungi = async e => {
    for (const file of [...e.target.files]) state.photos.push({ blob: await ridimensiona(file) });
    e.target.value = '';
    renderFoto();
  };
  $('#fotoCamera').addEventListener('change', aggiungi);
  $('#fotoGalleria').addEventListener('change', aggiungi);

  const griglia = $('#foto');
  griglia.addEventListener('click', e => {
    const sposta = e.target.closest('[data-sposta]');
    if (sposta) {
      const i = Number(sposta.dataset.sposta);
      spostaFoto(i, i + Number(sposta.dataset.verso));
      return;
    }
    const apri = e.target.closest('[data-modifica]');
    if (apri) { modificaFoto(Number(apri.dataset.modifica)); return; }
    const rimuovi = e.target.closest('[data-rimuovi]');
    if (rimuovi) {
      const [foto] = state.photos.splice(Number(rimuovi.dataset.rimuovi), 1);
      if (foto?.id) state.removedPhotoIds.push(foto.id);
      renderFoto();
    }
  });

  // Trascinamento delle foto per riordinarle (mouse; sul telefono ci sono le frecce).
  let trascinata = null;
  griglia.addEventListener('dragstart', e => {
    const tile = e.target.closest('.photo-tile');
    if (!tile) return;
    trascinata = Number(tile.dataset.pos);
    tile.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(trascinata));
  });
  griglia.addEventListener('dragover', e => {
    if (trascinata === null) return;
    const tile = e.target.closest('.photo-tile');
    if (!tile) return;
    e.preventDefault();
    griglia.querySelectorAll('.drop-target').forEach(t => t !== tile && t.classList.remove('drop-target'));
    tile.classList.add('drop-target');
  });
  griglia.addEventListener('drop', e => {
    const tile = e.target.closest('.photo-tile');
    if (trascinata === null || !tile) return;
    e.preventDefault();
    const da = trascinata;
    trascinata = null;
    spostaFoto(da, Number(tile.dataset.pos));
  });
  griglia.addEventListener('dragend', () => {
    trascinata = null;
    griglia.querySelectorAll('.dragging, .drop-target').forEach(t => t.classList.remove('dragging', 'drop-target'));
  });

  // Avviso se l'articolo esiste già: indica se il colore inserito coincide con quelli presenti.
  const aggiornaCopie = () => {
    const hint = $('#copie-hint');
    const nome = form.elements.name.value.trim().toLowerCase();
    const noto = state.suggestions.names.find(n => n.name.trim().toLowerCase() === nome);
    if (id || !nome || !noto || noto.copies === 0) { hint.textContent = ''; return; }
    const colore = form.elements.colour.value.trim().toLowerCase();
    const coloriNoti = noto.colours.join(', ');
    const n = noto.copies;
    if (!colore) {
      hint.textContent = `Hai già ${plur(n, 'pezzo', 'pezzi')} di questo articolo${coloriNoti ? ` (colori: ${coloriNoti})` : ''}. Il nuovo pezzo sarà salvato separatamente.`;
    } else if (noto.colours.some(c => c.toLowerCase() === colore)) {
      hint.textContent = 'Esiste già un pezzo di questo articolo dello stesso colore: lo salverai come copia separata.';
    } else {
      hint.textContent = `Hai già ${plur(n, 'pezzo', 'pezzi')} di questo articolo, di colore diverso${coloriNoti ? ` (${coloriNoti})` : ''}.`;
    }
  };
  form.elements.name.addEventListener('input', aggiornaCopie);
  form.elements.colour.addEventListener('input', aggiornaCopie);
  aggiornaCopie();

  // Il nome conosciuto precompila collezione e colore se sono vuoti.
  form.elements.name.addEventListener('change', () => {
    const key = form.elements.name.value.trim().toLowerCase();
    const noto = state.suggestions.names.find(n => n.name.trim().toLowerCase() === key);
    if (!noto || id) return;
    if (!form.elements.collection.value) form.elements.collection.value = noto.collection || '';
    if (!form.elements.colour.value) form.elements.colour.value = noto.colour || '';
  });

  form.elements.sold.addEventListener('change', () => {
    const on = form.elements.sold.checked;
    $('#vendita').hidden = !on;
    if (on && !form.elements.sale_date.value) form.elements.sale_date.value = oggi();
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!form.elements.name.value.trim()) {
      toast('Inserisci il nome del pezzo.', 'errore');
      form.elements.name.focus();
      return;
    }
    const fd = new FormData();
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === 'checkbox') { if (el.checked) fd.append(el.name, '1'); }
      else fd.append(el.name, el.value);
    }
    const daAggiungere = $('#tag-input')?.value.trim();
    if (daAggiungere) { aggiungiEtichetta(daAggiungere); $('#tag-input').value = ''; }
    state.tagsModulo.forEach(t => fd.append('tags', t));
    // Ordine delle foto: «id» per quelle salvate, «nuova» per i file nuovi, nello stesso ordine.
    for (const p of state.photos) {
      if (p.blob) { fd.append('photos', p.blob, 'foto.jpg'); fd.append('ordine_foto', 'nuova'); }
      else fd.append('ordine_foto', String(p.id));
    }
    state.removedPhotoIds.forEach(pid => fd.append('rimuovi_foto', pid));

    const btn = $('#salva');
    btn.disabled = true;
    btn.textContent = 'Salvataggio…';
    try {
      const salvato = id
        ? await api(`/api/items/${id}`, { method: 'PUT', body: fd })
        : await api('/api/items', { method: 'POST', body: fd });
      toast('Pezzo salvato');
      state.q = '';
      location.hash = `#/pezzo/${salvato.id}`;
    } catch (err) {
      toast(err.message, 'errore');
      btn.disabled = false;
      btn.textContent = 'Salva pezzo';
    }
  });
}

/* ---------- ingrandimento foto: 50% o 70% dello schermo, un clic per chiudere ---------- */
let zoomPct = 70;
function apriZoom(src, alt) {
  const z = document.createElement('div');
  z.className = 'lightbox';
  z.style.setProperty('--lb', zoomPct);
  z.innerHTML = `
    <div class="lb-bar">${[50, 70].map(p => `<button type="button" data-pct="${p}" class="${p === zoomPct ? 'on' : ''}">${p}%</button>`).join('')}</div>
    <img src="${esc(src)}" alt="${esc(alt)}">`;
  z.addEventListener('click', e => {
    const pb = e.target.closest('[data-pct]');
    if (pb) {
      zoomPct = Number(pb.dataset.pct);
      z.style.setProperty('--lb', zoomPct);
      z.querySelectorAll('[data-pct]').forEach(b => b.classList.toggle('on', b === pb));
      return;
    }
    if (e.target.closest('.lb-bar')) return;
    z.remove();
  });
  document.body.append(z);
}

/* ---------- vista tabella (computer): tutti i campi modificabili in riga ---------- */
/* Colonne della tabella, nello stesso ordine delle celle di rigaTabella.
   Il tipo decide come si leggono, filtrano e ordinano i valori. */
const COLONNE_TABELLA = [
  { nome: 'Foto', tipo: 'foto' },
  { nome: '', tipo: 'azioni' },
  { nome: 'Brand', tipo: 'testo' },
  { nome: 'Nome', tipo: 'testo' },
  { nome: 'Colore', tipo: 'testo' },
  { nome: 'Collezione', tipo: 'testo' },
  { nome: 'Stato', tipo: 'stato' },
  { nome: 'Scatola', tipo: 'bool' },
  { nome: 'Posizione', tipo: 'testo' },
  { nome: 'Altezza (cm)', tipo: 'numero' },
  { nome: 'Larghezza (cm)', tipo: 'numero' },
  { nome: 'Profondità (cm)', tipo: 'numero' },
  { nome: 'Peso (g)', tipo: 'numero' },
  { nome: 'Data acquisto', tipo: 'data' },
  { nome: 'Prezzo acquisto (€)', tipo: 'numero' },
  { nome: 'Venditore', tipo: 'testo' },
  { nome: 'Stima (€)', tipo: 'numero' },
  { nome: 'Data stima', tipo: 'data' },
  { nome: 'Venduto', tipo: 'bool' },
  { nome: 'Venduto a (€)', tipo: 'numero' },
  { nome: 'Data vendita', tipo: 'data' },
  { nome: 'Acquirente', tipo: 'testo' },
  { nome: 'Note', tipo: 'note' },
];

// Ordinamenti attivi, in ordine di priorità: [{col, dir}] con dir 1 crescente, -1 decrescente.
let ordiniTabella = [];

// Valore di una cella, letto dal controllo attuale (così filtri e ordinamenti tengono conto delle modifiche).
function valoreCella(td, tipo) {
  const el = td.querySelector('input, select');
  switch (tipo) {
    case 'foto': return td.querySelector('img') ? 1 : 0;
    case 'note': return parseInt(td.textContent, 10) || 0;
    case 'bool': return el.checked ? 1 : 0;
    case 'numero': return el.value === '' ? null : Number(el.value);
    case 'testo': case 'data': case 'stato': return el.value.trim();
    default: return null;
  }
}

function controlloFiltro(c, i, condizioni) {
  const attr = ruolo => `data-fc="${i}" data-ruolo="${ruolo}"`;
  const select = opzioni => `<select ${attr('main')}>${opzioni.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`;
  switch (c.tipo) {
    case 'testo': return `<input type="search" ${attr('main')} placeholder="contiene…" autocomplete="off">`;
    case 'stato': return select([['', 'Tutti'], ['__vuoto__', 'Non indicato'], ...condizioni.map(x => [esc(x), esc(x)])]);
    case 'bool': return select([['', 'Tutti'], ['1', 'Sì'], ['0', 'No']]);
    case 'foto': return select([['', 'Tutti'], ['1', 'Con foto'], ['0', 'Senza foto']]);
    case 'numero': case 'note':
      return `<div class="f-range"><input type="number" step="any" placeholder="min" ${attr('min')}><input type="number" step="any" placeholder="max" ${attr('max')}></div>`;
    case 'data':
      return `<div class="f-range"><input type="date" title="da" ${attr('da')}><input type="date" title="a" ${attr('a')}></div>`;
    default: return '';
  }
}

// Restituisce la condizione su un valore di colonna, o null se il filtro è vuoto.
function predicatoColonna(i) {
  const leggi = ruolo => document.querySelector(`[data-fc="${i}"][data-ruolo="${ruolo}"]`)?.value.trim() ?? '';
  switch (COLONNE_TABELLA[i].tipo) {
    case 'testo': {
      const q = leggi('main').toLowerCase();
      return q ? v => String(v ?? '').toLowerCase().includes(q) : null;
    }
    case 'stato': {
      const q = leggi('main');
      if (!q) return null;
      return v => (q === '__vuoto__' ? !v : v === q);
    }
    case 'bool': case 'foto': {
      const q = leggi('main');
      return q === '' ? null : v => String(v) === q;
    }
    case 'numero': case 'note': {
      const min = leggi('min'), max = leggi('max');
      if (min === '' && max === '') return null;
      return v => v != null && (min === '' || v >= Number(min)) && (max === '' || v <= Number(max));
    }
    case 'data': {
      const da = leggi('da'), a = leggi('a');
      if (!da && !a) return null;
      return v => !!v && (!da || v >= da) && (!a || v <= a);
    }
    default: return null;
  }
}

function applicaFiltri() {
  const condizioni = COLONNE_TABELLA.map((_, i) => predicatoColonna(i));
  const righe = [...document.querySelectorAll('#righe tr[data-id]')];
  let visibili = 0;
  for (const tr of righe) {
    const ok = condizioni.every((p, i) => !p || p(valoreCella(tr.children[i], COLONNE_TABELLA[i].tipo)));
    tr.hidden = !ok;
    if (ok) visibili++;
  }
  const conteggio = $('#conteggioTabella');
  if (conteggio) conteggio.textContent = righe.length === visibili
    ? plur(righe.length, 'pezzo', 'pezzi')
    : `${visibili} di ${plur(righe.length, 'pezzo', 'pezzi')}`;
}

// Clic semplice: ordina solo per quella colonna (crescente → decrescente → nessun ordine).
// Shift+clic: la aggiunge come ordinamento secondario, o ne cambia il verso / la toglie.
// Le righe si riordinano spostando il DOM, così le modifiche non salvate restano.
function ordinaRighe(i, shift) {
  const esistente = ordiniTabella.find(o => o.col === i);
  const verso = esistente ? esistente.dir : 0;
  const prossimo = verso === 0 ? 1 : verso === 1 ? -1 : 0;
  if (shift) {
    if (prossimo === 0) ordiniTabella = ordiniTabella.filter(o => o.col !== i);
    else if (esistente) esistente.dir = prossimo;
    else ordiniTabella.push({ col: i, dir: prossimo });
  } else {
    ordiniTabella = prossimo ? [{ col: i, dir: prossimo }] : [];
  }
  const corpo = $('#righe');
  const righe = [...corpo.querySelectorAll('tr[data-id]')];
  righe.sort((a, b) => {
    for (const { col, dir } of ordiniTabella) {
      const tipo = COLONNE_TABELLA[col].tipo;
      const va = valoreCella(a.children[col], tipo), vb = valoreCella(b.children[col], tipo);
      const vuotoA = va === null || va === '', vuotoB = vb === null || vb === '';
      if (vuotoA || vuotoB) {
        if (vuotoA !== vuotoB) return vuotoA ? 1 : -1; // i vuoti in fondo
        continue;
      }
      const cmp = typeof va === 'string'
        ? va.localeCompare(vb, 'it', { numeric: true, sensitivity: 'base' })
        : va - vb;
      if (cmp) return cmp * dir;
    }
    return Number(a.dataset.ord) - Number(b.dataset.ord);
  });
  righe.forEach(tr => corpo.append(tr));
  aggiornaFrecce();
}

// Mostra verso e priorità (1, 2, 3…) di ogni colonna ordinata.
function aggiornaFrecce() {
  document.querySelectorAll('[data-ord-col]').forEach(b => {
    const col = Number(b.dataset.ordCol);
    const pos = ordiniTabella.findIndex(o => o.col === col);
    b.dataset.dir = pos === -1 ? '' : String(ordiniTabella[pos].dir);
    b.querySelector('.prio').textContent = pos === -1 || ordiniTabella.length < 2 ? '' : String(pos + 1);
  });
}

async function tabella(filtro) {
  const titolo = filtro === 'archive' ? 'Archivio' : 'Collezione';
  const [items, sugg] = await Promise.all([api(`/api/items?filter=${filtro}`), api('/api/suggestions')]);
  state.suggestions = sugg;
  ordiniTabella = [];
  const intestazioni = COLONNE_TABELLA.map((c, i) => c.nome
    ? `<th><button type="button" class="th-sort" data-ord-col="${i}">${c.nome}<span class="prio" aria-hidden="true"></span><span class="freccia" aria-hidden="true"></span></button></th>`
    : '<th></th>').join('');
  const filtri = COLONNE_TABELLA.map((c, i) => `<th>${controlloFiltro(c, i, sugg.conditions)}</th>`).join('');
  render(`
    <header class="page-head">
      <div>
        <p class="eyebrow">Vista tabella</p>
        <h1>${titolo}</h1>
      </div>
      <div class="head-side">
        <a class="btn soft small" href="#/pezzi/${filtro === 'archive' ? 'archivio' : 'collezione'}">Vista schede</a>
        <p class="muted small" id="conteggioTabella">${plur(items.length, 'pezzo', 'pezzi')}</p>
        <button type="button" class="btn ghost small" id="azzeraFiltri">Azzera filtri</button>
        <button type="button" class="btn ghost small" id="azzeraOrdine">Azzera ordine</button>
      </div>
    </header>
    <div class="table-wrap">
      <table class="sheet">
        <thead>
          <tr>${intestazioni}</tr>
          <tr class="filtri">${filtri}</tr>
        </thead>
        <tbody id="righe">${items.length
          ? items.map(it => rigaTabella(it, sugg.conditions)).join('')
          : `<tr><td colspan="${COLONNE_TABELLA.length}" class="muted">Nessun pezzo.</td></tr>`}</tbody>
      </table>
    </div>
    <p class="hint">Clicca un'intestazione per ordinare (crescente, decrescente, poi ordine originale). Shift+clic aggiunge un ordinamento secondario: il numero accanto alla freccia indica la priorità. Sotto ogni colonna c'è il filtro. Modifica direttamente i campi: la riga si evidenzia e Salva la aggiorna. Cliccando una foto la ingrandisci.</p>`);

  const corpo = $('#righe');
  corpo.querySelectorAll('tr[data-id]').forEach((tr, i) => { tr.dataset.ord = i; });
  comboTabella(corpo);
  corpo.addEventListener('input', e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    tr.classList.add('dirty');
    tr.querySelector('.t-salva').disabled = false;
  });
  corpo.addEventListener('click', e => {
    const thumb = e.target.closest('.t-thumb');
    if (thumb) {
      const img = thumb.querySelector('img');
      apriZoom(thumb.dataset.full || img.src, img.alt);
      return;
    }
    const salva = e.target.closest('.t-salva');
    if (salva) salvaRiga(salva.closest('tr'));
    const elimina = e.target.closest('.t-elimina');
    if (elimina) eliminaRiga(elimina.closest('tr'));
  });

  const testa = $('thead');
  testa.addEventListener('click', e => {
    const b = e.target.closest('[data-ord-col]');
    if (b) ordinaRighe(Number(b.dataset.ordCol), e.shiftKey);
  });
  $('#azzeraOrdine').addEventListener('click', () => {
    ordiniTabella = [];
    corpo.append(...[...corpo.querySelectorAll('tr[data-id]')].sort((a, b) => Number(a.dataset.ord) - Number(b.dataset.ord)));
    aggiornaFrecce();
  });
  testa.addEventListener('input', applicaFiltri);
  testa.addEventListener('change', applicaFiltri);
  $('#azzeraFiltri').addEventListener('click', () => {
    testa.querySelectorAll('[data-fc]').forEach(el => { el.value = ''; });
    applicaFiltri();
  });
}

function rigaTabella(it, condizioni) {
  const est = it.latest_estimate;
  const s = it.sale || {};
  const v = x => esc(x ?? '');
  const testo = (nome, valore) => `<td><input type="text" autocomplete="off" data-f="${nome}" value="${v(valore)}"></td>`;
  const numero = (nome, valore) => `<td><input type="number" inputmode="decimal" step="any" min="0" data-f="${nome}" value="${v(valore)}"${nome.endsWith('price') ? ' placeholder="?"' : ''}></td>`;
  const data = (nome, valore) => `<td><input type="date" data-f="${nome}" value="${v(valore)}"></td>`;
  const spunta = (nome, on) => `<td class="t-check"><input type="checkbox" data-f="${nome}" ${on ? 'checked' : ''}></td>`;
  const foto = it.photos[0]
    ? `<button type="button" class="t-thumb" title="Ingrandisci" data-full="${esc(it.photos[0].url)}"><img src="${esc(mini(it.photos[0].url))}" alt="${esc(it.name)}" loading="lazy"></button>`
    : '<span class="t-vuoto">🏺</span>';
  const stato = `<td><select data-f="condition"><option value="">—</option>${condizioni.map(c =>
    `<option value="${esc(c)}" ${it.condition === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></td>`;
  return `<tr data-id="${it.id}">
    <td class="t-foto">${foto}</td>
    <td class="t-azioni"><button type="button" class="btn primary small t-salva" disabled>Salva</button><button type="button" class="btn danger small t-elimina">Elimina</button></td>
    ${testo('brand', it.brand)}${testo('name', it.name)}${testo('colour', it.colour)}${testo('collection', it.collection)}
    ${stato}${spunta('has_box', it.has_box)}${testo('location', it.location)}
    ${numero('height_cm', it.height_cm)}${numero('width_cm', it.width_cm)}${numero('depth_cm', it.depth_cm)}${numero('weight_g', it.weight_g)}
    ${data('acquired_on', it.acquired_on)}${numero('acquisition_price', it.acquisition_price)}${testo('seller', it.seller)}
    ${numero('estimated_price', est?.price)}${data('estimated_on', est?.date)}
    ${spunta('sold', it.sold)}${numero('sale_price', s.price)}${data('sale_date', s.date)}${testo('buyer', s.buyer)}
    <td class="t-nota"><a href="#/pezzo/${it.id}">${plur(it.notes.length, 'nota', 'note')}</a></td>
  </tr>`;
}

async function eliminaRiga(tr) {
  const nome = tr.querySelector('[data-f="name"]').value.trim() || 'questo pezzo';
  if (!confirm(`Eliminare "${nome}" e tutte le sue foto? L'operazione non si può annullare.`)) return;
  const btn = tr.querySelector('.t-elimina');
  btn.disabled = true;
  try {
    await api(`/api/items/${tr.dataset.id}`, { method: 'DELETE' });
    tr.remove();
    applicaFiltri();
    toast('Pezzo eliminato');
  } catch (err) {
    toast(err.message, 'errore');
    btn.disabled = false;
  }
}

async function salvaRiga(tr) {
  const fd = new FormData();
  tr.querySelectorAll('[data-f]').forEach(el => {
    if (el.type === 'checkbox') { if (el.checked) fd.append(el.dataset.f, '1'); }
    else fd.append(el.dataset.f, el.value);
  });
  if (!fd.get('name').trim()) { toast('Inserisci il nome del pezzo.', 'errore'); return; }
  if (fd.get('estimated_price') && !fd.get('estimated_on')) fd.set('estimated_on', oggi());
  const btn = tr.querySelector('.t-salva');
  btn.disabled = true;
  try {
    await api(`/api/items/${tr.dataset.id}`, { method: 'PUT', body: fd });
    tr.classList.remove('dirty');
    toast('Pezzo salvato');
    // I valori appena salvati entrano nei suggerimenti.
    api('/api/suggestions').then(sugg => { state.suggestions = sugg; }).catch(() => {});
  } catch (err) {
    toast(err.message, 'errore');
    btn.disabled = false;
  }
}

/* ---------- prenotazioni: pacchi con più pezzi ---------- */
// Pacco «In preparazione»: i pezzi restano in collezione, legati al pacco. «Preparato»: i pezzi sono
// prenotati e passano in archivio. Solo la conferma di spedizione li segna come venduti.
const misurePacco = p => {
  const dim = [p.height_cm, p.width_cm, p.depth_cm];
  const parti = [];
  if (dim.some(x => x != null)) parti.push(`${dim.map(x => x ?? '–').join(' × ')} cm`);
  if (p.weight_g != null) parti.push(p.weight_g >= 1000 ? `${(p.weight_g / 1000).toLocaleString('it-IT')} kg` : `${p.weight_g} g`);
  return parti.join(' · ');
};

// Stati del pacco, in ordine (come PACKAGE_STATUSES nel backend).
const STATI_PACCO = [
  { k: 'preparazione', label: 'In preparazione', data: p => p.created_on },
  { k: 'preparato', label: 'Preparato', data: () => null },
  { k: 'spedito', label: 'Spedito', data: p => p.shipped_on },
  { k: 'ricevuto', label: 'Ricevuto', data: p => p.received_on },
  { k: 'controllato', label: 'Controllato', data: p => p.checked_on },
];
const indiceStato = p => Math.max(0, STATI_PACCO.findIndex(s => s.k === p.status));
const etichettaStato = p => {
  const s = STATI_PACCO[indiceStato(p)];
  const d = s.k === 'preparazione' ? null : s.data(p);
  return d ? `${s.label} il ${dataIt(d)}` : s.label;
};
const titoloPacco = p => p.name ? esc(p.name) : `Pacco n. ${p.id}`;
const residuoTesto = p => p.remaining > 0 ? `da pagare ${euro(p.remaining)}`
  : p.remaining < 0 ? `pagato in più ${euro(-p.remaining)}` : p.total > 0 ? 'saldato' : '';

// Filtri della lista dei pacchi: restano impostati tornando alla lista.
const filtriPacchi = { q: '', stati: [], carrier: '', destinatario: '', pagamento: '', min: '', max: '', ordine: 'recenti' };
const FILTRI_PACCHI_VUOTI = { ...filtriPacchi };
const normalizza = x => String(x ?? '').toLocaleLowerCase('it').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function passaPacco(p, f = filtriPacchi) {
  if (f.stati.length && !f.stati.includes(p.status)) return false;
  if (f.carrier && normalizza(p.carrier).trim() !== f.carrier) return false;
  if (f.destinatario && normalizza(p.recipient_name).trim() !== f.destinatario) return false;
  if (f.pagamento === 'da-pagare' && !(p.remaining > 0)) return false;
  if (f.pagamento === 'saldato' && !(p.remaining === 0 && p.total > 0)) return false;
  if (f.pagamento === 'in-piu' && !(p.remaining < 0)) return false;
  if (f.pagamento === 'nessuno' && p.paid > 0) return false;
  const num = x => Number(String(x).replace(',', '.'));
  if (f.min !== '' && !(p.total >= num(f.min))) return false;
  if (f.max !== '' && !(p.total <= num(f.max))) return false;
  const q = normalizza(f.q).trim();
  if (q) {
    const testo = normalizza([p.id, p.name, p.recipient_name, p.carrier, p.tracking, p.locker, p.address, p.phone,
      p.email, p.notes, p.tracking_info?.label, ...p.items.map(i => i.name)].filter(x => x != null).join(' '));
    if (!q.split(/\s+/).every(t => testo.includes(t))) return false;
  }
  return true;
}

const ORDINI_PACCHI = {
  recenti: { label: 'Più recenti', fn: (a, b) => (b.created_on || '').localeCompare(a.created_on || '') || b.id - a.id },
  vecchi: { label: 'Più vecchi', fn: (a, b) => (a.created_on || '').localeCompare(b.created_on || '') || a.id - b.id },
  'valore-desc': { label: 'Valore più alto', fn: (a, b) => b.total - a.total },
  'valore-asc': { label: 'Valore più basso', fn: (a, b) => a.total - b.total },
  'da-pagare': { label: 'Più da pagare', fn: (a, b) => b.remaining - a.remaining },
  nome: { label: 'Nome / destinatario', fn: (a, b) => (a.name || a.recipient_name || '').localeCompare(b.name || b.recipient_name || '', 'it') },
};

async function listaPacchi() {
  const pacchi = await api('/api/packages');
  const card = p => `
    <a class="pacco-card ${p.shipped ? 'is-shipped' : ''}" href="#/pacco/${p.id}">
      <div class="pacco-top">
        <strong>${titoloPacco(p)}${p.name ? ` <span class="muted small">n. ${p.id}</span>` : ''}</strong>
        <span class="badge st-${p.status}">${etichettaStato(p)}</span>
      </div>
      <div class="pacco-dest">${esc(p.recipient_name) || '<span class="muted">Destinatario non indicato</span>'}${p.locker ? ` · <span class="muted">locker ${esc(p.locker)}</span>` : ''}</div>
      <div class="pacco-thumbs">${p.items.slice(0, 6).map(i =>
        `<span class="thumb-sm" title="${esc(i.name)}">${i.photo ? `<img src="${esc(mini(i.photo))}" alt="" loading="lazy">` : '🏺'}</span>`).join('')}
        ${p.items.length > 6 ? `<span class="thumb-sm more">+${p.items.length - 6}</span>` : ''}</div>
      <div class="pacco-foot">
        <span>${plur(p.items.length, 'pezzo', 'pezzi')} · <span class="price">${euro(p.total)}</span>${residuoTesto(p) ? ` · <span class="${p.remaining > 0 ? 'da-pagare' : 'muted'}">${residuoTesto(p)}</span>` : ''}</span>
        <span class="muted small">${[p.carrier, p.tracking].filter(Boolean).map(esc).join(' · ') || `creato il ${dataIt(p.created_on)}`}${p.tracking_info?.label ? ` · <strong title="Scaricato il ${esc(dataOra(p.tracking_info.fetched_at))}">${esc(p.tracking_info.label)}</strong>` : ''}</span>
      </div>
    </a>`;

  // Vettori presenti, raggruppati senza badare a maiuscole e accenti.
  const vettori = new Map();
  for (const p of pacchi) {
    const k = normalizza(p.carrier).trim();
    if (k && !vettori.has(k)) vettori.set(k, p.carrier.trim());
  }
  // Destinatari presenti, con il numero di pacchi di ciascuno.
  const destinatari = new Map();
  for (const p of pacchi) {
    const k = normalizza(p.recipient_name).trim();
    if (!k) continue;
    const d = destinatari.get(k) || { nome: p.recipient_name.trim(), n: 0 };
    d.n += 1;
    destinatari.set(k, d);
  }
  const f = filtriPacchi;
  if (f.carrier && !vettori.has(f.carrier)) f.carrier = '';
  if (f.destinatario && !destinatari.has(f.destinatario)) f.destinatario = '';
  const opt = (val, label, sel) => `<option value="${esc(val)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;

  render(`
    <header class="page-head">
      <div>
        <p class="eyebrow">Pacchi</p>
        <h1>Prenotazioni</h1>
      </div>
      <div class="head-side"><a class="btn primary small" href="#/pacco/nuovo">+ Nuovo pacco</a></div>
    </header>
    <div class="search">${ICON.search}<input type="search" id="pacchi-cerca" placeholder="Cerca per nome, destinatario, tracking, locker, pezzo…" autocomplete="off" value="${esc(f.q)}"></div>
    <div class="chips-wrap pacchi-stati" role="group" aria-label="Filtra per stato" id="pacchi-stati"></div>
    <div class="pacchi-filtri">
      <label class="field">Destinatario
        <select class="select" id="pacchi-destinatario">${opt('', 'Tutti')}${[...destinatari].sort((a, b) => a[1].nome.localeCompare(b[1].nome, 'it'))
          .map(([k, d]) => opt(k, `${d.nome} (${d.n})`, f.destinatario === k)).join('')}</select>
      </label>
      <label class="field">Vettore
        <select class="select" id="pacchi-vettore">${opt('', 'Tutti')}${[...vettori].sort((a, b) => a[1].localeCompare(b[1], 'it'))
          .map(([k, v]) => opt(k, v, f.carrier === k)).join('')}</select>
      </label>
      <label class="field">Pagamento
        <select class="select" id="pacchi-pagamento">${[['', 'Tutti'], ['da-pagare', 'Da pagare'], ['saldato', 'Saldati'],
          ['in-piu', 'Pagato in più'], ['nessuno', 'Nessun pagamento']].map(([k, v]) => opt(k, v, f.pagamento === k)).join('')}</select>
      </label>
      <label class="field">Valore da (€)<input id="pacchi-min" type="number" inputmode="decimal" step="any" min="0" value="${esc(f.min)}"></label>
      <label class="field">a (€)<input id="pacchi-max" type="number" inputmode="decimal" step="any" min="0" value="${esc(f.max)}"></label>
      <label class="field">Ordina
        <select class="select" id="pacchi-ordine">${Object.entries(ORDINI_PACCHI).map(([k, v]) => opt(k, v.label, f.ordine === k)).join('')}</select>
      </label>
    </div>
    <div id="pacchi-risultati"></div>`);

  const aggiorna = () => {
    // Conteggi per stato calcolati con tutti gli altri filtri attivi.
    const senzaStato = pacchi.filter(p => passaPacco(p, { ...f, stati: [] }));
    $('#pacchi-stati').innerHTML = `<button type="button" class="chip ${f.stati.length ? '' : 'on'}" data-stato-filtro="*" aria-pressed="${!f.stati.length}">Tutti <span class="n">${senzaStato.length}</span></button>`
      + STATI_PACCO.map(s => {
        const on = f.stati.includes(s.k);
        return `<button type="button" class="chip ${on ? 'on' : ''}" data-stato-filtro="${s.k}" aria-pressed="${on}">${s.label} <span class="n">${senzaStato.filter(p => p.status === s.k).length}</span></button>`;
      }).join('');
    const visibili = pacchi.filter(p => passaPacco(p)).sort(ORDINI_PACCHI[f.ordine]?.fn ?? ORDINI_PACCHI.recenti.fn);
    const aperti = visibili.filter(p => !p.shipped), spediti = visibili.filter(p => p.shipped);
    const filtrato = JSON.stringify({ ...f, ordine: '' }) !== JSON.stringify({ ...FILTRI_PACCHI_VUOTI, ordine: '' });
    const valore = arr => arr.reduce((t, p) => t + p.total, 0);
    const daPagare = visibili.reduce((t, p) => t + Math.max(0, p.remaining), 0);
    $('#pacchi-risultati').innerHTML = `
      ${filtrato ? `<p class="pacchi-sommario muted small">${plur(visibili.length, 'pacco', 'pacchi')} su ${pacchi.length} · valore ${euro(valore(visibili))}${daPagare ? ` · da pagare ${euro(daPagare)}` : ''}
        <button type="button" class="filtro-azzera" id="pacchi-azzera">Azzera filtri</button></p>` : ''}
      <h2 class="sez-titolo">Da spedire <span class="muted small">${aperti.length}</span></h2>
      ${aperti.length ? `<div class="pacchi-grid">${aperti.map(card).join('')}</div>`
        : `<div class="empty small-empty">${filtrato ? 'Nessun pacco da spedire corrisponde ai filtri.' : 'Nessun pacco in preparazione. Crea un pacco per prenotare uno o più pezzi.'}</div>`}
      <h2 class="sez-titolo" style="margin-top:22px">Spediti <span class="muted small">${spediti.length}</span></h2>
      ${spediti.length ? `<div class="pacchi-grid">${spediti.map(card).join('')}</div>`
        : `<div class="empty small-empty">${filtrato ? 'Nessun pacco spedito corrisponde ai filtri.' : 'Nessun pacco spedito.'}</div>`}`;
  };
  aggiorna();

  $('#pacchi-cerca').addEventListener('input', e => { f.q = e.target.value; aggiorna(); });
  $('#pacchi-vettore').addEventListener('change', e => { f.carrier = e.target.value; aggiorna(); });
  $('#pacchi-destinatario').addEventListener('change', e => { f.destinatario = e.target.value; aggiorna(); });
  $('#pacchi-pagamento').addEventListener('change', e => { f.pagamento = e.target.value; aggiorna(); });
  $('#pacchi-ordine').addEventListener('change', e => { f.ordine = e.target.value; aggiorna(); });
  $('#pacchi-min').addEventListener('input', e => { f.min = e.target.value; aggiorna(); });
  $('#pacchi-max').addEventListener('input', e => { f.max = e.target.value; aggiorna(); });
  $('#pacchi-stati').addEventListener('click', e => {
    const b = e.target.closest('[data-stato-filtro]');
    if (!b) return;
    const k = b.dataset.statoFiltro;
    if (k === '*') f.stati = [];
    else f.stati = f.stati.includes(k) ? f.stati.filter(x => x !== k) : [...f.stati, k];
    aggiorna();
  });
  $('#pacchi-risultati').addEventListener('click', e => {
    if (!e.target.closest('#pacchi-azzera')) return;
    Object.assign(f, { ...FILTRI_PACCHI_VUOTI, stati: [], ordine: f.ordine });
    listaPacchi();
  });
}

let paccoPezzi = [];      // pezzi nel pacco in modifica: {id, name, ..., price}
let paccoDisponibili = []; // pezzi non venduti e non già in un altro pacco

async function moduloPacco(id) {
  const [p, disponibili, sugg] = await Promise.all([
    id ? api(`/api/packages/${id}`) : Promise.resolve(null),
    api('/api/items?filter=all'),
    api('/api/suggestions'),
  ]);
  state.suggestions = sugg;
  const spedito = !!p?.shipped;
  paccoPezzi = (p?.items ?? []).map(i => ({ ...i, price: i.price ?? '' }));
  paccoDisponibili = disponibili.filter(it => !it.sold && (!it.package || it.package.id === p?.id));
  // Da un pezzo (es. dettaglio "Prenota"): #/pacco/nuovo?pezzo=12
  const daPezzo = Number(new URLSearchParams(location.hash.split('?')[1] || '').get('pezzo'));
  if (!p && daPezzo) {
    const it = paccoDisponibili.find(x => x.id === daPezzo);
    if (it) paccoPezzi.push(voceDaPezzo(it));
  }
  const v = k => esc(p?.[k] ?? '');
  const idx = p ? indiceStato(p) : 0;

  render(`
    <a class="btn soft small back-btn" href="#/pacchi">← Prenotazioni</a>
    <header class="page-head">
      <div>
        <p class="eyebrow">${p ? `${p.name ? `Pacco n. ${p.id} · ` : ''}Creato il ${dataIt(p.created_on)}` : 'Nuovo pacco'}</p>
        <h1>${p ? titoloPacco(p) : 'Prepara un pacco'}</h1>
      </div>
      ${p ? `<span class="badge st-${p.status}">${etichettaStato(p)}</span>` : ''}
    </header>

    <form id="modulo-pacco" class="stack" novalidate>
      <section class="panel">
        <label class="field">Nome del pacco
          <input name="name" type="text" autocomplete="off" maxlength="120" placeholder="Facoltativo, es. Ordine Maria – Natale" value="${v('name')}">
        </label>
      </section>

      ${p ? `
      <section class="panel">
        <h2>Stato</h2>
        <ol class="stati-pacco">${STATI_PACCO.map((s, i) => {
          const consentito = spedito || i <= 2;
          const d = i <= idx ? s.data(p) : null;
          return `<li class="${i < idx ? 'fatto' : i === idx ? 'attuale' : ''}">
            <button type="button" data-stato="${s.k}" ${consentito && i !== idx ? '' : 'disabled'}
              ${i === idx ? 'aria-current="step"' : ''}>
              <span class="pallino">${i < idx ? '✓' : i + 1}</span>
              <span class="st-label">${s.label}</span>
              <span class="st-data">${d ? dataIt(d) : ''}</span>
            </button></li>`;
        }).join('')}</ol>
        <p class="hint">${spedito
          ? 'Tocca uno stato per aggiornarlo. Riportando il pacco in preparazione la spedizione viene annullata e i pezzi non sono più venduti.'
          : 'Tocca «Preparato» quando il pacco è pronto; «Spedito» conferma la spedizione e segna i pezzi come venduti.'}</p>
      </section>` : ''}

      <section class="panel">
        <div class="viz-head">
          <h2>Pezzi nel pacco</h2>
          ${spedito ? '' : '<button type="button" class="btn soft small" id="aggiungi-pezzi">+ Aggiungi pezzi</button>'}
        </div>
        <div id="pacco-pezzi"></div>
        <div class="grid-2 pacco-extra">
          <label class="field">Sconto (€)
            <input name="discount" type="number" inputmode="decimal" step="any" min="0" placeholder="0" value="${v('discount')}">
          </label>
          <label class="field">Spese di spedizione (€)
            <input name="shipping_cost" type="number" inputmode="decimal" step="any" min="0" placeholder="0" value="${v('shipping_cost')}">
          </label>
        </div>
        <div class="pacco-totale"><span>Totale pacco</span><strong id="pacco-totale-finale"></strong></div>
        ${spedito ? `
        <label class="field" style="margin-top:14px">Motivo della rettifica
          <input name="adjust_reason" type="text" autocomplete="off" maxlength="500" placeholder="es. arrivato danneggiato: vetrina scheggiata">
        </label>` : ''}
        <p class="hint">${spedito
          ? 'Il pacco è spedito: i pezzi sono venduti al prezzo indicato. Se qualcosa è arrivato danneggiato puoi rettificare i prezzi: la vendita del pezzo si aggiorna e la rettifica viene annotata nelle note.'
          : 'Il prezzo di tentata vendita diventa il prezzo di vendita solo quando confermi la spedizione. Con il pacco «In preparazione» i pezzi restano in collezione; quando è «Preparato» diventano prenotati e passano in archivio.'}</p>
      </section>

      ${p ? `
      <section class="panel" id="pagamenti"></section>
      <section class="panel">
        <h2>Note</h2>
        <div id="note-pacco"></div>
        <div class="note-form">
          <textarea id="nuova-nota-pacco" maxlength="2000" placeholder="Scrivi una nota: accordi, danni all'arrivo, esito del controllo…"></textarea>
          <button class="btn primary small" type="button" id="aggiungi-nota-pacco">Aggiungi nota</button>
        </div>
      </section>` : ''}

      <section class="panel">
        <div class="viz-head">
          <h2>Destinatario</h2>
          ${sugg.recipients?.length ? `<button type="button" class="btn soft small" id="scegli-destinatario">📇 Scegli dall'elenco</button>` : ''}
        </div>
        <div class="grid-2">
          <label class="field full">Nome e cognome
            <input name="recipient_name" type="text" autocomplete="off" value="${v('recipient_name')}">
          </label>
          <label class="field">Cellulare
            <input name="phone" type="tel" inputmode="tel" autocomplete="off" value="${v('phone')}">
          </label>
          <label class="field">Email
            <input name="email" type="email" inputmode="email" autocomplete="off" value="${v('email')}">
          </label>
          <label class="field full">Indirizzo
            <textarea name="address" rows="3" placeholder="Via, numero civico, CAP, città, provincia">${v('address')}</textarea>
          </label>
          <label class="field full">Locker / punto di ritiro
            <input name="locker" type="text" autocomplete="off" placeholder="Solo se la consegna è in un locker: nome o codice" value="${v('locker')}">
          </label>
        </div>
      </section>

      <section class="panel">
        <h2>Spedizione</h2>
        <div class="grid-2">
          <label class="field">Vettore
            <input name="carrier" type="text" autocomplete="off" placeholder="es. Poste, BRT, InPost" value="${v('carrier')}">
          </label>
          <label class="field">Tracking
            <input name="tracking" type="text" autocomplete="off" value="${v('tracking')}">
          </label>
          <label class="field">Data di creazione
            <input name="created_on" type="date" value="${p ? v('created_on') : oggi()}">
          </label>
          <label class="field">Data di spedizione
            <input name="shipped_on" type="date" value="${spedito ? v('shipped_on') : oggi()}">
          </label>
          ${idx >= 3 ? `<label class="field">Data di ricezione
            <input name="received_on" type="date" value="${v('received_on')}">
          </label>` : ''}
          ${idx >= 4 ? `<label class="field">Data del controllo
            <input name="checked_on" type="date" value="${v('checked_on')}">
          </label>` : ''}
        </div>
        ${spedito ? '' : '<p class="hint">La data di spedizione viene registrata quando confermi la spedizione.</p>'}
        <div id="tracking-box"></div>
      </section>

      <section class="panel">
        <h2>Pacco</h2>
        <div class="grid-4">
          <label class="field">Altezza (cm)<input name="height_cm" type="number" inputmode="decimal" step="any" min="0" value="${v('height_cm')}"></label>
          <label class="field">Larghezza (cm)<input name="width_cm" type="number" inputmode="decimal" step="any" min="0" value="${v('width_cm')}"></label>
          <label class="field">Profondità (cm)<input name="depth_cm" type="number" inputmode="decimal" step="any" min="0" value="${v('depth_cm')}"></label>
          <label class="field">Peso (g)<input name="weight_g" type="number" inputmode="decimal" step="any" min="0" value="${v('weight_g')}"></label>
        </div>
        <label class="field" style="margin-top:14px">Note per la spedizione
          <textarea name="notes" rows="2">${v('notes')}</textarea>
        </label>
      </section>

      <div class="form-bar">
        ${p && !spedito ? '<button type="button" class="btn danger" id="elimina-pacco">Elimina</button>' : ''}
        ${p ? `<a class="btn soft scarica-nota" id="scarica-nota" href="/api/packages/${p.id}/nota" download title="Scarica la nota del pacco in PDF: foto e prezzi dei pezzi, sconto, spedizione, stato e pagamenti">Scarica nota (PDF)</a>
        <a class="btn soft scarica-nota" id="scarica-nota-blocco" href="/api/packages/${p.id}/nota?blocco=1" download title="Nota in PDF senza i prezzi dei singoli pezzi, lo sconto e la spedizione: solo il totale a blocco">Nota a blocco (PDF)</a>` : ''}
        <span class="spacer"></span>
        <button class="btn ${spedito ? 'primary' : 'soft'}" type="submit" id="salva-pacco">Salva</button>
        ${spedito ? '' : '<button type="button" class="btn primary" id="spedisci">Conferma spedizione</button>'}
      </div>
    </form>`);

  renderPezziPacco(spedito);
  if (p) { renderPagamenti(p); renderNotePacco(p); }
  const form = $('#modulo-pacco');
  let ultimoPacco = p;
  const mostraTracking = () => renderTracking(ultimoPacco, form);
  mostraTracking();
  for (const f of ['carrier', 'tracking']) form.elements[f].addEventListener('input', mostraTracking);
  for (const f of ['recipient_name', 'phone', 'email', 'address', 'locker', 'carrier']) attachCombo(form.elements[f], f);
  // Un destinatario già usato completa i recapiti vuoti con quelli del suo ultimo pacco.
  form.elements.recipient_name.addEventListener('change', () => {
    const key = form.elements.recipient_name.value.trim().toLowerCase();
    const noto = sugg.recipients?.find(r => (r.recipient_name || '').trim().toLowerCase() === key);
    if (!noto || spedito) return;
    for (const f of ['phone', 'email', 'address', 'locker', 'carrier']) {
      if (noto[f] && !form.elements[f].value.trim()) form.elements[f].value = noto[f];
    }
  });

  // Elenco dei destinatari già usati: sceglierne uno compila tutti i suoi recapiti.
  $('#scegli-destinatario')?.addEventListener('click', () => sceltaDestinatario(sugg.recipients, r => {
    for (const f of ['recipient_name', 'phone', 'email', 'address', 'locker']) form.elements[f].value = r[f] ?? '';
    if (r.carrier && !form.elements.carrier.value.trim()) form.elements.carrier.value = r.carrier;
    toast(`Destinatario: ${r.recipient_name}`);
    form.elements.recipient_name.closest('.panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  $('#pacco-pezzi').addEventListener('input', e => {
    const i = e.target.dataset.prezzo;
    if (i == null) return;
    paccoPezzi[Number(i)].price = e.target.value;
    aggiornaTotalePacco();
  });
  $('#pacco-pezzi').addEventListener('click', e => {
    const b = e.target.closest('[data-togli-pezzo]');
    if (!b) return;
    paccoPezzi.splice(Number(b.dataset.togliPezzo), 1);
    renderPezziPacco(spedito);
  });
  $('#aggiungi-pezzi')?.addEventListener('click', () => sceltaPezzi(() => renderPezziPacco(spedito)));
  for (const f of ['discount', 'shipping_cost']) form.elements[f].addEventListener('input', aggiornaTotalePacco);
  aggiornaTotalePacco();

  const dati = () => {
    const d = Object.fromEntries([...form.elements].filter(el => el.name).map(el => [el.name, el.value]));
    d.items = paccoPezzi.map(i => ({ item_id: i.id, price: i.price }));
    return d;
  };
  const salva = async () => {
    const d = dati();
    return id ? api(`/api/packages/${id}`, json('PUT', d)) : api('/api/packages', json('POST', d));
  };
  const occupato = async (btn, fn) => {
    form.querySelectorAll('.form-bar button, [data-stato]').forEach(b => { b.dataset.eraDisabled = b.disabled ? '1' : ''; b.disabled = true; });
    try { await fn(); } catch (err) { toast(err.message, 'errore'); }
    finally { form.querySelectorAll('.form-bar button, [data-stato]').forEach(b => { b.disabled = !!b.dataset.eraDisabled; }); }
  };
  // Prezzi rettificati su un pacco spedito: conferma prima di salvare.
  const confermaRettifica = () => {
    if (!spedito) return true;
    const cambiati = paccoPezzi.filter(i => {
      const orig = p.items.find(x => x.id === i.id);
      const nuovo = i.price === '' ? null : Number(String(i.price).replace(',', '.'));
      return orig && nuovo !== orig.price;
    });
    if (!cambiati.length) return true;
    return confirm(`Rettificare il prezzo di ${plur(cambiati.length, 'pezzo', 'pezzi')}? Anche il prezzo di vendita registrato cambierà.`);
  };

  // Tracciamento InPost: salva il modulo (vettore e tracking possono essere appena cambiati), poi scarica lo stato.
  $('#tracking-box').addEventListener('click', e => {
    if (!e.target.closest('#traccia-inpost') || !id) return;
    if (!confermaRettifica()) return;
    const btn = e.target.closest('#traccia-inpost');
    btn.textContent = 'Scarico…';
    occupato(null, async () => {
      try {
        await salva();
        const agg = await api(`/api/packages/${id}/tracking`, { method: 'POST' });
        ultimoPacco = agg;
        renderNotePacco(agg);
        if (agg.tracking_error) toast(agg.tracking_error, 'errore');
        else toast(`InPost: ${agg.tracking_info?.label ?? 'stato aggiornato'}`);
      } finally { mostraTracking(); }
    });
  });

  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!confermaRettifica()) return;
    occupato(null, async () => {
      const salvato = await salva();
      toast('Pacco salvato');
      if (!id) location.hash = `#/pacco/${salvato.id}`; else moduloPacco(id);
    });
  });
  const spedisci = () => {
    if (!paccoPezzi.length) { toast('Aggiungi almeno un pezzo al pacco.', 'errore'); return; }
    const senzaPrezzo = paccoPezzi.filter(i => i.price === '' || i.price == null).length;
    const data = form.elements.shipped_on.value || oggi();
    const msg = `Confermi la spedizione del ${dataIt(data)}?\n\n${plur(paccoPezzi.length, 'pezzo verrà segnato', 'pezzi verranno segnati')} come venduto al prezzo indicato`
      + `${senzaPrezzo ? ` (${senzaPrezzo} senza prezzo)` : ''}. Dopo la conferma non potrai più aggiungere o togliere pezzi.`;
    if (!confirm(msg)) return;
    occupato(null, async () => {
      const salvato = await salva();
      await api(`/api/packages/${salvato.id}/ship`, json('POST', { shipped_on: data }));
      toast('Spedizione confermata');
      if (!id) location.hash = `#/pacco/${salvato.id}`; else moduloPacco(id);
    });
  };
  $('#spedisci')?.addEventListener('click', spedisci);
  // Cambio di stato: prima si salvano le modifiche del modulo, poi si aggiorna lo stato.
  form.querySelectorAll('[data-stato]').forEach(b => b.addEventListener('click', () => {
    const nuovo = b.dataset.stato;
    if (nuovo === 'spedito' && !spedito) { spedisci(); return; }
    if (spedito && (nuovo === 'preparazione' || nuovo === 'preparato')
        && !confirm('Riportare il pacco in preparazione?\n\nLa spedizione viene annullata: i pezzi non sono più venduti '
          + 'e restano nel pacco con i suoi prezzi (prenotati e in archivio se «Preparato», in collezione se «In preparazione»). '
          + 'Pagamenti e note restano.')) return;
    // Seconda conferma: l'annullamento cambia le vendite già registrate.
    if (spedito && (nuovo === 'preparazione' || nuovo === 'preparato')
        && !confirm(`Sei sicuro? ${plur(paccoPezzi.length, 'vendita verrà cancellata', 'vendite verranno cancellate')} `
          + `(prezzo, data e acquirente) e il pacco non risulterà più spedito.`)) return;
    if (!confermaRettifica()) return;
    const s = STATI_PACCO.find(x => x.k === nuovo);
    occupato(null, async () => {
      await salva();
      await api(`/api/packages/${id}/status`, json('POST', { status: nuovo, date: oggi() }));
      toast(`Stato: ${s.label.toLowerCase()}`);
      moduloPacco(id);
    });
  }));
  $('#elimina-pacco')?.addEventListener('click', () => {
    if (!confirm(`Eliminare il pacco n. ${id}? I pezzi tornano disponibili in collezione.`)) return;
    occupato(null, async () => {
      await api(`/api/packages/${id}`, { method: 'DELETE' });
      toast('Pacco eliminato');
      location.hash = '#/pacchi';
    });
  });

  if (!p) return;
  // Pagamenti e note si salvano subito, senza toccare le modifiche non salvate del modulo.
  const pag = $('#pagamenti');
  const registraPagamento = async () => {
    const d = {
      date: $('#pag-data').value, amount: $('#pag-importo').value,
      kind: $('#pag-tipo').value, note: $('#pag-nota').value,
    };
    if (!Number(String(d.amount).replace(',', '.'))) { toast('Indica l\'importo del pagamento.', 'errore'); return; }
    try {
      renderPagamenti(await api(`/api/packages/${id}/payments`, json('POST', d)));
      toast('Pagamento registrato');
    } catch (err) { toast(err.message, 'errore'); }
  };
  pag.addEventListener('click', async e => {
    if (e.target.closest('#registra-pagamento')) { registraPagamento(); return; }
    const del = e.target.closest('[data-del-pagamento]');
    if (!del || !confirm('Eliminare questo pagamento?')) return;
    try { renderPagamenti(await api(`/api/package-payments/${del.dataset.delPagamento}`, { method: 'DELETE' })); }
    catch (err) { toast(err.message, 'errore'); }
  });
  pag.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); registraPagamento(); }
  });
  pag.addEventListener('change', e => {
    // Scegliendo «saldo» l'importo proposto è quanto resta da pagare.
    if (e.target.id !== 'pag-tipo' || e.target.value !== 'saldo') return;
    const imp = $('#pag-importo');
    const resto = Number(pag.dataset.resto);
    if (!imp.value && resto > 0) imp.value = resto;
  });

  $('#aggiungi-nota-pacco').addEventListener('click', async () => {
    const ta = $('#nuova-nota-pacco');
    const testo = ta.value.trim();
    if (!testo) { toast('Scrivi il testo della nota.', 'errore'); return; }
    try {
      renderNotePacco(await api(`/api/packages/${id}/notes`, json('POST', { text: testo })));
      ta.value = '';
      toast('Nota aggiunta');
    } catch (err) { toast(err.message, 'errore'); }
  });
  $('#note-pacco').addEventListener('click', async e => {
    const del = e.target.closest('[data-del-nota-pacco]');
    if (!del || !confirm('Eliminare questa nota?')) return;
    try { renderNotePacco(await api(`/api/package-notes/${del.dataset.delNotaPacco}`, { method: 'DELETE' })); }
    catch (err) { toast(err.message, 'errore'); }
  });
}

// Riquadro del tracciamento InPost nel modulo del pacco: bottone e ultimo stato scaricato.
function renderTracking(p, form) {
  const box = $('#tracking-box');
  if (!box) return;
  const carrier = form.elements.carrier.value, numero = form.elements.tracking.value.trim();
  if (!/in\s*post/i.test(carrier)) { box.innerHTML = ''; return; }
  const t = p && numero === (p.tracking || '').trim() ? p.tracking_info : null;
  const bottone = !p
    ? '<p class="hint">Salva il pacco per poter tracciare la spedizione InPost.</p>'
    : !numero ? '<p class="hint">Inserisci il numero di tracking per tracciare la spedizione InPost.</p>'
    : `<button type="button" class="btn soft small" id="traccia-inpost">${t?.fetched_at ? 'Aggiorna tracciamento' : 'Traccia con InPost'}</button>`;
  const eventi = t?.events ?? [];
  box.innerHTML = `
    <div class="tracking">
      <div class="tracking-head">
        <div>
          <strong>Tracciamento InPost</strong>
          ${t?.label ? `<span class="badge tr-stato ${t.final ? 'finale' : ''}">${esc(t.label)}</span>` : ''}
        </div>
        ${bottone}
      </div>
      ${t?.fetched_at ? `<p class="muted small">Scaricato il ${dataOra(t.fetched_at)}${t.locker ? ` · locker ${esc(t.locker)}${t.locker_address ? ` (${esc(t.locker_address)})` : ''}` : ''}</p>` : ''}
      ${t?.error ? `<p class="small da-pagare">Ultimo tentativo (${dataOra(t.attempted_at)}): ${esc(t.error)}</p>` : ''}
      ${eventi.length ? `<ol class="tracking-eventi">${eventi.map(ev => `
        <li><span class="muted small">${dataOra(ev.datetime)}</span> <span>${esc(ev.label)}</span>${ev.location ? ` <span class="muted small">· ${esc(ev.location)}</span>` : ''}</li>`).join('')}</ol>`
        : t?.fetched_at ? '<p class="muted small">Nessun evento.</p>' : ''}
    </div>`;
}

function renderPagamenti(p) {
  const box = $('#pagamenti');
  if (!box) return;
  if (!Array.isArray(p.payments)) {  // server non aggiornato: mancano i campi dei pagamenti
    box.innerHTML = '<h2>Pagamenti</h2><p class="muted">Pagamenti non disponibili: riavvia il server per attivarli.</p>';
    return;
  }
  box.dataset.resto = p.remaining;
  const stato = p.remaining > 0 ? `<strong class="da-pagare">${euro(p.remaining)}</strong>`
    : p.remaining < 0 ? `<strong>${euro(-p.remaining)}</strong>` : `<strong class="saldato">${euro(0)}</strong>`;
  box.innerHTML = `
    <h2>Pagamenti</h2>
    <dl class="kv pag-riepilogo">
      <dt>Totale pacco</dt><dd>${euro(p.total)}</dd>
      <dt>Pagato</dt><dd>${euro(p.paid)}</dd>
      <dt>${p.remaining < 0 ? 'Pagato in più' : 'Da pagare'}</dt><dd>${stato}${p.remaining === 0 && p.total > 0 ? ' <span class="pill box">Saldato</span>' : ''}</dd>
    </dl>
    ${p.payments.length ? `<ul class="pag-lista">${p.payments.map(x => `
      <li>
        <span class="muted small">${dataIt(x.date)}</span>
        <span class="pill ${x.kind === 'saldo' ? 'box' : ''}">${x.kind === 'saldo' ? 'Saldo' : 'Acconto'}</span>
        <span class="pag-nota">${esc(x.note)}</span>
        <strong class="price">${euro(x.amount)}</strong>
        <button type="button" class="x-btn" data-del-pagamento="${x.id}" aria-label="Elimina il pagamento del ${dataIt(x.date)}">×</button>
      </li>`).join('')}</ul>` : '<p class="muted">Nessun pagamento registrato.</p>'}
    <div class="pag-nuovo">
      <label class="field">Data<input id="pag-data" type="date" value="${oggi()}"></label>
      <label class="field">Importo (€)<input id="pag-importo" type="number" inputmode="decimal" step="any" min="0"></label>
      <label class="field">Tipo
        <select id="pag-tipo" class="select"><option value="acconto">Acconto</option><option value="saldo">Saldo</option></select>
      </label>
      <label class="field pag-nota-campo">Nota<input id="pag-nota" type="text" maxlength="500" autocomplete="off" placeholder="es. bonifico, PayPal, contanti"></label>
      <button type="button" class="btn primary small" id="registra-pagamento">Registra</button>
    </div>
    ${p.remaining > 0 ? '<p class="hint">Scegliendo «Saldo» l\'importo viene proposto pari a quanto resta da pagare.</p>' : ''}`;
}

function renderNotePacco(p) {
  const box = $('#note-pacco');
  if (!box) return;
  box.innerHTML = p.log?.length
    ? `<ul class="notes">${p.log.map(n => `
        <li class="note"><p>${esc(n.text)}</p>
          <footer><span>${dataOra(n.created_at)}</span><button class="del" type="button" data-del-nota-pacco="${n.id}">Elimina</button></footer>
        </li>`).join('')}</ul>`
    : '<p class="muted" style="margin-bottom:14px">Nessuna nota.</p>';
}

const voceDaPezzo = it => ({
  id: it.id, name: it.name, brand: it.brand, colour: it.colour, collection: it.collection,
  photo: it.photos[0]?.url ?? null, estimate: stimaDi(it), price: stimaDi(it) ?? '',
});

function aggiornaTotalePacco() {
  const num = x => Number(String(x ?? '').replace(',', '.')) || 0;
  const tot = paccoPezzi.reduce((t, i) => t + num(i.price), 0);
  const el = $('#pacco-totale');
  if (el) el.textContent = euro(tot);
  const form = $('#modulo-pacco');
  const fin = $('#pacco-totale-finale');
  if (fin && form) fin.textContent = euro(Math.round((tot - num(form.elements.discount?.value) + num(form.elements.shipping_cost?.value)) * 100) / 100);
}

function renderPezziPacco(spedito) {
  const box = $('#pacco-pezzi');
  if (!paccoPezzi.length) {
    box.innerHTML = '<p class="muted">Nessun pezzo. Usa «Aggiungi pezzi» per sceglierli dalla collezione.</p>';
    return;
  }
  box.innerHTML = `<ul class="pacco-lista">${paccoPezzi.map((i, n) => `
    <li${spedito ? ' class="spedito"' : ''}>
      <a class="thumb-sm" href="#/pezzo/${i.id}">${i.photo ? `<img src="${esc(mini(i.photo))}" alt="" loading="lazy">` : '🏺'}</a>
      <span class="cinfo">
        <strong>${esc(i.name)}</strong>
        <span class="muted small">${[i.brand, i.collection, i.colour].filter(Boolean).map(esc).join(' · ')}${i.estimate != null ? ` · stima ${euro(i.estimate)}` : ''}</span>
        ${i.original_price != null ? `<span class="rettificato small">Rettificato: era ${euro(i.original_price)}</span>` : ''}
      </span>
      <label class="prezzo-pacco"><span class="sr-only">${spedito ? 'Prezzo di vendita' : 'Prezzo di tentata vendita'} di ${esc(i.name)}</span>
        <input type="number" inputmode="decimal" step="any" min="0" placeholder="Prezzo" data-prezzo="${n}" value="${esc(i.price)}">€</label>
      ${spedito ? '' : `<button type="button" class="x-btn" data-togli-pezzo="${n}" aria-label="Togli ${esc(i.name)} dal pacco">×</button>`}
    </li>`).join('')}</ul>
    <div class="pacco-totale"><span>Totale pezzi</span><strong id="pacco-totale"></strong></div>`;
  aggiornaTotalePacco();
}

// Finestra con tutti i destinatari già usati (con i recapiti del loro ultimo pacco): ricerca e scelta.
function sceltaDestinatario(destinatari, scelto) {
  const ov = document.createElement('div');
  ov.className = 'sheet-overlay';
  const ordinati = [...destinatari].sort((a, b) => a.recipient_name.localeCompare(b.recipient_name, 'it'));
  ov.innerHTML = `
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="Scegli il destinatario">
      <div class="sheet-head">
        <h2>Destinatari <span class="muted small">${ordinati.length}</span></h2>
        <button type="button" class="x-btn" data-chiudi aria-label="Chiudi">×</button>
      </div>
      <div class="search">${ICON.search}<input type="search" id="cerca-dest" placeholder="Cerca per nome, città, telefono, email…" autocomplete="off"></div>
      <ul class="scelta-lista dest-lista">${ordinati.map((r, i) => `
        <li data-testo="${esc([r.recipient_name, r.phone, r.email, r.address, r.locker].filter(Boolean).join(' ').toLocaleLowerCase('it'))}">
          <button type="button" data-dest="${destinatari.indexOf(r)}">
            <span class="dest-iniziale" aria-hidden="true">${esc(r.recipient_name.trim()[0]?.toUpperCase() ?? '?')}</span>
            <span class="cinfo">
              <strong>${esc(r.recipient_name)}</strong>
              ${r.address ? `<span class="muted small dest-riga">${esc(r.address.replace(/\s*\n\s*/g, ', '))}</span>` : ''}
              <span class="muted small dest-riga">${[r.phone, r.email, r.locker ? `locker ${r.locker}` : ''].filter(Boolean).map(esc).join(' · ') || 'Nessun recapito'}</span>
            </span>
            <span class="dest-meta muted small">${plur(r.packages ?? 1, 'pacco', 'pacchi')}${r.last_on ? `<br>${dataIt(r.last_on)}` : ''}</span>
          </button>
        </li>`).join('')}
        <li class="muted dest-nessuno" hidden style="padding:12px">Nessun destinatario corrisponde alla ricerca.</li></ul>
      <div class="sheet-foot">
        <button type="button" class="btn ghost" data-chiudi>Annulla</button>
      </div>
    </div>`;
  document.body.append(ov);
  document.body.classList.add('no-scroll');
  const chiudi = () => { ov.remove(); document.body.classList.remove('no-scroll'); window.removeEventListener('hashchange', chiudi); };
  window.addEventListener('hashchange', chiudi);
  ov.addEventListener('click', e => {
    if (e.target === ov || e.target.closest('[data-chiudi]')) { chiudi(); return; }
    const b = e.target.closest('[data-dest]');
    if (!b) return;
    chiudi();
    scelto(destinatari[Number(b.dataset.dest)]);
  });
  ov.addEventListener('keydown', e => { if (e.key === 'Escape') chiudi(); });
  ov.querySelector('#cerca-dest').addEventListener('input', e => {
    const q = e.target.value.trim().toLocaleLowerCase('it').split(/\s+/).filter(Boolean);
    let visibili = 0;
    ov.querySelectorAll('.dest-lista li[data-testo]').forEach(li => {
      li.hidden = !q.every(t => li.dataset.testo.includes(t));
      if (!li.hidden) visibili++;
    });
    ov.querySelector('.dest-nessuno').hidden = visibili > 0;
  });
  ov.querySelector('#cerca-dest').focus();
}

// Finestra per scegliere i pezzi da aggiungere: ricerca e selezione multipla.
function sceltaPezzi(fatto) {
  const giaDentro = new Set(paccoPezzi.map(i => i.id));
  const scelti = new Set();
  const lista = paccoDisponibili.filter(it => !giaDentro.has(it.id));
  const ov = document.createElement('div');
  ov.className = 'sheet-overlay';
  ov.innerHTML = `
    <div class="sheet-panel" role="dialog" aria-modal="true" aria-label="Aggiungi pezzi al pacco">
      <div class="sheet-head">
        <h2>Aggiungi pezzi</h2>
        <button type="button" class="x-btn" data-chiudi aria-label="Chiudi">×</button>
      </div>
      <div class="search">${ICON.search}<input type="search" id="cerca-pezzi" placeholder="Cerca per nome, brand, collezione, colore…" autocomplete="off"></div>
      <ul class="scelta-lista">${lista.length ? lista.map(it => `
        <li data-testo="${esc([it.name, it.brand, it.collection, it.colour].filter(Boolean).join(' ').toLocaleLowerCase('it'))}">
          <label>
            <input type="checkbox" value="${it.id}">
            <span class="thumb-sm">${it.photos[0] ? `<img src="${esc(mini(it.photos[0].url))}" alt="" loading="lazy">` : '🏺'}</span>
            <span class="cinfo"><strong>${esc(it.name)}</strong>
              <span class="muted small">${[it.brand, it.collection, it.colour].filter(Boolean).map(esc).join(' · ')}${stimaDi(it) != null ? ` · stima ${euro(stimaDi(it))}` : ''}</span></span>
          </label>
        </li>`).join('') : '<li class="muted" style="padding:12px">Nessun pezzo disponibile: quelli in collezione sono già in un pacco.</li>'}</ul>
      <div class="sheet-foot">
        <button type="button" class="btn ghost" data-chiudi>Annulla</button>
        <button type="button" class="btn primary" id="conferma-scelta" disabled>Aggiungi</button>
      </div>
    </div>`;
  document.body.append(ov);
  document.body.classList.add('no-scroll');
  const chiudi = () => { ov.remove(); document.body.classList.remove('no-scroll'); window.removeEventListener('hashchange', chiudi); };
  window.addEventListener('hashchange', chiudi);
  const btn = ov.querySelector('#conferma-scelta');
  ov.addEventListener('click', e => { if (e.target === ov || e.target.closest('[data-chiudi]')) chiudi(); });
  ov.addEventListener('keydown', e => { if (e.key === 'Escape') chiudi(); });
  ov.addEventListener('change', e => {
    if (e.target.type !== 'checkbox') return;
    const n = Number(e.target.value);
    if (e.target.checked) scelti.add(n); else scelti.delete(n);
    e.target.closest('li').classList.toggle('on', e.target.checked);
    btn.disabled = !scelti.size;
    btn.textContent = scelti.size ? `Aggiungi ${scelti.size}` : 'Aggiungi';
  });
  ov.querySelector('#cerca-pezzi').addEventListener('input', e => {
    const q = e.target.value.trim().toLocaleLowerCase('it').split(/\s+/).filter(Boolean);
    ov.querySelectorAll('.scelta-lista li[data-testo]').forEach(li => { li.hidden = !q.every(t => li.dataset.testo.includes(t)); });
  });
  btn.addEventListener('click', () => {
    for (const it of lista) if (scelti.has(it.id)) paccoPezzi.push(voceDaPezzo(it));
    chiudi();
    fatto();
  });
  ov.querySelector('#cerca-pezzi').focus();
}

/* ---------- modifica foto: ritaglio, luce e colore, penna e testo ---------- */
const COLORI_PENNA = ['#2a1f18', '#ffffff', '#b03a2e', '#e0892b', '#e8c53a', '#3c8d5a', '#2f6fb0', '#7d4bb3'];
const SPESSORI = { sottile: 0.006, normale: 0.012, spessa: 0.024 };
const ETICHETTE_SPESSORE = { sottile: 'Sottile', normale: 'Normale', spessa: 'Spessa' };
const DIMENSIONI_TESTO = { piccolo: 0.035, medio: 0.05, grande: 0.075 };
const ETICHETTE_DIMENSIONE = { piccolo: 'Piccolo', medio: 'Medio', grande: 'Grande' };
const PROPORZIONI = { libera: null, '1:1': 1, '4:3': 4 / 3, '3:4': 3 / 4, '16:9': 16 / 9 };
const REGOLAZIONI = [
  ['luminosita', 'Luminosità'],
  ['contrasto', 'Contrasto'],
  ['saturazione', 'Colore (saturazione)'],
  ['calore', 'Calore (più caldo / più freddo)'],
];
const ZERO_REGOLAZIONI = { luminosita: 0, contrasto: 0, saturazione: 0, calore: 0 };
const FONT_FOTO = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
let editor = null;
let trascinamento = null;
let frameRegolazioni = 0;

// La foto modificata resta al suo posto; se era già salvata, l'originale viene eliminato al salvataggio.
async function modificaFoto(i) {
  const foto = state.photos[i];
  if (!foto) return;
  let blob = foto.blob;
  if (!blob) {
    try { blob = await (await fetch(foto.url)).blob(); }
    catch { toast('Impossibile caricare la foto.', 'errore'); return; }
  }
  apriEditor(blob, nuova => {
    const pos = state.photos.indexOf(foto);
    if (pos < 0) return;
    if (foto.id) state.removedPhotoIds.push(foto.id);
    state.photos[pos] = { blob: nuova };
    renderFoto();
  });
}

function applicaRegolazioni(d, a) {
  if (!a.luminosita && !a.contrasto && !a.saturazione && !a.calore) return;
  const fs = 1 + a.saturazione / 100;
  const fc = 1 + a.contrasto / 100;
  const add = a.luminosita * 1.2;
  const warm = a.calore * 0.6;
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const r = gray + (d[i] - gray) * fs;
    const g = gray + (d[i + 1] - gray) * fs;
    const b = gray + (d[i + 2] - gray) * fs;
    // Uint8ClampedArray limita automaticamente i valori a 0–255.
    d[i] = (r - 128) * fc + 128 + add + warm;
    d[i + 1] = (g - 128) * fc + 128 + add;
    d[i + 2] = (b - 128) * fc + 128 + add - warm;
  }
}

function regolaCanvas(src, adj) {
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  applicaRegolazioni(img.data, adj);
  ctx.putImageData(img, 0, 0);
  return out;
}

const luminoso = hex => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255) > 150;
};

// Disegna penna e testo. Coordinate normalizzate 0–1, così la stessa funzione
// serve per l'anteprima e per il file finale a piena risoluzione.
function disegnaSegni(ctx, w, h, segni) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.textBaseline = 'top';
  for (const s of segni) {
    if (s.tipo === 'penna') {
      ctx.strokeStyle = s.colore;
      ctx.lineWidth = s.spessore * w;
      ctx.beginPath();
      s.punti.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
      ctx.stroke();
    } else {
      const px = s.dimensione * w;
      ctx.font = `600 ${px}px ${FONT_FOTO}`;
      // Contorno di contrasto, così il testo si legge su qualsiasi sfondo.
      ctx.lineWidth = Math.max(1, px * 0.12);
      ctx.strokeStyle = luminoso(s.colore) ? '#2a1f18' : '#ffffff';
      ctx.strokeText(s.testo, s.x * w, s.y * h);
      ctx.fillStyle = s.colore;
      ctx.fillText(s.testo, s.x * w, s.y * h);
    }
  }
}

async function apriEditor(sorgente, salva) {
  let bmp;
  try { bmp = await createImageBitmap(sorgente); }
  catch { toast('Impossibile aprire questa foto.', 'errore'); return; }
  const full = document.createElement('canvas');
  full.width = bmp.width;
  full.height = bmp.height;
  full.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  const k = Math.min(1, 1000 / Math.max(full.width, full.height));
  const prev = document.createElement('canvas');
  prev.width = Math.round(full.width * k);
  prev.height = Math.round(full.height * k);
  prev.getContext('2d').drawImage(full, 0, 0, prev.width, prev.height);

  chiudiEditor();
  editor = {
    full, prev, salva,
    adjCanvas: prev,
    adj: { ...ZERO_REGOLAZIONI },
    crop: { x: 0, y: 0, w: 1, h: 1 },
    proporzione: 'libera',
    segni: [],
    strumento: 'ritaglia',
    modo: 'penna',
    colore: COLORI_PENNA[0],
    spessore: 'normale',
    dimensioneTesto: 'medio',
    testo: '',
    posTesto: null,
    modificata: false,
  };

  const el = document.createElement('div');
  el.id = 'editor';
  el.className = 'editor';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Modifica foto');
  el.innerHTML = `
    <div class="ed-top">
      <button type="button" class="btn ghost small" data-ed="annulla">Annulla</button>
      <span class="ed-title">Modifica foto</span>
      <button type="button" class="btn primary small" data-ed="salva">Salva foto</button>
    </div>
    <div class="ed-stage-wrap">
      <div class="ed-stage" id="edStage" style="--ar:${full.width / full.height}">
        <canvas id="edCanvas" width="${prev.width}" height="${prev.height}"></canvas>
        <div class="ed-crop" id="edCrop" data-h="m" hidden>
          <span class="ed-h" data-h="nw"></span><span class="ed-h" data-h="ne"></span>
          <span class="ed-h" data-h="sw"></span><span class="ed-h" data-h="se"></span>
        </div>
      </div>
    </div>
    <nav class="ed-tabs" role="tablist">
      <button type="button" role="tab" data-strumento="ritaglia">✂️ Ritaglia</button>
      <button type="button" role="tab" data-strumento="colore">🎨 Luce e colore</button>
      <button type="button" role="tab" data-strumento="disegna">✏️ Penna e testo</button>
    </nav>
    <div class="ed-panel" id="edPanel"></div>`;
  document.body.append(el);
  document.body.style.overflow = 'hidden';
  el.addEventListener('click', gestisciClickEditor);
  el.addEventListener('input', gestisciInputEditor);
  collegaStage($('#edStage'));
  document.addEventListener('keydown', tastoEditor);
  mostraPannello();
  aggiornaCrop();
  ridisegna();
}

function chiudiEditor() {
  document.removeEventListener('keydown', tastoEditor);
  $('#editor')?.remove();
  editor = null;
  trascinamento = null;
  document.body.style.overflow = '';
}

function tastoEditor(e) {
  if (e.key === 'Escape') chiudiEditor();
}

function mostraPannello() {
  const ed = editor;
  const p = $('#edPanel');
  document.querySelectorAll('[data-strumento]').forEach(b => {
    const on = b.dataset.strumento === ed.strumento;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#edCrop').hidden = ed.strumento !== 'ritaglia';

  if (ed.strumento === 'ritaglia') {
    p.innerHTML = `
      <p class="hint">Trascina il riquadro per spostarlo, o un angolo per cambiarne la misura.</p>
      <div class="ed-seg">${Object.keys(PROPORZIONI).map(k => `
        <button type="button" data-prop="${k}" class="${k === ed.proporzione ? 'on' : ''}">${k === 'libera' ? 'Libera' : k}</button>`).join('')}</div>
      <div class="ed-row"><button type="button" class="btn soft small" data-azione="tutta">Tutta la foto</button></div>`;
  } else if (ed.strumento === 'colore') {
    p.innerHTML = REGOLAZIONI.map(([k, nome]) => `
      <label class="ed-slider"><span>${nome}</span>
        <input type="range" min="-100" max="100" step="1" value="${ed.adj[k]}" data-adj="${k}">
        <output>${ed.adj[k]}</output>
      </label>`).join('') + `
      <div class="ed-row"><button type="button" class="btn soft small" data-azione="reset-colore">Ripristina luce e colore</button></div>`;
  } else {
    p.innerHTML = `
      <div class="ed-seg">
        <button type="button" data-modo="penna" class="${ed.modo === 'penna' ? 'on' : ''}">✏️ Penna</button>
        <button type="button" data-modo="testo" class="${ed.modo === 'testo' ? 'on' : ''}">🔤 Testo</button>
      </div>
      <div class="ed-swatches" role="group" aria-label="Colore">${COLORI_PENNA.map(c => `
        <button type="button" class="sw ${c === ed.colore ? 'on' : ''}" data-colore="${c}" style="background:${c}" aria-label="Colore ${c}"></button>`).join('')}</div>
      ${ed.modo === 'penna' ? `
        <div class="ed-seg">${Object.entries(ETICHETTE_SPESSORE).map(([k, nome]) => `
          <button type="button" data-spessore="${k}" class="${k === ed.spessore ? 'on' : ''}">${nome}</button>`).join('')}</div>
        <p class="hint">Trascina sulla foto per disegnare con il colore scelto.</p>`
      : `
        <input type="text" id="edTesto" maxlength="80" autocomplete="off" placeholder="Scrivi il testo da mettere sulla foto" value="${esc(ed.testo)}">
        <div class="ed-seg">${Object.entries(ETICHETTE_DIMENSIONE).map(([k, nome]) => `
          <button type="button" data-dimensione="${k}" class="${k === ed.dimensioneTesto ? 'on' : ''}">${nome}</button>`).join('')}</div>
        <p class="hint" id="edHint"></p>
        <div class="ed-row"><button type="button" class="btn primary small" data-azione="aggiungi-testo">Aggiungi testo</button></div>`}
      <div class="ed-row">
        <button type="button" class="btn soft small" data-azione="annulla-segno">Annulla ultimo segno</button>
        <button type="button" class="btn danger small" data-azione="cancella-segni">Cancella tutto</button>
      </div>`;
    aggiornaTesto();
  }
}

function gestisciClickEditor(e) {
  const b = e.target.closest('button');
  if (!b || !editor) return;
  const ed = editor;
  const d = b.dataset;
  if (d.ed === 'annulla') return chiudiEditor();
  if (d.ed === 'salva') return salvaEditor();
  if (d.strumento) { ed.strumento = d.strumento; mostraPannello(); ridisegna(); return; }
  if (d.prop) {
    ed.proporzione = d.prop;
    centraProporzione();
    ed.modificata = true;
    aggiornaCrop();
    mostraPannello();
    return;
  }
  if (d.modo) { ed.modo = d.modo; mostraPannello(); ridisegna(); return; }
  if (d.colore) {
    ed.colore = d.colore;
    document.querySelectorAll('[data-colore]').forEach(s => s.classList.toggle('on', s === b));
    return;
  }
  if (d.spessore) { ed.spessore = d.spessore; mostraPannello(); return; }
  if (d.dimensione) { ed.dimensioneTesto = d.dimensione; mostraPannello(); return; }
  switch (d.azione) {
    case 'tutta':
      ed.proporzione = 'libera';
      ed.crop = { x: 0, y: 0, w: 1, h: 1 };
      ed.modificata = true;
      aggiornaCrop();
      mostraPannello();
      return;
    case 'reset-colore':
      ed.adj = { ...ZERO_REGOLAZIONI };
      mostraPannello();
      regolazioniCambiate();
      return;
    case 'annulla-segno':
      if (ed.segni.length) { ed.segni.pop(); ed.modificata = true; ridisegna(); }
      return;
    case 'cancella-segni':
      if (ed.segni.length && confirm('Eliminare tutti i segni e i testi sulla foto?')) {
        ed.segni = [];
        ed.modificata = true;
        ridisegna();
      }
      return;
    case 'aggiungi-testo':
      aggiungiTesto();
      return;
  }
}

function gestisciInputEditor(e) {
  if (!editor) return;
  const t = e.target;
  if (t.dataset.adj) {
    editor.adj[t.dataset.adj] = Number(t.value);
    t.nextElementSibling.textContent = t.value;
    regolazioniCambiate();
  } else if (t.id === 'edTesto') {
    editor.testo = t.value;
    aggiornaTesto();
  }
}

function regolazioniCambiate() {
  editor.modificata = true;
  if (frameRegolazioni) return;
  frameRegolazioni = requestAnimationFrame(() => {
    frameRegolazioni = 0;
    if (!editor) return;
    editor.adjCanvas = regolaCanvas(editor.prev, editor.adj);
    ridisegna();
  });
}

function aggiungiTesto() {
  const ed = editor;
  const testo = ed.testo.trim();
  if (!testo || !ed.posTesto) return;
  ed.segni.push({
    tipo: 'testo',
    colore: ed.colore,
    dimensione: DIMENSIONI_TESTO[ed.dimensioneTesto],
    x: ed.posTesto.x,
    y: ed.posTesto.y,
    testo,
  });
  ed.testo = '';
  ed.posTesto = null;
  ed.modificata = true;
  mostraPannello();
  ridisegna();
}

function aggiornaTesto() {
  if (!editor) return;
  const b = document.querySelector('[data-azione="aggiungi-testo"]');
  if (b) b.disabled = !(editor.posTesto && editor.testo.trim());
  const h = $('#edHint');
  if (h) h.textContent = editor.posTesto
    ? 'Posizione scelta: scrivi il testo e premi Aggiungi.'
    : 'Tocca la foto dove vuoi mettere il testo.';
}

function ridisegna() {
  if (!editor) return;
  const c = $('#edCanvas');
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(editor.adjCanvas, 0, 0, w, h);
  disegnaSegni(ctx, w, h, editor.segni);
  if (editor.strumento === 'disegna' && editor.modo === 'testo' && editor.posTesto) {
    const x = editor.posTesto.x * w, y = editor.posTesto.y * h, r = Math.max(8, w * 0.015);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }
}

/* ritaglio: rettangolo normalizzato {x,y,w,h}; il rapporto tiene conto delle proporzioni in pixel */
function centraProporzione() {
  const r = PROPORZIONI[editor.proporzione];
  if (r == null) return;
  const K = editor.full.width / editor.full.height;
  let w, h;
  if (K >= r) { h = 1; w = r / K; } else { w = 1; h = K / r; }
  const c = editor.crop;
  const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
  editor.crop = { w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) };
}

function aggiornaCrop() {
  const c = editor.crop;
  const box = $('#edCrop');
  box.style.left = `${c.x * 100}%`;
  box.style.top = `${c.y * 100}%`;
  box.style.width = `${c.w * 100}%`;
  box.style.height = `${c.h * 100}%`;
}

function ancoraCrop(h, c) {
  const destra = c.x + c.w, basso = c.y + c.h;
  return { nw: { x: destra, y: basso }, ne: { x: c.x, y: basso }, sw: { x: destra, y: c.y }, se: { x: c.x, y: c.y } }[h] ?? null;
}

function calcolaCrop(t, p) {
  const c = t.crop;
  if (t.h === 'm') {
    const dx = p.x - t.partenza.x, dy = p.y - t.partenza.y;
    return { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) };
  }
  const r = PROPORZIONI[editor.proporzione];
  const K = editor.full.width / editor.full.height;
  const a = t.ancora;
  const sx = p.x < a.x ? -1 : 1, sy = p.y < a.y ? -1 : 1;
  const maxW = sx > 0 ? 1 - a.x : a.x;
  const maxH = sy > 0 ? 1 - a.y : a.y;
  const minW = 0.05;
  let w = clamp(Math.abs(p.x - a.x), minW, Math.max(minW, maxW));
  let h = clamp(Math.abs(p.y - a.y), minW, Math.max(minW, maxH));
  if (r != null) {
    h = w * K / r;
    if (h > maxH) { h = maxH; w = h * r / K; }
  }
  return { x: sx > 0 ? a.x : a.x - w, y: sy > 0 ? a.y : a.y - h, w, h };
}

function puntoStage(e) {
  const r = $('#edStage').getBoundingClientRect();
  return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
}

function collegaStage(stage) {
  stage.addEventListener('pointerdown', e => {
    const ed = editor;
    if (!ed) return;
    const p = puntoStage(e);
    if (ed.strumento === 'ritaglia') {
      const h = e.target.dataset.h;
      if (!h) return;
      trascinamento = { tipo: 'ritaglia', h, partenza: p, crop: { ...ed.crop }, ancora: ancoraCrop(h, ed.crop) };
    } else if (ed.strumento === 'disegna' && ed.modo === 'penna') {
      ed.segni.push({ tipo: 'penna', colore: ed.colore, spessore: SPESSORI[ed.spessore], punti: [[p.x, p.y], [p.x, p.y]] });
      ed.modificata = true;
      trascinamento = { tipo: 'penna' };
    } else if (ed.strumento === 'disegna') {
      ed.posTesto = p;
      aggiornaTesto();
      ridisegna();
      return;
    } else {
      return;
    }
    stage.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  stage.addEventListener('pointermove', e => {
    const ed = editor;
    if (!trascinamento || !ed) return;
    const p = puntoStage(e);
    if (trascinamento.tipo === 'penna') {
      ed.segni.at(-1).punti.push([p.x, p.y]);
      ridisegna();
    } else {
      ed.crop = calcolaCrop(trascinamento, p);
      ed.modificata = true;
      aggiornaCrop();
    }
  });
  const fine = () => { trascinamento = null; };
  stage.addEventListener('pointerup', fine);
  stage.addEventListener('pointercancel', fine);
}

function esportaFoto(ed) {
  const W = ed.full.width, H = ed.full.height;
  const adj = regolaCanvas(ed.full, ed.adj);
  disegnaSegni(adj.getContext('2d'), W, H, ed.segni);
  const c = ed.crop;
  const sx = Math.round(c.x * W), sy = Math.round(c.y * H);
  const sw = Math.max(1, Math.round(c.w * W)), sh = Math.max(1, Math.round(c.h * H));
  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  out.getContext('2d').drawImage(adj, sx, sy, sw, sh, 0, 0, sw, sh);
  return new Promise(res => out.toBlob(res, 'image/jpeg', 0.9));
}

async function salvaEditor() {
  const ed = editor;
  if (!ed) return;
  if (!ed.modificata) { chiudiEditor(); return; }
  const btn = $('[data-ed="salva"]');
  if (btn) btn.disabled = true;
  const blob = await esportaFoto(ed);
  if (editor !== ed) return; // nel frattempo l'utente ha annullato
  if (!blob) {
    toast('Impossibile salvare la foto modificata.', 'errore');
    if (btn) btn.disabled = false;
    return;
  }
  chiudiEditor();
  ed.salva(blob);
}

/* ---------- riepilogo ---------- */
/* ---------- riepilogo: statistiche e grafici (calcolati dai pezzi) ---------- */
const stimaDi = it => it.latest_estimate?.price ?? null;
const percento = (a, b) => (b ? `${Math.round(a / b * 100)}%` : '—');
const segno = n => (n > 0 ? '+' : n < 0 ? '−' : '') + euro(Math.abs(n));

// Raggruppa i pezzi per un campo di testo (maiuscole ignorate, si mostra la prima grafia).
function raggruppa(pezzi, campo, vuoto) {
  const gruppi = new Map();
  for (const it of pezzi) {
    const v = (it[campo] || '').trim();
    const k = v.toLocaleLowerCase('it');
    if (!gruppi.has(k)) gruppi.set(k, { label: v || vuoto, pezzi: [], vuoto: !v });
    gruppi.get(k).pezzi.push(it);
  }
  return [...gruppi.values()].map(g => {
    const attivi = g.pezzi.filter(it => !it.sold);
    return {
      label: g.label, vuoto: g.vuoto,
      n: attivi.length,
      venduti: g.pezzi.length - attivi.length,
      valore: attivi.reduce((t, it) => t + (stimaDi(it) ?? 0), 0),
      costo: attivi.reduce((t, it) => t + (it.acquisition_price ?? 0), 0),
    };
  }).filter(g => g.n > 0);
}

// Al massimo `max` righe: le altre confluiscono in "Altri".
function piegaAltri(gruppi, max) {
  if (gruppi.length <= max) return gruppi;
  const resto = gruppi.slice(max - 1);
  return [...gruppi.slice(0, max - 1), resto.reduce((a, g) => ({
    label: `Altri (${resto.length})`, vuoto: true, n: a.n + g.n, venduti: a.venduti + g.venduti,
    valore: a.valore + g.valore, costo: a.costo + g.costo,
  }), { n: 0, venduti: 0, valore: 0, costo: 0 })];
}

// Barre orizzontali, una sola serie: etichetta e valore sempre visibili, dettagli al passaggio.
function barreHtml(gruppi, metrica) {
  const val = g => (metrica === 'valore' ? g.valore : g.n);
  const ordinati = piegaAltri([...gruppi].sort((a, b) => val(b) - val(a) || a.label.localeCompare(b.label, 'it')), 8)
    .sort((a, b) => (a.vuoto - b.vuoto) || val(b) - val(a));
  const max = Math.max(1, ...ordinati.map(val));
  return `<div class="hbars">${ordinati.map(g => {
    const tip = `${g.label}: ${plur(g.n, 'pezzo', 'pezzi')} in collezione · stima ${euro(g.valore)}${g.costo ? ` · costo ${euro(g.costo)}` : ''}${g.venduti ? ` · ${g.venduti} venduti` : ''}`;
    return `<div class="hbar" tabindex="0" data-tip="${esc(tip)}">
      <span class="hbar-label">${esc(g.label)}</span>
      <span class="hbar-track"><span class="hbar-fill" style="width:${Math.max(val(g) / max * 100, val(g) ? 1.5 : 0)}%"></span></span>
      <span class="hbar-val">${metrica === 'valore' ? euro(g.valore) : g.n}</span>
    </div>`;
  }).join('')}</div>`;
}

// Barre divergenti attorno allo zero: stima meno costo, per collezione.
function divergentiHtml(gruppi) {
  const righe = gruppi.map(g => ({ ...g, diff: g.valore - g.costo })).sort((a, b) => b.diff - a.diff);
  const max = Math.max(1, ...righe.map(g => Math.abs(g.diff)));
  return `<div class="dbars">${righe.map(g => {
    const w = Math.abs(g.diff) / max * 50;
    const tip = `${g.label}: stima ${euro(g.valore)} − costo ${euro(g.costo)} = ${segno(g.diff)}`;
    return `<div class="dbar" tabindex="0" data-tip="${esc(tip)}">
      <span class="hbar-label">${esc(g.label)}</span>
      <span class="dbar-track"><span class="dbar-fill ${g.diff < 0 ? 'neg' : 'pos'}" style="${g.diff < 0 ? `right:50%` : `left:50%`};width:${w}%"></span></span>
      <span class="hbar-val">${segno(g.diff)}</span>
    </div>`;
  }).join('')}</div>`;
}

// Pezzi in collezione mese per mese: +1 all'acquisto, −1 alla vendita.
function serieMensile(pezzi) {
  const mese = d => d.slice(0, 7);
  const delta = new Map();
  for (const it of pezzi) {
    if (!it.acquired_on) continue;
    delta.set(mese(it.acquired_on), (delta.get(mese(it.acquired_on)) || 0) + 1);
    if (it.sold && it.sale?.date) delta.set(mese(it.sale.date), (delta.get(mese(it.sale.date)) || 0) - 1);
  }
  if (!delta.size) return [];
  const mesi = [...delta.keys()].sort();
  let [y, m] = mesi[0].split('-').map(Number);
  const fine = [oggi().slice(0, 7), mesi[mesi.length - 1]].sort()[1];
  const serie = [];
  let tot = 0;
  for (;;) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    tot += delta.get(k) || 0;
    serie.push({ k, v: tot, d: delta.get(k) || 0 });
    if (k >= fine) break;
    if (++m > 12) { m = 1; y++; }
  }
  return serie;
}
const etichettaMese = (k, lungo) => new Date(Number(k.slice(0, 4)), Number(k.slice(5)) - 1, 1)
  .toLocaleDateString('it-IT', lungo ? { month: 'long', year: 'numeric' } : { month: 'short', year: '2-digit' });

// Linea a gradini disegnata sulla larghezza reale, con mirino e tooltip.
function disegnaAndamento(box, serie) {
  const W = Math.max(260, box.clientWidth), H = 210;
  const pad = { l: 34, r: 12, t: 12, b: 26 };
  const max = Math.max(1, ...serie.map(p => p.v));
  const passo = max <= 5 ? 1 : Math.ceil(max / 4 / 5) * 5 || 1;
  const yMax = Math.ceil(max / passo) * passo;
  const n = serie.length;
  const x = i => pad.l + (n === 1 ? (W - pad.l - pad.r) / 2 : i / (n - 1) * (W - pad.l - pad.r));
  const y = v => pad.t + (1 - v / yMax) * (H - pad.t - pad.b);
  let d = `M${x(0)},${y(serie[0].v)}`;
  for (let i = 1; i < n; i++) d += `H${x(i)}V${y(serie[i].v)}`;
  const griglia = [];
  for (let v = 0; v <= yMax; v += passo) {
    griglia.push(`<line class="viz-grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="viz-tick" x="${pad.l - 8}" y="${y(v)}" text-anchor="end" dominant-baseline="middle">${v}</text>`);
  }
  // Etichette dei mesi distanziate almeno 64px, sempre la prima e l'ultima.
  const tacche = [0];
  for (let i = 1; i < n - 1; i++) if (x(i) - x(tacche[tacche.length - 1]) >= 64 && x(n - 1) - x(i) >= 64) tacche.push(i);
  if (n > 1) tacche.push(n - 1);
  const mesi = tacche.map(i => `<text class="viz-tick" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'}">${etichettaMese(serie[i].k)}</text>`);
  box.innerHTML = `<svg class="viz-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Pezzi in collezione nel tempo: da ${serie[0].v} a ${serie[n - 1].v}">
    ${griglia.join('')}${mesi.join('')}
    <path class="viz-line" d="${d}"/>
    <circle class="viz-dot-end" cx="${x(n - 1)}" cy="${y(serie[n - 1].v)}" r="4"/>
    <g class="viz-cross" hidden><line class="viz-cross-line" y1="${pad.t}" y2="${H - pad.b}"/><circle class="viz-dot" r="5"/></g>
    <rect class="viz-hit" x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${H}"/>
  </svg>`;
  const svg = box.querySelector('svg'), cross = svg.querySelector('.viz-cross');
  const muovi = e => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - pad.l) / Math.max(1, W - pad.l - pad.r) * (n - 1))));
    const p = serie[i];
    cross.hidden = false;
    cross.querySelector('line').setAttribute('x1', x(i));
    cross.querySelector('line').setAttribute('x2', x(i));
    cross.querySelector('circle').setAttribute('cx', x(i));
    cross.querySelector('circle').setAttribute('cy', y(p.v));
    mostraTip(`${etichettaMese(p.k, true)}: ${plur(p.v, 'pezzo', 'pezzi')}${p.d ? ` (${p.d > 0 ? '+' : '−'}${Math.abs(p.d)} nel mese)` : ''}`,
      r.left + x(i), r.top + y(p.v));
  };
  const esci = () => { cross.hidden = true; nascondiTip(); };
  svg.addEventListener('pointermove', muovi);
  svg.addEventListener('pointerdown', muovi);
  svg.addEventListener('pointerleave', esci);
}

// Tooltip condiviso dai grafici.
function mostraTip(testo, cx, cy) {
  let tip = $('#viz-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'viz-tip';
    tip.className = 'viz-tip';
    tip.setAttribute('role', 'status');
    document.body.append(tip);
  }
  tip.textContent = testo;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, cx - w / 2))}px`;
  tip.style.top = `${cy - h - 12 < 8 ? cy + 16 : cy - h - 12}px`;
}
function nascondiTip() { const t = $('#viz-tip'); if (t) t.hidden = true; }

let chiudiRiepilogo = null;
async function riepilogo() {
  chiudiRiepilogo?.();
  const [s, tutti] = await Promise.all([api('/api/summary'), api('/api/items?filter=all')]);
  const margineClasse = s.margin > 0 ? 'positive' : s.margin < 0 ? 'negative' : '';
  const attivi = tutti.filter(it => !it.sold);
  const conStima = attivi.filter(it => stimaDi(it) != null);
  const conCosto = attivi.filter(it => it.acquisition_price != null);
  const confronto = attivi.filter(it => stimaDi(it) != null && it.acquisition_price);
  const costoConfronto = confronto.reduce((t, it) => t + it.acquisition_price, 0);
  const rival = costoConfronto ? (confronto.reduce((t, it) => t + stimaDi(it), 0) - costoConfronto) / costoConfronto : 0;
  const serie = serieMensile(tutti);
  const senzaData = tutti.filter(it => !it.acquired_on).length;

  const stat = (label, value, sub = '', extra = '') => `
    <div class="stat ${extra}"><span class="label">${label}</span><span class="value">${value}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</div>`;

  render(`
    <header class="page-head">
      <div>
        <p class="eyebrow">Panoramica</p>
        <h1>Riepilogo</h1>
      </div>
    </header>

    <div class="stats">
      <div class="stat hero">
        <span class="label">Valore stimato della collezione</span>
        <span class="value">${euro(s.estimated_value)}</span>
        <span class="sub">${s.without_estimate ? `${plur(s.without_estimate, 'pezzo senza stima', 'pezzi senza stima')}` : `${plur(s.in_collection, 'pezzo', 'pezzi')} in collezione`}</span>
      </div>
      ${stat('In collezione', s.in_collection, 'pezzi attivi')}
      ${stat('Archiviati', s.archived, 'pezzi venduti')}
      ${stat('Costo collezione', euro(s.cost_collection), 'prezzo di acquisto')}
      ${stat('Incassi', euro(s.revenue), 'dalle vendite')}
      ${stat('Margine', euro(s.margin), 'vendite − acquisto', margineClasse)}
    </div>

    <section class="panel" style="margin-bottom:16px">
      <h2>I più preziosi</h2>
      ${s.top.length
        ? `<ol class="ranking">${s.top.map((t, i) => `
            <li><span class="pos">${i + 1}</span><a href="#/pezzo/${t.id}"><strong>${esc(t.name)}</strong></a><span class="price">${euro(t.value)}</span></li>`).join('')}</ol>`
        : '<p class="muted">Nessuna stima ancora.</p>'}
    </section>

    <h2 class="sez-titolo">Statistiche</h2>
    <div class="stats stats-3">
      ${stat('Stima media', attivi.length && conStima.length ? euro(conStima.reduce((t, it) => t + stimaDi(it), 0) / conStima.length) : '?', `su ${plur(conStima.length, 'pezzo stimato', 'pezzi stimati')}`)}
      ${stat('Prezzo medio d\'acquisto', conCosto.length ? euro(conCosto.reduce((t, it) => t + it.acquisition_price, 0) / conCosto.length) : '?', `su ${plur(conCosto.length, 'pezzo', 'pezzi')} con prezzo`)}
      ${stat('Rivalutazione', confronto.length ? `${rival >= 0 ? '+' : '−'}${Math.abs(Math.round(rival * 100))}%` : '—',
        confronto.length ? `stima vs costo su ${plur(confronto.length, 'pezzo', 'pezzi')}` : 'servono stima e costo', confronto.length ? (rival > 0 ? 'positive' : rival < 0 ? 'negative' : '') : '')}
      ${stat('Con scatola', percento(attivi.filter(it => it.has_box).length, attivi.length), `${attivi.filter(it => it.has_box).length} di ${attivi.length}`)}
      ${stat('Con foto', percento(attivi.filter(it => it.photos.length).length, attivi.length), `${attivi.filter(it => it.photos.length).length} di ${attivi.length}`)}
      ${stat('Senza stima', s.without_estimate, s.without_estimate ? 'da valutare' : 'tutti stimati')}
    </div>

    <div class="viz-grid-layout">
      <section class="panel viz-panel viz-wide">
        <h2>Pezzi in collezione nel tempo</h2>
        ${serie.length
          ? `<p class="muted small">Acquisti meno vendite, mese per mese${senzaData ? ` · ${plur(senzaData, 'pezzo', 'pezzi')} senza data d'acquisto esclusi` : ''}.</p>
             <div id="viz-andamento" class="viz-box"></div>
             <details class="viz-dati"><summary>Mostra i dati</summary>
               <table><thead><tr><th>Mese</th><th>Variazione</th><th>Totale</th></tr></thead><tbody>
               ${serie.filter(p => p.d).map(p => `<tr><td>${etichettaMese(p.k, true)}</td><td>${p.d > 0 ? '+' : '−'}${Math.abs(p.d)}</td><td>${p.v}</td></tr>`).join('')}
               </tbody></table></details>`
          : '<p class="muted">Aggiungi la data d\'acquisto ai pezzi per vedere l\'andamento.</p>'}
      </section>
      ${[['brand', 'Per brand', 'Senza brand'], ['collection', 'Per collezione', 'Senza collezione'],
         ['colour', 'Per colore', 'Senza colore'], ['condition', 'Per stato di conservazione', 'Non indicato']]
        .map(([campo, titolo, vuoto]) => `
      <section class="panel viz-panel" data-campo="${campo}" data-vuoto="${esc(vuoto)}">
        <div class="viz-head">
          <h2>${titolo}</h2>
          <div class="viz-seg" role="group" aria-label="Misura">
            <button type="button" data-metrica="n" class="on" aria-pressed="true">Pezzi</button>
            <button type="button" data-metrica="valore" aria-pressed="false">Valore</button>
          </div>
        </div>
        <div class="viz-body">${attivi.length ? barreHtml(raggruppa(attivi, campo, vuoto), 'n') : '<p class="muted">Nessun pezzo in collezione.</p>'}</div>
      </section>`).join('')}
      <section class="panel viz-panel viz-wide">
        <h2>Stima rispetto al costo, per collezione</h2>
        ${confronto.length
          ? `<p class="muted small">Solo i pezzi in collezione con stima e prezzo d'acquisto. <span class="viz-key"><i class="pos"></i>guadagno</span> <span class="viz-key"><i class="neg"></i>perdita</span></p>
             ${divergentiHtml(raggruppa(confronto, 'collection', 'Senza collezione'))}`
          : '<p class="muted">Servono pezzi con sia la stima sia il prezzo d\'acquisto.</p>'}
      </section>
    </div>

    <section class="panel" style="margin-top:16px">
      <h2>Backup</h2>
      <p class="muted small">Il backup ZIP contiene tutti i tuoi pezzi, con stime, note e foto.</p>
      <div class="photo-actions" style="margin-top:12px">
        <a class="btn primary" href="/api/backup" download>⬇️ Scarica backup (ZIP)</a>
        <label class="btn soft">⬆️ Ripristina da ZIP
          <input type="file" id="ripristino" accept=".zip,application/zip" hidden>
        </label>
      </div>
      <p class="hint">Il ripristino aggiunge i pezzi del backup a quelli già presenti: non cancella nulla.</p>
      <div class="zona-pericolo">
        <h3>Cancella tutti i dati</h3>
        <p class="muted small">Elimina per sempre tutti i tuoi pezzi, foto, stime, note, etichette e pacchi con pagamenti e tracciamenti. Il profilo resta. Scarica prima un backup.</p>
        <button type="button" class="btn danger" id="cancella-tutto">Cancella tutti i dati…</button>
      </div>
    </section>`);

  // Grafici: cambio misura, tooltip al passaggio, ridisegno della linea al ridimensionamento.
  const fine = new AbortController();
  chiudiRiepilogo = () => { fine.abort(); nascondiTip(); chiudiRiepilogo = null; };
  window.addEventListener('hashchange', () => chiudiRiepilogo?.(), { signal: fine.signal });
  const app = $('#app');
  app.addEventListener('click', e => {
    const b = e.target.closest('[data-metrica]');
    if (!b) return;
    const pan = b.closest('.viz-panel');
    pan.querySelectorAll('[data-metrica]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    pan.querySelector('.viz-body').innerHTML = barreHtml(raggruppa(attivi, pan.dataset.campo, pan.dataset.vuoto), b.dataset.metrica);
  }, { signal: fine.signal });
  const tipDa = el => { const r = el.getBoundingClientRect(); mostraTip(el.dataset.tip, r.left + r.width / 2, r.top); };
  app.addEventListener('pointerover', e => { const el = e.target.closest('[data-tip]'); if (el) tipDa(el); }, { signal: fine.signal });
  app.addEventListener('pointerout', e => { if (e.target.closest('[data-tip]') && !e.relatedTarget?.closest?.('[data-tip]')) nascondiTip(); }, { signal: fine.signal });
  app.addEventListener('focusin', e => { const el = e.target.closest('[data-tip]'); if (el) tipDa(el); }, { signal: fine.signal });
  app.addEventListener('focusout', nascondiTip, { signal: fine.signal });
  window.addEventListener('scroll', nascondiTip, { passive: true, signal: fine.signal });
  const box = $('#viz-andamento');
  if (box) {
    disegnaAndamento(box, serie);
    let w = box.clientWidth;
    window.addEventListener('resize', () => { if (box.clientWidth !== w) { w = box.clientWidth; disegnaAndamento(box, serie); } }, { signal: fine.signal });
  }

  $('#cancella-tutto').addEventListener('click', confermaCancellazioneTotale);
  $('#ripristino').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!confirm(`Aggiungere i pezzi del backup "${file.name}"? I pezzi già presenti restano.`)) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await api('/api/backup/restore', { method: 'POST', body: fd });
      toast(`Ripristinati ${plur(r.importati, 'pezzo', 'pezzi')}`);
      riepilogo();
    } catch (err) {
      toast(err.message, 'errore');
    }
  });
}

// Cancellazione di tutti i dati: si conferma digitando la frase esatta (verificata anche dal server).
const FRASE_CANCELLAZIONE = 'SONO SICURO DI QUELLO CHE FACCIO';
function confermaCancellazioneTotale() {
  const ov = document.createElement('div');
  ov.className = 'sheet-overlay';
  ov.innerHTML = `
    <div class="sheet-panel" role="alertdialog" aria-modal="true" aria-labelledby="canc-titolo" aria-describedby="canc-testo">
      <div class="sheet-head">
        <h2 id="canc-titolo">Cancellare tutti i dati?</h2>
        <button type="button" class="x-btn" data-chiudi aria-label="Chiudi">×</button>
      </div>
      <div id="canc-testo">
        <p>Verranno eliminati <strong>per sempre</strong> tutti i pezzi, le foto, le stime, le note, le etichette e i pacchi (con pagamenti e tracciamenti). Non si può annullare: l'unico modo per recuperarli è un backup.</p>
        <p>Per confermare digita <strong class="frase-conferma">${FRASE_CANCELLAZIONE}</strong></p>
      </div>
      <label class="field"><span class="sr-only">Frase di conferma</span>
        <input id="canc-frase" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="${FRASE_CANCELLAZIONE}">
      </label>
      <div class="sheet-foot">
        <button type="button" class="btn ghost" data-chiudi>Annulla</button>
        <button type="button" class="btn danger" id="canc-conferma" disabled>Cancella tutto</button>
      </div>
    </div>`;
  document.body.append(ov);
  document.body.classList.add('no-scroll');
  const chiudi = () => { ov.remove(); document.body.classList.remove('no-scroll'); window.removeEventListener('hashchange', chiudi); };
  window.addEventListener('hashchange', chiudi);
  const input = ov.querySelector('#canc-frase'), btn = ov.querySelector('#canc-conferma');
  input.addEventListener('input', () => { btn.disabled = input.value.trim() !== FRASE_CANCELLAZIONE; });
  input.addEventListener('paste', e => e.preventDefault());  // la frase va digitata, non incollata
  ov.addEventListener('keydown', e => { if (e.key === 'Escape') chiudi(); });
  ov.addEventListener('click', async e => {
    if (e.target === ov || e.target.closest('[data-chiudi]')) { chiudi(); return; }
    if (e.target !== btn || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Cancellazione…';
    try {
      const r = await api('/api/wipe', json('POST', { conferma: input.value.trim() }));
      chiudi();
      toast(`Cancellati ${plur(r.pezzi, 'pezzo', 'pezzi')} e ${plur(r.pacchi, 'pacco', 'pacchi')}`);
      state.suggestions = null;
      riepilogo();
    } catch (err) {
      toast(err.message, 'errore');
      btn.textContent = 'Cancella tutto';
      btn.disabled = input.value.trim() !== FRASE_CANCELLAZIONE;
    }
  });
  input.focus();
}

/* ---------- accesso ---------- */
function setChrome(attivo) {
  $('#nav').hidden = !attivo;
  $('#azioni').hidden = !attivo;
  $('#utente').textContent = attivo && state.user ? state.user.username : '';
}

function renderAuth(pagina) {
  const accesso = pagina !== 'registrati';
  render(`
    <div class="auth">
      <div class="auth-card panel">
        <div class="auth-brand">
          <span class="logo" aria-hidden="true">T</span>
          <h1>Catalogo</h1>
          <p class="muted small">La tua collezione di ceramiche</p>
        </div>
        <div class="auth-tabs">
          <a href="#/accedi" class="${accesso ? 'on' : ''}">Accedi</a>
          <a href="#/registrati" class="${accesso ? '' : 'on'}">Registrati</a>
        </div>
        <form id="auth-form" novalidate>
          <label class="field">Nome utente
            <input name="username" type="text" autocomplete="username" autocapitalize="none" required>
          </label>
          <label class="field">Password
            <input name="password" type="password" autocomplete="${accesso ? 'current-password' : 'new-password'}" required>
          </label>
          ${accesso
            ? '<label class="check-row"><input type="checkbox" name="ricordami" checked> Ricordami su questo dispositivo</label>'
            : '<p class="hint">Il profilo dovrà essere abilitato dall\'amministratore prima del primo accesso.</p>'}
          <p id="auth-msg" class="auth-msg" role="alert"></p>
          <button class="btn primary block" type="submit">${accesso ? 'Accedi' : 'Crea profilo'}</button>
        </form>
      </div>
    </div>`);

  $('#auth-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const msg = $('#auth-msg');
    const btn = f.querySelector('button[type="submit"]');
    msg.textContent = '';
    btn.disabled = true;
    const corpo = { username: f.elements.username.value.trim(), password: f.elements.password.value };
    try {
      if (accesso) {
        corpo.ricordami = f.elements.ricordami.checked;
        state.user = await api('/api/login', json('POST', corpo));
        location.hash = '#/pezzi/collezione';
      } else {
        const r = await api('/api/register', json('POST', corpo));
        $('.auth-card').innerHTML = `
          <div class="auth-done">
            <span class="big">🏺</span>
            <h2>Richiesta inviata</h2>
            <p class="muted">${esc(r.message)}</p>
            <a class="btn primary" href="#/accedi">Vai al login</a>
          </div>`;
      }
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
    }
  });
}

async function logout() {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* sessione già chiusa */ }
  state.user = null;
  state.q = '';
  location.hash = '#/accedi';
}

/* ---------- avvio ---------- */
$('#esci').addEventListener('click', logout);
// Versione nella barra in alto (tag git dell'ultimo commit o id ridotto).
fetch('/api/version').then(r => r.json()).then(({ version }) => {
  const el = $('#versione');
  if (!version || !el) return;
  el.textContent = version;
  el.hidden = false;
}).catch(() => {});

window.addEventListener('hashchange', route);
route();
