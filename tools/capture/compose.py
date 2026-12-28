#!/usr/bin/env python3
"""Compose the CMT Play Store listing images from the real captured screens.

Inputs  store/capture/shots/*.png           (1080x1920 real app screenshots)
        store/play-listing/assets/*.png     (brand wordmarks)
Outputs store/play-listing/screenshots/*.png (1080x1920 listing cards)
        store/play-listing/feature-graphic.png (1024x500)
"""
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
SHOTS = os.path.join(REPO, "store/capture/shots")
ASSETS = os.path.join(REPO, "store/play-listing/assets")
OUT = os.path.join(REPO, "store/play-listing/screenshots")
os.makedirs(OUT, exist_ok=True)

W, H = 1080, 1920
BANNER_H = 470
PHONE_SCALE = 0.78
PHONE_W = int(W * PHONE_SCALE)          # 842
PHONE_H = int(H * PHONE_SCALE)          # 1497
PHONE_TOP = 440                          # slightly overlaps the banner
RADIUS = 28

NAVY = [(10, 30, 48), (16, 45, 70), (23, 77, 112)]      # 091C2E -> 102D46 -> 174D70
ORANGE = [(214, 84, 12), (244, 122, 32), (250, 158, 72)] # E0540C -> F47A20 -> FA9E48
INK = (9, 28, 46)
SUB_TEXT = (213, 227, 237)

FONT = "/usr/share/fonts/truetype/roboto/Roboto[wdth,wght].ttf"

def font(size, weight="Bold"):
    f = ImageFont.truetype(FONT, size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f

def gradient(size, stops):
    w, h = size
    col = Image.new("RGB", (w, 1))
    d = ImageDraw.Draw(col)
    n = len(stops) - 1
    for x in range(w):
        t = x / max(1, w - 1) * n
        i = min(int(t), n - 1)
        f = t - i
        c = tuple(int(stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f) for k in range(3))
        d.point((x, 0), fill=c)
    col = col.resize((w, h))
    # subtle diagonal deepening toward the top-left
    shade = Image.new("L", (w, h), 0)
    ds = ImageDraw.Draw(shade)
    for y in range(h):
        ds.line([(0, y), (w, y)], fill=int(22 * (1 - y / h)))
    dark = Image.new("RGB", (w, h), (0, 0, 0))
    return Image.composite(dark, col, shade).convert("RGB")

def rounded(im, radius):
    mask = Image.new("L", im.size, 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, im.size[0] - 1, im.size[1] - 1], radius=radius, fill=255)
    out = Image.new("RGBA", im.size, (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out

def paste_phone(canvas, shot_path, center_x, top, scale=PHONE_SCALE, radius=RADIUS, shadow=True):
    shot = Image.open(shot_path).convert("RGB")
    w = int(shot.width * scale)
    h = int(shot.height * scale)
    shot = shot.resize((w, h), Image.LANCZOS)
    shot = rounded(shot, radius)
    x = int(center_x - w / 2)
    if shadow:
        sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(sh)
        d.rounded_rectangle([x - 6, top - 2, x + w + 6, min(canvas.height, top + h + 10)], radius=radius + 6, fill=(0, 0, 0, 150))
        sh = sh.filter(ImageFilter.GaussianBlur(16))
        canvas.alpha_composite(sh)
    canvas.alpha_composite(shot, (x, top))

def draw_banner(canvas, lines, sub, scheme=NAVY, small_logo=True):
    banner = gradient((W, BANNER_H), scheme).convert("RGBA")
    canvas.alpha_composite(banner, (0, 0))
    d = ImageDraw.Draw(canvas)
    if small_logo:
        mark = Image.open(os.path.join(ASSETS, "wordmark-light.png")).convert("RGBA")
        mh = 54
        mw = int(mark.width * mh / mark.height)
        mark = mark.resize((mw, mh), Image.LANCZOS)
        canvas.alpha_composite(mark, ((W - mw) // 2, 34))
    y = 118
    for text, color in lines:
        f = font(92, "Black")
        tw = d.textlength(text, font=f)
        d.text(((W - tw) / 2, y), text, font=f, fill=color)
        y += 106
    f = font(40, "Medium")
    sub_color = (210, 224, 235) if scheme is NAVY else (255, 244, 232)
    tw = d.textlength(sub, font=f)
    d.text(((W - tw) / 2, y + 14), sub, font=f, fill=sub_color)

WHITE = (255, 255, 255)
ORANGE_ACC = (247, 138, 51)

CARDS = [
    ("01-home", "shot-home.png", [("Every Ride.", WHITE), ("One Platform.", ORANGE_ACC)], "Cars, motorbikes, bicycles & parcels across Chama, Zambia", NAVY),
    ("02-book", "shot-book.png", [("Book a ride", WHITE), ("in minutes", ORANGE_ACC)], "Upfront fares · verified drivers · trip PIN safety", NAVY),
    ("03-map", "shot-map.png", [("Live tracking", WHITE), ("on every trip", ORANGE_ACC)], "Watch your driver approach on the map, in real time", NAVY),
    ("04-ride", "shot-ride.png", [("Track your trip", WHITE), ("step by step", ORANGE_ACC)], "Driver details, live status and your trip PIN", NAVY),
    ("05-parcel", "shot-delivery.png", [("Send parcels", WHITE), ("across town", ORANGE_ACC)], "Bicycle & moto couriers for boxes, documents & goods", NAVY),
    ("06-wallet", "shot-wallet.png", [("Pay your way", WHITE), ("with CMT", ORANGE_ACC)], "Cash, MoMo, Airtel Money, bank transfer or CMT wallet", NAVY),
    ("07-alerts", "shot-notifications.png", [("Instant alerts", WHITE), ("as they happen", ORANGE_ACC)], "Booking, payment and driver updates pushed to you", NAVY),
    ("08-driver", "shot-driver.png", [("Drive & earn", WHITE), ("with CMT", WHITE)], "Accept requests, track earnings, withdraw anytime", ORANGE),
]

for name, shot, lines, sub, scheme in CARDS:
    canvas = Image.new("RGBA", (W, H), (255, 255, 255, 255))
    draw_banner(canvas, lines, sub, scheme)
    paste_phone(canvas, os.path.join(SHOTS, shot), W / 2, PHONE_TOP)
    canvas.convert("RGB").save(os.path.join(OUT, f"{name}.png"), optimize=True)
    print("card", name, "ok")

# ---- feature graphic 1024x500 ----
FW, FH = 1024, 500
fg = Image.new("RGBA", (FW, FH), (0, 0, 0, 255))
fg.alpha_composite(gradient((FW, FH), NAVY).convert("RGBA"))
d = ImageDraw.Draw(fg)
# orange accent bars, echoing the wordmark speed marks
d.rounded_rectangle([60, 30, 200, 42], radius=6, fill=(244, 122, 32, 255))
d.rounded_rectangle([60, 462, 170, 474], radius=6, fill=(244, 122, 32, 255))
# lockup cropped to letters + pill (drops the duplicated tagline line)
mark = Image.open(os.path.join(ASSETS, "wordmark-light.png")).convert("RGBA")
crop_h = int(mark.height * 158 / 232)
mark = mark.crop((0, 0, mark.width, crop_h))
mh = 96
mw = int(mark.width * mh / mark.height)
mark = mark.resize((mw, mh), Image.LANCZOS)
fg.alpha_composite(mark, (60, 70))
f1 = font(58, "Black")
headline = "Every Ride. One Platform."
while d.textlength(headline, font=f1) > 600:
    f1 = font(f1.size - 2, "Black")
d.text((60, 208), "Every Ride. ", font=f1, fill=WHITE)
w1 = d.textlength("Every Ride. ", font=f1)
d.text((60 + w1, 208), "One Platform.", font=f1, fill=ORANGE_ACC)
f2 = font(27, "Medium")
sub_line = "Cars & taxis · Motorbikes · Bicycles · Parcel delivery"
while d.textlength(sub_line, font=f2) > 600:
    f2 = font(f2.size - 1, "Medium")
d.text((60, 296), sub_line, font=f2, fill=(210, 224, 235, 255))
d.text((60, 340), "Chama, Zambia", font=f2, fill=(247, 138, 51, 255))
f3 = font(26, "Bold")
paste_phone(fg, os.path.join(SHOTS, "shot-book.png"), 790, 64, scale=0.185, radius=14, shadow=True)
paste_phone(fg, os.path.join(SHOTS, "shot-driver.png"), 975, 64, scale=0.185, radius=14, shadow=True)
fg.convert("RGB").save(os.path.join(REPO, "store/play-listing/feature-graphic.png"), optimize=True)
print("feature graphic ok")
