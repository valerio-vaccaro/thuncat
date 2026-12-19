"""Nota del pacco in PDF: stato, destinatario, spedizione, pezzi con foto e prezzi, pagamenti.

Usa i font standard del PDF (Helvetica, codifica WinAnsi): i caratteri che non vi rientrano
vengono sostituiti, così il file si apre ovunque senza incorporare font.
"""
from __future__ import annotations

import io
from datetime import date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pathlib import Path
from xml.sax.saxutils import escape

from PIL import Image as PILImage, ImageOps
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (Flowable, Image, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table,
                                TableStyle)

# Palette dell'app.
BRAND = colors.HexColor("#8b3f2a")
BRAND_2 = colors.HexColor("#b8643f")
GOLD = colors.HexColor("#c99a4b")
INK = colors.HexColor("#2a1f18")
MUTED = colors.HexColor("#7e6d5f")
LINE = colors.HexColor("#eadfd2")
SURFACE = colors.HexColor("#fbf7f1")
BG_2 = colors.HexColor("#efe4d6")
SOLD = colors.HexColor("#3c6e52")
SOLD_SOFT = colors.HexColor("#e1efe6")
DANGER = colors.HexColor("#b03a2e")
RESERVED = colors.HexColor("#85590c")

PAGE_W, PAGE_H = A4
MARGIN = 16 * mm
CONTENT_W = PAGE_W - 2 * MARGIN
HEADER_H = 30 * mm
THUMB = 24 * mm          # lato del riquadro della foto nella tabella dei pezzi
THUMB_PX = 360           # risoluzione della miniatura incorporata (circa 380 dpi a 24 mm)

try:
    FUSO = ZoneInfo("Europe/Rome")  # ora italiana (con l'ora legale), qualunque sia il fuso del server
except ZoneInfoNotFoundError:  # sistema senza database dei fusi orari: si usa l'ora locale
    FUSO = None

_SOSTITUZIONI = {"→": "->", "←": "<-", "×": "x", "≈": "~", "✓": "v"}


def _pulisci(s) -> str:
    """Testo sicuro per Helvetica/WinAnsi: sostituisce o elimina i caratteri non rappresentabili."""
    s = "" if s is None else str(s)
    for k, v in _SOSTITUZIONI.items():
        s = s.replace(k, v)
    out = []
    for ch in s:
        try:
            ch.encode("cp1252")
            out.append(ch)
        except UnicodeEncodeError:
            out.append("?")
    return "".join(out)


def _t(s) -> str:
    """Testo per un Paragraph: pulito, con i caratteri XML protetti e gli a capo mantenuti."""
    return escape(_pulisci(s)).replace("\r\n", "\n").replace("\n", "<br/>")


def _euro(n) -> str:
    if n is None:
        return "—"
    s = f"{abs(n):,.2f}".replace(",", "§").replace(".", ",").replace("§", ".")
    return f"{'-' if n < 0 else ''}{s} €"


def _data(s: str | None) -> str:
    if not s:
        return "—"
    try:
        d = date.fromisoformat(s[:10]).strftime("%d/%m/%Y")
    except ValueError:
        return s
    return d + (f" {s[11:16]}" if len(s) >= 16 else "")


def _stili() -> dict[str, ParagraphStyle]:
    base = ParagraphStyle("base", fontName="Helvetica", fontSize=9.5, leading=13, textColor=INK)
    return {
        "base": base,
        "small": ParagraphStyle("small", parent=base, fontSize=8, leading=10.5, textColor=MUTED),
        "label": ParagraphStyle("label", parent=base, fontName="Helvetica-Bold", fontSize=7, leading=9,
                                textColor=BRAND_2),
        "h2": ParagraphStyle("h2", parent=base, fontName="Times-Bold", fontSize=13, leading=16, textColor=BRAND,
                             spaceBefore=4, spaceAfter=6),
        "name": ParagraphStyle("name", parent=base, fontName="Helvetica-Bold", fontSize=10, leading=13),
        "price": ParagraphStyle("price", parent=base, fontName="Helvetica-Bold", fontSize=10.5, leading=13,
                                alignment=TA_RIGHT, textColor=BRAND),
        "price_small": ParagraphStyle("price_small", parent=base, fontSize=7.5, leading=9.5, alignment=TA_RIGHT,
                                      textColor=RESERVED),
        "right": ParagraphStyle("right", parent=base, alignment=TA_RIGHT),
        "right_bold": ParagraphStyle("right_bold", parent=base, fontName="Helvetica-Bold", alignment=TA_RIGHT),
    }


def _miniatura(path: Path | None) -> Flowable | None:
    """Foto ridotta e centrata nel riquadro, nelle proporzioni originali."""
    if path is None or not path.is_file():
        return None
    try:
        with PILImage.open(path) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            img.thumbnail((THUMB_PX, THUMB_PX))
            w, h = img.size
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=82, optimize=True)
    except (OSError, PILImage.DecompressionBombError):
        return None
    buf.seek(0)
    scala = min(THUMB / w, THUMB / h)
    return Image(buf, width=w * scala, height=h * scala)


class _Segnaposto(Flowable):
    """Riquadro al posto della foto mancante."""

    def wrap(self, *_):
        return THUMB, THUMB

    def draw(self):
        c = self.canv
        c.setFillColor(BG_2)
        c.setStrokeColor(LINE)
        c.roundRect(0, 0, THUMB, THUMB, 3 * mm, stroke=1, fill=1)
        c.setFillColor(MUTED)
        c.setFont("Helvetica", 7)
        c.drawCentredString(THUMB / 2, THUMB / 2 - 2, "senza foto")


class _Stati(Flowable):
    """Linea degli stati del pacco: pallini collegati, con etichetta e data."""

    def __init__(self, stati: list[tuple[str, str | None, bool, bool]]):
        super().__init__()
        self.stati = stati  # (etichetta, data, raggiunto, attuale)

    def wrap(self, avail_w, _avail_h):
        self.w = avail_w
        return avail_w, 17 * mm

    def draw(self):
        c = self.canv
        n = len(self.stati)
        passo = self.w / n
        y = 12 * mm
        r = 2.6 * mm
        for i in range(n - 1):  # tratti di collegamento
            x1, x2 = passo * (i + .5) + r, passo * (i + 1.5) - r
            c.setStrokeColor(SOLD if self.stati[i + 1][2] else LINE)
            c.setLineWidth(1.6)
            c.line(x1, y, x2, y)
        for i, (etichetta, quando, raggiunto, attuale) in enumerate(self.stati):
            x = passo * (i + .5)
            if attuale:
                c.setFillColor(BRAND)
                c.setStrokeColor(BRAND)
            elif raggiunto:
                c.setFillColor(SOLD)
                c.setStrokeColor(SOLD)
            else:
                c.setFillColor(colors.white)
                c.setStrokeColor(LINE)
            c.setLineWidth(1.6)
            c.circle(x, y, r, stroke=1, fill=1)
            if raggiunto and not attuale:  # spunta disegnata
                c.setStrokeColor(colors.white)
                c.setLineWidth(1.3)
                c.setLineCap(1)
                c.setLineJoin(1)
                path = c.beginPath()
                path.moveTo(x - 1.2 * mm, y)
                path.lineTo(x - .3 * mm, y - .9 * mm)
                path.lineTo(x + 1.3 * mm, y + .9 * mm)
                c.drawPath(path, stroke=1, fill=0)
            else:
                c.setFillColor(colors.white if raggiunto else MUTED)
                c.setFont("Helvetica-Bold", 7.5)
                c.drawCentredString(x, y - 2.6, str(i + 1))
            c.setFillColor(INK if raggiunto else MUTED)
            c.setFont("Helvetica-Bold" if attuale else "Helvetica", 8)
            c.drawCentredString(x, y - r - 4.2 * mm, etichetta)
            if quando:
                c.setFillColor(MUTED)
                c.setFont("Helvetica", 7)
                c.drawCentredString(x, y - r - 7.6 * mm, quando)


class _Firma(Flowable):
    """Riga fissa in fondo all'ultima pagina: data e ora, portale con versione e link al repository.

    Va messa per ultima nel documento: non occupa spazio e si disegna sopra il piè di pagina,
    nel margine inferiore della pagina in cui finisce il contenuto.
    """

    def __init__(self, testo: str, url: str):
        super().__init__()
        self.testo, self.url = testo, url

    def wrap(self, *_):
        return 0, 0

    def draw(self):
        c = self.canv
        x0, y0 = c.absolutePosition(0, 0)
        c.translate(-x0, -y0)  # coordinate della pagina
        y, font, corpo = 14 * mm, "Helvetica", 7.5
        link = self.url.removeprefix("https://")
        c.setFont(font, corpo)
        c.setFillColor(MUTED)
        c.drawString(MARGIN, y, self.testo)
        w = c.stringWidth(link, font, corpo)
        x = PAGE_W - MARGIN - w
        c.setFillColor(BRAND)
        c.drawString(x, y, link)
        c.linkURL(self.url, (x, y - 2, x + w, y + corpo), relative=1)


def _box(contenuto: list, larghezza: float, sfondo=SURFACE) -> Table:
    t = Table([[contenuto]], colWidths=[larghezza])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), sfondo),
        ("BOX", (0, 0), (-1, -1), .6, LINE),
        ("ROUNDEDCORNERS", [3 * mm] * 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 4 * mm), ("RIGHTPADDING", (0, 0), (-1, -1), 4 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 3 * mm), ("BOTTOMPADDING", (0, 0), (-1, -1), 3 * mm),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def _campi(coppie: list[tuple[str, object]], st: dict, vuoto: str) -> list:
    righe = [[Paragraph(_t(k).upper(), st["label"]), Paragraph(_t(v), st["base"])]
             for k, v in coppie if v not in (None, "")]
    if not righe:
        return [Paragraph(_t(vuoto), st["small"])]
    t = Table(righe, colWidths=[22 * mm, None])
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 2),
        ("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
        ("TOPPADDING", (0, 0), (0, -1), 3.2),
    ]))
    return [t]


def package_pdf(p: dict, upload_dir: Path, status_order: tuple, status_labels: dict, repo_url: str,
                versione: str | None = None, a_blocco: bool = False) -> bytes:
    """PDF del pacco `p` (come lo restituisce _package_out).

    Con `a_blocco` la nota non mostra i prezzi dei singoli pezzi, lo sconto e la spedizione: solo il totale.
    In fondo all'ultima pagina compaiono data e ora, nome del repository `repo_url` e `versione` del portale.
    """
    st = _stili()
    titolo = f"Pacco n. {p['id']}"
    generato = datetime.now(FUSO).strftime("%d/%m/%Y alle %H:%M")
    attuale = status_order.index(p["status"]) if p["status"] in status_order else 0

    def pagina(canv, doc):
        canv.saveState()
        # Fascia d'intestazione con sfumatura dal colore del marchio all'oro.
        passi = 60
        for i in range(passi):
            t = i / (passi - 1)
            col = (colors.linearlyInterpolatedColor(BRAND, BRAND_2, 0, .6, t) if t <= .6
                   else colors.linearlyInterpolatedColor(BRAND_2, GOLD, .6, 1, t))
            canv.setFillColor(col)
            canv.rect(PAGE_W * i / passi, PAGE_H - HEADER_H, PAGE_W / passi + 1, HEADER_H, stroke=0, fill=1)
        canv.setFillColor(colors.white)
        canv.setFont("Times-Bold", 20)
        canv.drawString(MARGIN, PAGE_H - 14 * mm, _pulisci(p["name"] or titolo))
        canv.setFont("Helvetica", 9)
        sotto = (f"{titolo} · " if p["name"] else "") + f"Stato: {status_labels.get(p['status'], p['status'])}"
        canv.drawString(MARGIN, PAGE_H - 21 * mm, _pulisci(sotto))
        canv.setFont("Helvetica-Bold", 8)
        canv.drawRightString(PAGE_W - MARGIN, PAGE_H - 13 * mm, "NOTA DEL PACCO")
        canv.setFont("Helvetica", 8)
        canv.drawRightString(PAGE_W - MARGIN, PAGE_H - 18 * mm, f"Generata il {generato}")
        # Piè di pagina.
        canv.setStrokeColor(LINE)
        canv.setLineWidth(.6)
        canv.line(MARGIN, 12 * mm, PAGE_W - MARGIN, 12 * mm)
        canv.setFillColor(MUTED)
        canv.setFont("Helvetica", 7.5)
        canv.drawString(MARGIN, 8 * mm, _pulisci(f"{titolo}" + (f" — {p['name']}" if p["name"] else "")))
        canv.drawRightString(PAGE_W - MARGIN, 8 * mm, f"Pagina {doc.page}")
        canv.restoreState()

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN,
                            topMargin=HEADER_H + 8 * mm, bottomMargin=18 * mm,
                            title=_pulisci(p["name"] or titolo), author="Catalogo",
                            subject="Nota del pacco")
    s: list = []

    # Stato.
    date_stato = {"preparazione": p["created_on"], "spedito": p["shipped_on"],
                  "ricevuto": p["received_on"], "controllato": p["checked_on"]}
    s.append(_Stati([(status_labels[k], _data(date_stato.get(k)) if i <= attuale and date_stato.get(k) else None,
                      i <= attuale, i == attuale) for i, k in enumerate(status_order)]))
    s.append(Spacer(1, 4 * mm))

    # Destinatario e spedizione, affiancati.
    met = (CONTENT_W - 5 * mm) / 2
    dim = [p["height_cm"], p["width_cm"], p["depth_cm"]]
    num = lambda x: f"{x:g}".replace(".", ",")  # noqa: E731 - decimali all'italiana
    misure = " x ".join("–" if x is None else num(x) for x in dim) + " cm" if any(x is not None for x in dim) else None
    peso = None
    if p["weight_g"] is not None:
        peso = f"{num(p['weight_g'] / 1000)} kg" if p["weight_g"] >= 1000 else f"{num(p['weight_g'])} g"
    dest = [Paragraph("Destinatario", st["h2"])] + _campi(
        [("Nome", p["recipient_name"]), ("Cellulare", p["phone"]), ("Email", p["email"]),
         ("Indirizzo", p["address"]), ("Locker", p["locker"])], st, "Non indicato")
    sped = [Paragraph("Spedizione", st["h2"])] + _campi(
        [("Vettore", p["carrier"]), ("Tracking", p["tracking"]), ("Misure", misure), ("Peso", peso),
         ("Note", p["notes"])], st, "Non indicata")
    affiancati = Table([[_box(dest, met), _box(sped, met)]], colWidths=[met + 5 * mm, met])
    affiancati.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    s += [affiancati, Spacer(1, 6 * mm)]

    # Contenuto: foto, nome e dettagli, prezzo.
    n = len(p["items"])
    s.append(Paragraph(f"Contenuto <font size=9 color='#7e6d5f'>· {n} {'pezzo' if n == 1 else 'pezzi'}</font>",
                       st["h2"]))
    if p["items"]:
        righe = []
        for i in p["items"]:
            foto = None
            if i.get("photo"):
                foto = _miniatura(upload_dir / Path(i["photo"]).name)
            dettagli = " · ".join(x for x in (i["brand"], i["collection"], i["colour"]) if x)
            info = [Paragraph(_t(i["name"]), st["name"])]
            if dettagli:
                info.append(Paragraph(_t(dettagli), st["small"]))
            prezzo: list = []
            if not a_blocco:
                prezzo.append(Paragraph(_euro(i["price"]) if i["price"] is not None else "senza prezzo", st["price"]))
                if i.get("original_price") is not None:
                    prezzo.append(Paragraph(f"rettificato, era {_euro(i['original_price'])}", st["price_small"]))
            righe.append([foto or _Segnaposto(), info, prezzo])
        n_pezzi = len(righe)
        # Righe di riepilogo: subtotale, sconto e spedizione solo se presenti e se la nota non è a blocco.
        # Le spese escluse dal totale non compaiono: i conti della nota devono tornare.
        sconto = p.get("discount") or 0
        spedizione = 0 if p.get("shipping_excluded") else p.get("shipping_cost") or 0
        if not a_blocco and (sconto or spedizione):
            righe.append(["", Paragraph("Totale pezzi", st["right"]), Paragraph(_euro(p["items_total"]), st["right"])])
            if sconto:
                righe.append(["", Paragraph("Sconto", st["right"]), Paragraph(_euro(-sconto), st["right"])])
            if spedizione:
                righe.append(["", Paragraph("Spedizione", st["right"]), Paragraph(_euro(spedizione), st["right"])])
        righe.append(["", Paragraph("Totale", st["right_bold"]),
                      Paragraph(_euro(p["total"]), ParagraphStyle("tot", parent=st["price"], fontSize=13, leading=16))])
        col_prezzo = 34 * mm
        t = Table(righe, colWidths=[THUMB + 6 * mm, CONTENT_W - THUMB - 6 * mm - col_prezzo, col_prezzo],
                  repeatRows=0)
        stile = [
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 3 * mm), ("RIGHTPADDING", (0, 0), (-1, -1), 3 * mm),
            ("TOPPADDING", (0, 0), (-1, -1), 2.5 * mm), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5 * mm),
            ("ALIGN", (0, 0), (0, -1), "CENTER"),
            ("LINEABOVE", (0, n_pezzi), (-1, n_pezzi), 1.2, BRAND),
            ("BACKGROUND", (0, n_pezzi), (-1, -1), SURFACE),
            ("TOPPADDING", (0, n_pezzi), (-1, -2), 1.2 * mm), ("BOTTOMPADDING", (0, n_pezzi), (-1, -2), 1.2 * mm),
        ]
        if n_pezzi > 1:  # separatori fra i pezzi (indici positivi: -1 indicherebbe l'ultima riga)
            stile.append(("LINEBELOW", (0, 0), (-1, n_pezzi - 2), .5, LINE))
        if len(righe) - n_pezzi > 1:  # totale separato dalle righe di dettaglio
            stile.append(("LINEABOVE", (1, -1), (-1, -1), .6, LINE))
        if a_blocco:  # senza colonna dei prezzi: il nome occupa anche quello spazio
            stile += [("SPAN", (1, r), (2, r)) for r in range(n_pezzi)]
        stile += [("BACKGROUND", (0, r), (-1, r), SURFACE) for r in range(0, n_pezzi, 2)]
        t.setStyle(TableStyle(stile))
        s.append(t)
    else:
        s.append(Paragraph("Nessun pezzo nel pacco.", st["small"]))
    s.append(Spacer(1, 6 * mm))

    # Pagamenti: solo date e importi.
    pag = [Paragraph("Pagamenti", st["h2"])]
    if p["payments"]:
        righe = [[Paragraph("DATA", st["label"]), Paragraph("IMPORTO", ParagraphStyle(
            "lr", parent=st["label"], alignment=TA_RIGHT))]]
        righe += [[Paragraph(_data(x["date"]), st["base"]), Paragraph(_euro(x["amount"]), st["right"])]
                  for x in p["payments"]]
        t = Table(righe, colWidths=[40 * mm, 40 * mm], hAlign="LEFT")
        t.setStyle(TableStyle([
            ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ("LINEBELOW", (0, 0), (-1, -2), .5, LINE),
        ]))
        pag.append(t)
    else:
        pag.append(Paragraph("Nessun pagamento registrato.", st["small"]))

    if p["remaining"] > 0:
        resto_lbl, resto_val, resto_col = "Da pagare", _euro(p["remaining"]), DANGER
    elif p["remaining"] < 0:
        resto_lbl, resto_val, resto_col = "Pagato in più", _euro(-p["remaining"]), RESERVED
    else:
        resto_lbl, resto_val, resto_col = "Saldato", _euro(0), SOLD
    riepilogo = Table([
        [Paragraph("Totale pacco", st["base"]), Paragraph(_euro(p["total"]), st["right"])],
        [Paragraph("Pagato", st["base"]), Paragraph(_euro(p["paid"]), st["right"])],
        [Paragraph(f"<b>{resto_lbl}</b>", ParagraphStyle("rl", parent=st["base"], textColor=resto_col)),
         Paragraph(f"<b>{resto_val}</b>", ParagraphStyle("rv", parent=st["right"], fontSize=12, leading=15,
                                                          textColor=resto_col))],
    ], colWidths=[27 * mm, 30 * mm])
    riepilogo.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ("LINEABOVE", (0, -1), (-1, -1), 1, resto_col),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    sfondo_resto = SOLD_SOFT if p["remaining"] == 0 else SURFACE
    larg_box = 65 * mm  # 57 mm di riepilogo + 8 mm di margini interni
    blocco = Table([[pag, _box([riepilogo], larg_box, sfondo_resto)]], colWidths=[CONTENT_W - larg_box, larg_box])
    blocco.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (1, 0), (1, 0), 8 * mm),
    ]))
    s.append(KeepTogether([blocco]))

    portale = repo_url.rstrip("/").rsplit("/", 1)[-1] + (f" versione {versione}" if versione else "")
    s.append(_Firma(_pulisci(f"Generato il {generato} con {portale}"), repo_url))

    doc.build(s, onFirstPage=pagina, onLaterPages=pagina)
    return buf.getvalue()
