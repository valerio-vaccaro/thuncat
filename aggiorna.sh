#!/usr/bin/env bash
# Aggiorna il tracciamento InPost dei pacchi spediti e non ricevuti, con il venv locale.
# Pensato per cron (stampa solo gli errori; -v per il dettaglio). Esempio, ogni 2 ore:
#
#   0 */2 * * *  /percorso/catalogo/aggiorna.sh
#
# Gli argomenti vengono passati ad aggiorna_tracking.py (es. ./aggiorna.sh -v --pausa 5).
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

if [[ $EUID -eq 0 ]]; then
  echo "Non eseguire come root: usa lo stesso utente dell'app." >&2
  exit 1
fi

umask 077   # come run.sh: database e file nuovi leggibili solo da questo utente

if [[ ! -x venv/bin/python ]]; then
  echo "Ambiente virtuale mancante: avvia prima ./run.sh per crearlo." >&2
  exit 1
fi

# Un solo aggiornamento alla volta: se il precedente è ancora in corso, questo si salta.
exec 9>.aggiorna.lock
if ! flock -n 9; then
  echo "Aggiornamento precedente ancora in corso: salto." >&2
  exit 0
fi

exec venv/bin/python aggiorna_tracking.py "$@"
