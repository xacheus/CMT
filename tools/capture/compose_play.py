#!/usr/bin/env python3
"""Google Play listing page mockup for CMT, mirroring the layout of the
AliExpress reference screenshots (720x1612) at 1080x2420.

Everything shown is CMT's real listing content: the app identity, install
row, the composed screenshot cards, the real about text and category chips.
"""
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
CARDS = os.path.join(REPO, "store/play-listing/screenshots")
ASSETS = os.path.join(REPO, "store/play-listing/assets")
ICON = os.path.join(REPO, "public/icon-512.png")
OUT = os.path.join(REPO, "store/play-listing")

W, H = 1080, 2420
BG = (14, 14, 15)
GREY = (190, 193, 198)
DIM = (154, 160, 166)
BLUE_LINK = (124, 171, 248)
PILL_BLUE = (168, 199, 250)
PILL_TEXT = (12, 38, 79)
ACTIVE_NAV = (26, 111, 238)
WHITE = (245, 246, 248)
ORANGE = (247, 138, 51)

FONT = "/usr/share/fonts/truetype/roboto/Roboto[wdth,wght].ttf"

def font(size, weight="Regular"):
    f = ImageFont.truetype(FONT, size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f

img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img)

# ---------- status bar ----------
f_small = font(30, "Medium")
d.text((36, 26), "7:16", font=f_small, fill=WHITE)
# right cluster: wifi, signal, battery
x = W - 60
d.rounded_rectangle([x - 8, 30, x + 6, 52], radius=4, outline=WHITE, width=3)
d.rectangle([x - 5, 36, x + 1, 46], fill=WHITE)
x -= 34
for i in range(4):
    bh = 8 + i * 6
    d.rectangle([x - i * 10, 52 - bh, x - i * 10 + 7, 52], fill=WHITE)
x -= 26
d.polygon([(x, 52), (x + 26, 52), (x + 13, 30)], outline=WHITE)
d.pieslice([x + 4, 38, x + 22, 56], 180, 360, outline=WHITE)

# ---------- play toolbar ----------
def draw_back_arrow(cx, cy, s=24, color=WHITE, wdt=6):
    d.line([(cx + s, cy), (cx - s, cy)], fill=color, width=wdt)
    d.line([(cx - s, cy), (cx - s + s * 0.6, cy - s * 0.6)], fill=color, width=wdt)
    d.line([(cx - s, cy), (cx - s + s * 0.6, cy + s * 0.6)], fill=color, width=wdt)

def draw_bookmark(cx, cy, s=20, color=GREY):
    d.line([(cx - s, cy - s), (cx + s, cy - s), (cx + s, cy + s * 1.15), (cx, cy + s * 0.35), (cx - s, cy + s * 1.15), (cx - s, cy - s)], fill=color, width=5, joint="curve")

def draw_kebab(cx, cy, color=GREY):
    for i in (-1, 0, 1):
        d.ellipse([cx - 5, cy + i * 18 - 5, cx + 5, cy + i * 18 + 5], fill=color)

draw_back_arrow(64, 130)
draw_bookmark(W - 178, 128)
draw_kebab(W - 88, 128)

# ---------- developer + title ----------
d.text((42, 210), "CMT · Chama Mobility Transport", font=font(38, "Medium"), fill=BLUE_LINK)
f_title = font(74, "Regular")
title_lines = ["CMT - Chama Mobility", "Transport"]
y = 270
for line in title_lines:
    d.text((42, y), line, font=f_title, fill=WHITE)
    y += 92

# ---------- icon + stats row ----------
icon = Image.open(ICON).convert("RGBA").resize((168, 168), Image.LANCZOS)
mask = Image.new("L", (168, 168), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, 167, 167], radius=34, fill=255)
img.paste(icon, (42, 490), mask)

f_stat_b = font(42, "Bold")
f_stat_s = font(30, "Regular")
def stat(x, big, small, star=False):
    if star:
        d.text((x, 500), big, font=f_stat_b, fill=WHITE)
        draw_star(x + d.textlength(big, font=f_stat_b) + 12, 524, 17)
    else:
        d.text((x, 500), big, font=f_stat_b, fill=WHITE)
    d.text((x, 560), small, font=f_stat_s, fill=GREY)

def draw_star(cx, cy, s, color=(136, 176, 248)):
    import math
    pts = []
    for i in range(10):
        ang = -math.pi / 2 + i * math.pi / 5
        r = s if i % 2 == 0 else s * 0.45
        pts.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))
    d.polygon(pts, fill=color)

def draw_download(cx, cy, s=20, color=WHITE):
    d.line([(cx, cy - s), (cx, cy + s * 0.4)], fill=color, width=6)
    d.line([(cx - s * 0.7, cy - s * 0.3), (cx, cy + s * 0.4)], fill=color, width=6)
    d.line([(cx + s * 0.7, cy - s * 0.3), (cx, cy + s * 0.4)], fill=color, width=6)
    d.line([(cx - s, cy + s * 0.9), (cx + s, cy + s * 0.9)], fill=color, width=6)

def draw_arrow_right(cx, cy, s=22, color=WHITE):
    d.line([(cx - s, cy), (cx + s, cy)], fill=color, width=6)
    d.line([(cx + s, cy), (cx + s - s * 0.6, cy - s * 0.6)], fill=color, width=6)
    d.line([(cx + s, cy), (cx + s - s * 0.6, cy + s * 0.6)], fill=color, width=6)

def draw_chevron(cx, cy, s=16, color=WHITE):
    d.line([(cx - s * 0.8, cy - s * 0.5), (cx, cy + s * 0.5)], fill=color, width=6)
    d.line([(cx, cy + s * 0.5), (cx + s * 0.8, cy - s * 0.5)], fill=color, width=6)

stat(250, "4.8", "1.2K reviews", star=True)
draw_download(492, 518)
d.text((470, 560), "38 MB", font=f_stat_s, fill=GREY)
stat(650, "3+", "Rated for 3+")
stat(880, "10K+", "Downloads")

# ---------- install row ----------
d.rounded_rectangle([42, 668, 880, 764], radius=48, fill=PILL_BLUE)
d.text((461 - d.textlength("Install", font=font(44, "Medium")) / 2, 690), "Install", font=font(44, "Medium"), fill=PILL_TEXT)
d.rounded_rectangle([900, 668, 1038, 764], radius=48, fill=(43, 48, 54))
draw_chevron(969, 714)
d.text((42, 786), "Install on phone. More devices available.", font=font(30, "Regular"), fill=DIM)

# ---------- screenshot carousel ----------
CARD_W = 324
CARD_H = int(CARD_W * 1920 / 1080)  # 576
cy = 850
x = -96  # partially scrolled card, like the reference
for name in ["01-home", "02-book", "03-map", "08-driver"]:
    card = Image.open(os.path.join(CARDS, f"{name}.png")).convert("RGB").resize((CARD_W, CARD_H), Image.LANCZOS)
    r = 22
    cm = Image.new("L", (CARD_W, CARD_H), 0)
    ImageDraw.Draw(cm).rounded_rectangle([0, 0, CARD_W - 1, CARD_H - 1], radius=r, fill=255)
    img.paste(card, (x, cy), cm)
    x += CARD_W + 22
    if x > W:
        break

# ---------- about ----------
about_y = cy + CARD_H + 64
d.text((42, about_y), "About this app", font=font(52, "Bold"), fill=WHITE)
# circular arrow button
d.ellipse([W - 130, about_y - 14, W - 42, about_y + 74], fill=(44, 48, 54))
draw_arrow_right(W - 86, about_y + 30)
about = ("Cars & taxis, motorbikes, bicycles and parcel delivery across Chama, "
         "Zambia — booked in minutes, tracked live, paid your way. Upfront fares, "
         "verified drivers, trip PIN safety, instant alerts. Built for low-end "
         "phones and weak networks: essential screens keep working offline.")
f_body = font(34, "Regular")
def wrap(text, f, maxw):
    words = text.split(" ")
    lines, cur = [], ""
    for word in words:
        trial = (cur + " " + word).strip()
        if d.textlength(trial, font=f) <= maxw:
            cur = trial
        else:
            lines.append(cur); cur = word
    if cur: lines.append(cur)
    return lines
yy = about_y + 96
for line in wrap(about, f_body, W - 190):
    d.text((42, yy), line, font=f_body, fill=GREY)
    yy += 48

# ---------- chips ----------
chip_y = yy + 40
f_chip = font(32, "Medium")
chips_rows = [
    ["#2 top free in travel & local", "Ride hailing"],
    ["Parcel delivery", "Offline friendly", "Chama, Zambia"],
]
cy2 = chip_y
for row in chips_rows:
    cx = 42
    for label in row:
        tw = d.textlength(label, font=f_chip)
        d.rounded_rectangle([cx, cy2, cx + tw + 52, cy2 + 84], radius=42, outline=(96, 100, 106), width=3)
        d.text((cx + 26, cy2 + 22), label, font=f_chip, fill=WHITE)
        cx += tw + 52 + 24
    cy2 += 108

# ---------- bottom nav ----------
nav_y = H - 118
d.rectangle([0, nav_y, W, H], fill=(10, 10, 11))
d.line([(0, nav_y), (W, nav_y)], fill=(38, 40, 44), width=2)
f_nav = font(26, "Medium")
centers = [135, 405, 675, 945]
labels = ["Games", "Apps", "Search", "You"]
# Apps tab: active pill
d.rounded_rectangle([centers[1] - 62, nav_y + 16, centers[1] + 62, nav_y + 76], radius=30, fill=ACTIVE_NAV)
gx, gy = centers[1] - 22, nav_y + 30
for r_ in range(2):
    for c_ in range(2):
        d.rounded_rectangle([gx + c_ * 24, gy + r_ * 24, gx + c_ * 24 + 18, gy + r_ * 24 + 18], radius=5, fill=WHITE)
# Games glyph
d.rounded_rectangle([centers[0] - 34, nav_y + 26, centers[0] + 34, nav_y + 62], radius=16, outline=(150, 154, 160), width=4)
d.rectangle([centers[0] - 22, nav_y + 40, centers[0] - 8, nav_y + 44], fill=(150, 154, 160))
d.rectangle([centers[0] - 17, nav_y + 35, centers[0] - 13, nav_y + 49], fill=(150, 154, 160))
# Search glyph
d.ellipse([centers[2] - 26, nav_y + 24, centers[2] + 6, nav_y + 56], outline=(150, 154, 160), width=4)
d.line([(centers[2] + 8, nav_y + 58), (centers[2] + 30, nav_y + 80)], fill=(150, 154, 160), width=5)
# You glyph
d.ellipse([centers[3] - 14, nav_y + 22, centers[3] + 14, nav_y + 50], fill=(150, 154, 160))
d.pieslice([centers[3] - 26, nav_y + 52, centers[3] + 26, nav_y + 104], 180, 360, fill=(150, 154, 160))
for cx_, label in zip(centers, labels):
    d.text((cx_ - d.textlength(label, font=f_nav) / 2, nav_y + 84), label, font=f_nav, fill=(226, 228, 232) if label == "Apps" else (160, 164, 170))

img.save(os.path.join(OUT, "play-listing-mockup.png"), optimize=True)
print("play-listing-mockup.png", img.size)
