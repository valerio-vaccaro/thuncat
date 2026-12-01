#!/usr/bin/env python3
"""Server di produzione (waitress). Si usa tramite ./run.sh, che imposta ambiente e permessi."""
from __future__ import annotations

import argparse
import os

from waitress import serve


def main() -> None:
    parser = argparse.ArgumentParser(description="Avvia Catalogo con waitress")
    parser.add_argument("--locale", action="store_true",
                        help="ascolta su tutte le interfacce, senza proxy né HTTPS (solo prove in LAN)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("CATALOGO_PORT", "5000")))
    args = parser.parse_args()

    # CATALOGO_HTTPS va impostata prima di importare l'app (cookie Secure, HSTS).
    os.environ["CATALOGO_HTTPS"] = "0" if args.locale else "1"
    from app import app

    if args.locale:
        serve(app, listen=f"0.0.0.0:{args.port}", threads=8)
    else:
        # Dietro Apache: solo localhost, e fiducia nelle intestazioni X-Forwarded-* del proxy locale,
        # così l'app vede l'IP reale del client (limite tentativi), l'host pubblico e https.
        serve(app, listen=f"127.0.0.1:{args.port}", threads=8,
              trusted_proxy="127.0.0.1", trusted_proxy_count=1,
              trusted_proxy_headers={"x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"},
              clear_untrusted_proxy_headers=True)


if __name__ == "__main__":
    main()
