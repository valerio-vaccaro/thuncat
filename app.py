"""Catalogo - backend Flask per la catalogazione dei pezzi pezzo.

Dati in SQLite (catalogo.db), foto ridimensionate in uploads/.
Accesso con login (sessione in cookie firmato). I profili nuovi sono disabilitati
finché un amministratore non li abilita con manage.py.
"""
from __future__ import annotations

import gzip
import io
import json
import os
import re
import secrets
import sqlite3
import subprocess
import threading
import time
import uuid
import zipfile
from collections import Counter, deque
from contextlib import closing
from datetime import date, datetime, timedelta
from urllib.parse import urlsplit
from functools import wraps
from pathlib import Path

from flask import Flask, abort, g, jsonify, request, send_file, send_from_directory, session
from PIL import Image, ImageOps, UnidentifiedImageError
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

import inpost
from nota_pdf import package_pdf

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
UPLOAD_DIR = BASE_DIR / "uploads"
DB_PATH = BASE_DIR / "catalogo.db"
SECRET_PATH = BASE_DIR / ".secret_key"
MAX_PHOTO_SIDE = 1600
# Miniature per liste e griglie: WebP piccole, create alla prima richiesta e conservate su disco.
THUMB_DIR = UPLOAD_DIR / "miniature"
THUMB_SIDE = 480
# Compressione gzip delle risposte testuali (le foto JPEG/WebP sono già compresse).
GZIP_TYPES = ("application/json", "text/html", "text/css", "text/javascript", "application/javascript",
              "image/svg+xml", "application/manifest+json")
GZIP_MIN_BYTES = 1024
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,32}$")
MIN_PASSWORD = 8
MAX_REQUEST_MB = 30          # foto e moduli (le foto sono già ridimensionate nel browser)
MAX_RESTORE_MB = 500         # solo per il caricamento di un backup ZIP
# Limiti di decompressione del backup (difesa contro le "zip bomb").
RESTORE_MAX_FILES = 20_000
RESTORE_MAX_MANIFEST = 50 * 1024 * 1024
RESTORE_MAX_PHOTO = 30 * 1024 * 1024
RESTORE_MAX_TOTAL = 2 * 1024 * 1024 * 1024
# Immagini oltre questa soglia vengono rifiutate prima di essere decodificate.
Image.MAX_IMAGE_PIXELS = 40_000_000
# Registrazione di nuovi profili: CATALOGO_REGISTRATION=0 la disattiva.
REGISTRATION_OPEN = os.environ.get("CATALOGO_REGISTRATION", "1") != "0"
HTTPS = os.environ.get("CATALOGO_HTTPS") == "1"
CONDITIONS = ("Nuovo", "Ottimo", "Buono", "Discreto", "Da restaurare")


def _git_version() -> str | None:
    """Versione mostrata nella barra: il tag dell'ultimo commit, altrimenti il suo id ridotto."""
    for cmd in (["git", "describe", "--tags", "--exact-match", "HEAD"], ["git", "rev-parse", "--short", "HEAD"]):
        try:
            out = subprocess.run(cmd, cwd=BASE_DIR, capture_output=True, text=True, timeout=5)
        except (OSError, subprocess.SubprocessError):
            return None  # git non installato
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    return None


REPO_URL = "https://github.com/valerio-vaccaro/thuncat"  # repository pubblico, citato nei PDF
VERSION = _git_version()  # calcolata all'avvio: dopo un aggiornamento serve riavviare


def _load_secret_key() -> str:
    """Chiave di firma dei cookie: da variabile d'ambiente, oppure generata una volta sola."""
    env = os.environ.get("CATALOGO_SECRET_KEY")
    if env:
        return env
    if not SECRET_PATH.exists():
        fd = os.open(SECRET_PATH, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_hex(32))
    return SECRET_PATH.read_text().strip()


def _restrict_permissions() -> None:
    """Dati, chiave e foto leggibili solo dal proprietario (600 per i file, 700 per le cartelle)."""
    for path, mode in ((SECRET_PATH, 0o600), (DB_PATH, 0o600), (UPLOAD_DIR, 0o700)):
        try:
            if path.exists() and path.stat().st_mode & 0o777 != mode:
                os.chmod(path, mode)
        except OSError:
            pass  # file di un altro utente: lo segnala lo script di avvio


app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="/static")
app.config.update(
    SECRET_KEY=_load_secret_key(),
    MAX_CONTENT_LENGTH=MAX_REQUEST_MB * 1024 * 1024,  # limite per richiesta (backup: vedi restore)
    SESSION_COOKIE_NAME="catalogo_session",
    SESSION_COOKIE_HTTPONLY=True,                    # non leggibile da JavaScript
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=HTTPS,                     # attivo solo dietro HTTPS
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),   # durata del "ricordami"
)
UPLOAD_DIR.mkdir(mode=0o700, exist_ok=True)

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    enabled       INTEGER NOT NULL DEFAULT 0,
    session_version INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE IF NOT EXISTS items (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id           INTEGER REFERENCES users(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    brand             TEXT,
    colour            TEXT,
    collection        TEXT,
    acquired_on       TEXT,
    acquisition_price REAL,
    seller            TEXT,
    sold              INTEGER NOT NULL DEFAULT 0,
    sale_price        REAL,
    sale_date         TEXT,
    buyer             TEXT,
    condition         TEXT,
    has_box           INTEGER NOT NULL DEFAULT 0,
    location          TEXT,
    height_cm         REAL,
    width_cm          REAL,
    depth_cm          REAL,
    weight_g          REAL,
    created_at        TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id    INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE IF NOT EXISTS estimates (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    price   REAL NOT NULL,
    date    TEXT NOT NULL,
    note    TEXT                       -- nota o link (facoltativi)
);
CREATE TABLE IF NOT EXISTS photos (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id  INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS packages (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name           TEXT,              -- nome libero del pacco (facoltativo)
    created_on     TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    shipped_on     TEXT,              -- NULL finché il pacco non è confermato come spedito
    status         TEXT NOT NULL DEFAULT 'preparazione',  -- vedi PACKAGE_STATUSES
    received_on    TEXT,              -- data di arrivo al destinatario
    checked_on     TEXT,              -- data del controllo del contenuto
    height_cm      REAL,
    width_cm       REAL,
    depth_cm       REAL,
    weight_g       REAL,
    carrier        TEXT,
    tracking       TEXT,
    recipient_name TEXT,
    address        TEXT,
    locker         TEXT,              -- nome/codice del locker o punto di ritiro, se presente
    phone          TEXT,
    email          TEXT,
    notes          TEXT,
    discount       REAL,              -- sconto assoluto in euro sul totale dei pezzi
    shipping_cost  REAL DEFAULT 0,    -- spese di spedizione caricate: sempre sommate al totale
    shipping_real  REAL NOT NULL DEFAULT 0,  -- spese di spedizione reali: solo per uso interno
    position       INTEGER            -- ordine scelto a mano; NULL = non ancora ordinato (sta in cima)
);
CREATE TABLE IF NOT EXISTS package_items (
    package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    item_id    INTEGER NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,  -- un pezzo sta in un solo pacco
    price      REAL,                  -- prezzo di tentata vendita
    original_price REAL,              -- prezzo prima di una rettifica dopo la spedizione (es. arrivo danneggiato)
    position   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (package_id, item_id)
);
CREATE TABLE IF NOT EXISTS package_payments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    date       TEXT NOT NULL,
    amount     REAL NOT NULL,
    kind       TEXT NOT NULL,         -- 'acconto' | 'saldo'
    note       TEXT
);
CREATE TABLE IF NOT EXISTS package_notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE IF NOT EXISTS package_tracking (
    package_id   INTEGER PRIMARY KEY REFERENCES packages(id) ON DELETE CASCADE,
    tracking     TEXT NOT NULL,       -- numero a cui si riferiscono i dati (se cambia, i dati non valgono più)
    data         TEXT,                -- JSON scaricato dal vettore all'ultimo tentativo riuscito
    fetched_at   TEXT,                -- quando è stato scaricato `data`
    attempted_at TEXT,                -- ultimo tentativo, riuscito o no
    error        TEXT                 -- errore dell'ultimo tentativo (NULL se è riuscito)
);
CREATE INDEX IF NOT EXISTS idx_payments_package ON package_payments(package_id);
CREATE INDEX IF NOT EXISTS idx_pnotes_package ON package_notes(package_id);
CREATE INDEX IF NOT EXISTS idx_packages_user ON packages(user_id);
CREATE INDEX IF NOT EXISTS idx_estimates_item ON estimates(item_id);
CREATE INDEX IF NOT EXISTS idx_photos_item ON photos(item_id);
CREATE TABLE IF NOT EXISTS tags (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name    TEXT NOT NULL COLLATE NOCASE,
    colour  TEXT NOT NULL,             -- colore dell'etichetta (#rrggbb), diverso per ogni etichetta
    UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS item_tags (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_id);
"""


DEFAULT_BRAND = "Thun"  # brand proposto per i pezzi nuovi


def _new_uuid() -> str:
    return str(uuid.uuid4())


def _restored_uuid(db: sqlite3.Connection, tabella: str, v) -> str:
    """UUID dal backup, se è valido e libero; altrimenti uno nuovo (es. ripristino accanto agli originali)."""
    try:
        u = str(uuid.UUID(v)) if isinstance(v, str) else None
    except ValueError:
        u = None
    if u is None or db.execute(f"SELECT 1 FROM {tabella} WHERE uuid = ?", (u,)).fetchone():
        return _new_uuid()
    return u


def init_db() -> None:
    with closing(sqlite3.connect(DB_PATH)) as conn:
        conn.executescript(SCHEMA)
        # Migrazione: database creati prima dei login non hanno user_id negli items.
        cols = {r[1] for r in conn.execute("PRAGMA table_info(items)")}
        if "user_id" not in cols:
            conn.execute("ALTER TABLE items ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE")
        for col, decl in (("condition", "TEXT"), ("has_box", "INTEGER NOT NULL DEFAULT 0"), ("location", "TEXT"),
                          ("height_cm", "REAL"), ("width_cm", "REAL"), ("depth_cm", "REAL"), ("weight_g", "REAL")):
            if col not in cols:
                conn.execute(f"ALTER TABLE items ADD COLUMN {col} {decl}")
        # Migrazione: il campo brand è arrivato dopo.
        if "brand" not in cols:
            conn.execute("ALTER TABLE items ADD COLUMN brand TEXT")
            conn.execute("UPDATE items SET brand = ?", (DEFAULT_BRAND,))
        conn.execute("CREATE INDEX IF NOT EXISTS idx_items_user ON items(user_id)")
        # UUID di pezzi e pacchi: identificativo stabile, accanto all'id numerico. Migrazione: si assegna a chi non l'ha.
        for tabella in ("items", "packages"):
            if "uuid" not in {r[1] for r in conn.execute(f"PRAGMA table_info({tabella})")}:
                conn.execute(f"ALTER TABLE {tabella} ADD COLUMN uuid TEXT")
            conn.executemany(f"UPDATE {tabella} SET uuid = ? WHERE id = ?",
                             [(_new_uuid(), r[0]) for r in conn.execute(f"SELECT id FROM {tabella} WHERE uuid IS NULL").fetchall()])
            conn.execute(f"CREATE UNIQUE INDEX IF NOT EXISTS idx_{tabella}_uuid ON {tabella}(uuid)")
        # Migrazione: versione di sessione per revocare i cookie (cambio password, disabilita).
        ucols = {r[1] for r in conn.execute("PRAGMA table_info(users)")}
        if "session_version" not in ucols:
            conn.execute("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0")
        # Migrazione: nota o link della stima.
        if "note" not in {r[1] for r in conn.execute("PRAGMA table_info(estimates)")}:
            conn.execute("ALTER TABLE estimates ADD COLUMN note TEXT")
        # Migrazione: stato del pacco, date di ricezione/controllo, rettifiche di prezzo.
        pcols = {r[1] for r in conn.execute("PRAGMA table_info(packages)")}
        if "status" not in pcols:
            conn.execute("ALTER TABLE packages ADD COLUMN status TEXT NOT NULL DEFAULT 'preparazione'")
            conn.execute("UPDATE packages SET status = 'spedito' WHERE shipped_on IS NOT NULL")
        for col in ("name", "received_on", "checked_on"):
            if col not in pcols:
                conn.execute(f"ALTER TABLE packages ADD COLUMN {col} TEXT")
        for col in ("discount", "shipping_cost"):
            if col not in pcols:
                conn.execute(f"ALTER TABLE packages ADD COLUMN {col} REAL")
        if "shipping_real" not in pcols:
            conn.execute("ALTER TABLE packages ADD COLUMN shipping_real REAL NOT NULL DEFAULT 0")
            if "shipping_excluded" in pcols:
                # Le spese prima escluse dal totale diventano spese reali: il totale dei pacchi non cambia.
                conn.execute("""UPDATE packages SET shipping_real = COALESCE(shipping_cost, 0), shipping_cost = 0,
                                shipping_excluded = 0 WHERE shipping_excluded = 1""")
        if "position" not in pcols:
            conn.execute("ALTER TABLE packages ADD COLUMN position INTEGER")
        picols = {r[1] for r in conn.execute("PRAGMA table_info(package_items)")}
        if "original_price" not in picols:
            conn.execute("ALTER TABLE package_items ADD COLUMN original_price REAL")
        conn.commit()
    _restrict_permissions()


def get_db() -> sqlite3.Connection:
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(_exc) -> None:
    db = g.pop("db", None)
    if db is not None:
        db.close()


# ---------- validazione ----------

def _text(v) -> str | None:
    s = "" if v is None else str(v).strip()
    return s or None


def _money(v) -> float | None:
    if v is None or str(v).strip() == "":
        return None
    try:
        n = float(str(v).replace(",", "."))
    except ValueError:
        abort(400, description=f"Importo non valido: {v}")
    if n < 0:
        abort(400, description="Gli importi non possono essere negativi.")
    return round(n, 2)


def _number(v, etichetta: str) -> float | None:
    """Numero positivo senza simbolo di valuta (misure, peso)."""
    if v is None or str(v).strip() == "":
        return None
    try:
        n = float(str(v).replace(",", "."))
    except ValueError:
        abort(400, description=f"{etichetta}: valore non valido.")
    if n < 0:
        abort(400, description=f"{etichetta}: il valore non può essere negativo.")
    return round(n, 2)


def _date(v) -> str | None:
    if v is None or str(v).strip() == "":
        return None
    try:
        return date.fromisoformat(str(v).strip()).isoformat()
    except ValueError:
        abort(400, description=f"Data non valida: {v}")


def _bool(v) -> bool:
    return str(v).lower() in {"1", "true", "on", "yes"}


@app.errorhandler(HTTPException)
def handle_http_error(e: HTTPException):
    msg = e.description
    if e.code == 413:
        limite = MAX_RESTORE_MB if request.endpoint == "backup_restore" else MAX_REQUEST_MB
        msg = f"File troppo grandi (massimo {limite} MB per richiesta)."
    return jsonify(error=msg), e.code


# ---------- protezioni generali ----------

@app.before_request
def check_origin():
    """Anti-CSRF: le richieste che modificano dati devono partire da questo stesso sito.

    Il browser invia sempre Origin (o almeno Referer) con fetch POST/PUT/DELETE; un'altra
    pagina, anche su un'altra porta dello stesso host, ha un'origine diversa e viene rifiutata.
    """
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    origine = request.headers.get("Origin") or request.headers.get("Referer")
    if not origine or origine == "null":
        abort(403, description="Richiesta rifiutata: origine mancante.")
    parti = urlsplit(origine)
    if parti.netloc.lower() != request.host.lower() or parti.scheme != request.scheme:
        abort(403, description="Richiesta rifiutata: proviene da un altro sito.")


CSP = ("default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; "
       "script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; "
       "form-action 'self'; frame-ancestors 'none'")


@app.after_request
def security_headers(resp):
    h = resp.headers
    h.setdefault("Content-Security-Policy", CSP)
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Referrer-Policy", "same-origin")
    h.setdefault("Permissions-Policy", "geolocation=(), microphone=(), camera=(self)")
    if HTTPS:
        h.setdefault("Strict-Transport-Security", "max-age=31536000")
    if request.path.startswith("/api/") or request.path.startswith("/uploads/"):
        h.setdefault("Cache-Control", "no-store")  # dati personali: niente cache condivise
    return _gzip(resp)


def _gzip(resp):
    """Comprime le risposte testuali se il browser lo accetta: meno dati da scaricare, specie da cellulare."""
    if (resp.status_code != 200 or "Content-Encoding" in resp.headers or resp.mimetype not in GZIP_TYPES
            or "gzip" not in request.headers.get("Accept-Encoding", "").lower()):
        return resp
    resp.direct_passthrough = False  # file statici: si legge il contenuto per comprimerlo
    dati = resp.get_data()
    if len(dati) < GZIP_MIN_BYTES:
        return resp
    resp.set_data(gzip.compress(dati, compresslevel=6))
    resp.headers["Content-Encoding"] = "gzip"
    resp.vary.add("Accept-Encoding")
    if resp.headers.get("ETag"):  # la versione compressa è un'altra rappresentazione
        etag, debole = resp.get_etag()
        if etag:
            resp.set_etag(etag + "-gz", weak=debole)
    return resp


class _Limiter:
    """Limite di tentativi in memoria: al massimo `limite` eventi per chiave in `finestra` secondi."""

    def __init__(self, limite: int, finestra: int):
        self.limite, self.finestra = limite, finestra
        self.eventi: dict[str, deque] = {}
        self.lock = threading.Lock()

    def _pulisci(self, chiave: str, ora: float) -> deque:
        q = self.eventi.setdefault(chiave, deque())
        while q and q[0] <= ora - self.finestra:
            q.popleft()
        return q

    def attesa(self, *chiavi: str) -> int:
        """Secondi da aspettare se una delle chiavi ha superato il limite, altrimenti 0."""
        ora = time.monotonic()
        with self.lock:
            peggiore = 0
            for c in chiavi:
                q = self._pulisci(c, ora)
                if len(q) >= self.limite:
                    peggiore = max(peggiore, int(q[0] + self.finestra - ora) + 1)
            return peggiore

    def registra(self, *chiavi: str) -> None:
        ora = time.monotonic()
        with self.lock:
            for c in chiavi:
                self._pulisci(c, ora).append(ora)
            if len(self.eventi) > 10_000:  # evita che la memoria cresca senza limite
                for c in [c for c, q in self.eventi.items() if not q]:
                    del self.eventi[c]

    def azzera(self, *chiavi: str) -> None:
        with self.lock:
            for c in chiavi:
                self.eventi.pop(c, None)


login_limiter = _Limiter(limite=5, finestra=15 * 60)      # 5 errori in 15 minuti
login_ip_limiter = _Limiter(limite=20, finestra=15 * 60)  # 20 errori in 15 minuti dallo stesso IP
register_limiter = _Limiter(limite=5, finestra=60 * 60)   # 5 registrazioni all'ora per IP


def _troppi_tentativi(secondi: int) -> None:
    minuti = max(1, round(secondi / 60))
    abort(429, description=f"Troppi tentativi. Riprova tra {minuti} minut{'o' if minuti == 1 else 'i'}.")


# Hash fittizio: il login impiega lo stesso tempo anche per un nome utente inesistente.
_DUMMY_HASH = generate_password_hash(secrets.token_hex(16))


# ---------- autenticazione ----------

def current_user() -> sqlite3.Row | None:
    uid = session.get("uid")
    if not uid:
        return None
    row = get_db().execute("SELECT id, username, enabled, session_version FROM users WHERE id = ?",
                           (uid,)).fetchone()
    # Controllo a ogni richiesta: un profilo disabilitato, o con la password cambiata,
    # perde l'accesso subito su tutti i dispositivi.
    if row is None or not row["enabled"] or session.get("sv", 0) != row["session_version"]:
        session.clear()
        return None
    return row


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        user = current_user()
        if user is None:
            abort(401, description="Accesso richiesto.")
        g.user = user
        return view(*args, **kwargs)
    return wrapper


@app.post("/api/register")
def register():
    if not REGISTRATION_OPEN:
        abort(403, description="La registrazione di nuovi profili è chiusa.")
    ip = request.remote_addr or "?"
    if (attesa := register_limiter.attesa(ip)):
        _troppi_tentativi(attesa)
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    if not USERNAME_RE.match(username):
        abort(400, description="Nome utente non valido: da 3 a 32 caratteri tra lettere, numeri, _ . -")
    if len(password) < MIN_PASSWORD:
        abort(400, description=f"La password deve avere almeno {MIN_PASSWORD} caratteri.")
    db = get_db()
    register_limiter.registra(ip)
    try:
        db.execute("INSERT INTO users (username, password_hash, enabled) VALUES (?, ?, 0)",
                   (username, generate_password_hash(password)))
        db.commit()
    except sqlite3.IntegrityError:
        # Stessa risposta di una registrazione riuscita: non rivela quali nomi esistono.
        pass
    return jsonify(message="Richiesta inviata. Potrai accedere quando l'amministratore avrà abilitato il profilo."), 201


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))[:1024]
    ip = request.remote_addr or "?"
    chiave_utente = "u:" + username.lower()
    if (attesa := max(login_limiter.attesa(chiave_utente), login_ip_limiter.attesa(ip))):
        _troppi_tentativi(attesa)
    row = get_db().execute(
        "SELECT id, username, password_hash, enabled, session_version FROM users WHERE username = ?",
        (username,)).fetchone()
    ok = check_password_hash(row["password_hash"] if row else _DUMMY_HASH, password)
    if row is None or not ok:
        login_limiter.registra(chiave_utente)
        login_ip_limiter.registra(ip)
        abort(401, description="Nome utente o password non corretti.")
    if not row["enabled"]:
        abort(403, description="Profilo non ancora abilitato dall'amministratore.")
    login_limiter.azzera(chiave_utente)
    session.clear()
    session["uid"] = row["id"]
    session["sv"] = row["session_version"]
    session.permanent = bool(data.get("ricordami"))  # cookie persistente solo se richiesto
    return jsonify(username=row["username"])


@app.post("/api/logout")
def logout():
    session.clear()
    return "", 204


@app.get("/api/version")
def version():
    return jsonify(version=VERSION)


@app.get("/api/me")
@login_required
def me():
    return jsonify(username=g.user["username"])


# ---------- serializzazione ----------

def _fetch_row(db: sqlite3.Connection, item_id: int) -> sqlite3.Row:
    """Il pezzo deve esistere ed appartenere all'utente corrente."""
    row = db.execute("SELECT * FROM items WHERE id = ? AND user_id = ?",
                     (item_id, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Pezzo non trovato.")
    return row


# ---------- etichette (tag) dei pezzi ----------

# Colori delle etichette, ben distinti tra loro e leggibili con testo bianco.
TAG_COLOURS = ("#c0392b", "#2f6fb0", "#3c8d5a", "#8e44ad", "#d35400", "#16808a", "#b7950b", "#c2185b",
               "#5d6d7e", "#6d4c41", "#1e8449", "#3949ab", "#ad1457", "#00897b", "#7d6608", "#a04000")
MAX_TAG = 40
MAX_TAGS_PER_ITEM = 30


def _item_tags(db: sqlite3.Connection, item_id: int) -> list[dict]:
    return [dict(r) for r in db.execute(
        """SELECT t.id, t.name, t.colour FROM item_tags it JOIN tags t ON t.id = it.tag_id
           WHERE it.item_id = ? ORDER BY t.name COLLATE NOCASE""", (item_id,))]


def _tag_colour(db: sqlite3.Connection, user_id: int) -> str:
    """Colore per un'etichetta nuova: il primo della tavolozza non ancora usato, poi il meno usato."""
    usati = Counter(r["colour"] for r in db.execute("SELECT colour FROM tags WHERE user_id = ?", (user_id,)))
    return min(TAG_COLOURS, key=lambda c: (usati[c], TAG_COLOURS.index(c)))


def _tag_id(db: sqlite3.Connection, user_id: int, nome: str, colour: str | None = None) -> int:
    """Id dell'etichetta con quel nome (senza distinguere maiuscole), creandola se manca."""
    row = db.execute("SELECT id FROM tags WHERE user_id = ? AND name = ?", (user_id, nome)).fetchone()
    if row:
        return row["id"]
    if not (colour and re.fullmatch(r"#[0-9a-fA-F]{6}", colour)):
        colour = _tag_colour(db, user_id)
    return db.execute("INSERT INTO tags (user_id, name, colour) VALUES (?, ?, ?)",
                      (user_id, nome, colour)).lastrowid


def _tag_name(v) -> str | None:
    nome = " ".join(str(v or "").split())  # spazi multipli ridotti a uno
    if not nome:
        return None
    if len(nome) > MAX_TAG:
        abort(400, description=f"Etichetta troppo lunga (massimo {MAX_TAG} caratteri): {nome[:MAX_TAG]}…")
    return nome


def _set_item_tags(db: sqlite3.Connection, item_id: int, nomi: list) -> None:
    visti, puliti = set(), []
    for v in nomi:
        nome = _tag_name(v)
        if nome and nome.casefold() not in visti:
            visti.add(nome.casefold())
            puliti.append(nome)
    if len(puliti) > MAX_TAGS_PER_ITEM:
        abort(400, description=f"Troppe etichette (massimo {MAX_TAGS_PER_ITEM} per pezzo).")
    db.execute("DELETE FROM item_tags WHERE item_id = ?", (item_id,))
    for nome in puliti:
        db.execute("INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES (?, ?)",
                   (item_id, _tag_id(db, g.user["id"], nome)))


def _drop_unused_tags(db: sqlite3.Connection) -> None:
    """Le etichette non più usate da nessun pezzo spariscono."""
    db.execute("""DELETE FROM tags WHERE user_id = ?
                  AND id NOT IN (SELECT DISTINCT tag_id FROM item_tags)""", (g.user["id"],))


def _is_reserved(pacco) -> bool:
    """Prenotato: è in un pacco non ancora spedito («In preparazione» o «Preparato»)."""
    return pacco is not None and pacco["shipped_on"] is None


def _item_out(db: sqlite3.Connection, row: sqlite3.Row) -> dict:
    iid = row["id"]
    estimates = [dict(r) for r in db.execute(
        "SELECT id, price, date, note FROM estimates WHERE item_id = ? ORDER BY date, id", (iid,))]
    photos = [{"id": r["id"], "url": f"/uploads/{r['filename']}"} for r in db.execute(
        "SELECT id, filename FROM photos WHERE item_id = ? ORDER BY position, id", (iid,))]
    sold = bool(row["sold"])
    notes = [dict(r) for r in db.execute(
        "SELECT id, text, created_at FROM notes WHERE item_id = ? ORDER BY id DESC", (iid,))]
    pacco = db.execute(
        """SELECT p.id, p.shipped_on, p.status, p.name, p.recipient_name, pi.price FROM package_items pi
           JOIN packages p ON p.id = pi.package_id WHERE pi.item_id = ?""", (iid,)).fetchone()
    return {
        "id": iid,
        "uuid": row["uuid"],
        "name": row["name"],
        "brand": row["brand"],
        "colour": row["colour"],
        "collection": row["collection"],
        "acquired_on": row["acquired_on"],
        "acquisition_price": row["acquisition_price"],
        "seller": row["seller"],
        "sold": sold,
        "sale": {"price": row["sale_price"], "date": row["sale_date"], "buyer": row["buyer"]} if sold else None,
        "estimates": estimates,
        "latest_estimate": estimates[-1] if estimates else None,
        "photos": photos,
        "condition": row["condition"],
        "has_box": bool(row["has_box"]),
        "location": row["location"],
        "height_cm": row["height_cm"],
        "width_cm": row["width_cm"],
        "depth_cm": row["depth_cm"],
        "weight_g": row["weight_g"],
        "notes": notes,
        "tags": _item_tags(db, iid),
        # Prenotato: è in un pacco non ancora spedito, e quindi sta in archivio.
        "reserved": _is_reserved(pacco),
        "package": {"id": pacco["id"], "name": pacco["name"], "status": pacco["status"],
                    "recipient_name": pacco["recipient_name"],
                    "shipped": pacco["shipped_on"] is not None, "price": pacco["price"]} if pacco else None,
    }


def _user_items(db: sqlite3.Connection) -> list[sqlite3.Row]:
    return db.execute("SELECT * FROM items WHERE user_id = ?", (g.user["id"],)).fetchall()


# ---------- foto ----------

def _store_image(stream) -> str:
    """Ridimensiona e salva un'immagine in uploads/, restituisce il nome file."""
    try:
        img = Image.open(stream)
        img = ImageOps.exif_transpose(img).convert("RGB")
    except Image.DecompressionBombError:
        abort(400, description="Immagine troppo grande.")
    except (UnidentifiedImageError, OSError):
        abort(400, description="Immagine non valida.")
    img.thumbnail((MAX_PHOTO_SIDE, MAX_PHOTO_SIDE))
    filename = f"{uuid.uuid4().hex}.jpg"
    img.save(UPLOAD_DIR / filename, "JPEG", quality=85, optimize=True)
    return filename


def _save_photo(upload) -> str:
    return _store_image(upload.stream)


def _delete_file(filename: str) -> None:
    (UPLOAD_DIR / filename).unlink(missing_ok=True)
    _thumb_path(filename).unlink(missing_ok=True)


def _thumb_path(filename: str) -> Path:
    return THUMB_DIR / f"{Path(filename).stem}.webp"


def _thumb(filename: str) -> Path | None:
    """Miniatura WebP della foto, creata se manca. None se la foto originale non si legge."""
    dest = _thumb_path(filename)
    if dest.is_file():
        return dest
    try:
        with Image.open(UPLOAD_DIR / filename) as img:
            img = img.convert("RGB")
            img.thumbnail((THUMB_SIDE, THUMB_SIDE))
            THUMB_DIR.mkdir(mode=0o700, exist_ok=True)
            tmp = dest.with_suffix(f".{uuid.uuid4().hex}.tmp")
            img.save(tmp, "WEBP", quality=72, method=4)
        tmp.replace(dest)  # rinomina atomica: due richieste insieme non lasciano file a metà
    except (OSError, Image.DecompressionBombError):
        return None
    return dest


# ---------- salvataggio ----------

def _sale_values(db: sqlite3.Connection, item_id: int | None, form) -> tuple:
    """(sold, sale_price, sale_date, buyer) da salvare con il pezzo.

    Un pezzo diventa venduto solo con la spedizione del suo pacco. Dal modulo si correggono (o si
    annullano) solo le vendite senza pacco, registrate in passato o ripristinate da un backup.
    """
    row = _fetch_row(db, item_id) if item_id is not None else None
    if row is None or not row["sold"]:
        if _bool(form.get("sold")):
            abort(400, description="Un pezzo non si segna venduto direttamente: aggiungilo a un pacco.")
        return False, None, None, None
    if db.execute("SELECT 1 FROM package_items WHERE item_id = ?", (item_id,)).fetchone():
        return True, row["sale_price"], row["sale_date"], row["buyer"]  # la vendita si gestisce dal pacco
    if not _bool(form.get("sold")):
        return False, None, None, None
    return (True, _money(form.get("sale_price")),
            _date(form.get("sale_date")) or date.today().isoformat(), _text(form.get("buyer")))


def _estimate_note(v) -> str | None:
    nota = _text(v)
    if nota and len(nota) > MAX_ESTIMATE_NOTE:
        abort(400, description=f"La nota della stima è troppo lunga (massimo {MAX_ESTIMATE_NOTE} caratteri).")
    return nota


def _save_item(db: sqlite3.Connection, item_id: int | None) -> dict:
    form = request.form
    name = _text(form.get("name"))
    if not name:
        abort(400, description="Il nome è obbligatorio.")

    condition = _text(form.get("condition"))
    if condition and condition not in CONDITIONS:
        abort(400, description="Stato non valido.")
    # Prima nota, solo alla creazione (poi si gestiscono dalla scheda). Il multipart usa \r\n per gli a capo.
    nota = _text(form.get("note", "").replace("\r\n", "\n")) if item_id is None else None
    if nota and len(nota) > MAX_NOTE:
        abort(400, description=f"La nota è troppo lunga (massimo {MAX_NOTE} caratteri).")
    sold, *vendita = _sale_values(db, item_id, form)
    values = (
        name,
        _text(form.get("colour")),
        _text(form.get("collection")),
        _date(form.get("acquired_on")),
        _money(form.get("acquisition_price")),
        _text(form.get("seller")),
        int(sold),
        *vendita,
        condition,
        int(_bool(form.get("has_box"))),
        _text(form.get("location")),
        _number(form.get("height_cm"), "Altezza"),
        _number(form.get("width_cm"), "Larghezza"),
        _number(form.get("depth_cm"), "Profondità"),
        _number(form.get("weight_g"), "Peso"),
    )
    is_new = item_id is None
    if is_new:
        cur = db.execute(
            """INSERT INTO items (user_id, name, colour, collection, acquired_on, acquisition_price, seller,
                                  sold, sale_price, sale_date, buyer, condition, has_box, location,
                                  height_cm, width_cm, depth_cm, weight_g, uuid)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""", (g.user["id"], *values, _new_uuid()))
        item_id = cur.lastrowid
        if nota:
            db.execute("INSERT INTO notes (item_id, text) VALUES (?, ?)", (item_id, nota))
    else:
        db.execute(
            """UPDATE items SET name=?, colour=?, collection=?, acquired_on=?, acquisition_price=?,
                                seller=?, sold=?, sale_price=?, sale_date=?, buyer=?,
                                condition=?, has_box=?, location=?,
                                height_cm=?, width_cm=?, depth_cm=?, weight_g=?
               WHERE id=?""", (*values, item_id))

    # Brand: senza il campo nella richiesta, un pezzo nuovo prende DEFAULT_BRAND e uno esistente resta com'è.
    if "brand" in form:
        db.execute("UPDATE items SET brand = ? WHERE id = ?", (_text(form.get("brand")), item_id))
    elif is_new:
        db.execute("UPDATE items SET brand = ? WHERE id = ?", (DEFAULT_BRAND, item_id))

    # Stima: ogni cambio di prezzo o data crea una nuova voce nello storico.
    est_price = _money(form.get("estimated_price"))
    if est_price is not None:
        est_date = _date(form.get("estimated_on")) or date.today().isoformat()
        last = db.execute(
            "SELECT price, date FROM estimates WHERE item_id = ? ORDER BY date DESC, id DESC LIMIT 1",
            (item_id,)).fetchone()
        if last is None or last["price"] != est_price or last["date"] != est_date:
            db.execute("INSERT INTO estimates (item_id, price, date, note) VALUES (?, ?, ?, ?)",
                       (item_id, est_price, est_date, _estimate_note(form.get("estimated_note"))))

    # Etichette: solo se il modulo le gestisce (la vista tabella non le invia e le lascia com'erano).
    if "tags_present" in form:
        _set_item_tags(db, item_id, form.getlist("tags"))
        _drop_unused_tags(db)

    # Foto da rimuovere (solo quelle che appartengono a questo pezzo).
    to_delete = []
    for raw in form.getlist("rimuovi_foto"):
        if str(raw).isdigit():
            row = db.execute("SELECT filename FROM photos WHERE id = ? AND item_id = ?",
                             (int(raw), item_id)).fetchone()
            if row:
                db.execute("DELETE FROM photos WHERE id = ?", (int(raw),))
                to_delete.append(row["filename"])

    # Nuove foto.
    position = db.execute("SELECT COALESCE(MAX(position), -1) FROM photos WHERE item_id = ?",
                          (item_id,)).fetchone()[0] + 1
    nuove = []
    for upload in request.files.getlist("photos"):
        if upload.filename:
            cur = db.execute("INSERT INTO photos (item_id, filename, position) VALUES (?, ?, ?)",
                             (item_id, _save_photo(upload), position))
            nuove.append(cur.lastrowid)
            position += 1

    # Ordine delle foto: «id» per una foto già salvata, «nuova» per la prossima delle foto caricate.
    if "ordine_foto" in form:
        _riordina_foto(db, item_id, form.getlist("ordine_foto"), nuove)

    db.commit()
    for filename in to_delete:
        _delete_file(filename)
    return _item_out(db, _fetch_row(db, item_id))


def _riordina_foto(db: sqlite3.Connection, item_id: int, ordine: list, nuove: list[int]) -> None:
    """Rinumera le foto del pezzo nell'ordine dato; quelle non citate restano in fondo, nel loro ordine."""
    proprie = [r["id"] for r in db.execute(
        "SELECT id FROM photos WHERE item_id = ? ORDER BY position, id", (item_id,))]
    valide = set(proprie)
    coda = iter(nuove)
    scelte: list[int] = []
    for voce in ordine:
        voce = str(voce).strip()
        pid = next(coda, None) if voce == "nuova" else (int(voce) if voce.isdigit() else None)
        if pid in valide and pid not in scelte:
            scelte.append(pid)
    scelte += [pid for pid in proprie if pid not in scelte]
    for pos, pid in enumerate(scelte):
        db.execute("UPDATE photos SET position = ? WHERE id = ?", (pos, pid))


# ---------- pagine e file ----------

@app.get("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.get("/favicon.ico")
def favicon():
    return send_from_directory(STATIC_DIR, "favicon.ico", mimetype="image/vnd.microsoft.icon", max_age=7 * 86400)


@app.get("/uploads/<path:filename>")
@login_required
def uploads(filename: str):
    owned = get_db().execute(
        """SELECT p.filename FROM photos p JOIN items i ON i.id = p.item_id
           WHERE p.filename = ? AND i.user_id = ?""", (filename, g.user["id"])).fetchone()
    if owned is None:
        abort(404, description="Foto non trovata.")
    # ?m=1: miniatura per liste e griglie (se non si riesce a crearla si manda la foto intera).
    mini = _thumb(owned["filename"]) if request.args.get("m") else None
    resp = (send_file(mini, mimetype="image/webp") if mini
            else send_from_directory(UPLOAD_DIR, owned["filename"]))
    # Il nome della foto non cambia mai (una foto modificata ne ha uno nuovo): il browser può tenerla a lungo.
    resp.cache_control.no_cache = None  # send_file lo imposta: obbligherebbe a ricontrollare ogni volta
    resp.cache_control.private = True
    resp.cache_control.max_age = 365 * 86400
    resp.cache_control.immutable = True
    return resp


# ---------- API pezzi ----------

def _chiave_articolo(row: sqlite3.Row) -> tuple[str, str]:
    """Pezzi uguali: stesso nome e stesso colore, senza distinguere maiuscole né spazi ai bordi."""
    return row["name"].strip().casefold(), (row["colour"] or "").strip().casefold()


def _copies(db: sqlite3.Connection, row: sqlite3.Row) -> list[dict]:
    """Altri pezzi dello stesso articolo (stesso nome), con il confronto del colore."""
    key = row["name"].casefold()
    out = []
    for other in _user_items(db):
        if other["id"] == row["id"] or other["name"].casefold() != key:
            continue
        est = db.execute(
            "SELECT price FROM estimates WHERE item_id = ? ORDER BY date DESC, id DESC LIMIT 1",
            (other["id"],)).fetchone()
        photo = db.execute(
            "SELECT filename FROM photos WHERE item_id = ? ORDER BY position, id LIMIT 1",
            (other["id"],)).fetchone()
        out.append({
            "id": other["id"],
            "colour": other["colour"],
            "collection": other["collection"],
            "sold": bool(other["sold"]),
            "sale_price": other["sale_price"] if other["sold"] else None,
            "sale_date": other["sale_date"] if other["sold"] else None,
            "reserved": not other["sold"] and db.execute(
                """SELECT 1 FROM package_items pi JOIN packages p ON p.id = pi.package_id
                   WHERE pi.item_id = ? AND p.shipped_on IS NULL""", (other["id"],)).fetchone() is not None,
            "same_colour": (other["colour"] or "").casefold() == (row["colour"] or "").casefold(),
            "estimate": est["price"] if est else None,
            "photo": f"/uploads/{photo['filename']}" if photo else None,
        })
    out.sort(key=lambda c: (not c["same_colour"], c["sold"]))
    return out


@app.get("/api/items")
@login_required
def list_items():
    flt = request.args.get("filter", "collection")
    if flt not in {"collection", "archive", "all"}:
        abort(400, description="Filtro non valido.")
    terms = request.args.get("q", "").casefold().split()
    db = get_db()
    all_rows = _user_items(db)
    counts = Counter(_chiave_articolo(r) for r in all_rows)  # pezzi per articolo
    # Pezzi prenotati (in un pacco non ancora spedito): vanno in archivio insieme ai venduti.
    prenotati = {r["item_id"] for r in db.execute(
        """SELECT pi.item_id FROM package_items pi JOIN packages p ON p.id = pi.package_id
           WHERE p.user_id = ? AND p.shipped_on IS NULL""", (g.user["id"],))}
    etichette: dict[int, list[str]] = {}
    for r in db.execute("""SELECT it.item_id, t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id
                           WHERE t.user_id = ?""", (g.user["id"],)):
        etichette.setdefault(r["item_id"], []).append(r["name"])
    out = []
    for row in all_rows:
        archiviato = bool(row["sold"]) or row["id"] in prenotati
        if flt == "collection" and archiviato:
            continue
        if flt == "archive" and not archiviato:
            continue
        if terms:
            haystack = " ".join(str(x) for x in (
                row["name"], row["brand"], row["colour"], row["collection"], row["seller"],
                row["acquired_on"], row["buyer"], row["sale_date"],
                row["condition"], row["location"], *etichette.get(row["id"], ())) if x).casefold()
            if not all(t in haystack for t in terms):
                continue
        item = _item_out(db, row)
        item["article_count"] = counts[_chiave_articolo(row)]
        out.append(item)
    out.sort(key=lambda i: i["name"].casefold())
    return jsonify(out)


@app.post("/api/items")
@login_required
def create_item():
    item = _save_item(get_db(), None)
    return jsonify(item), 201


@app.get("/api/items/<int:item_id>")
@login_required
def get_item(item_id: int):
    db = get_db()
    row = _fetch_row(db, item_id)
    item = _item_out(db, row)
    item["copies"] = _copies(db, row)
    return jsonify(item)


@app.get("/api/uuid/<uuid:u>")
@login_required
def find_uuid(u: uuid.UUID):
    """Da un UUID al pezzo o al pacco dell'utente: serve ad aprirne la pagina."""
    for tabella, tipo in (("items", "pezzo"), ("packages", "pacco")):
        row = get_db().execute(f"SELECT id FROM {tabella} WHERE uuid = ? AND user_id = ?", (str(u), g.user["id"])).fetchone()
        if row:
            return jsonify(tipo=tipo, id=row["id"])
    abort(404, description="Nessun pezzo o pacco con questo UUID.")


@app.put("/api/items/<int:item_id>")
@login_required
def update_item(item_id: int):
    db = get_db()
    _fetch_row(db, item_id)
    return jsonify(_save_item(db, item_id))


@app.delete("/api/items/<int:item_id>")
@login_required
def delete_item(item_id: int):
    db = get_db()
    _fetch_row(db, item_id)
    files = [r["filename"] for r in db.execute(
        "SELECT filename FROM photos WHERE item_id = ?", (item_id,))]
    db.execute("DELETE FROM items WHERE id = ?", (item_id,))
    _drop_unused_tags(db)
    db.commit()
    for filename in files:
        _delete_file(filename)
    return "", 204


@app.post("/api/items/<int:item_id>/estimates")
@login_required
def add_estimate(item_id: int):
    db = get_db()
    _fetch_row(db, item_id)
    data = request.get_json(silent=True) or {}
    price = _money(data.get("price"))
    if price is None:
        abort(400, description="Inserisci il valore stimato.")
    db.execute("INSERT INTO estimates (item_id, price, date, note) VALUES (?, ?, ?, ?)",
               (item_id, price, _date(data.get("date")) or date.today().isoformat(), _estimate_note(data.get("note"))))
    db.commit()
    return jsonify(_item_out(db, _fetch_row(db, item_id))), 201


@app.put("/api/estimates/<int:estimate_id>/note")
@login_required
def update_estimate_note(estimate_id: int):
    """Cambia la nota (o il link) di una stima già registrata; vuota la toglie."""
    db = get_db()
    row = db.execute(
        """SELECT e.item_id FROM estimates e JOIN items i ON i.id = e.item_id
           WHERE e.id = ? AND i.user_id = ?""", (estimate_id, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Stima non trovata.")
    nota = _estimate_note((request.get_json(silent=True) or {}).get("note"))
    db.execute("UPDATE estimates SET note = ? WHERE id = ?", (nota, estimate_id))
    db.commit()
    return jsonify(_item_out(db, _fetch_row(db, row["item_id"])))


@app.delete("/api/estimates/<int:estimate_id>")
@login_required
def delete_estimate(estimate_id: int):
    db = get_db()
    row = db.execute(
        """SELECT e.item_id FROM estimates e JOIN items i ON i.id = e.item_id
           WHERE e.id = ? AND i.user_id = ?""", (estimate_id, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Stima non trovata.")
    db.execute("DELETE FROM estimates WHERE id = ?", (estimate_id,))
    db.commit()
    return jsonify(_item_out(db, _fetch_row(db, row["item_id"])))


@app.post("/api/items/<int:item_id>/notes")
@login_required
def add_note(item_id: int):
    db = get_db()
    _fetch_row(db, item_id)
    text = _text((request.get_json(silent=True) or {}).get("text"))
    if not text:
        abort(400, description="La nota non può essere vuota.")
    if len(text) > 2000:
        abort(400, description="La nota è troppo lunga (massimo 2000 caratteri).")
    db.execute("INSERT INTO notes (item_id, text) VALUES (?, ?)", (item_id, text))
    db.commit()
    return jsonify(_item_out(db, _fetch_row(db, item_id))), 201


@app.delete("/api/notes/<int:note_id>")
@login_required
def delete_note(note_id: int):
    db = get_db()
    row = db.execute(
        """SELECT n.item_id FROM notes n JOIN items i ON i.id = n.item_id
           WHERE n.id = ? AND i.user_id = ?""", (note_id, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Nota non trovata.")
    db.execute("DELETE FROM notes WHERE id = ?", (note_id,))
    db.commit()
    return jsonify(_item_out(db, _fetch_row(db, row["item_id"])))


def _ranked(rows: list, field: str) -> list[dict]:
    """Valori distinti di un campo, dal più usato al meno usato (a parità: il più recente).

    `rows` è ordinato dal più recente: il primo incontro di un valore ne determina l'ordine.
    La chiave è case-insensitive, ma si mostra la grafia più recente.
    """
    stats: dict[str, dict] = {}
    for r in rows:
        v = r[field]
        if not v or not str(v).strip():
            continue
        key = str(v).strip().casefold()
        if key not in stats:
            stats[key] = {"value": str(v).strip(), "count": 0, "order": len(stats)}
        stats[key]["count"] += 1
    ordered = sorted(stats.values(), key=lambda s: (-s["count"], s["order"]))
    return [{"value": s["value"], "count": s["count"]} for s in ordered]


@app.get("/api/suggestions")
@login_required
def suggestions():
    rows = sorted(_user_items(get_db()), key=lambda r: -r["id"])  # dal più recente
    by_name: dict[str, list] = {}
    for r in rows:
        by_name.setdefault(r["name"].casefold(), []).append(r)
    seen, names = set(), []
    for r in rows:
        key = r["name"].casefold()
        if key not in seen:
            seen.add(key)
            group = by_name[key]
            names.append({
                "name": r["name"],
                "brand": r["brand"],
                "colour": r["colour"],
                "collection": r["collection"],
                "copies": len(group),
                "colours": sorted({g["colour"] for g in group if g["colour"]}, key=str.casefold),
            })
    collections = sorted({r["collection"] for r in rows if r["collection"]}, key=str.casefold)
    colours = sorted({r["colour"] for r in rows if r["colour"]}, key=str.casefold)
    locations = sorted({r["location"] for r in rows if r["location"]}, key=str.casefold)
    ranked_rows = list(rows)
    ranked = {f: _ranked(ranked_rows, f)
              for f in ("name", "brand", "colour", "collection", "seller", "buyer", "location")}
    # Campi dei pacchi: valori più usati e, per ogni destinatario, i suoi ultimi recapiti.
    pacchi = get_db().execute("SELECT * FROM packages WHERE user_id = ? ORDER BY id DESC",
                              (g.user["id"],)).fetchall()
    for f in PACKAGE_SUGGEST:
        ranked[f] = _ranked(pacchi, f)
    recipients, per_nome = [], {}
    for r in pacchi:  # dal più recente: per ogni recapito vale l'ultimo valore non vuoto
        key = " ".join((r["recipient_name"] or "").split()).casefold()
        if not key:
            continue
        if key not in per_nome:
            per_nome[key] = {"recipient_name": r["recipient_name"], "packages": 0,
                             "last_on": r["shipped_on"] or r["created_on"]}
            recipients.append(per_nome[key])
        dest = per_nome[key]
        dest["packages"] += 1
        for k in ("phone", "email", "address", "locker", "carrier"):
            if not dest.get(k) and r[k]:
                dest[k] = r[k]
    tags = [dict(r) for r in get_db().execute(
        """SELECT t.id, t.name, t.colour, COUNT(it.item_id) AS count FROM tags t
           LEFT JOIN item_tags it ON it.tag_id = t.id WHERE t.user_id = ?
           GROUP BY t.id ORDER BY count DESC, t.name COLLATE NOCASE""", (g.user["id"],))]
    return jsonify(default_brand=DEFAULT_BRAND, tags=tags, recipients=recipients, names=names, collections=collections, colours=colours, locations=locations,
                   conditions=list(CONDITIONS), ranked=ranked)


@app.get("/api/summary")
@login_required
def summary():
    db = get_db()
    items = [_item_out(db, r) for r in _user_items(db)]
    in_col = [i for i in items if not i["sold"]]
    sold = [i for i in items if i["sold"]]

    def est(i):
        return i["latest_estimate"]["price"] if i["latest_estimate"] else 0

    def cost(i):
        return i["acquisition_price"] or 0

    revenue = sum(i["sale"]["price"] or 0 for i in sold)
    cost_sold = sum(cost(i) for i in sold)

    groups: dict[str, list[dict]] = {}
    for i in items:
        groups.setdefault(i["collection"] or "Senza collezione", []).append(i)
    by_collection = [{
        "name": name,
        "total": len(arr),
        "in_collection": sum(1 for i in arr if not i["sold"]),
        "estimated_value": sum(est(i) for i in arr if not i["sold"]),
    } for name, arr in groups.items()]
    by_collection.sort(key=lambda g: (-g["total"], g["name"].casefold()))

    top = sorted((i for i in in_col if i["latest_estimate"]), key=lambda i: -est(i))[:5]

    return jsonify(
        in_collection=len(in_col),
        archived=len(sold),
        total=len(items),
        cost_collection=sum(cost(i) for i in in_col),
        estimated_value=sum(est(i) for i in in_col),
        without_estimate=sum(1 for i in in_col if not i["latest_estimate"]),
        revenue=revenue,
        cost_sold=cost_sold,
        margin=revenue - cost_sold,
        top=[{"id": i["id"], "name": i["name"], "value": est(i)} for i in top],
        by_collection=by_collection,
        by_condition={c: sum(1 for i in in_col if i["condition"] == c) for c in CONDITIONS},
    )


# ---------- pacchi (prenotazioni e spedizioni) ----------

# Campi dei pacchi con suggerimenti (il tracking è unico per pacco, le note sono libere).
PACKAGE_SUGGEST = ("carrier", "recipient_name", "address", "locker", "phone", "email")
PACKAGE_TEXT = ("name", "carrier", "tracking", "recipient_name", "address", "locker", "phone", "email", "notes")
PACKAGE_NUM = (("height_cm", "Altezza"), ("width_cm", "Larghezza"), ("depth_cm", "Profondità"), ("weight_g", "Peso"))
# Stati del pacco, in ordine. In «preparazione» e in «preparato» i pezzi sono
# prenotati e in archivio, da «spedito» in poi sono venduti (sempre in archivio).
PACKAGE_MONEY = ("discount", "shipping_cost", "shipping_real")  # sconto assoluto, spese di spedizione caricate e reali
PACKAGE_STATUSES = ("preparazione", "preparato", "spedito", "ricevuto", "controllato")
STATUS_LABELS = {"preparazione": "In preparazione", "preparato": "Preparato", "spedito": "Spedito",
                 "ricevuto": "Ricevuto", "controllato": "Controllato"}
PAYMENT_KINDS = ("acconto", "saldo")
MAX_NOTE = 2000
MAX_ESTIMATE_NOTE = 1000  # nota o link di una stima


def _fetch_package(db: sqlite3.Connection, pid: int) -> sqlite3.Row:
    row = db.execute("SELECT * FROM packages WHERE id = ? AND user_id = ?", (pid, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Pacco non trovato.")
    return row


def _package_out(db: sqlite3.Connection, row: sqlite3.Row) -> dict:
    items = []
    for r in db.execute(
            """SELECT i.*, pi.price AS pkg_price, pi.original_price AS pkg_original
               FROM package_items pi JOIN items i ON i.id = pi.item_id
               WHERE pi.package_id = ? ORDER BY pi.position, i.name COLLATE NOCASE""", (row["id"],)):
        foto = db.execute("SELECT filename FROM photos WHERE item_id = ? ORDER BY position, id LIMIT 1",
                          (r["id"],)).fetchone()
        stima = db.execute("SELECT price FROM estimates WHERE item_id = ? ORDER BY date DESC, id DESC LIMIT 1",
                           (r["id"],)).fetchone()
        items.append({
            "id": r["id"], "uuid": r["uuid"], "name": r["name"], "brand": r["brand"], "colour": r["colour"],
            "collection": r["collection"], "price": r["pkg_price"], "original_price": r["pkg_original"],
            "estimate": stima["price"] if stima else None,
            "photo": f"/uploads/{foto['filename']}" if foto else None,
        })
    out = {k: row[k] for k in ("id", "uuid", "created_on", "shipped_on", "received_on", "checked_on", "status", "position",
                               *PACKAGE_TEXT, *(n for n, _ in PACKAGE_NUM), *PACKAGE_MONEY)}
    out["shipped"] = row["shipped_on"] is not None
    out["items"] = items
    out["items_total"] = round(sum(i["price"] or 0 for i in items), 2)
    out["shipping_cost"] = row["shipping_cost"] or 0
    out["total"] = round(out["items_total"] - (row["discount"] or 0) + out["shipping_cost"], 2)
    out["payments"] = [dict(r) for r in db.execute(
        "SELECT id, date, amount, kind, note FROM package_payments WHERE package_id = ? ORDER BY date, id",
        (row["id"],))]
    out["paid"] = round(sum(p["amount"] for p in out["payments"]), 2)
    out["remaining"] = round(out["total"] - out["paid"], 2)
    out["log"] = [dict(r) for r in db.execute(
        "SELECT id, text, created_at FROM package_notes WHERE package_id = ? ORDER BY id DESC", (row["id"],))]
    out["inpost"] = _is_inpost(row)
    out["tracking_info"] = _tracking_out(db, row)
    return out


def _is_inpost(row) -> bool:
    return "inpost" in (row["carrier"] or "").lower().replace(" ", "")


def _tracking_out(db: sqlite3.Connection, row) -> dict | None:
    """Ultimo tracciamento scaricato, se riguarda il numero di tracking attuale del pacco."""
    t = db.execute("SELECT * FROM package_tracking WHERE package_id = ?", (row["id"],)).fetchone()
    if t is None or t["tracking"] != inpost.numero_valido(row["tracking"]):
        return None
    try:
        dati = json.loads(t["data"]) if t["data"] else None
    except ValueError:
        dati = None
    return {"fetched_at": t["fetched_at"], "attempted_at": t["attempted_at"], "error": t["error"],
            **(inpost.riassunto(dati) or {})}


def _euro_txt(n) -> str:
    if n is None:
        return "—"
    s = f"{abs(n):,.2f}".replace(",", "§").replace(".", ",").replace("§", ".")
    return f"{'-' if n < 0 else ''}{s} €"


def _add_package_note(db: sqlite3.Connection, pid: int, text: str) -> None:
    db.execute("INSERT INTO package_notes (package_id, text) VALUES (?, ?)", (pid, text[:MAX_NOTE]))


def _rettifica_prezzi(db: sqlite3.Connection, pid: int, voci, motivo: str | None) -> None:
    """Pacco già spedito: cambia i prezzi (es. arrivo danneggiato), aggiorna le vendite e lo annota."""
    if not isinstance(voci, list):
        return
    attuali = {r["item_id"]: r for r in db.execute(
        """SELECT pi.item_id, pi.price, pi.original_price, i.name FROM package_items pi
           JOIN items i ON i.id = pi.item_id WHERE pi.package_id = ?""", (pid,))}
    cambi = []
    for v in voci:
        try:
            item_id = int(v.get("item_id")) if isinstance(v, dict) else None
        except (TypeError, ValueError):
            item_id = None
        if item_id not in attuali:
            continue
        r = attuali[item_id]
        nuovo = _money(v.get("price"))
        if nuovo == r["price"]:
            continue
        originale = r["original_price"] if r["original_price"] is not None else r["price"]
        db.execute("UPDATE package_items SET price = ?, original_price = ? WHERE package_id = ? AND item_id = ?",
                   (nuovo, None if nuovo == originale else originale, pid, item_id))
        db.execute("UPDATE items SET sale_price = ? WHERE id = ?", (nuovo, item_id))
        cambi.append(f"«{r['name']}»: {_euro_txt(r['price'])} → {_euro_txt(nuovo)}")
    if cambi:
        testo = "Prezzi rettificati — " + "; ".join(cambi)
        if motivo:
            testo += f". Motivo: {motivo}"
        _add_package_note(db, pid, testo)


def _riordina_pezzi(db: sqlite3.Connection, pid: int, voci) -> None:
    """Pacco già spedito: cambia solo l'ordine dei pezzi, senza aggiungerne o toglierne."""
    if not isinstance(voci, list):
        return
    for pos, v in enumerate(voci):
        if isinstance(v, dict) and isinstance(v.get("item_id"), int):
            db.execute("UPDATE package_items SET position = ? WHERE package_id = ? AND item_id = ?",
                       (pos, pid, v["item_id"]))


def _check_packable(db: sqlite3.Connection, item_id: int) -> None:
    """Il pezzo deve essere dell'utente, non venduto e non già in un pacco."""
    item = _fetch_row(db, item_id)
    if item["sold"]:
        abort(400, description=f"«{item['name']}» è già venduto.")
    altro = db.execute("SELECT package_id FROM package_items WHERE item_id = ?", (item_id,)).fetchone()
    if altro:
        abort(409, description=f"«{item['name']}» è già nel pacco n. {altro['package_id']}.")


def _save_package(db: sqlite3.Connection, pid: int | None) -> int:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, description="Dati del pacco non validi.")
    email = _text(data.get("email"))
    if email and ("@" not in email or len(email) > 254):
        abort(400, description="Email non valida.")
    values = {k: _text(data.get(k)) for k in PACKAGE_TEXT}
    values["email"] = email
    values.update({k: _number(data.get(k), etichetta) for k, etichetta in PACKAGE_NUM})
    values["discount"] = _money(data.get("discount"))
    for k in ("shipping_cost", "shipping_real"):
        if k in data:  # se manca resta com'era
            values[k] = _money(data[k]) or 0
    created_on = _date(data.get("created_on"))
    row = _fetch_package(db, pid) if pid is not None else None
    shipped = row is not None and row["shipped_on"] is not None

    if pid is None:
        cur = db.execute("INSERT INTO packages (user_id, created_on, uuid) VALUES (?, COALESCE(?, date('now', 'localtime')), ?)",
                         (g.user["id"], created_on, _new_uuid()))
        pid = cur.lastrowid
    elif created_on:
        db.execute("UPDATE packages SET created_on = ? WHERE id = ?", (created_on, pid))
    db.execute(f"UPDATE packages SET {', '.join(f'{k} = ?' for k in values)} WHERE id = ?", (*values.values(), pid))

    if shipped:
        # Pacco già spedito: i pezzi sono definitivi; si aggiornano date, acquirente delle vendite
        # eventuali rettifiche di prezzo e l'ordine dei pezzi.
        shipped_on = _date(data.get("shipped_on")) or row["shipped_on"]
        stato = PACKAGE_STATUSES.index(row["status"])
        received_on = (_date(data.get("received_on")) or row["received_on"]) if stato >= 3 else None
        checked_on = (_date(data.get("checked_on")) or row["checked_on"]) if stato >= 4 else None
        db.execute("UPDATE packages SET shipped_on = ?, received_on = ?, checked_on = ? WHERE id = ?",
                   (shipped_on, received_on, checked_on, pid))
        db.execute("""UPDATE items SET sale_date = ?, buyer = ?
                      WHERE id IN (SELECT item_id FROM package_items WHERE package_id = ?)""",
                   (shipped_on, values["recipient_name"], pid))
        motivo = _text(data.get("adjust_reason"))
        _rettifica_prezzi(db, pid, data.get("items"), motivo[:500] if motivo else None)
        _riordina_pezzi(db, pid, data.get("items"))
        return pid

    if row is not None and "items" not in data:
        return pid  # solo le informazioni (vista tabella): il contenuto resta com'è
    voci = data.get("items")
    if not isinstance(voci, list):
        abort(400, description="Elenco dei pezzi non valido.")
    # Le rettifiche di prezzo (fatte quando il pacco era spedito) restano anche se torna in preparazione.
    originali = {r["item_id"]: r["original_price"] for r in db.execute(
        "SELECT item_id, original_price FROM package_items WHERE package_id = ? AND original_price IS NOT NULL",
        (pid,))}
    db.execute("DELETE FROM package_items WHERE package_id = ?", (pid,))
    for pos, v in enumerate(voci):
        try:
            item_id = int(v.get("item_id")) if isinstance(v, dict) else None
        except (TypeError, ValueError):
            item_id = None
        if item_id is None:
            abort(400, description="Pezzo non valido nel pacco.")
        _check_packable(db, item_id)
        prezzo = _money(v.get("price"))
        originale = originali.get(item_id)
        db.execute("INSERT INTO package_items (package_id, item_id, price, original_price, position) VALUES (?, ?, ?, ?, ?)",
                   (pid, item_id, prezzo, None if originale == prezzo else originale, pos))
    return pid


@app.get("/api/packages")
@login_required
def list_packages():
    db = get_db()
    rows = db.execute("""SELECT * FROM packages WHERE user_id = ?
                         ORDER BY shipped_on IS NOT NULL, position IS NOT NULL, position, COALESCE(shipped_on, created_on) DESC, id DESC""",
                      (g.user["id"],)).fetchall()
    return jsonify([_package_out(db, r) for r in rows])


@app.put("/api/packages/order")
@login_required
def order_packages():
    """Salva l'ordine scelto a mano: `ids` elenca i pacchi dal primo all'ultimo."""
    data = request.get_json(silent=True)
    ids = data.get("ids") if isinstance(data, dict) else None
    if not isinstance(ids, list) or not all(isinstance(i, int) for i in ids):
        abort(400, description="Ordine dei pacchi non valido.")
    db = get_db()
    db.executemany("UPDATE packages SET position = ? WHERE id = ? AND user_id = ?",
                   [(pos, pid, g.user["id"]) for pos, pid in enumerate(ids)])
    db.commit()
    return "", 204


@app.post("/api/packages")
@login_required
def create_package():
    db = get_db()
    pid = _save_package(db, None)
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid))), 201


@app.get("/api/packages/<int:pid>")
@login_required
def get_package(pid: int):
    db = get_db()
    return jsonify(_package_out(db, _fetch_package(db, pid)))


@app.put("/api/packages/<int:pid>")
@login_required
def update_package(pid: int):
    db = get_db()
    _save_package(db, pid)
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid)))


@app.delete("/api/packages/<int:pid>")
@login_required
def delete_package(pid: int):
    db = get_db()
    if _fetch_package(db, pid)["shipped_on"]:
        abort(400, description="Un pacco spedito non si può eliminare.")
    db.execute("DELETE FROM packages WHERE id = ?", (pid,))  # i pezzi tornano disponibili
    db.commit()
    return "", 204


@app.post("/api/packages/<int:pid>/items")
@login_required
def add_package_item(pid: int):
    """Aggiunge un pezzo in fondo a un pacco non ancora spedito."""
    db = get_db()
    if _fetch_package(db, pid)["shipped_on"]:
        abort(400, description="Il pacco è già spedito: non si possono aggiungere pezzi.")
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, description="Pezzo non valido.")
    try:
        item_id = int(data.get("item_id"))
    except (TypeError, ValueError):
        abort(400, description="Pezzo non valido.")
    _check_packable(db, item_id)
    db.execute("""INSERT INTO package_items (package_id, item_id, price, position)
                  VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM package_items WHERE package_id = ?))""",
               (pid, item_id, _money(data.get("price")), pid))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid))), 201


@app.post("/api/packages/<int:pid>/items/<int:item_id>/move")
@login_required
def move_package_item(pid: int, item_id: int):
    """Sposta un pezzo in fondo a un altro pacco, o in uno nuovo (`to` = "nuovo"). Nessuno dei due dev'essere spedito.

    Il prezzo resta quello del pacco di partenza. Restituisce il pacco di arrivo.
    """
    db = get_db()
    if _fetch_package(db, pid)["shipped_on"]:
        abort(400, description="Il pacco è già spedito: non si possono spostare i suoi pezzi.")
    if db.execute("SELECT 1 FROM package_items WHERE package_id = ? AND item_id = ?", (pid, item_id)).fetchone() is None:
        abort(404, description="Il pezzo non è in questo pacco.")
    data = request.get_json(silent=True)
    dest = data.get("to") if isinstance(data, dict) else None
    if dest == "nuovo":
        dest = db.execute("INSERT INTO packages (user_id, created_on, uuid) VALUES (?, date('now', 'localtime'), ?)",
                          (g.user["id"], _new_uuid())).lastrowid
    elif not isinstance(dest, int):
        abort(400, description="Pacco di destinazione non valido.")
    elif dest == pid:
        abort(400, description="Il pezzo è già in questo pacco.")
    elif _fetch_package(db, dest)["shipped_on"]:
        abort(400, description="Il pacco di destinazione è già spedito: non si possono aggiungere pezzi.")
    db.execute("""UPDATE package_items SET package_id = ?,
                         position = (SELECT COALESCE(MAX(position), -1) + 1 FROM package_items WHERE package_id = ?)
                  WHERE package_id = ? AND item_id = ?""", (dest, dest, pid, item_id))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, dest)))


@app.post("/api/packages/<int:pid>/ship")
@login_required
def ship_package(pid: int):
    """Conferma la spedizione: solo ora i pezzi diventano venduti al prezzo di tentata vendita."""
    db = get_db()
    row = _fetch_package(db, pid)
    if row["shipped_on"]:
        abort(400, description="Il pacco è già spedito.")
    voci = db.execute("SELECT item_id, price FROM package_items WHERE package_id = ?", (pid,)).fetchall()
    if not voci:
        abort(400, description="Il pacco è vuoto: aggiungi almeno un pezzo.")
    shipped_on = _date((request.get_json(silent=True) or {}).get("shipped_on")) or date.today().isoformat()
    db.execute("UPDATE packages SET shipped_on = ?, status = 'spedito', position = NULL WHERE id = ?", (shipped_on, pid))
    for v in voci:
        db.execute("UPDATE items SET sold = 1, sale_price = ?, sale_date = ?, buyer = ? WHERE id = ?",
                   (v["price"], shipped_on, row["recipient_name"], v["item_id"]))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid)))


@app.post("/api/packages/<int:pid>/status")
@login_required
def package_status(pid: int):
    """Cambia lo stato. La spedizione si conferma con /ship.

    Un pacco spedito può tornare in preparazione: la spedizione viene annullata e i pezzi tornano
    nel pacco, non più venduti ma prenotati. Pagamenti e note restano.
    """
    db = get_db()
    row = _fetch_package(db, pid)
    data = request.get_json(silent=True) or {}
    nuovo = data.get("status")
    if nuovo not in PACKAGE_STATUSES:
        abort(400, description="Stato non valido.")
    spedito = row["shipped_on"] is not None
    if nuovo in ("preparazione", "preparato") and spedito:
        db.execute("""UPDATE items SET sold = 0, sale_price = NULL, sale_date = NULL, buyer = NULL
                      WHERE id IN (SELECT item_id FROM package_items WHERE package_id = ?)""", (pid,))
        db.execute("UPDATE packages SET shipped_on = NULL, position = NULL WHERE id = ?", (pid,))
        _add_package_note(db, pid, f"Spedizione del {_data_txt(row['shipped_on'])} annullata: "
                                   f"pacco riportato a «{STATUS_LABELS[nuovo]}», pezzi non più venduti.")
    if nuovo not in ("preparazione", "preparato") and not spedito:
        abort(400, description="Prima conferma la spedizione del pacco.")
    quando = _date(data.get("date")) or date.today().isoformat()
    received_on = checked_on = None
    if nuovo == "ricevuto":
        received_on = row["received_on"] or quando
    elif nuovo == "controllato":
        received_on = row["received_on"] or quando
        checked_on = row["checked_on"] or quando
    db.execute("UPDATE packages SET status = ?, received_on = ?, checked_on = ? WHERE id = ?",
               (nuovo, received_on, checked_on, pid))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid)))


@app.post("/api/packages/<int:pid>/payments")
@login_required
def add_payment(pid: int):
    db = get_db()
    _fetch_package(db, pid)
    data = request.get_json(silent=True) or {}
    amount = _money(data.get("amount"))
    if not amount:
        abort(400, description="Indica un importo maggiore di zero.")
    kind = data.get("kind")
    if kind not in PAYMENT_KINDS:
        abort(400, description="Tipo di pagamento non valido (acconto o saldo).")
    note = _text(data.get("note"))
    if note and len(note) > 500:
        abort(400, description="La nota del pagamento è troppo lunga (massimo 500 caratteri).")
    db.execute("INSERT INTO package_payments (package_id, date, amount, kind, note) VALUES (?, ?, ?, ?, ?)",
               (pid, _date(data.get("date")) or date.today().isoformat(), amount, kind, note))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid))), 201


@app.delete("/api/package-payments/<int:pay_id>")
@login_required
def delete_payment(pay_id: int):
    db = get_db()
    row = db.execute("""SELECT pp.package_id FROM package_payments pp JOIN packages p ON p.id = pp.package_id
                        WHERE pp.id = ? AND p.user_id = ?""", (pay_id, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Pagamento non trovato.")
    db.execute("DELETE FROM package_payments WHERE id = ?", (pay_id,))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, row["package_id"])))


@app.post("/api/packages/<int:pid>/notes")
@login_required
def add_package_note(pid: int):
    db = get_db()
    _fetch_package(db, pid)
    text = _text((request.get_json(silent=True) or {}).get("text"))
    if not text:
        abort(400, description="La nota non può essere vuota.")
    if len(text) > MAX_NOTE:
        abort(400, description=f"La nota è troppo lunga (massimo {MAX_NOTE} caratteri).")
    _add_package_note(db, pid, text)
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, pid))), 201


@app.delete("/api/package-notes/<int:note_id>")
@login_required
def delete_package_note(note_id: int):
    db = get_db()
    row = db.execute("""SELECT n.package_id FROM package_notes n JOIN packages p ON p.id = n.package_id
                        WHERE n.id = ? AND p.user_id = ?""", (note_id, g.user["id"])).fetchone()
    if row is None:
        abort(404, description="Nota non trovata.")
    db.execute("DELETE FROM package_notes WHERE id = ?", (note_id,))
    db.commit()
    return jsonify(_package_out(db, _fetch_package(db, row["package_id"])))


def _data_txt(s: str | None) -> str:
    if not s:
        return "—"
    try:
        return date.fromisoformat(s[:10]).strftime("%d/%m/%Y") + (s[10:16].replace("T", " ") if len(s) > 10 else "")
    except ValueError:
        return s


TRACKING_MIN_SECONDI = 30  # tra due scaricamenti dello stesso pacco


def aggiorna_tracking(db: sqlite3.Connection, row, min_secondi: int = TRACKING_MIN_SECONDI) -> str | None:
    """Scarica da InPost lo stato della spedizione `row` e lo conserva con la data dello scaricamento.

    Se lo stato cambia aggiunge una nota al pacco. Non scarica di nuovo se l'ultimo tentativo è di meno
    di `min_secondi` fa. Fa il commit e restituisce il messaggio d'errore, o None se è andato bene.
    Il chiamante deve aver già controllato che il pacco sia InPost con un tracking valido.
    """
    pid = row["id"]
    numero = inpost.numero_valido(row["tracking"])
    prec = db.execute("SELECT * FROM package_tracking WHERE package_id = ?", (pid,)).fetchone()
    adesso = datetime.now()
    if prec and prec["tracking"] == numero and prec["attempted_at"]:
        try:
            trascorsi = (adesso - datetime.fromisoformat(prec["attempted_at"])).total_seconds()
        except ValueError:
            trascorsi = min_secondi
        if 0 <= trascorsi < min_secondi:
            return None  # appena scaricato: resta quello salvato
    quando = adesso.isoformat(timespec="seconds")
    # I dati di un numero diverso non valgono più; quelli dello stesso numero restano se il tentativo fallisce.
    stessi = prec is not None and prec["tracking"] == numero
    try:
        dati = inpost.scarica(numero)
    except inpost.ErroreTracking as e:
        db.execute("""INSERT INTO package_tracking (package_id, tracking, data, fetched_at, attempted_at, error)
                      VALUES (?, ?, ?, ?, ?, ?)
                      ON CONFLICT(package_id) DO UPDATE SET tracking = excluded.tracking, data = excluded.data,
                        fetched_at = excluded.fetched_at, attempted_at = excluded.attempted_at, error = excluded.error""",
                   (pid, numero, prec["data"] if stessi else None, prec["fetched_at"] if stessi else None, quando, str(e)))
        db.commit()
        return str(e)
    try:
        vecchio = inpost.riassunto(json.loads(prec["data"])) if stessi and prec["data"] else None
    except ValueError:
        vecchio = None
    nuovo = inpost.riassunto(dati)
    db.execute("""INSERT INTO package_tracking (package_id, tracking, data, fetched_at, attempted_at, error)
                  VALUES (?, ?, ?, ?, ?, NULL)
                  ON CONFLICT(package_id) DO UPDATE SET tracking = excluded.tracking, data = excluded.data,
                    fetched_at = excluded.fetched_at, attempted_at = excluded.attempted_at, error = NULL""",
               (pid, numero, json.dumps(dati, ensure_ascii=False), quando, quando))
    if nuovo and nuovo["status"] and (vecchio is None or vecchio["status"] != nuovo["status"]):
        _add_package_note(db, pid, f"InPost: {nuovo['label']}")
    db.commit()
    return None


@app.post("/api/packages/<int:pid>/tracking")
@login_required
def package_tracking(pid: int):
    """Scarica da InPost lo stato della spedizione e lo conserva con la data dello scaricamento."""
    db = get_db()
    row = _fetch_package(db, pid)
    if not _is_inpost(row):
        abort(400, description="Il tracciamento automatico è disponibile solo per le spedizioni InPost.")
    if not inpost.numero_valido(row["tracking"]):
        abort(400, description="Numero di tracking mancante o non valido: salva prima il pacco con il tracking.")
    errore = aggiorna_tracking(db, row)
    out = _package_out(db, row)
    if errore:
        out["tracking_error"] = errore
    return jsonify(out)


@app.get("/api/packages/<int:pid>/nota")
@login_required
def package_note_download(pid: int):
    db = get_db()
    p = _package_out(db, _fetch_package(db, pid))
    # ?blocco=1: nota senza i prezzi dei singoli pezzi, sconto e spedizione, solo con il totale a blocco.
    a_blocco = request.args.get("blocco", "").lower() in ("1", "true", "si", "sì")
    pdf = package_pdf(p, UPLOAD_DIR, PACKAGE_STATUSES, STATUS_LABELS, REPO_URL, VERSION, a_blocco=a_blocco)
    return send_file(io.BytesIO(pdf), mimetype="application/pdf", as_attachment=True,
                     download_name=f"pacco-{pid}{'-blocco' if a_blocco else ''}-{date.today().isoformat()}.pdf")


# ---------- backup (ZIP: dati in backup.json, foto in foto/) ----------

BACKUP_VERSION = 1
BACKUP_FIELDS = ("name", "brand", "colour", "collection", "acquired_on", "acquisition_price", "seller", "sold",
                 "sale_price", "sale_date", "buyer", "condition", "has_box", "location",
                 "height_cm", "width_cm", "depth_cm", "weight_g", "created_at")


@app.get("/api/backup")
@login_required
def backup_download():
    db = get_db()
    buf = io.BytesIO()
    pezzi = []
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for row in _user_items(db):
            item = {f: row[f] for f in BACKUP_FIELDS}
            item["uuid"] = row["uuid"]
            item["id"] = row["id"]  # serve a collegare i pacchi ai pezzi al ripristino
            item["sold"] = bool(row["sold"])
            item["has_box"] = bool(row["has_box"])
            item["stime"] = [{"price": e["price"], "date": e["date"], "note": e["note"]} for e in db.execute(
                "SELECT price, date, note FROM estimates WHERE item_id = ? ORDER BY date, id", (row["id"],))]
            item["note"] = [{"text": n["text"], "created_at": n["created_at"]} for n in db.execute(
                "SELECT text, created_at FROM notes WHERE item_id = ? ORDER BY id", (row["id"],))]
            foto = []
            for p in db.execute("SELECT filename FROM photos WHERE item_id = ? ORDER BY position, id",
                                (row["id"],)):
                src = UPLOAD_DIR / p["filename"]
                if src.is_file():
                    zf.write(src, f"foto/{p['filename']}")
                    foto.append(f"foto/{p['filename']}")
            item["foto"] = foto
            item["etichette"] = [t["name"] for t in _item_tags(db, row["id"])]
            pezzi.append(item)
        pacchi = []
        for r in db.execute("SELECT * FROM packages WHERE user_id = ? ORDER BY id", (g.user["id"],)):
            pacco = {k: r[k] for k in ("created_on", "shipped_on", "status", "received_on", "checked_on", "position",
                                       *PACKAGE_TEXT, *(n for n, _ in PACKAGE_NUM), *PACKAGE_MONEY)}
            pacco["uuid"] = r["uuid"]
            pacco["pezzi"] = [{"id": v["item_id"], "price": v["price"], "original_price": v["original_price"]}
                              for v in db.execute("""SELECT item_id, price, original_price FROM package_items
                                                     WHERE package_id = ? ORDER BY position""", (r["id"],))]
            pacco["pagamenti"] = [dict(v) for v in db.execute(
                "SELECT date, amount, kind, note FROM package_payments WHERE package_id = ? ORDER BY date, id",
                (r["id"],))]
            pacco["note"] = [dict(v) for v in db.execute(
                "SELECT text, created_at FROM package_notes WHERE package_id = ? ORDER BY id", (r["id"],))]
            t = db.execute("SELECT tracking, data, fetched_at, attempted_at, error FROM package_tracking "
                           "WHERE package_id = ?", (r["id"],)).fetchone()
            if t:
                pacco["tracciamento"] = dict(t)
            pacchi.append(pacco)
        manifest = {"versione": BACKUP_VERSION,
                    "creato": datetime.now().isoformat(timespec="seconds"),
                    "pezzi": pezzi,
                    "pacchi": pacchi,
                    "etichette": [dict(r) for r in db.execute(
                        "SELECT name, colour FROM tags WHERE user_id = ? ORDER BY id", (g.user["id"],))]}
        zf.writestr("backup.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    buf.seek(0)
    return send_file(buf, mimetype="application/zip", as_attachment=True,
                     download_name=f"catalogo-backup-{date.today().isoformat()}.zip")


def _leggi_zip(zf: zipfile.ZipFile, nome: str, limite: int) -> bytes:
    """Legge un file dello ZIP fermandosi al limite, anche se la dimensione dichiarata mente."""
    with zf.open(nome) as f:
        dati = f.read(limite + 1)
    if len(dati) > limite:
        abort(400, description="Backup non valido: un file supera la dimensione consentita.")
    return dati


@app.before_request
def restore_limit():
    # Solo il ripristino del backup può superare il limite normale per richiesta.
    if request.endpoint == "backup_restore":
        request.max_content_length = MAX_RESTORE_MB * 1024 * 1024


FRASE_CANCELLAZIONE = "SONO SICURO DI QUELLO CHE FACCIO"


@app.post("/api/wipe")
@login_required
def wipe_all():
    """Cancella tutti i dati del profilo (pezzi, foto, pacchi, etichette). Il profilo resta.

    Serve la frase di conferma digitata esattamente: il controllo è qui, non solo nel browser.
    """
    data = request.get_json(silent=True) or {}
    if str(data.get("conferma", "")).strip() != FRASE_CANCELLAZIONE:
        abort(400, description=f"Per cancellare tutto digita esattamente: {FRASE_CANCELLAZIONE}")
    db = get_db()
    uid = g.user["id"]
    foto = [r["filename"] for r in db.execute(
        "SELECT p.filename FROM photos p JOIN items i ON i.id = p.item_id WHERE i.user_id = ?", (uid,))]
    try:
        # I vincoli ON DELETE CASCADE tolgono pezzi dei pacchi, pagamenti, note, tracciamenti, stime, foto ed etichette.
        pacchi = db.execute("DELETE FROM packages WHERE user_id = ?", (uid,)).rowcount
        pezzi = db.execute("DELETE FROM items WHERE user_id = ?", (uid,)).rowcount
        db.execute("DELETE FROM tags WHERE user_id = ?", (uid,))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    for filename in foto:  # i file solo dopo il commit: se il database fallisce, le foto restano
        _delete_file(filename)
    app.logger.warning("Profilo %s: cancellati tutti i dati (%d pezzi, %d pacchi)", g.user["username"], pezzi, pacchi)
    return jsonify({"pezzi": pezzi, "pacchi": pacchi, "foto": len(foto)})


@app.post("/api/backup/restore")
@login_required
def backup_restore():
    upload = request.files.get("file")
    if upload is None or not upload.filename:
        abort(400, description="Scegli un file di backup (.zip).")
    try:
        zf = zipfile.ZipFile(upload.stream)
    except zipfile.BadZipFile:
        abort(400, description="Il file non è un backup valido (ZIP).")

    with zf:
        # Dimensioni dichiarate dallo ZIP, controllate prima di decomprimere qualsiasi cosa.
        info = zf.infolist()
        if len(info) > RESTORE_MAX_FILES:
            abort(400, description="Backup non valido: troppi file nello ZIP.")
        if sum(i.file_size for i in info) > RESTORE_MAX_TOTAL:
            abort(400, description="Backup non valido: contenuto decompresso troppo grande.")
        dimensioni = {i.filename: i.file_size for i in info}
        if dimensioni.get("backup.json", 0) > RESTORE_MAX_MANIFEST:
            abort(400, description="Backup non valido: backup.json troppo grande.")
        try:
            manifest = json.loads(_leggi_zip(zf, "backup.json", RESTORE_MAX_MANIFEST))
        except (KeyError, ValueError):
            abort(400, description="Nel backup manca backup.json o non è leggibile.")
        if not isinstance(manifest, dict) or manifest.get("versione") != BACKUP_VERSION:
            abort(400, description="Versione di backup non supportata.")
        pezzi = manifest.get("pezzi")
        if not isinstance(pezzi, list):
            abort(400, description="Il backup non contiene l'elenco dei pezzi.")

        membri = set(zf.namelist())
        db = get_db()
        foto_salvate: list[str] = []
        nuovi_id: dict = {}  # id nel backup -> id nuovo
        try:
            # Etichette con i loro colori (un'etichetta già presente mantiene il suo).
            for t in manifest.get("etichette") or []:
                if isinstance(t, dict):
                    nome = _tag_name(t.get("name"))
                    if nome:
                        _tag_id(db, g.user["id"], nome, _text(t.get("colour")))
            for p in pezzi:
                if not isinstance(p, dict):
                    abort(400, description="Backup non valido: voce di pezzo malformata.")
                nome = _text(p.get("name"))
                if not nome:
                    abort(400, description="Un pezzo nel backup non ha il nome.")
                sold = bool(p.get("sold"))
                condition = _text(p.get("condition"))
                if condition not in CONDITIONS:
                    condition = None
                cur = db.execute(
                    """INSERT INTO items (user_id, name, colour, collection, acquired_on, acquisition_price, seller,
                                          sold, sale_price, sale_date, buyer, condition, has_box, location,
                                          height_cm, width_cm, depth_cm, weight_g, created_at, uuid)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                               COALESCE(?, datetime('now', 'localtime')), ?)""",
                    (g.user["id"], nome, _text(p.get("colour")), _text(p.get("collection")),
                     _date(p.get("acquired_on")), _money(p.get("acquisition_price")), _text(p.get("seller")),
                     int(sold),
                     _money(p.get("sale_price")) if sold else None,
                     (_date(p.get("sale_date")) or date.today().isoformat()) if sold else None,
                     _text(p.get("buyer")) if sold else None,
                     condition, int(bool(p.get("has_box"))), _text(p.get("location")),
                     _number(p.get("height_cm"), "Altezza"), _number(p.get("width_cm"), "Larghezza"),
                     _number(p.get("depth_cm"), "Profondità"), _number(p.get("weight_g"), "Peso"),
                     _text(p.get("created_at")), _restored_uuid(db, "items", p.get("uuid"))))
                item_id = cur.lastrowid
                if p.get("id") is not None:
                    nuovi_id[p["id"]] = item_id
                # Backup precedenti al campo brand.
                db.execute("UPDATE items SET brand = ? WHERE id = ?",
                           (_text(p.get("brand")) if "brand" in p else DEFAULT_BRAND, item_id))

                for e in p.get("stime") or []:
                    price = _money(e.get("price")) if isinstance(e, dict) else None
                    if price is not None:
                        nota = _text(e.get("note"))
                        db.execute("INSERT INTO estimates (item_id, price, date, note) VALUES (?, ?, ?, ?)",
                                   (item_id, price, _date(e.get("date")) or date.today().isoformat(),
                                    nota[:MAX_ESTIMATE_NOTE] if nota else None))
                for n in p.get("note") or []:
                    text = _text(n.get("text")) if isinstance(n, dict) else None
                    if text:
                        db.execute("INSERT INTO notes (item_id, text, created_at) VALUES (?, ?, COALESCE(?, datetime('now', 'localtime')))",
                                   (item_id, text[:2000], _text(n.get("created_at"))))
                etichette_pezzo = p.get("etichette")
                if isinstance(etichette_pezzo, list):
                    _set_item_tags(db, item_id, [e for e in etichette_pezzo if isinstance(e, str)])
                for position, nome_foto in enumerate(p.get("foto") or []):
                    # Solo i file dichiarati nel manifest e presenti nello ZIP; ogni foto viene ricodificata.
                    if nome_foto not in membri or not str(nome_foto).startswith("foto/"):
                        continue
                    if dimensioni.get(nome_foto, 0) > RESTORE_MAX_PHOTO:
                        continue
                    filename = _store_image(io.BytesIO(_leggi_zip(zf, nome_foto, RESTORE_MAX_PHOTO)))
                    foto_salvate.append(filename)
                    db.execute("INSERT INTO photos (item_id, filename, position) VALUES (?, ?, ?)",
                               (item_id, filename, position))
            # Pacchi (backup recenti): ricollegati ai pezzi appena importati.
            for pk in manifest.get("pacchi") or []:
                if not isinstance(pk, dict):
                    continue
                shipped_on = _date(pk.get("shipped_on"))
                # Stato coerente con la spedizione (i backup più vecchi non hanno lo stato).
                stato = pk.get("status") if pk.get("status") in PACKAGE_STATUSES else None
                if shipped_on and stato not in PACKAGE_STATUSES[2:]:
                    stato = "spedito"
                elif not shipped_on and stato not in PACKAGE_STATUSES[:2]:
                    stato = "preparazione"
                indice = PACKAGE_STATUSES.index(stato)
                cur = db.execute(
                    """INSERT INTO packages (user_id, created_on, shipped_on, status, received_on, checked_on, position, uuid)
                       VALUES (?, COALESCE(?, date('now', 'localtime')), ?, ?, ?, ?, ?, ?)""",
                    (g.user["id"], _date(pk.get("created_on")), shipped_on, stato,
                     _date(pk.get("received_on")) if indice >= 3 else None,
                     _date(pk.get("checked_on")) if indice >= 4 else None,
                     pk["position"] if isinstance(pk.get("position"), int) else None,
                     _restored_uuid(db, "packages", pk.get("uuid"))))
                pid = cur.lastrowid
                for pay in pk.get("pagamenti") or []:
                    if not isinstance(pay, dict) or pay.get("kind") not in PAYMENT_KINDS:
                        continue
                    importo = _money(pay.get("amount"))
                    if importo:
                        nota = _text(pay.get("note"))
                        db.execute("INSERT INTO package_payments (package_id, date, amount, kind, note) VALUES (?, ?, ?, ?, ?)",
                                   (pid, _date(pay.get("date")) or date.today().isoformat(), importo, pay["kind"],
                                    nota[:500] if nota else None))
                for n in pk.get("note") or []:
                    text = _text(n.get("text")) if isinstance(n, dict) else None
                    if text:
                        db.execute("""INSERT INTO package_notes (package_id, text, created_at)
                                      VALUES (?, ?, COALESCE(?, datetime('now', 'localtime')))""",
                                   (pid, text[:MAX_NOTE], _text(n.get("created_at"))))
                campi = {k: _text(pk.get(k)) for k in PACKAGE_TEXT}
                campi.update({k: _number(pk.get(k), e) for k, e in PACKAGE_NUM})
                campi.update({k: _money(pk.get(k)) for k in PACKAGE_MONEY})
                for k in ("shipping_cost", "shipping_real"):
                    campi[k] = campi[k] or 0
                if _bool(pk.get("shipping_excluded")):  # backup di prima: spese escluse dal totale
                    campi["shipping_real"], campi["shipping_cost"] = campi["shipping_cost"], 0
                db.execute(f"UPDATE packages SET {', '.join(f'{k} = ?' for k in campi)} WHERE id = ?",
                           (*campi.values(), pid))
                tr = pk.get("tracciamento")
                if isinstance(tr, dict) and inpost.numero_valido(tr.get("tracking")):
                    db.execute("""INSERT OR REPLACE INTO package_tracking
                                  (package_id, tracking, data, fetched_at, attempted_at, error) VALUES (?, ?, ?, ?, ?, ?)""",
                               (pid, inpost.numero_valido(tr.get("tracking")),
                                *(tr.get(k) if isinstance(tr.get(k), str) else None
                                  for k in ("data", "fetched_at", "attempted_at", "error"))))
                for pos, v in enumerate(pk.get("pezzi") or []):
                    nuovo = nuovi_id.get(v.get("id")) if isinstance(v, dict) else None
                    if nuovo is not None:
                        db.execute("""INSERT OR IGNORE INTO package_items (package_id, item_id, price, original_price, position)
                                      VALUES (?, ?, ?, ?, ?)""",
                                   (pid, nuovo, _money(v.get("price")), _money(v.get("original_price")), pos))
            db.commit()
        except BaseException:
            db.rollback()
            for filename in foto_salvate:
                _delete_file(filename)
            raise
    return jsonify({"importati": len(pezzi)}), 201


init_db()

if __name__ == "__main__":
    # Solo per prove: in uso normale avvia l'app con ./run.sh (server waitress).
    app.run(host="127.0.0.1", port=5000, debug=False)
