'use strict';
/* Stampa delle etichette di un pacco o di un singolo pezzo su stampante termica: Bluetooth (BLE) o porta seriale, dalla pagina.
   L'etichetta è disegnata su un canvas alla risoluzione della stampante (di solito 203 dpi = 8 punti per mm) e inviata
   come immagine: così caratteri accentati e simbolo dell'euro non dipendono dalla stampante. */

const PUNTI_MM = 8;
const SOFTWARE = 'thuncat';  // come nella nota in PDF
const CHIAVE_STAMPA = 'catalogo-stampa';
const STAMPA_BASE = { tipo: 'contenuto', linguaggio: 'escpos', larghezza: 48, altezza: '', spazio: 2, copie: 1, contrasto: 3, qr: true, qrDim: 100, indirizzo: true, locker: true, destinatario: false, prezzi: false, valore: false };
// Servizi BLE usati dalle stampanti termiche più comuni: il browser dà accesso solo a quelli dichiarati qui.
const SERVIZI_STAMPA = [
  '000018f0-0000-1000-8000-00805f9b34fb', '0000ff00-0000-1000-8000-00805f9b34fb', '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000fff0-0000-1000-8000-00805f9b34fb', '0000ae30-0000-1000-8000-00805f9b34fb', '0000af30-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
];
// Canali di scrittura noti, in ordine di preferenza: alcune stampanti ne espongono altri che non stampano.
const CANALI_STAMPA = ['0000ae01-', '49535343-8841-', '0000ff02-', '00002af1-'];
let stampante = null;  // resta collegata passando da un pacco all'altro (vedi «collegamento»)
let statoStampante = null;  // aggiorna lo stato mostrato nella pagina aperta
// PeriPage: rotolo da 57 mm con 48 mm stampabili; la A6+ è più fitta (304 dpi).
const PERIPAGE = { 'peripage-a6': { punti: 8 }, 'peripage-a6p': { punti: 12 } };
const X5 = 'x5';  // stampantine «gattino» (X5, GB01, GT01, MX05…): BLE, 384 punti, protocollo proprio
// Contrasto da 1 a 5, tradotto nel comando di ogni stampante. In ESC/POS manca un comando comune a tutte:
// cambia la soglia del nero, cioè lo spessore dei tratti.
const CONTRASTO = {
  x5: [0x20, 0x30, 0x40, 0x80, 0xff],   // calore della testina
  goojprt: [50, 65, 80, 120, 160],      // durata del riscaldamento, 80 di fabbrica
  peripage: [0, 0, 1, 2, 2],            // ha solo tre livelli
  tspl: [4, 6, 8, 11, 15],
  escpos: [90, 120, 150, 180, 210],
};
const contrasto = (o, tipo) => CONTRASTO[tipo][Math.min(5, Math.max(1, Math.round(Number(o.contrasto)) || 3)) - 1];
const GOOJPRT = 'goojprt';  // PT-210, MTP-2, MTP-3…: ESC/POS con calore regolabile, senza avviso di memoria piena
const NOMI_GOOJPRT = /^(goojprt|pt-2|mtp-|mpt-|mp210|mp583)/i;
const FISSA_48 = l => l === X5 || !!PERIPAGE[l];  // stampanti con larghezza di stampa fissa di 48 mm
const puntiMm = o => PERIPAGE[o.linguaggio]?.punti ?? PUNTI_MM;

// Le impostazioni stanno in un cookie (un anno). `stampanti` ricorda quelle di ogni stampante, per nome.
const PER_STAMPANTE = ['linguaggio', 'larghezza', 'altezza', 'spazio', 'contrasto'];
const MAX_STAMPANTI = 6;  // un cookie può contenere al massimo 4 KB
function opzioniStampa() {
  const cookie = document.cookie.split('; ').find(c => c.startsWith(`${CHIAVE_STAMPA}=`));
  try {
    // Prima del cookie le impostazioni erano in localStorage.
    const o = JSON.parse(cookie ? decodeURIComponent(cookie.slice(CHIAVE_STAMPA.length + 1)) : localStorage.getItem(CHIAVE_STAMPA));
    return { ...STAMPA_BASE, ...o, stampanti: { ...o?.stampanti } };
  } catch { return { ...STAMPA_BASE, stampanti: {} }; }
}
function salvaOpzioniStampa(o) {
  if (collegata()) {
    const { [stampante.nome]: _, ...altre } = o.stampanti;
    o.stampanti = Object.fromEntries([...Object.entries(altre), [stampante.nome, Object.fromEntries(PER_STAMPANTE.map(k => [k, o[k]]))]].slice(-MAX_STAMPANTI));
  }
  document.cookie = `${CHIAVE_STAMPA}=${encodeURIComponent(JSON.stringify(o))}; path=/; max-age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

/* ---------- codice QR ---------- */
// QR versione 3, correzione M (29 × 29 moduli, fino a 42 byte): basta per un UUID. Restituisce una matrice di 0 e 1.
function matriceQr(testo) {
  const N = 29, DATI = 44, CORR = 26;
  const byte = new TextEncoder().encode(testo);
  if (byte.length > 42) throw new Error('Testo troppo lungo per il codice QR.');
  // Dati: modo byte (0100), lunghezza, contenuto, chiusura e riempimento.
  let bit = '0100' + byte.length.toString(2).padStart(8, '0') + [...byte].map(b => b.toString(2).padStart(8, '0')).join('');
  bit += '0'.repeat(Math.min(4, DATI * 8 - bit.length));
  bit += '0'.repeat((8 - bit.length % 8) % 8);
  const parole = bit.match(/.{8}/g).map(b => parseInt(b, 2));
  for (let k = 0; parole.length < DATI; k++) parole.push(k % 2 ? 0x11 : 0xec);
  // Correzione d'errore Reed-Solomon su GF(256), polinomio 0x11d.
  const per = (a, b) => { let x = 0; for (; b; b >>= 1) { if (b & 1) x ^= a; a = a & 128 ? (a << 1) ^ 0x11d : a << 1; } return x; };
  let gen = [1];
  for (let k = 0, radice = 1; k < CORR; k++, radice = per(radice, 2)) {
    gen = [...gen, 0].map((c, i) => c ^ (i ? per(gen[i - 1], radice) : 0));
  }
  const resto = [...parole, ...Array(CORR).fill(0)];
  for (let i = 0; i < DATI; i++) { const c = resto[i]; if (c) gen.forEach((g, k) => { resto[i + k] ^= per(g, c); }); }
  const flusso = [...parole, ...resto.slice(DATI)].map(b => b.toString(2).padStart(8, '0')).join('');

  // Parti fisse: riquadri d'angolo, allineamento, righe di sincronia.
  const m = Array.from({ length: N }, () => Array(N).fill(0)), fisso = m.map(r => [...r]);
  const metti = (y, x, v) => { if (y >= 0 && x >= 0 && y < N && x < N) { m[y][x] = v ? 1 : 0; fisso[y][x] = 1; } };
  for (let i = 0; i < N; i++) { metti(6, i, i % 2 === 0); metti(i, 6, i % 2 === 0); }
  for (const [cy, cx] of [[3, 3], [3, N - 4], [N - 4, 3]]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(y), Math.abs(x)); metti(cy + y, cx + x, d !== 2 && d !== 4); }
  }
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) metti(22 + y, 22 + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
  // Formato: livello M (00) e maschera, con codice BCH; due copie.
  const formato = maschera => {
    let r = maschera << 10;
    for (let k = 14; k >= 10; k--) if (r >> k & 1) r ^= 0x537 << (k - 10);
    const f = (maschera << 10 | r) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const v = f >> i & 1;
      metti(i < 6 ? i : i < 8 ? i + 1 : N - 15 + i, 8, v);
      metti(8, i < 8 ? N - 1 - i : i === 8 ? 7 : 14 - i, v);
    }
    metti(N - 8, 8, 1);
  };
  formato(0);  // riserva le posizioni
  let k = 0;
  for (let dx = N - 1, su = true; dx > 0; dx -= 2, su = !su) {
    if (dx === 6) dx--;
    for (let i = 0; i < N; i++) for (const x of [dx, dx - 1]) { const y = su ? N - 1 - i : i; if (!fisso[y][x]) m[y][x] = Number(flusso[k++] ?? 0); }
  }
  // Maschera: quella con meno zone uniformi.
  const MASCHERE = [(y, x) => (y + x) % 2, y => y % 2, (y, x) => x % 3, (y, x) => (y + x) % 3, (y, x) => ((y >> 1) + Math.floor(x / 3)) % 2,
    (y, x) => y * x % 2 + y * x % 3, (y, x) => (y * x % 2 + y * x % 3) % 2, (y, x) => ((y + x) % 2 + y * x % 3) % 2];
  const inverti = f => { for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (!fisso[y][x] && f(y, x) === 0) m[y][x] ^= 1; };
  const peso = () => {
    let t = 0;
    for (let a = 0; a < N; a++) for (const v of [b => m[a][b], b => m[b][a]]) {
      for (let b = 1, n = 1; b <= N; b++) { if (b < N && v(b) === v(b - 1)) n++; else { if (n >= 5) t += n - 2; n = 1; } }
    }
    for (let y = 1; y < N; y++) for (let x = 1; x < N; x++) if (m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) t += 3;
    return t;
  };
  const pesi = MASCHERE.map((f, i) => { inverti(f); formato(i); const p = peso(); inverti(f); return p; });
  const scelta = pesi.indexOf(Math.min(...pesi));
  inverti(MASCHERE[scelta]); formato(scelta);
  return m;
}

/* ---------- disegno ---------- */
// Blocchi dell'etichetta: { qr, modulo, lato } (con `lato` il testo fino a { fineLato } sta alla sua sinistra) oppure { testo, px, peso, destra, linea, centro, intero, dopo, unito }.
function blocchiPacco(p, o) {
  const adesso = new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const b = [
    { testo: `Stampato il ${adesso.replace(', ', ' alle ')}`, px: 20, dopo: 0 },
    { testo: `${SOFTWARE}${o.versione ? ` versione ${o.versione}` : ''}`, px: 20, dopo: 6 },
    { linea: true },
    { testo: p.name || `Pacco n. ${p.id}`, px: 46, peso: 700, dopo: 6 },
  ];
  b.push({ testo: [p.name ? `Pacco n. ${p.id}` : '', plur(p.items.length, 'pezzo', 'pezzi'), dataIt(p.shipped_on || p.created_on)].filter(Boolean).join(' · '), px: 24, dopo: 4 });
  b.push(p.uuid && o.qr ? { qr: p.uuid } : { testo: p.uuid, px: 18, dopo: 8 });  // l'UUID in chiaro solo senza codice QR
  if (o.destinatario) {
    const righe = [p.recipient_name && { testo: p.recipient_name, px: 36, peso: 700 },
      ...[p.address, p.locker && `Locker: ${p.locker}`, p.phone && `Tel. ${p.phone}`].filter(Boolean).map(testo => ({ testo, px: 28 }))].filter(Boolean);
    if (righe.length) b.push({ linea: true }, ...righe);
  }
  b.push({ linea: true });
  p.items.forEach((i, n) => {
    b.push({ testo: `${n + 1}. ${i.name}`, px: 32, peso: 700, destra: o.prezzi && i.price != null ? euro(i.price) : '', dopo: 0, unito: true });
    b.push({ testo: [i.brand, i.collection, i.colour].filter(Boolean).join(' · '), px: 24, dopo: 10 });
  });
  if (o.prezzi) {
    // Come nella nota in PDF: sconto e spedizione solo se entrano nel totale, così i conti tornano.
    const spedizione = p.shipping_excluded ? 0 : p.shipping_cost;
    b.push({ linea: true });
    if (p.discount || spedizione) b.push({ testo: 'Totale pezzi', px: 28, destra: euro(p.items_total) });
    if (p.discount) b.push({ testo: 'Sconto', px: 28, destra: euro(-p.discount) });
    if (spedizione) b.push({ testo: 'Spedizione', px: 28, destra: euro(spedizione) });
    if (p.discount || spedizione) b.push({ linea: true });
    b.push({ testo: 'Totale', px: 42, peso: 700, destra: euro(p.total) });
  }
  return b.filter(x => x.linea || x.qr || x.testo);
}
function blocchiPezzo(p, i, n, o, accanto) {
  // `p.solo`: etichetta di un pezzo stampata dalla sua pagina, senza indicazioni del pacco.
  const pacco = !p.solo && { testo: p.name || `Pacco n. ${p.id}`, px: 24, destra: `${n + 1}/${p.items.length}` };
  // Altezza fissa: il codice QR sta a destra del testo, così il pezzo resta su una sola etichetta.
  // Con `accanto` anche il nome sta a sinistra del codice, che può così usare tutta l'altezza.
  if (o.qr && i.uuid && Number(o.altezza) > 0) {
    const nome = { testo: i.name, px: 48, peso: 700, dopo: 2 }, qr = { qr: i.uuid, lato: true };
    return [
      ...(accanto ? [qr, nome] : [nome, { linea: true }, qr]),
      { testo: [i.brand, i.collection].filter(Boolean).join(' · '), px: 28 },
      { testo: i.colour && `Colore: ${i.colour}`, px: 28 },
      o.prezzi && i.price != null && { testo: euro(i.price), intero: true, px: 48, peso: 700, dopo: 6 },
      pacco,
      { fineLato: true },
    ].filter(x => x && (x.linea || x.qr || x.fineLato || x.testo));
  }
  return [
    { testo: i.name, px: 48, peso: 700, dopo: 4 },
    { linea: true },
    { testo: [i.brand, i.collection].filter(Boolean).join(' · '), px: 30 },
    { testo: i.colour && `Colore: ${i.colour}`, px: 30 },
    o.prezzi && i.price != null && { testo: euro(i.price), intero: true, px: 56, peso: 700, dopo: 4 },
    pacco && { linea: true },
    pacco,
    o.qr && i.uuid ? { qr: i.uuid } : { testo: i.uuid, px: 18 },
  ].filter(x => x && (x.linea || x.qr || x.testo));
}
function blocchiDestinatario(p, o) {
  const dati = [
    { testo: p.recipient_name, px: 54, peso: 700, dopo: 8 },
    { testo: o.indirizzo && p.address, px: 42, dopo: 8 },
    { testo: o.locker && p.locker && `Locker: ${p.locker}`, px: 40, peso: 700, dopo: 8 },
    { testo: p.phone && `Tel. ${p.phone}`, px: 34 },
    { testo: p.email, px: 28 },
  ].filter(x => x.testo);
  return dati.length ? [{ testo: 'DESTINATARIO', px: 38, peso: 700, centro: true, dopo: 2 }, { linea: true }, ...dati] : [];
}
// I tre modelli: ognuno restituisce i fogli da stampare.
const MODELLI = {
  contenuto: { nome: 'Contenuto', sub: 'Tutti i pezzi del pacco', fogli: (p, o) => disegnaFogli(blocchiPacco(p, o), o), vuoto: 'Nessun pezzo nel pacco.', ok: p => p.items.length },
  pezzi: { nome: 'Singoli pezzi', sub: 'Un\'etichetta per pezzo', fogli: (p, o) => p.items.flatMap((i, n) => disegnaPezzo(p, i, n, o)), vuoto: 'Nessun pezzo nel pacco.', ok: p => p.items.length },
  destinatario: { nome: 'Destinatario', sub: 'Nome, indirizzo e recapiti', fogli: (p, o) => disegnaAdattato(blocchiDestinatario(p, o), o), vuoto: 'Nessun dato del destinatario da stampare.', ok: (p, o) => blocchiDestinatario(p, o).length },
};

const carattere = b => `${b.peso || 500} ${b.px}px Arial, Helvetica, sans-serif`;
// A capo per parole; una parola più larga della riga viene spezzata.
function righeTesto(ctx, testo, max) {
  const out = [];
  for (const paragrafo of String(testo).split(/\r?\n/)) {
    let riga = '';
    for (let parola of paragrafo.split(/[ \t]+/).filter(Boolean)) {
      if (riga && ctx.measureText(`${riga} ${parola}`).width <= max) { riga += ` ${parola}`; continue; }
      if (riga) out.push(riga);
      while (ctx.measureText(parola).width > max && parola.length > 1) {
        let n = parola.length - 1;
        while (n > 1 && ctx.measureText(parola.slice(0, n)).width > max) n--;
        out.push(parola.slice(0, n));
        out.spezzata = true;
        parola = parola.slice(n);
      }
      riga = parola;
    }
    if (riga) out.push(riga);
  }
  return out;
}

// Disegna i blocchi su uno o più fogli: con un'altezza fissa il contenuto prosegue sull'etichetta seguente.
// Con `prova` non disegna: dice solo se tutto sta su un foglio senza spezzare parole.
function disegnaFogli(blocchi, o, prova = false) {
  const W = o.larghezza * PUNTI_MM, M = 8;
  const H = Number(o.altezza) > 0 ? Math.round(o.altezza * PUNTI_MM) : 0;
  const ctx = document.createElement('canvas').getContext('2d');
  // Prima la composizione in righe, poi i fogli.
  const righe = [];
  let spezzata = false;
  let lato = null;  // codice QR a destra: altezza ancora da riempire
  for (let b of blocchi) {
    if (b.fineLato) { righe.push({ vuota: true, h: Math.max(0, lato.resto) }); lato = null; continue; }
    if (b.linea) { righe.push({ linea: true, h: 14 }); continue; }
    if (b.qr) {
      // Il più grande possibile: tutta la larghezza, o l'altezza rimasta sull'etichetta (se è poca, un'etichetta intera).
      let modulo = b.modulo;
      if (!modulo) {
        modulo = Math.min(QR_MAX, Math.floor((W - 2 * M) / 31));
        if (H) {
          const resta = Math.floor((H - 2 * M - righe.reduce((t, r) => t + r.h, 0)) / 35);
          modulo = Math.max(2, Math.min(modulo, resta >= 6 ? resta : Math.floor((H - 2 * M) / 35)));
        }
        modulo = moduloScelto(modulo, o);
      }
      righe.push({ qr: prova ? null : matriceQr(b.qr), modulo, lato: b.lato, h: b.lato ? 0 : 35 * modulo, unito: b.lato });
      if (b.lato) lato = { resto: 31 * modulo, w: W - 32 * modulo };
      continue;
    }
    ctx.font = carattere(b);
    // `intero`: mai a capo, piuttosto più piccolo.
    while (b.intero && b.px > 16 && ctx.measureText(b.testo).width > (lato ? lato.w : W) - 2 * M) { b = { ...b, px: b.px - 2 }; ctx.font = carattere(b); }
    const spazio = b.destra ? ctx.measureText(b.destra).width + 12 : 0;
    const w = lato ? lato.w : W;
    const testi = righeTesto(ctx, b.testo, w - 2 * M - spazio);
    spezzata ||= !!testi.spezzata;
    testi.forEach((t, k) => righe.push({
      t, b, w, destra: k === 0 ? b.destra : '', h: Math.ceil(b.px * 1.22) + (k === testi.length - 1 ? b.dopo ?? 4 : 0),
      unito: k < testi.length - 1 || !!b.unito || !!lato,  // non separare il nome dai suoi dettagli
    }));
    if (lato) lato.resto -= righe.slice(-testi.length).reduce((t, r) => t + r.h, 0);
  }
  const fogli = [[]];
  let y = M;
  for (let k = 0; k < righe.length;) {
    let fine = k;
    while (righe[fine].unito && fine < righe.length - 1) fine++;
    const gruppo = righe.slice(k, fine + 1), alto = gruppo.reduce((t, r) => t + r.h, 0);
    if (H && y + alto > H - M && fogli.at(-1).length) { fogli.push([]); y = M; }
    for (const r of gruppo) {  // un gruppo più alto dell'etichetta si divide comunque
      if (H && y + r.h > H - M && fogli.at(-1).length) { fogli.push([]); y = M; }
      fogli.at(-1).push({ ...r, y });
      y += r.h;
    }
    k = fine + 1;
  }
  if (prova) return fogli.length === 1 && !spezzata;
  return fogli.map(f => {
    const c = document.createElement('canvas');
    const alto = H || f.at(-1).y + f.at(-1).h + M, scala = puntiMm(o) / PUNTI_MM;  // composizione a 8 punti per mm
    c.width = W * scala;
    c.height = Math.ceil(alto * scala);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.scale(scala, scala);
    x.fillStyle = '#000'; x.textBaseline = 'top';
    for (const r of f) {
      if (r.vuota) continue;
      if (r.linea) { x.fillRect(M, r.y + 5, W - 2 * M, 3); continue; }
      if (r.qr) {
        c.qrMm = Math.round(29 * r.modulo / PUNTI_MM);
        const x0 = r.lato ? W - M - 30 * r.modulo : Math.round((W - 29 * r.modulo) / 2), y0 = r.y + (r.lato ? 1 : 3) * r.modulo;
        r.qr.forEach((riga, i) => riga.forEach((v, k) => { if (v) x.fillRect(x0 + k * r.modulo, y0 + i * r.modulo, r.modulo, r.modulo); }));
        continue;
      }
      x.font = carattere(r.b);
      x.textAlign = r.b.centro ? 'center' : 'left'; x.fillText(r.t, r.b.centro ? r.w / 2 : M, r.y);
      if (r.destra) { x.textAlign = 'right'; x.fillText(r.destra, r.w - M, r.y); }
    }
    return c;
  });
}

// Dimensione scelta dall'utente: da 0 (3 punti per modulo, 11 mm) a 100 (il massimo che ci sta).
function moduloScelto(max, o) {
  const d = Math.min(100, Math.max(0, Number(o.qrDim ?? 100)));
  return max <= 3 ? max : Math.round(3 + (max - 3) * (Number.isNaN(d) ? 100 : d) / 100);
}
const QR_MAX = 16;  // punti per modulo: un codice di quasi 6 cm
const ridotti = (blocchi, k, modulo) => blocchi.map(b => (b.linea || b.fineLato ? b : b.qr ? { ...b, modulo: b.lato ? modulo : b.modulo }
  : { ...b, px: Math.round(b.px * k), dopo: Math.round((b.dopo ?? 4) * k) }));
// Altezza fissa con codice QR: prima il codice più grande, poi il testo più grande che ci sta (non sotto il 60%).
function disegnaPezzo(p, i, n, o) {
  const modi = [false, true].map(accanto => blocchiPezzo(p, i, n, o, accanto));
  if (modi[0].some(b => b.lato)) {
    const componi = modulo => {
      if (o.larghezza * PUNTI_MM - 32 * modulo < 100) return null;  // almeno un centimetro per il testo
      for (let k = 100; k >= 60; k -= 5) for (const blocchi of modi) {
        const b = ridotti(blocchi, k / 100, modulo);
        if (disegnaFogli(b, o, true)) return b;
      }
      return null;
    };
    for (let max = QR_MAX; max >= 3; max--) {
      const grande = componi(max);
      if (!grande) continue;
      for (let m = moduloScelto(max, o); m < max; m++) { const b = componi(m); if (b) return disegnaFogli(b, o); }
      return disegnaFogli(grande, o);
    }
  }
  return disegnaAdattato(modi[0], o);
}
// Con un'altezza fissa rimpicciolisce il testo finché tutto sta su una sola etichetta (fino a metà, poi prosegue).
function disegnaAdattato(blocchi, o) {
  let fogli;
  for (let k = 1; k >= 0.5; k -= 0.05) {
    fogli = disegnaFogli(ridotti(blocchi, k, 3), o);
    if (fogli.length === 1) return fogli;
  }
  return fogli;
}

/* ---------- comandi della stampante ---------- */
// 1 bit per punto, 1 = nero, righe allineate al byte.
function bitmap(canvas, soglia = 150) {
  const { width: w, height: h } = canvas, riga = Math.ceil(w / 8);
  const px = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const dati = new Uint8Array(riga * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11 < soglia) dati[y * riga + (x >> 3)] |= 128 >> (x & 7);
  }
  return { riga, h, dati };
}
function unisci(parti) {
  const out = new Uint8Array(parti.reduce((t, p) => t + p.length, 0));
  let n = 0;
  for (const p of parti) { out.set(p, n); n += p.length; }
  return out;
}
function comandiEscPos(canvas, o) {
  const { riga, h, dati } = bitmap(canvas, contrasto(o, 'escpos')), FASCIA = 128;  // a fasce: le stampanti piccole hanno poca memoria
  const parti = [Uint8Array.of(0x1b, 0x40)];
  for (let y = 0; y < h; y += FASCIA) {
    const n = Math.min(FASCIA, h - y);
    parti.push(Uint8Array.of(0x1d, 0x76, 0x30, 0, riga & 255, riga >> 8, n & 255, n >> 8), dati.subarray(y * riga, (y + n) * riga));
  }
  // Etichette: avanza all'inizio della prossima; rotolo continuo: qualche riga per poter strappare.
  parti.push(Number(o.altezza) > 0 ? Uint8Array.of(0x1d, 0x0c) : Uint8Array.of(0x1b, 0x64, 4));
  return unisci(parti);
}
// PeriPage: immagine come in ESC/POS, ma con avvio e avanzamento propri
// (protocollo ricostruito da github.com/bitrate16/peripage-python).
function comandiPeripage(canvas, o) {
  const { riga, h, dati } = bitmap(canvas), FASCIA = 255, mm = puntiMm(o);
  const avvio = Uint8Array.of(0x10, 0xff, 0xfe, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const parti = [];
  for (let y = 0; y < h; y += FASCIA) {
    const n = Math.min(FASCIA, h - y);
    parti.push(avvio, Uint8Array.of(0x10, 0xff, 0x10, 0, contrasto(o, 'peripage')), Uint8Array.of(0x1d, 0x76, 0x30, 0, riga, 0, n, 0), dati.subarray(y * riga, (y + n) * riga));
  }
  // Etichette: salta lo spazio che le separa; rotolo continuo: 12 mm per poter strappare.
  const avanza = Math.min(255, Math.round((Number(o.altezza) > 0 ? Number(o.spazio) || 0 : 12) * mm));
  if (avanza) parti.push(Uint8Array.of(0x1b, 0x4a, avanza));
  return unisci(parti);
}
// GOOJPRT: protocollo da goojprt-pt210-sdk e github.com/bitbank2/Thermal_Printer.
function comandiGoojprt(canvas, o) {
  const { riga, h, dati } = bitmap(canvas), FASCIA = 24;
  const parti = [Uint8Array.of(0x1b, 0x40), Uint8Array.of(0x1b, 0x37, 7, contrasto(o, 'goojprt'), 2)];  // il calore va dopo l'avvio
  for (let y = 0; y < h; y += FASCIA) {
    const n = Math.min(FASCIA, h - y);
    parti.push(Uint8Array.of(0x1d, 0x76, 0x30, 0, riga, 0, n, 0), dati.subarray(y * riga, (y + n) * riga));
  }
  // Non tutte hanno un comando di avanzamento: si stampano righe vuote larghe un byte.
  const avanza = Math.min(255, Math.round((Number(o.altezza) > 0 ? Number(o.spazio) || 0 : 12) * PUNTI_MM));
  if (avanza) parti.push(Uint8Array.of(0x1d, 0x76, 0x30, 0, 1, 0, avanza, 0), new Uint8Array(avanza));
  return unisci(parti);
}

// Cornice: 51 78 comando 00 lunghezza 00 dati crc8 ff (crc dei soli dati, polinomio 07).
function corniceX5(comando, dati) {
  let crc = 0;
  for (const b of dati) { crc ^= b; for (let k = 0; k < 8; k++) crc = crc & 128 ? (crc << 1 ^ 7) & 255 : crc << 1; }
  return Uint8Array.of(0x51, 0x78, comando, 0, dati.length, 0, ...dati, crc, 0xff);
}
// Protocollo ricostruito da github.com/rbaron/catprinter e github.com/NaitLee/Cat-Printer.
function comandiX5(canvas, o) {
  const { riga, h, dati } = bitmap(canvas);
  const calore = contrasto(o, 'x5');
  const inverti = b => { let r = 0; for (let k = 0; k < 8; k++) if (b & (1 << k)) r |= 128 >> k; return r; };
  const parti = [
    corniceX5(0xa3, [0]), corniceX5(0xa4, [0x32]), corniceX5(0xbd, [0x20]),  // stato, qualità, velocità
    corniceX5(0xaf, [calore, calore]), corniceX5(0xbe, [1]),  // calore (i due byte uguali: le fonti discordano sull'ordine)
    corniceX5(0xa6, [0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c]),
  ];
  for (let y = 0; y < h; y++) parti.push(corniceX5(0xa2, dati.slice(y * riga, (y + 1) * riga).map(inverti)));  // primo punto = bit 0
  // Etichette: salta lo spazio che le separa; rotolo continuo: 18 mm per arrivare alla lama.
  const avanza = Math.round((Number(o.altezza) > 0 ? Number(o.spazio) || 0 : 18) * PUNTI_MM);
  if (avanza) parti.push(corniceX5(0xa1, [avanza & 255, avanza >> 8]));
  parti.push(corniceX5(0xa6, [0xaa, 0x55, 0x17, 0, 0, 0, 0, 0, 0, 0, 0x17]), corniceX5(0xa3, [0]));
  return unisci(parti);
}
function comandiTspl(canvas, o) {
  const { riga, h, dati } = bitmap(canvas), testo = s => new TextEncoder().encode(s);
  const gap = Number(o.altezza) > 0 ? Number(o.spazio) || 0 : 0;
  return unisci([
    testo(`SIZE ${o.larghezza} mm,${Math.ceil(h / PUNTI_MM)} mm\r\nGAP ${gap} mm,0 mm\r\nDIRECTION 1\r\nDENSITY ${contrasto(o, 'tspl')}\r\nCLS\r\nBITMAP 0,0,${riga},${h},0,`),
    dati.map(b => b ^ 255),  // in TSPL il bit 0 è nero
    testo('\r\nPRINT 1,1\r\n'),
  ]);
}

/* ---------- collegamento ---------- */
// `stampante` espone la stessa interfaccia per i due canali: { nome, aperta, scrivi, apri, chiudi, passo, pausa }.
const collegata = () => !!stampante?.aperta();

// La PeriPage dichiara la risoluzione nel firmware («V1.44_203dpi»): 203 dpi è la A6, 304 dpi la A6+.
async function modelloPeripage(car) {
  let avvisi = null;
  try {
    avvisi = (await car.service.getCharacteristics()).find(c => c.uuid.startsWith('49535343-1e4d-') || c.uuid.startsWith('0000ff01-'));
    const risposta = new Promise(res => {
      avvisi.oncharacteristicvaluechanged = e => {
        const dpi = /(\d{3})dpi/.exec(new TextDecoder().decode(e.target.value));
        if (dpi) res(dpi[1]);
      };
      setTimeout(res, 2000);
    });
    await avvisi.startNotifications();
    await car.writeValueWithoutResponse(Uint8Array.of(0x10, 0xff, 0x20, 0xf1));
    return await risposta === '304' ? 'peripage-a6p' : 'peripage-a6';
  } catch { return 'peripage-a6'; } finally { if (avvisi) avvisi.oncharacteristicvaluechanged = null; }
}

// Bluetooth a basso consumo (BLE).
async function scegliBluetooth() {
  const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: SERVIZI_STAMPA });
  let car = null, inPausa = false;
  const st = {
    nome: device.name || 'stampante Bluetooth', passo: 100, pausa: 12,
    aperta: () => !!car && device.gatt.connected,
    inPausa: () => inPausa,
    async apri() {
      const gatt = await device.gatt.connect();
      const scrivibili = [];
      for (const s of await gatt.getPrimaryServices().catch(() => [])) {
        for (const c of await s.getCharacteristics().catch(() => [])) {
          if (c.properties.write || c.properties.writeWithoutResponse) {
            const noto = CANALI_STAMPA.findIndex(x => c.uuid?.startsWith(x));
            scrivibili.push({ c, ordine: noto >= 0 ? noto : 100 + SERVIZI_STAMPA.indexOf(s.uuid) });
          }
        }
      }
      if (!scrivibili.length) {
        gatt.disconnect();
        throw new Error('Questo dispositivo non accetta la stampa via BLE: prova «Collega via seriale».');
      }
      scrivibili.sort((a, b) => a.ordine - b.ordine);
      const x5 = scrivibili.find(x => x.c.uuid?.startsWith('0000ae01-'))?.c;
      car = x5 ?? scrivibili[0].c;
      inPausa = false;
      if (!x5) {
        if (NOMI_GOOJPRT.test(st.nome)) st.linguaggio = GOOJPRT;
        if (/^peripage/i.test(st.nome)) st.linguaggio = await modelloPeripage(car);
        return;
      }
      st.linguaggio = X5;
      // La stampante avvisa quando la memoria è piena (51 78 ae … 10) e quando può riprendere (… 00).
      const avvisi = await x5.service.getCharacteristic('0000ae02-0000-1000-8000-00805f9b34fb').catch(() => null);
      if (!avvisi) return;
      avvisi.oncharacteristicvaluechanged = e => {
        const v = e.target.value;
        if (v.byteLength > 6 && v.getUint8(0) === 0x51 && v.getUint8(2) === 0xae) inPausa = v.getUint8(6) === 0x10;
      };
      await avvisi.startNotifications().catch(() => {});
    },
    scrivi: b => (car.properties.writeWithoutResponse ? car.writeValueWithoutResponse(b) : car.writeValueWithResponse(b)),
    async chiudi() { device.gatt.disconnect(); },
  };
  device.ongattserverdisconnected = () => statoStampante?.();
  return st;
}

// Porta seriale: Bluetooth classico (dispositivo già associato al computer) o USB.
async function scegliSeriale() {
  const porta = await navigator.serial.requestPort();
  porta.ondisconnect = () => statoStampante?.();
  return {
    nome: 'stampante seriale', passo: 256, pausa: 12,
    aperta: () => !!porta.writable,
    async apri() {
      if (porta.writable) return;
      await porta.close().catch(() => {});  // dopo un errore di scrittura la porta resta aperta ma inutilizzabile
      await porta.open({ baudRate: 9600 });  // ignorata dal Bluetooth
    },
    async scrivi(b) {
      const w = porta.writable.getWriter();
      try { await w.write(b); } finally { w.releaseLock(); }
    },
    async chiudi() { await porta.close().catch(() => {}); },
  };
}

// `ritmo` (PeriPage, GOOJPRT) impone dimensione e pausa dei pacchetti: la memoria è di poche centinaia di righe.
async function inviaStampante(dati, avanzamento, ritmo) {
  let passo = ritmo ? Math.min(ritmo.passo, stampante.passo) : stampante.passo;
  for (let n = 0; n < dati.length;) {
    for (let k = 0; stampante.inPausa?.() && collegata(); k++) {
      if (k > 300) throw new Error('La stampante è ferma da 30 secondi: controlla carta, sportello e batteria.');
      await new Promise(r => setTimeout(r, 100));
    }
    try {
      await stampante.scrivi(dati.slice(n, n + passo));
    } catch (err) {
      // BLE, pacchetti troppo lunghi: si scende al minimo garantito, solo se non è partito nulla.
      if (n === 0 && passo > 20 && collegata()) { passo = 20; continue; }
      throw err;
    }
    n += passo;
    avanzamento(Math.min(1, n / dati.length));
    await new Promise(r => setTimeout(r, ritmo ? Math.max(stampante.pausa, ritmo.msByte * passo) : stampante.pausa));
  }
}

/* ---------- pagina ---------- */
// Un pezzo da solo, nella forma di un pacco con quel solo pezzo. Il prezzo è quello di vendita o la media delle sue stime:
// mai quello di acquisto né quello del pacco.
async function pezzoDaStampare(id) {
  const it = await api(`/api/items/${id}`), stime = it.estimates.map(e => e.price);
  const price = it.sold ? it.sale.price : stime.length ? stime.reduce((a, b) => a + b, 0) / stime.length : null;
  return { solo: true, id: it.id, uuid: it.uuid, name: it.name, items: [{ ...it, price }],
    etichettaPrezzo: it.sold ? 'Mostra il prezzo di vendita' : stime.length > 1 ? 'Mostra la media delle stime' : 'Mostra la stima' };
}
async function paginaStampa(id, solo = false) {
  const [p, versione] = await Promise.all([solo ? pezzoDaStampare(id) : api(`/api/packages/${id}`), api('/api/version').then(v => v.version, () => null)]);
  const o = opzioniStampa();
  if (!MODELLI[o.tipo]) o.tipo = 'contenuto';
  const bt = !!navigator.bluetooth, seriale = !!navigator.serial;
  const scelta = (nome, voci) => `<select name="${nome}" class="select">${voci.map(([v, t]) =>
    `<option value="${v}" ${String(o[nome]) === String(v) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const interruttore = (nome, testo) => `<label class="switch full"><input type="checkbox" name="${nome}" ${o[nome] ? 'checked' : ''}>
    <span class="track"></span><span>${testo}</span></label>`;
  render(`
    <a class="btn soft small back-btn" href="#/${solo ? 'pezzo' : 'pacco'}/${p.id}">← Torna al ${solo ? 'pezzo' : 'pacco'}</a>
    <header class="page-head"><div>
      <p class="eyebrow">${solo ? 'Stampa etichetta' : 'Stampa etichette'}</p>
      <h1>${esc(p.name) || `Pacco n. ${p.id}`}</h1>
    </div></header>
    <div class="stack">
      <form id="stampa-form" class="panel" novalidate>
        <h2>Etichetta</h2>
        ${solo ? '' : `<div class="stampa-modelli" role="radiogroup" aria-label="Modello di etichetta">${Object.entries(MODELLI).map(([k, m]) => `
          <label><input type="radio" name="tipo" value="${k}" ${o.tipo === k ? 'checked' : ''}><span><strong>${m.nome}</strong><small>${m.sub}</small></span></label>`).join('')}
        </div>`}
        <div class="grid-2">
          ${interruttore('destinatario', 'Aggiungi il destinatario')}
          ${interruttore('qr', 'Aggiungi il codice QR')}
          ${interruttore('indirizzo', 'Mostra l\'indirizzo')}
          ${interruttore('locker', 'Mostra il locker o punto di ritiro')}
          ${interruttore('prezzi', 'Mostra i prezzi')}
          ${interruttore('valore', p.etichettaPrezzo ?? '')}
          <label class="field" id="campo-larghezza">Larghezza di stampa${scelta('larghezza', [[48, '48 mm (rotolo da 58 mm)'], [72, '72 mm (rotolo da 80 mm)'], [40, '40 mm'], [50, '50 mm'], [100, '100 mm']])}</label>
          <label class="field">Altezza etichetta (mm)
            <input name="altezza" type="number" inputmode="numeric" min="15" max="300" step="1" placeholder="vuota = rotolo continuo" value="${esc(o.altezza)}"></label>
          <label class="field">Linguaggio della stampante${scelta('linguaggio', [['escpos', 'ESC/POS (scontrini)'], ['tspl', 'TSPL (etichette)'], ['x5', 'X5 e «gattino» (GB01, GT01, MX05…)'], [GOOJPRT, 'GOOJPRT (PT-210, MTP-2, MTP-3…)'], ['peripage-a6', 'PeriPage A6'], ['peripage-a6p', 'PeriPage A6+']])}</label>
          <label class="field">Copie
            <input name="copie" type="number" inputmode="numeric" min="1" max="20" step="1" value="${esc(o.copie)}"></label>
          <div class="field">Contrasto di stampa
            <div class="stampa-contrasto">
              <button type="button" class="btn soft small" data-contrasto="-1" aria-label="Diminuisci il contrasto">−</button>
              <input name="contrasto" type="range" min="1" max="5" step="1" value="${esc(o.contrasto)}" aria-label="Contrasto di stampa">
              <button type="button" class="btn soft small" data-contrasto="1" aria-label="Aumenta il contrasto">+</button>
              <output id="contrasto-valore"></output>
            </div>
          </div>
          <div class="field" id="campo-qr">Dimensione del codice QR
            <div class="stampa-contrasto">
              <input name="qrDim" type="range" min="0" max="100" step="5" value="${esc(o.qrDim)}" aria-label="Dimensione del codice QR">
              <output id="qr-valore"></output>
            </div>
          </div>
          <label class="field" id="campo-spazio">Spazio tra le etichette (mm)
            <input name="spazio" type="number" inputmode="decimal" min="0" max="20" step="0.5" value="${esc(o.spazio)}"></label>
        </div>
        <p class="hint">Se la stampante emette caratteri senza senso o non stampa nulla, cambia linguaggio. Se la stampa è sbiadita aumenta il contrasto; se le lettere si impastano, diminuiscilo. L'anteprima non cambia.</p>
      </form>
      <section class="panel">
        <h2>Stampa</h2>
        <p id="stampa-stato" class="muted small" role="status"></p>
        <div class="stampa-azioni">
          ${bt ? '<button type="button" class="btn soft" id="stampa-collega">Collega Bluetooth</button>' : ''}
          ${seriale ? '<button type="button" class="btn soft" id="stampa-seriale">Collega via seriale</button>' : ''}
          ${bt || seriale ? '<button type="button" class="btn primary" id="stampa-invia">Stampa</button>' : ''}
        </div>
        ${seriale ? '<p class="hint"><strong>Via seriale</strong> (PeriPage e altre stampanti con Bluetooth classico, o USB): prima associa la stampante nelle impostazioni Bluetooth del computer, poi sceglila qui.</p>' : ''}
        <p class="hint">${bt ? '<strong>Bluetooth</strong> (stampanti BLE): accendi la stampante e collegala da qui, senza associarla prima.'
          : !window.isSecureContext ? 'Il Bluetooth funziona solo aprendo il sito in HTTPS (o su localhost).'
          : /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) && /Chrome/.test(navigator.userAgent)
            ? 'Su Linux Chrome tiene spento il Bluetooth per le pagine: apri chrome://flags/#enable-experimental-web-platform-features, scegli «Enabled» e riavvia il browser.'
          : 'Questo browser non permette il Bluetooth: usa Chrome o Edge su Android o computer. Su iPhone e Firefox non si può stampare da qui.'}</p>
      </section>
      <section class="panel">
        <h2>Anteprima <span id="stampa-conto" class="muted small"></span></h2>
        <div id="stampa-fogli" class="stampa-fogli"></div>
      </section>
    </div>`);

  const form = $('#stampa-form'), stato = $('#stampa-stato');
  let fogli = [];
  const intero = (v, min, max, base) => { const n = Math.round(Number(v)); return n ? Math.min(max, Math.max(min, n)) : base; };
  const aggiorna = () => {
    for (const el of form.elements) if (el.name && (el.type !== 'radio' || el.checked)) o[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    const fissa = FISSA_48(o.linguaggio);
    o.larghezza = fissa ? 48 : Number(o.larghezza);
    $('#campo-larghezza').hidden = fissa;
    o.altezza = intero(o.altezza, 15, 300, '');
    o.copie = intero(o.copie, 1, 20, 1);
    salvaOpzioniStampa(o);
    const tipo = solo ? 'pezzi' : o.tipo;  // il modello scelto per i pacchi resta quello
    form.elements.destinatario.closest('label').hidden = tipo !== 'contenuto';
    form.elements.indirizzo.closest('label').hidden = tipo !== 'destinatario' || !p.address;
    form.elements.locker.closest('label').hidden = tipo !== 'destinatario' || !p.locker;
    form.elements.qr.closest('label').hidden = tipo === 'destinatario' || !p.uuid;
    form.elements.prezzi.closest('label').hidden = solo || tipo === 'destinatario';
    form.elements.valore.closest('label').hidden = !solo || p.items[0].price == null;
    $('#campo-spazio').hidden = o.linguaggio === 'escpos' || !o.altezza;
    $('#contrasto-valore').textContent = `${o.contrasto}/5`;
    form.querySelectorAll('[data-contrasto]').forEach(b => { b.disabled = Number(o.contrasto) === (Number(b.dataset.contrasto) < 0 ? 1 : 5); });
    const modello = MODELLI[tipo];
    fogli = modello.ok(p, o) ? modello.fogli(p, { ...o, versione, ...(solo && { prezzi: o.valore }) }) : [];
    const mm = fogli.map(c => c.qrMm).filter(Boolean), [da, a] = [Math.min(...mm), Math.max(...mm)];
    $('#campo-qr').hidden = !mm.length;
    $('#qr-valore').textContent = mm.length ? `${da === a ? a : `${da}–${a}`} mm${Number(o.qrDim) === 100 ? ' (max)' : ''}` : '';
    const box = $('#stampa-fogli');
    box.replaceChildren(...fogli);
    fogli.forEach((c, n) => { c.style.width = `${o.larghezza}mm`; c.setAttribute('role', 'img'); c.setAttribute('aria-label', `Etichetta ${n + 1} di ${fogli.length}`); });
    if (!fogli.length) box.innerHTML = `<p class="muted">${modello.vuoto}</p>`;
    $('#stampa-conto').textContent = fogli.length ? plur(fogli.length, 'etichetta', 'etichette') : '';
  };
  const mostraStato = testo => {
    if (!stato.isConnected) return;
    stato.textContent = testo ?? (!bt && !seriale ? 'Collegamento diretto non disponibile in questo browser.'
      : collegata() ? `Collegata: ${stampante.nome}` : 'Nessuna stampante collegata.');
  };
  statoStampante = () => mostraStato();
  const collega = async scegli => {
    const nuova = await scegli();
    mostraStato('Collegamento…');
    if (collegata()) await stampante.chiudi();
    await nuova.apri();
    stampante = nuova;
    // Stampante già usata: tornano le sue impostazioni. Nuova: linguaggio riconosciuto e contrasto medio.
    const sue = o.stampanti[nuova.nome] ?? { contrasto: 3, ...(nuova.linguaggio && { linguaggio: nuova.linguaggio }) };
    for (const k of PER_STAMPANTE) if (sue[k] != null) form.elements[k].value = sue[k];
    aggiorna();
  };
  const esegui = async fn => {
    const pulsanti = document.querySelectorAll('.stampa-azioni button');
    pulsanti.forEach(b => { b.disabled = true; });
    try { await fn(); } catch (err) {
      // NotFoundError: elenco dei dispositivi chiuso senza scegliere.
      if (err.name !== 'NotFoundError') toast(err.name === 'NetworkError' ? `Collegamento alla stampante non riuscito o interrotto (${err.message}).` : err.message, 'errore');
    } finally { pulsanti.forEach(b => { b.disabled = false; }); mostraStato(); }
  };
  form.addEventListener('input', aggiorna);
  form.addEventListener('submit', e => e.preventDefault());
  form.addEventListener('click', e => {
    const b = e.target.closest('[data-contrasto]');
    if (!b) return;
    form.elements.contrasto.value = Number(form.elements.contrasto.value) + Number(b.dataset.contrasto);
    aggiorna();
  });
  $('#stampa-collega')?.addEventListener('click', () => esegui(() => collega(scegliBluetooth)));
  $('#stampa-seriale')?.addEventListener('click', () => esegui(() => collega(scegliSeriale)));
  $('#stampa-invia')?.addEventListener('click', () => esegui(async () => {
    if (!fogli.length) throw new Error('Non c\'è nulla da stampare.');
    if (!collegata()) {
      if (stampante) { mostraStato('Collegamento…'); await stampante.apri(); }
      else await collega(seriale && (!bt || PERIPAGE[o.linguaggio]) ? scegliSeriale : scegliBluetooth);
    }
    aggiorna();  // data e ora sono quelle della stampa, non dell'apertura della pagina
    const comandi = fogli.map(c => (o.linguaggio === X5 ? comandiX5 : o.linguaggio === GOOJPRT ? comandiGoojprt : PERIPAGE[o.linguaggio] ? comandiPeripage : o.linguaggio === 'tspl' ? comandiTspl : comandiEscPos)(c, o));
    // Stampanti che non avvisano quando la memoria è piena: quattro righe alla volta, a 10 o 14 ms per riga.
    const riga = o.larghezza * puntiMm(o) / 8, msRiga = PERIPAGE[o.linguaggio] ? 10 : o.linguaggio === GOOJPRT ? 14 : 0;
    const ritmo = msRiga ? { passo: riga * 4, msByte: msRiga / riga } : null;
    const tutti = Array.from({ length: o.copie }, () => comandi).flat();
    for (const [n, c] of tutti.entries()) {
      await inviaStampante(c, f => mostraStato(`Invio etichetta ${n + 1} di ${tutti.length}: ${Math.round(f * 100)}%`), ritmo);
    }
    toast('Etichette inviate alla stampante');
  }));
  aggiorna();
  mostraStato();
}
