#!/usr/bin/env python3
"""Amministrazione di Catalogo da riga di comando: profili e accessi.

Esempi:
    python manage.py elenco
    python manage.py abilita mario
    python manage.py disabilita mario
    python manage.py password mario
    python manage.py disconnetti mario   # chiude le sessioni aperte su tutti i dispositivi
    python manage.py elimina mario
    python manage.py adotta mario     # assegna i pezzi senza proprietario (dati pre-login)
"""
from __future__ import annotations

import argparse
import getpass
import sys

from app import MIN_PASSWORD, _delete_file, app, get_db
from werkzeug.security import generate_password_hash


def _find(db, username: str):
    row = db.execute("SELECT id, username, enabled FROM users WHERE username = ?", (username,)).fetchone()
    if row is None:
        sys.exit(f"Profilo non trovato: {username}")
    return row


def cmd_elenco(_args, db) -> None:
    rows = db.execute("""
        SELECT u.id, u.username, u.enabled, u.created_at,
               (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id) AS pezzi
        FROM users u ORDER BY u.enabled, u.username COLLATE NOCASE""").fetchall()
    if not rows:
        print("Nessun profilo registrato.")
        return
    print(f"{'ID':>4}  {'Utente':<24} {'Stato':<12} {'Registrato il':<19} {'Pezzi':>5}")
    print("-" * 70)
    for r in rows:
        stato = "abilitato" if r["enabled"] else "IN ATTESA"
        print(f"{r['id']:>4}  {r['username']:<24} {stato:<12} {r['created_at']:<19} {r['pezzi']:>5}")
    in_attesa = sum(1 for r in rows if not r["enabled"])
    if in_attesa:
        print(f"\n{in_attesa} profilo/i in attesa di abilitazione.")


def _set_enabled(db, username: str, enabled: bool) -> None:
    row = _find(db, username)
    # Disabilitando, i cookie già emessi smettono di valere subito.
    db.execute("UPDATE users SET enabled = ?, session_version = session_version + ? WHERE id = ?",
               (int(enabled), 0 if enabled else 1, row["id"]))
    db.commit()
    print(f"Profilo '{row['username']}' {'abilitato' if enabled else 'disabilitato'}.")


def cmd_abilita(args, db) -> None:
    _set_enabled(db, args.username, True)


def cmd_disabilita(args, db) -> None:
    _set_enabled(db, args.username, False)


def cmd_password(args, db) -> None:
    row = _find(db, args.username)
    pw = getpass.getpass("Nuova password: ")
    if len(pw) < MIN_PASSWORD:
        sys.exit(f"La password deve avere almeno {MIN_PASSWORD} caratteri.")
    if getpass.getpass("Ripeti la password: ") != pw:
        sys.exit("Le password non coincidono.")
    db.execute("UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?",
               (generate_password_hash(pw), row["id"]))
    db.commit()
    print(f"Password di '{row['username']}' aggiornata. Le sessioni aperte sono state chiuse.")


def cmd_disconnetti(args, db) -> None:
    row = _find(db, args.username)
    db.execute("UPDATE users SET session_version = session_version + 1 WHERE id = ?", (row["id"],))
    db.commit()
    print(f"Sessioni di '{row['username']}' chiuse su tutti i dispositivi.")


def cmd_elimina(args, db) -> None:
    row = _find(db, args.username)
    n = db.execute("SELECT COUNT(*) FROM items WHERE user_id = ?", (row["id"],)).fetchone()[0]
    risposta = input(f"Eliminare '{row['username']}' e i suoi {n} pezzi (con foto)? [s/N] ")
    if risposta.strip().lower() not in {"s", "si", "sì", "y", "yes"}:
        print("Operazione annullata.")
        return
    files = [r["filename"] for r in db.execute(
        """SELECT p.filename FROM photos p JOIN items i ON i.id = p.item_id WHERE i.user_id = ?""",
        (row["id"],))]
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("DELETE FROM users WHERE id = ?", (row["id"],))
    db.commit()
    for filename in files:
        _delete_file(filename)
    print(f"Profilo '{row['username']}' eliminato.")


def cmd_adotta(args, db) -> None:
    row = _find(db, args.username)
    cur = db.execute("UPDATE items SET user_id = ? WHERE user_id IS NULL", (row["id"],))
    db.commit()
    print(f"{cur.rowcount} pezzi senza proprietario assegnati a '{row['username']}'.")


COMANDI = {
    "elenco": (cmd_elenco, "Elenca i profili e il loro stato"),
    "abilita": (cmd_abilita, "Abilita un profilo"),
    "disabilita": (cmd_disabilita, "Disabilita un profilo"),
    "password": (cmd_password, "Imposta una nuova password"),
    "disconnetti": (cmd_disconnetti, "Chiude le sessioni del profilo su tutti i dispositivi"),
    "elimina": (cmd_elimina, "Elimina un profilo e tutti i suoi pezzi"),
    "adotta": (cmd_adotta, "Assegna i pezzi senza proprietario a un profilo"),
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Gestione profili Catalogo")
    sub = parser.add_subparsers(dest="comando", required=True)
    for nome, (_, aiuto) in COMANDI.items():
        sp = sub.add_parser(nome, help=aiuto)
        if nome != "elenco":
            sp.add_argument("username", help="nome utente del profilo")
    args = parser.parse_args()

    with app.app_context():
        db = get_db()
        COMANDI[args.comando][0](args, db)


if __name__ == "__main__":
    main()
