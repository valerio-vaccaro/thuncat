# Catalogo

Catalogo da collezione: foto, acquisti, vendite, stime e riepilogo.
Backend in **Flask** + **SQLite**, interfaccia mobile-first in italiano.

## Funzioni

- **Collezione / Archivio**: i pezzi in collezione e quelli archiviati (venduti, o prenotati in un pacco non ancora spedito). Le schede mostrano la stima; per i pezzi venduti il prezzo di vendita finale, con l'eventuale stima sotto in piccolo. La scheda **Per collezione** mostra lo stesso elenco, con gli stessi filtri, diviso per collezioni; in Archivio c'è anche **Per destinatario** (quello del pacco, o l'acquirente per le vendite senza pacco).
- **Ricerca** su nome, colore, collezione, venditore, acquirente e date.
- **Nuovo pezzo / modifica**: nome, brand (di default Thun), colore, collezione, data e prezzo d'acquisto, venditore, stima (prezzo e data, di default oggi). Alla creazione si può scrivere anche una prima nota.
- **Vendita**: un pezzo non si segna venduto direttamente. Dalla sua scheda, «Aggiungi a un pacco» lo mette in un pacco non ancora spedito o in uno nuovo; diventa venduto quando lo stato del pacco passa a «Spedito». Le vendite senza pacco registrate in passato restano modificabili.
- **Foto**: "Scatta foto" apre la fotocamera del telefono; "Dalla galleria" sceglie immagini esistenti; un'immagine copiata si incolla con Ctrl+V (Cmd+V) o con il pulsante "Incolla", visibile solo in HTTPS o su localhost. Più foto per pezzo. Le foto vengono ridimensionate sul telefono e di nuovo sul server (massimo 1600 px, JPEG).
- **Modifica foto**: toccando una foto nel modulo si apre l'editor: ritaglio (libero, 1:1, 4:3, 3:4, 16:9), luce, contrasto, colore, calore, e annotazioni con penna (colore e spessore a scelta) o testo.
- **Foto nel dettaglio**: la foto si vede intera, nella sua proporzione; un clic la ingrandisce al 50% o al 70% dello schermo, un altro clic la chiude.
- **Vista tabella** (computer): tutti i campi di ogni pezzo in una tabella, con miniatura; si modifica direttamente e si salva riga per riga. Le foto non si cambiano qui, e le note si gestiscono dalla scheda del pezzo. Anche in Prenotazioni c'è la vista tabella: modifica le informazioni dei pacchi (nome, destinatario, recapiti, spedizione, date, misure, sconto e spese), non stato, contenuto e pagamenti.
- **Backup**: nel Riepilogo, scheda Backup, "Scarica backup (ZIP)" esporta tutti i tuoi pezzi con stime, note e foto. "Ripristina da ZIP" aggiunge i pezzi di un backup a quelli esistenti (non cancella nulla).
- **Suggerimenti**: nomi, colori e collezioni già usati; digitando un nome noto vengono compilati collezione e colore se vuoti.
- **Storico delle stime**: ogni cambio di prezzo o data aggiunge una voce. Una nuova stima si aggiunge anche direttamente dalla scheda del pezzo, senza passare da «Modifica»; a ogni stima si può associare una nota o un link, anche in seguito. Le stime si possono eliminare e, se sono più di una, la scheda ne mostra la media. Per confronto, la scheda riporta anche il prezzo medio degli altri pezzi con lo stesso nome, e di quelli con lo stesso nome e colore, con l'elenco dei pezzi usati: per i venduti conta il prezzo di vendita, per gli altri la stima più recente, segnati in modo diverso.
- **Etichette**: a ogni pezzo puoi dare zero, una o più etichette scelte da te (Invio o virgola per aggiungerle, con suggerimenti di quelle già usate). Ogni etichetta ha un colore diverso, assegnato automaticamente, e compare in fondo alla foto nelle schede e nel dettaglio. In Collezione e in Archivio il filtro **Etichette** permette di sceglierne una o più, mostrando i pezzi che ne hanno *almeno una* oppure *tutte*. La ricerca trova anche le etichette; quelle non più usate spariscono da sole.
- **Destinatari**: nel modulo del pacco, «Scegli dall'elenco» mostra tutti i destinatari già usati (con ricerca, numero di pacchi e data dell'ultimo) e sceglierne uno compila nome e recapiti.
- **Pacchi**: ogni pacco può avere un **nome** e segue gli stati *In preparazione → Preparato → Spedito → Ricevuto → Controllato* (appena aggiunti a un pacco, anche «In preparazione», i pezzi sono **prenotati** e passano in **archivio**; dalla spedizione sono **venduti**; riportando un pacco spedito in preparazione la spedizione si annulla). Nella pagina Prenotazioni, con «Ordina: Manuale», i pacchi si dispongono a mano con le frecce o trascinandoli: l'ordine resta salvato e vale anche per la vista tabella. I pezzi del pacco si **riordinano** con le frecce o trascinandoli, anche dopo la spedizione: l'ordine vale anche per la nota in PDF. Finché i pacchi non sono spediti, un pezzo si **sposta in un altro pacco** (o in uno nuovo) con ⇄ o dalla sua scheda, mantenendo il prezzo. Dopo la spedizione si possono **rettificare i prezzi** (es. arrivo danneggiato): la vendita si aggiorna, il prezzo originale resta visibile e la rettifica viene annotata. Ogni pacco ha **note** con data e ora, **pagamenti** (data, importo, tipo acconto/saldo, nota) con il calcolo di quanto resta da pagare, e la sezione **Documenti associati**, con la stampa delle etichette e la nota in PDF (completa, o a blocco con il solo totale) con stato, destinatario, spedizione, pezzi con foto e prezzi, pagamenti (solo date e importi), totale e quanto resta da pagare; data e ora sono quelle italiane. In fondo all'ultima pagina ci sono data e ora di generazione, nome e versione del portale e link al repository.
- **Cerca per codice**: dal pulsante «Cerca» della Collezione (e dell'Archivio) si incolla un UUID, o si legge il codice QR di un'etichetta con la fotocamera (serve HTTPS o localhost) o da una foto, e si apre la pagina del pezzo o del pacco.
- **UUID**: ogni pezzo e ogni pacco ha un identificativo univoco permanente, mostrato nella sua pagina, stampato sulle etichette e conservato nel backup. `#/pezzo/<uuid>` e `#/pacco/<uuid>` aprono la pagina corrispondente.
- **Stampa etichette**: dalla pagina di un pezzo stampa la sua etichetta (senza dati del pacco; a scelta la media delle stime o il prezzo di vendita); dalla pagina del pacco, stampa tre modelli di etichetta — contenuto del pacco (con data e ora di stampa, software e versione in alto), un'etichetta per ogni pezzo (entrambi con o senza prezzi e codice QR, di dimensione regolabile, con l'UUID del pacco o del pezzo) e destinatario (indirizzo e locker o punto di ritiro si possono nascondere) — su una stampante termica (203 dpi, PeriPage A6 e A6+, GOOJPRT, X5 e simili), con contrasto regolabile; le impostazioni di ogni stampante restano in un cookie del browser. Via Bluetooth direttamente dalla pagina (stampanti BLE con linguaggio ESC/POS o TSPL, GOOJPRT, X5 e simili; serve Chrome o Edge, su Android o computer, e HTTPS o localhost; su Linux va attivato `chrome://flags/#enable-experimental-web-platform-features`) o via seriale (Web Serial: PeriPage e altre stampanti con Bluetooth classico già associate al computer, o USB).
- **Spese di spedizione**: divise in **caricate** (addebitate al destinatario, sempre sommate al totale del pacco) e **reali** (quanto si è speso davvero: solo per uso interno, non compaiono nella nota in PDF né nelle etichette). Entrambe partono da zero; il Riepilogo mostra i totali e la differenza.
- **Debiti e pagamenti** (dalla pagina Pacchi): solo i pacchi con un debito da saldare, con una tabella riassuntiva per destinatario (pacchi, totale, pagato, debito) e il dettaglio dei singoli pagamenti per pacco, con i pacchi spediti separati da quelli non spediti.
- **Riepilogo**, diviso nelle schede Generale, Andamento, Collezione, Vendite, Pacchi e Backup: valore stimato, costo della collezione, incassi, margine sui venduti; classifiche dei pezzi (stima, prezzo pagato, vendita, rivalutazione…); andamento di pezzi e valore nel tempo; spesa e incassi per anno; fasce di stima; ripartizione per brand, collezione, colore, conservazione, posizione, etichetta, venditore e acquirente; dettaglio delle etichette; statistiche sulle vendite; statistiche sui pacchi (valore, incassi attesi, tempi, sconti, rettifiche, stati, spedizioni per mese, vettori, destinatari); completezza delle schede.

## Struttura

```
app.py              backend Flask: API REST, SQLite, gestione foto
nota_pdf.py         nota del pacco in PDF (reportlab)
run.sh            script di avvio (permessi, venv, server waitress)
serve.py            server di produzione waitress (usato da run.sh)
manage.py           gestione profili da riga di comando
aggiorna_tracking.py aggiornamento InPost dei pacchi spediti
aggiorna.sh         lancia aggiorna_tracking.py con il venv locale (per cron)
requirements.txt    dipendenze Python
static/
  index.html        shell dell'app
  styles.css        stile (chiaro e scuro automatici)
  app.js            interfaccia: router a hash, moduli, riepilogo
  cerca.js          ricerca per UUID o codice QR (fotocamera o foto)
  jsQR.js           lettore di codici QR di terze parti (Apache 2.0, vedi jsQR.LICENSE)
  stampa.js         etichette del pacco: disegno, comandi ESC/POS e TSPL, Bluetooth
  manifest.webmanifest, icon.svg, icon-*.png, apple-touch-icon.png, favicon.ico   icone e installazione sul telefono
catalogo.db          creato al primo avvio (dati)
uploads/            foto caricate (creato al primo avvio)
```

## Avvio

```bash
cd /home/valerio/MyProjects/catalogo
./run.sh            # produzione: waitress su 127.0.0.1:5000, dietro Apache con HTTPS
./run.sh --locale   # prove in rete locale: http://<IP-del-computer>:5000 (senza HTTPS)
```

`run.sh` crea l'ambiente virtuale e installa le dipendenze se mancano, sistema i permessi
(database e chiave `600`, cartella foto `700`), rifiuta di partire come root e avvia
`serve.py` (server **waitress**, non il server di sviluppo di Flask).

Variabili d'ambiente:

| Variabile | Effetto |
|---|---|
| `CATALOGO_PORT` | porta (default 5000) |
| `CATALOGO_REGISTRATION=0` | chiude la registrazione di nuovi profili |
| `CATALOGO_SECRET_KEY` | chiave di firma dei cookie (altrimenti `.secret_key`) |

### Apache (reverse proxy HTTPS)

Moduli: `a2enmod proxy proxy_http headers ssl`. Nel VirtualHost `*:443`:

```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"
ProxyPass        / http://127.0.0.1:5000/
ProxyPassReverse / http://127.0.0.1:5000/
# i backup ZIP possono essere grandi
LimitRequestBody 524288000
```

Il VirtualHost `*:80` dovrebbe solo reindirizzare a HTTPS (`Redirect permanent / https://tuo.dominio/`).
L'app si fida delle intestazioni `X-Forwarded-*` solo se arrivano da `127.0.0.1`, quindi Apache
deve girare sulla stessa macchina.

**Attenzione:** con `./run.sh` (senza `--locale`) il cookie è `Secure` e il login funziona solo
attraverso HTTPS.

## Accesso e profili

- Chi si registra crea un profilo **disabilitato**: non può accedere finché un amministratore non lo abilita dalla riga di comando.
- Il login usa un cookie di sessione firmato (`HttpOnly`, `SameSite=Lax`). Con la casella **Ricordami** il cookie dura 30 giorni.
- Ogni utente vede solo i propri pezzi, note e foto.
- La chiave di firma è in `.secret_key` (creato al primo avvio), oppure nella variabile `CATALOGO_SECRET_KEY`.
- Dietro HTTPS il cookie è `Secure` (lo imposta `./run.sh`).

### Sicurezza

- **Tentativi di accesso limitati**: dopo 5 password errate per lo stesso utente (o 20 dallo stesso IP) il login si blocca per 15 minuti; massimo 5 registrazioni all'ora per IP.
- **Anti-CSRF**: le richieste che modificano dati devono avere `Origin` (o `Referer`) uguale al sito.
- **Intestazioni**: Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, HSTS dietro HTTPS, `no-store` su API e foto.
- **Sessioni revocabili**: cambio password, `disabilita` e `disconnetti` invalidano i cookie già emessi.
- **Login**: tempi uguali per utenti esistenti e non; la registrazione non rivela se un nome è già in uso.
- **Limiti**: 30 MB per richiesta (500 MB per il ripristino); il backup ZIP viene controllato prima di essere decompresso; immagini oltre 40 megapixel rifiutate.
- **Dipendenze** fissate in `requirements.txt`; controllale ogni tanto con `pip install pip-audit && pip-audit`.

Gestione profili con `manage.py`:

```bash
python manage.py elenco              # elenco profili e stato
python manage.py abilita mario       # abilita un profilo in attesa
python manage.py disabilita mario    # blocca l'accesso
python manage.py password mario      # imposta una nuova password (chiude le sessioni aperte)
python manage.py disconnetti mario   # chiude le sessioni su tutti i dispositivi
python manage.py elimina mario       # elimina il profilo e i suoi pezzi (chiede conferma)
python manage.py adotta mario        # assegna a un profilo i pezzi creati prima dei login
```

### Tracciamento automatico (cron)

`aggiorna_tracking.py` scarica da InPost lo stato di tutti i pacchi in stato «Spedito» (non ancora
ricevuti) con un numero di tracking valido, per tutti i profili. Se lo stato cambia aggiunge una nota
al pacco, come l'aggiornamento manuale. Stampa solo gli errori (con `-v` anche ogni pacco) ed esce con
codice 1 se qualcosa è fallito. `aggiorna.sh` lo lancia con il venv locale, da qualunque cartella, e salta
l'esecuzione se la precedente è ancora in corso. Esempio di crontab, ogni 2 ore:

```
0 */2 * * *  /percorso/catalogo/aggiorna.sh
```

## Stato, scatola, posizione e note

- **Stato**: Nuovo, Ottimo, Buono, Discreto, Da restaurare.
- **Scatola**: sì/no.
- **Posizione**: dove è conservato il pezzo (con suggerimenti dalle posizioni già usate).
- **Note**: più note per pezzo, con data e ora, eliminabili singolarmente.
- **Misure e peso**: altezza, larghezza, profondità (cm) e peso (g).
- **Più pezzi dello stesso articolo**: ogni pezzo è un record separato. Chi ha lo stesso nome viene raggruppato: le card mostrano `×N`, il dettaglio elenca gli altri pezzi indicando se hanno lo stesso colore o un colore diverso, e il modulo avvisa quando stai inserendo un articolo già presente.

## API

| Metodo | Percorso | Descrizione |
| --- | --- | --- |
| GET | `/api/items?filter=collection\|archive\|all&q=` | Elenco con ricerca |
| POST | `/api/items` | Crea (multipart: campi + `photos`; `note` = prima nota, facoltativa) |
| GET | `/api/items/<id>` | Dettaglio |
| PUT | `/api/items/<id>` | Modifica (multipart; `rimuovi_foto` = id da eliminare) |
| DELETE | `/api/items/<id>` | Elimina pezzo e foto |
| GET | `/api/suggestions` | Nomi, colori e collezioni già usati |
| GET | `/api/summary` | Dati del riepilogo |
| GET/POST | `/api/packages` | Elenco / creazione dei pacchi (prenotazioni) |
| PUT | `/api/packages/order` | Salva l'ordine manuale dei pacchi (`{ids}`, dal primo all'ultimo) |
| GET/PUT/DELETE | `/api/packages/<id>` | Dettaglio, modifica (senza `items` il contenuto resta com'è), eliminazione di un pacco non spedito |
| POST | `/api/packages/<id>/items` | Aggiunge un pezzo a un pacco non spedito (`{item_id, price}`) |
| POST | `/api/packages/<id>/items/<item_id>/move` | Sposta un pezzo in un altro pacco non spedito (`{to}`: id del pacco o `"nuovo"`) |
| POST | `/api/packages/<id>/ship` | Conferma la spedizione: i pezzi diventano venduti al prezzo del pacco |
| POST | `/api/packages/<id>/status` | Cambia stato (`{status, date}`): preparazione, preparato, ricevuto, controllato; da spedito a preparazione annulla la spedizione |
| POST | `/api/packages/<id>/payments` | Registra un pagamento (`{date, amount, kind: acconto\|saldo, note}`) |
| DELETE | `/api/package-payments/<id>` | Elimina un pagamento |
| POST | `/api/packages/<id>/notes` | Aggiunge una nota al pacco (`{text}`) |
| DELETE | `/api/package-notes/<id>` | Elimina una nota del pacco |
| GET | `/api/packages/<id>/nota` | Scarica la nota del pacco (PDF) |
| POST | `/api/register` | Registrazione (profilo disabilitato) |
| POST | `/api/login` | Accesso (`ricordami` per il cookie persistente) |
| POST | `/api/logout` | Chiude la sessione |
| GET | `/api/version` | Versione mostrata nella barra: tag git dell'ultimo commit, altrimenti id ridotto (calcolata all'avvio) |
| GET | `/api/me` | Utente corrente (401 se non autenticato) |
| POST | `/api/items/<id>/notes` | Aggiunge una nota (JSON `{text}`) |
| DELETE | `/api/notes/<id>` | Elimina una nota |

## Note

- I dati stanno in `catalogo.db` e le foto in `uploads/`: fai una copia di entrambi per il backup, insieme a `.secret_key`.
- Il login non ha limite ai tentativi: per un uso esposto aggiungi un limitatore o un reverse proxy.
- Le modifiche all'interfaccia si vedono subito dopo un ricaricamento; non serve riavviare il server.
