#!/usr/bin/env bash
# Avvio di Catalogo con il server waitress.
#
#   ./run.sh            dietro Apache con HTTPS (ProxyPass verso 127.0.0.1:5000)
#   ./run.sh --locale   prova in rete locale senza proxy, http://<IP>:5000
#
# Variabili utili: CATALOGO_PORT (default 5000), CATALOGO_REGISTRATION=0 per chiudere
# le registrazioni, CATALOGO_SECRET_KEY per fornire la chiave da fuori.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

if [[ $EUID -eq 0 ]]; then
  echo "Non avviare Catalogo come root: usa il tuo utente normale." >&2
  exit 1
fi

umask 077   # database, chiave e foto nuove leggibili solo da questo utente

if [[ ! -x venv/bin/python ]]; then
  echo "Creo l'ambiente virtuale..."
  python3 -m venv venv
fi
if ! venv/bin/python -c "import flask, PIL, waitress, reportlab" 2>/dev/null; then
  venv/bin/pip install -q -r requirements.txt
fi

# Permessi: solo il proprietario può leggere dati, chiave e foto.
for f in catalogo.db .secret_key; do
  if [[ -e $f ]]; then chmod 600 "$f"; fi
done
if [[ -d uploads ]]; then
  chmod 700 uploads
  find uploads -type f -exec chmod 600 {} +
fi

if [[ "${1:-}" == "--locale" ]]; then
  echo "Catalogo in rete locale (HTTP, senza proxy): http://$(hostname -I | awk '{print $1}'):${CATALOGO_PORT:-5000}"
else
  echo "Catalogo su 127.0.0.1:${CATALOGO_PORT:-5000}, dietro il proxy HTTPS di Apache"
fi
exec venv/bin/python serve.py "$@"
