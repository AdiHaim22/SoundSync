"""Render the extension icon (same shapes as icons/icon.svg) to PNGs.

Usage: python scripts/make-icons.py
Draws at 8x and downsamples, so small sizes stay smooth.
"""
from pathlib import Path
from PIL import Image, ImageDraw

SS = 8  # supersampling factor
BASE = 128
OUT = Path(__file__).resolve().parent.parent / 'icons'

BG = (0x11, 0x14, 0x1C, 255)
INDIGO = (0x63, 0x66, 0xF1, 255)
GREEN = (0x34, 0xD3, 0x99, 255)
LINE = (0xA5, 0xB4, 0xFC, round(255 * 0.7))


def rect(d, x, y, w, h, r, fill):
    s = SS
    d.rounded_rectangle([x * s, y * s, (x + w) * s - 1, (y + h) * s - 1], radius=r * s, fill=fill)


def render():
    size = BASE * SS
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    rect(ImageDraw.Draw(img), 0, 0, 128, 128, 28, BG)
    d = ImageDraw.Draw(img)
    for x in (28, 50, 72):
        rect(d, x, 40, 14, 48, 7, INDIGO)
    rect(d, 94, 40, 14, 48, 7, GREEN)
    overlay = Image.new('RGBA', img.size, (0, 0, 0, 0))
    rect(ImageDraw.Draw(overlay), 20, 62, 92, 4, 2, LINE)
    return Image.alpha_composite(img, overlay)


if __name__ == '__main__':
    big = render()
    for px in (16, 32, 48, 128):
        big.resize((px, px), Image.LANCZOS).save(OUT / f'icon-{px}.png')
        print(f'icons/icon-{px}.png')
