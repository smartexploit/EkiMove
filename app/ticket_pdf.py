"""A travel ticket or car hire as a one-page PDF with the EkiMove logo, for email and download."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A5
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfgen import canvas

LOGO = Path(__file__).parent / "assets" / "ekimove-logo.png"
GREEN = HexColor("#0E4D3B")
GOLD = HexColor("#F2B33D")
INK = HexColor("#14202B")
MUTED = HexColor("#5B6472")
LINE = HexColor("#DFE5EA")
PALE = HexColor("#EEF5F1")


def _plain(value) -> str:
    """The PDF's built-in font has no Naira sign."""
    return str(value).replace("₦", "NGN ")


def ticket_pdf(title: str, code: str, rows: list[tuple[str, str]], notes: list[str], footer: str) -> bytes:
    """rows: (label, value) pairs shown as a table; notes: short lines of advice under it."""
    buffer = BytesIO()
    width, height = A5
    pdf = canvas.Canvas(buffer, pagesize=A5)
    pdf.setTitle(f"EkiMove ticket {code}")
    pdf.setAuthor("EkiMove")
    margin = 14 * mm

    # Header band with the logo and name.
    pdf.setFillColor(GREEN)
    pdf.rect(0, height - 30 * mm, width, 30 * mm, stroke=0, fill=1)
    if LOGO.exists():
        pdf.drawImage(ImageReader(str(LOGO)), margin, height - 24 * mm, 18 * mm, 18 * mm, mask="auto")
    pdf.setFillColor(HexColor("#FFFFFF"))
    pdf.setFont("Helvetica-Bold", 20)
    pdf.drawString(margin + 22 * mm, height - 14 * mm, "EkiMove")
    pdf.setFont("Helvetica", 10)
    pdf.drawString(margin + 22 * mm, height - 20 * mm, title)

    # Ticket code.
    y = height - 44 * mm
    pdf.setFillColor(PALE)
    pdf.setStrokeColor(GREEN)
    pdf.setDash(3, 2)
    pdf.roundRect(margin, y - 4 * mm, width - 2 * margin, 16 * mm, 3 * mm, stroke=1, fill=1)
    pdf.setDash()
    pdf.setFillColor(MUTED)
    pdf.setFont("Helvetica", 8)
    pdf.drawString(margin + 4 * mm, y + 7 * mm, "TICKET CODE: show it to your driver when you board")
    pdf.setFillColor(GREEN)
    pdf.setFont("Helvetica-Bold", 20)
    pdf.drawString(margin + 4 * mm, y - 0.5 * mm, " ".join(code))

    # Details.
    y -= 14 * mm
    label_w = 30 * mm
    value_w = width - 2 * margin - label_w
    for label, value in rows:
        if label == "Ticket code":
            continue
        lines = simpleSplit(_plain(value), "Helvetica", 10, value_w) or [""]
        pdf.setFillColor(MUTED)
        pdf.setFont("Helvetica", 9)
        pdf.drawString(margin, y, label)
        pdf.setFillColor(INK)
        pdf.setFont("Helvetica-Bold" if label in ("Total", "Still to pay") else "Helvetica", 10)
        for k, line in enumerate(lines):
            pdf.drawString(margin + label_w, y - k * 4.6 * mm, line)
        y -= max(1, len(lines)) * 4.6 * mm + 2.2 * mm
        pdf.setStrokeColor(LINE)
        pdf.line(margin, y + 4.3 * mm, width - margin, y + 4.3 * mm)

    # Notes.
    y -= 3 * mm
    pdf.setFont("Helvetica", 8.5)
    for note in notes:
        lines = simpleSplit(_plain(note), "Helvetica", 8.5, width - 2 * margin - 4 * mm)
        if y - len(lines) * 4 * mm < 22 * mm:
            break
        pdf.setFillColor(GOLD)
        pdf.circle(margin + 1 * mm, y + 1 * mm, 0.8 * mm, stroke=0, fill=1)
        pdf.setFillColor(INK)
        for k, line in enumerate(lines):
            pdf.drawString(margin + 4 * mm, y - k * 4 * mm, line)
        y -= len(lines) * 4 * mm + 1.5 * mm

    # Footer.
    pdf.setStrokeColor(LINE)
    pdf.line(margin, 18 * mm, width - margin, 18 * mm)
    pdf.setFillColor(MUTED)
    pdf.setFont("Helvetica", 8)
    for k, line in enumerate(simpleSplit(footer, "Helvetica", 8, width - 2 * margin)[:3]):
        pdf.drawString(margin, 13 * mm - k * 3.6 * mm, line)
    pdf.showPage()
    pdf.save()
    return buffer.getvalue()
