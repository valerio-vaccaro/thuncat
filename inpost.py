"""Tracciamento delle spedizioni InPost tramite l'API pubblica ShipX (nessuna chiave richiesta).

`scarica(numero)` restituisce il JSON grezzo dell'API; `riassunto(dati)` ne ricava stato ed eventi
con le etichette in italiano (l'API restituisce i titoli solo in inglese).
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from urllib.parse import quote

API = "https://api-shipx-it.easypack24.net/v1/tracking/{}"
TIMEOUT = 15
MAX_BYTES = 1024 * 1024
NUMERO_RE = re.compile(r"^[A-Za-z0-9]{6,40}$")

# Stati ShipX con l'etichetta in italiano.
STATI = {
    "created": "Spedizione creata",
    "offers_prepared": "Offerte preparate",
    "offer_selected": "Offerta scelta",
    "confirmed": "Preparato dal mittente",
    "dispatched_by_sender": "Depositato nel locker dal mittente",
    "dispatched_by_sender_to_pok": "Consegnato dal mittente al punto InPost",
    "collected_from_sender": "Ritirato dal mittente",
    "taken_by_courier": "Ritirato dal corriere",
    "taken_by_courier_from_pok": "Ritirato dal corriere al punto InPost",
    "adopted_at_source_branch": "In magazzino di partenza",
    "sent_from_source_branch": "In viaggio",
    "adopted_at_sorting_center": "Al centro di smistamento",
    "sent_from_sorting_center": "Partito dal centro di smistamento",
    "adopted_at_target_branch": "Arrivato nella città di destinazione",
    "out_for_delivery": "In consegna",
    "out_for_delivery_to_address": "In consegna all'indirizzo",
    "ready_to_pickup": "Pronto al ritiro nel locker",
    "ready_to_pickup_from_pok": "Pronto al ritiro al punto InPost",
    "ready_to_pickup_from_branch": "Pronto al ritiro in filiale",
    "pickup_reminder_sent": "Promemoria di ritiro inviato",
    "pickup_reminder_sent_address": "Promemoria di ritiro inviato",
    "stack_in_box_machine": "In attesa in un locker temporaneo",
    "stack_in_customer_service_point": "In attesa al punto InPost",
    "stack_parcel_pickup_time_expired": "Tempo di ritiro scaduto (deposito temporaneo)",
    "avizo": "Avviso di passaggio",
    "redirect_to_box": "Reindirizzato a un locker",
    "canceled_redirect_to_box": "Reindirizzamento annullato",
    "delivered": "Consegnato",
    "pickup_time_expired": "Tempo di ritiro scaduto",
    "delay_in_delivery": "Ritardo nella consegna",
    "undelivered": "Non consegnato",
    "undelivered_wrong_address": "Non consegnato: indirizzo errato",
    "undelivered_cod_cash_receiver": "Non consegnato: contrassegno non pagato",
    "undelivered_incomplete_address": "Non consegnato: indirizzo incompleto",
    "undelivered_unknown_receiver": "Non consegnato: destinatario sconosciuto",
    "rejected_by_receiver": "Rifiutato dal destinatario",
    "returned_to_sender": "Restituito al mittente",
    "returned_to_agency": "Riportato in filiale",
    "return_pickup_confirmation_to_sender": "Reso pronto al ritiro per il mittente",
    "claimed": "Reclamo aperto",
    "claim_rejected": "Reclamo respinto",
    "oversized": "Pacco fuori misura",
    "missing": "Smarrito",
    "canceled": "Etichetta annullata",
    "handed_over": "Consegnato a terzi",
    "other": "Altro stato",
}
# Stati finali: la spedizione non cambierà più (salvo resi).
FINALI = {"delivered", "returned_to_sender", "canceled"}


class ErroreTracking(Exception):
    """Errore da mostrare all'utente così com'è."""


def etichetta(stato: str | None) -> str | None:
    if not stato:
        return None
    return STATI.get(stato) or stato.replace("_", " ").capitalize()


def numero_valido(numero: str | None) -> str | None:
    numero = (numero or "").strip().replace(" ", "")
    return numero if NUMERO_RE.match(numero) else None


def scarica(numero: str) -> dict:
    """JSON del tracciamento. Solleva ErroreTracking se il pacco non c'è o l'API non risponde."""
    req = urllib.request.Request(API.format(quote(numero, safe="")),
                                 headers={"Accept": "application/json", "User-Agent": "Catalogo/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:  # noqa: S310 - URL fisso in https
            corpo = r.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise ErroreTracking("InPost non ha ancora informazioni su questo numero di tracking.") from None
        raise ErroreTracking(f"InPost ha risposto con un errore ({e.code}). Riprova più tardi.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ErroreTracking("Impossibile contattare InPost. Controlla la connessione e riprova.") from None
    if len(corpo) > MAX_BYTES:
        raise ErroreTracking("Risposta di InPost troppo grande.")
    try:
        dati = json.loads(corpo)
    except ValueError:
        raise ErroreTracking("Risposta di InPost non valida.") from None
    if not isinstance(dati, dict):
        raise ErroreTracking("Risposta di InPost non valida.")
    return dati


def riassunto(dati: dict | None) -> dict | None:
    """Stato attuale ed eventi (dal più recente) ricavati dal JSON di ShipX."""
    if not isinstance(dati, dict):
        return None
    eventi = []
    for d in dati.get("tracking_details") or []:
        if not isinstance(d, dict):
            continue
        stato = d.get("status")
        luogo = d.get("location") or d.get("agency")
        eventi.append({"status": stato, "label": etichetta(stato), "datetime": d.get("datetime"),
                       "location": luogo if isinstance(luogo, str) else None})
    eventi.sort(key=lambda e: e["datetime"] or "", reverse=True)
    stato = dati.get("status") or (eventi[0]["status"] if eventi else None)
    attr = dati.get("custom_attributes") if isinstance(dati.get("custom_attributes"), dict) else {}
    locker = attr.get("target_machine_id")
    dettaglio = attr.get("target_machine_detail") if isinstance(attr.get("target_machine_detail"), dict) else {}
    indirizzo = dettaglio.get("address") if isinstance(dettaglio.get("address"), dict) else {}
    return {
        "status": stato,
        "label": etichetta(stato),
        "final": stato in FINALI,
        "service": dati.get("service"),
        "locker": locker if isinstance(locker, str) else None,
        "locker_address": ", ".join(str(x) for x in (indirizzo.get("line1"), indirizzo.get("line2")) if x) or None,
        "updated_at": dati.get("updated_at"),
        "events": eventi,
    }
