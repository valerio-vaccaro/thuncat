#!/usr/bin/env python3
"""Aggiorna il tracciamento InPost dei pacchi spediti e non ancora ricevuti, per tutti i profili.

Pensato per cron: stampa solo gli errori (e un riepilogo con -v), esce con codice 1 se almeno
un aggiornamento è fallito. Esempio di crontab (ogni 2 ore):

    0 */2 * * *  cd /percorso/catalogo && venv/bin/python aggiorna_tracking.py

Opzioni:
    -v / --verbose   stampa ogni pacco aggiornato e un riepilogo
    --pausa N        secondi di attesa tra una richiesta e l'altra (default 2)
"""
from __future__ import annotations

import argparse
import sys
import time

import inpost
from app import _is_inpost, aggiorna_tracking, app, get_db

# Non riscarica un pacco aggiornato meno di 10 minuti fa (es. a mano dall'app).
MIN_SECONDI = 10 * 60


def main() -> int:
    parser = argparse.ArgumentParser(description="Aggiorna il tracciamento InPost dei pacchi spediti")
    parser.add_argument("-v", "--verbose", action="store_true", help="stampa ogni pacco e un riepilogo")
    parser.add_argument("--pausa", type=float, default=2.0, help="secondi tra una richiesta e l'altra")
    args = parser.parse_args()

    with app.app_context():
        db = get_db()
        pacchi = [r for r in db.execute(
            "SELECT * FROM packages WHERE status = 'spedito' AND shipped_on IS NOT NULL ORDER BY id")
            if _is_inpost(r) and inpost.numero_valido(r["tracking"])]
        errori = 0
        for i, row in enumerate(pacchi):
            if i and args.pausa > 0:
                time.sleep(args.pausa)
            nome = row["name"] or f"pacco {row['id']}"
            errore = aggiorna_tracking(db, row, min_secondi=MIN_SECONDI)
            if errore:
                errori += 1
                print(f"[{row['id']}] {nome} ({row['tracking']}): {errore}", file=sys.stderr)
            elif args.verbose:
                print(f"[{row['id']}] {nome} ({row['tracking']}): aggiornato")
        if args.verbose:
            print(f"{len(pacchi)} pacchi controllati, {errori} errori.")
    return 1 if errori else 0


if __name__ == "__main__":
    sys.exit(main())
