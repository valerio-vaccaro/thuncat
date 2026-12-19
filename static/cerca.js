'use strict';
/* Ricerca per codice: si incolla l'UUID di un pezzo o di un pacco, o si legge il suo codice QR con la fotocamera. */

// UUID anche dentro un indirizzo o un testo, con o senza trattini.
function trovaUuid(testo) {
  const m = /(?<![0-9a-f])([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})(?![0-9a-f])/i.exec(testo);
  return m ? m.slice(1).join('-').toLowerCase() : null;
}

// Il lettore (jsQR) si carica solo quando serve.
let lettoreQr = null;
function caricaLettoreQr() {
  lettoreQr ??= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '/static/jsQR.js';
    s.onload = () => res(window.jsQR);
    s.onerror = () => { lettoreQr = null; s.remove(); rej(new Error('Lettore di codici QR non disponibile: controlla la connessione.')); };
    document.head.append(s);
  });
  return lettoreQr;
}
const telaQr = document.createElement('canvas');
// Legge un codice QR da un'immagine o da un fotogramma, ridotti al lato massimo indicato.
function leggiQr(jsQR, fonte, w, h, max) {
  const scala = Math.min(1, max / Math.max(w, h));
  telaQr.width = Math.max(1, Math.round(w * scala));
  telaQr.height = Math.max(1, Math.round(h * scala));
  const ctx = telaQr.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(fonte, 0, 0, telaQr.width, telaQr.height);
  const img = ctx.getImageData(0, 0, telaQr.width, telaQr.height);
  return jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

function paginaCerca() {
  const fotocamera = !!navigator.mediaDevices?.getUserMedia;
  render(`
    <a class="btn soft small back-btn" href="${esc(state.ultimaLista || '#/pezzi/collezione')}">← Indietro</a>
    <header class="page-head"><div>
      <p class="eyebrow">Pezzi e pacchi</p>
      <h1>Cerca per codice</h1>
    </div></header>
    <div class="stack">
      <section class="panel">
        <h2>Codice QR</h2>
        <div class="cerca-video" id="cerca-video" hidden><video playsinline muted></video></div>
        <p id="cerca-stato" class="muted small" role="status"></p>
        <div class="stampa-azioni">
          ${fotocamera ? '<button type="button" class="btn primary" id="cerca-camera">📷 Apri la fotocamera</button>' : ''}
          <label class="btn soft">🖼️ Leggi da una foto<input type="file" id="cerca-foto" accept="image/*" hidden></label>
        </div>
        <p class="hint">${fotocamera ? 'Inquadra il codice QR di un\'etichetta: la pagina del pezzo o del pacco si apre da sola. Le immagini restano su questo dispositivo.'
          : window.isSecureContext ? 'Questo browser non dà accesso alla fotocamera: scatta o scegli una foto del codice.'
          : 'La fotocamera funziona solo aprendo il sito in HTTPS (o su localhost): puoi comunque scattare o scegliere una foto del codice.'}</p>
      </section>
      <form class="panel" id="cerca-form" novalidate>
        <h2>Codice</h2>
        <label class="field">UUID del pezzo o del pacco
          <input name="codice" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="es. 4d8b653b-27ed-41fc-8d04-6e4767279492"></label>
        <div class="stampa-azioni"><button type="submit" class="btn primary">Apri</button></div>
      </form>
    </div>`);

  const form = $('#cerca-form'), campo = form.elements.codice, stato = $('#cerca-stato'), box = $('#cerca-video'), video = $('video', box);
  const btn = $('#cerca-camera');
  let flusso = null, occupato = false, ultimoErrato = null;

  // true se ha aperto la pagina corrispondente.
  const apri = async testo => {
    const uuid = trovaUuid(testo);
    if (!uuid) throw new Error('Il codice non contiene un UUID valido.');
    const { tipo, id } = await api(`/api/uuid/${uuid}`);
    if (!form.isConnected) return;
    chiudi();
    location.hash = `#/${tipo}/${id}`;
  };
  const chiudi = () => {
    flusso?.getTracks().forEach(t => t.stop());
    flusso = null;
    video.srcObject = null;
    box.hidden = true;
    if (btn) btn.textContent = '📷 Apri la fotocamera';
  };
  // La fotocamera si spegne sempre lasciando la pagina.
  window.addEventListener('hashchange', chiudi, { once: true });

  const scansiona = async (jsQR, mio) => {
    while (flusso === mio) {
      if (video.readyState >= 2 && !document.hidden) {
        const testo = leggiQr(jsQR, video, video.videoWidth, video.videoHeight, 800);
        if (testo && testo !== ultimoErrato) {
          try { stato.textContent = 'Codice letto, apro la pagina…'; await apri(testo); }
          catch (err) { ultimoErrato = testo; stato.textContent = err.message; }  // resta in ascolto di un altro codice
        }
      }
      await new Promise(r => setTimeout(r, 120));
    }
  };
  btn?.addEventListener('click', async () => {
    if (flusso) { chiudi(); stato.textContent = ''; return; }
    if (occupato) return;
    occupato = true;
    stato.textContent = 'Apro la fotocamera…';
    try {
      const [jsQR, nuovo] = await Promise.all([caricaLettoreQr(),
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } })]);
      if (!form.isConnected) { nuovo.getTracks().forEach(t => t.stop()); return; }
      flusso = nuovo;
      ultimoErrato = null;
      video.srcObject = nuovo;
      box.hidden = false;
      btn.textContent = 'Chiudi la fotocamera';
      await video.play();
      stato.textContent = 'Inquadra il codice QR…';
      scansiona(jsQR, nuovo);
    } catch (err) {
      chiudi();
      stato.textContent = err.name === 'NotAllowedError' ? 'Accesso alla fotocamera negato: consentilo nelle impostazioni del browser per questo sito.'
        : err.name === 'NotFoundError' ? 'Nessuna fotocamera trovata su questo dispositivo.'
        : err.name === 'NotReadableError' ? 'La fotocamera è già usata da un altro programma.' : err.message;
    } finally { occupato = false; }
  });

  $('#cerca-foto').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    stato.textContent = 'Leggo la foto…';
    try {
      const [jsQR, img] = await Promise.all([caricaLettoreQr(),
        createImageBitmap(file).catch(() => { throw new Error('Il file scelto non è un\'immagine leggibile.'); })]);
      let testo = null;
      for (const max of [1000, 1800, 600]) testo ??= leggiQr(jsQR, img, img.width, img.height, max);  // codici vicini o lontani
      img.close();
      if (!testo) throw new Error('Nessun codice QR trovato nella foto: prova più da vicino e con più luce.');
      await apri(testo);
    } catch (err) { stato.textContent = err.message; }
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!campo.value.trim()) { toast('Incolla o scrivi un codice.', 'errore'); campo.focus(); return; }
    try { await apri(campo.value); } catch (err) { toast(err.message, 'errore'); campo.select(); }
  });
  // Incollando un codice valido la pagina si apre subito.
  campo.addEventListener('paste', () => setTimeout(() => { if (trovaUuid(campo.value)) form.requestSubmit(); }));
  if (matchMedia('(pointer: fine)').matches) campo.focus();
}
