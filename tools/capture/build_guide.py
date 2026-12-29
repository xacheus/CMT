"""Builds the CMT user & driver guide PDF from the real app screenshots.

Input : store/guide/shots/*.png  (360x640 viewport @3x, from guide.mjs)
        store/guide/boxes.json   (measured element boxes, CSS px)
Output: store/guide/CMT-User-and-Driver-Guide.pdf

Each screenshot gets orange outlines, arrows and short labels drawn on the
exact measured position of the control it names. Images sit full width on
their own line; text is always above or below an image, never wrapped around it.
Figures are sample data: names, amounts and times are illustrative estimates.

Run: python3 tools/capture/build_guide.py
"""
import json
import os
import math
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SHOTS = os.path.join(ROOT, "store/guide/shots")
BOXES = os.path.join(ROOT, "store/guide/boxes.json")
OUT = os.path.join(ROOT, "store/guide/CMT-User-and-Driver-Guide.pdf")

SCALE = 3                      # screenshot pixels per CSS pixel
SHOT_W, SHOT_H = 1080, 1920
ORANGE = (234, 88, 12)
INK = (17, 24, 39)
MUTED = (75, 85, 99)
PAGE_W = 1240                  # A4 width at 150 dpi
MARGIN = 96
CONTENT_W = PAGE_W - 2 * MARGIN
IMG_H = 1100                   # full-width screenshot row height on the page
IMG_W = round(IMG_H * SHOT_W / SHOT_H)

FONT_DIR = "/usr/share/fonts/truetype/dejavu"
F = {
    "body": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans.ttf", 31),
    "small": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans.ttf", 26),
    "tag": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 25),
    "h1": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 66),
    "h2": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 50),
    "h3": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 34),
    "label": ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 44),
}

# ---------------------------------------------------------------- copy
SECTIONS = {
    "start": "Getting started",
    "pass": "Passenger guide",
    "drv": "Driver guide",
}

FIGURES = [
    # ---- getting started
    dict(name="p-landing", sec="start", title="Welcome to CMT",
         intro="CMT (Chama Mobility Transport) books cars and taxis, motorbikes, bicycles and parcel delivery around Chama, Zambia. Start on this page if you are new.",
         steps=["Tap “Book a ride” to create a passenger account.",
                "Tap “Become a driver” to apply to drive with CMT.",
                "Tap “Sign in” if you already have an account."]),
    dict(name="p-register", sec="start", title="Create a passenger account",
         intro="Fill in the form, agree to the terms and tap Create account.",
         steps=["Enter your full name, email and a password of at least 6 characters.",
                "Add a phone number if you want to. It is optional.",
                "Tick the terms of service and privacy box.",
                "Tap “Create account”. To drive with CMT instead, tap “Apply as a driver”."]),
    dict(name="p-login", sec="start", title="Sign in",
         intro="Sign in with your email and password, or with a code sent to your email.",
         steps=["Enter your email and password, then tap Sign in.",
                "Forgot your password? Tap “Forgot password?”. A six-digit code is emailed to you; no reset link is used.",
                "Prefer not to use a password? Tap “Email me a six-digit code”.",
                "New to CMT? Tap “Create a passenger account”."]),
    # ---- passenger
    dict(name="p-book-1", sec="pass", title="Step 1: Set your pickup",
         intro="The booking page is in four numbered steps. Start with where you will be picked up. Pickup and destination places are found by search, by GPS or by tapping the map.",
         steps=["Tap “Use my GPS location” to use your phone’s position.",
                "Or type a place in the search box, such as a Chama Boma landmark.",
                "Or tap a quick pickup shortcut to choose a verified place.",
                "Check the selected place and its coordinates under the search box."]),
    dict(name="p-book-2", sec="pass", title="Step 2: Choose a destination",
         intro="Step 2 is where you are going. Local rides stay in Chama Boma; inter-town routes go to Matumbo and Lundazi.",
         steps=["Search for a destination, or pick one from the Chama Boma local destinations.",
                "For Matumbo or Lundazi, choose an inter-town route card. Each card shows a status badge (open or suspended); check it before you book.",
                "To use a point of your own, tap “Tap map to drop a pin”, then “Save destination” to keep it."]),
    dict(name="p-book-3", sec="pass", title="Step 3: Choose a vehicle and check the fare",
         intro="Step 3 picks the vehicle. Step 4 shows the fare estimate and payment method. Fare figures in these screenshots are sample estimates, not real prices.",
         steps=["Choose CMT Car, CMT Moto or CMT Bicycle.",
                "CMT Delivery opens the parcel form instead. See the Deliveries section.",
                "Check the fare box: distance, time and price are estimates from the app’s pricing.",
                "Choose a payment method, then tap “Confirm booking”."]),
    dict(name="p-map", sec="pass", title="The live map",
         intro="The map shows your pickup and destination pins, the route and nearby drivers. Locations in these screenshots are sample places.",
         steps=["Tap “Set pickup on map” or “Set destination on map”, then tap the map to place the pin.",
                "Use the map hint under the buttons to see what to do next."]),
    dict(name="p-ride", sec="pass", title="Your active trip",
         intro="After you confirm, your trip card shows the booking reference, status and driver. The driver details, amount and PIN in these screenshots are sample data.",
         steps=["Check the booking reference and the status badge.",
                "Give your Trip PIN to the driver. The driver enters it to start the trip.",
                "Check the amount to pay and your driver’s details.",
                "To cancel, tap “Cancel booking”. Cancelling is possible only before the trip starts."]),
    dict(name="p-pay", sec="pass", title="Submit a manual payment",
         intro="If you pay by mobile money or another manual method, record it on your trip so CMT can verify it. The amount and reference are sample values.",
         steps=["Under “Submit manual payment”, choose how you paid, for example MTN MoMo.",
                "Enter the payment reference (transaction ID) and attach a payment proof photo.",
                "Tap “Submit manual payment”. The payment is checked before it is marked paid.",
                "After the trip, rate your driver."]),
    dict(name="p-delivery", sec="pass", title="Book a parcel delivery",
         intro="CMT Delivery sends a motorcycle or bicycle courier to collect a parcel and take it to a recipient in Chama. The place names and GPS accuracy here are sample values.",
         steps=["Set the collection place and the destination place, by search or by GPS.",
                "Describe the parcel, then enter the recipient’s name and phone number.",
                "Choose the parcel category, size and courier vehicle.",
                "Add a parcel photograph if you want the courier to check it before pickup."]),
    dict(name="p-delivery-pay", sec="pass", title="Delivery price and payment",
         intro="The delivery price is an estimate from the app’s sample pricing. Payment stays pending until CMT verifies it.",
         steps=["Check the delivery price box.",
                "Choose the payment method, then enter the payment reference and attach proof.",
                "Tap “Book delivery”. The booking shows the payment as pending until CMT verifies it."]),
    dict(name="p-delivery-list", sec="pass", title="Track your deliveries",
         intro="Every delivery you book appears as a card with its own reference, such as CMD-3120.",
         steps=["Check the status badge on each card.",
                "Share the Delivery PIN only with the recipient. The courier enters it on delivery.",
                "The courier name, phone and price are shown on the card."]),
    dict(name="p-wallet", sec="pass", title="Wallet and payments",
         intro="Your wallet holds CMT credit. The balances in this screenshot are sample figures.",
         steps=["Check your CMT wallet balance and approved manual payments.",
                "To top up, enter the amount in ZMW, choose the payment method and enter the reference.",
                "Attach a payment proof photo, then tap “Submit for verification”. The top-up is added once CMT approves it."]),
    dict(name="p-history", sec="pass", title="Trip history",
         intro="Your past trips are listed in a table. Sample rows are shown here.",
         steps=["Each row shows the reference, service, route, charge, status and date.",
                "On a phone, swipe the table sideways to see every column."]),
    dict(name="p-notifications", sec="pass", title="Notifications",
         intro="CMT sends booking, driver and payment alerts. Push alerts reach your device only if you allow them.",
         steps=["Tap “Enable push” to allow alerts on this device.",
                "If the browser blocks them, allow CMT in the browser’s site settings, then tap “Enable push” again.",
                "The list below shows your in-app notifications."]),
    dict(name="p-support", sec="pass", title="Get help",
         intro="Use the Support page for any problem with a trip, a payment or your account.",
         steps=["Choose “Support request” or “Complaint”.",
                "Enter a subject and message, then tap “Submit ticket”.",
                "For an emergency, contact the local emergency services first. The page says so at the bottom."]),
    dict(name="p-account", sec="pass", title="Your account",
         intro="Your profile, email status and quick links to your trips, deliveries, wallet and support.",
         steps=["Check that your email shows as verified.",
                "Update your full name and phone number. Your email is shown but cannot be changed here.",
                "Add a profile photograph if you want, then tap “Save changes”.",
                "“Delete account” is at the bottom of the page. Read the warning before you use it."]),
    # ---- driver
    dict(name="d-register", sec="drv", title="Apply to drive with CMT",
         intro="Drivers apply with their details, vehicle and documents. A CMT administrator verifies them before you can accept paid trips.",
         steps=["Enter your full name, email, phone number, national ID number and driving licence number.",
                "Choose your vehicle category and enter the vehicle registration (plate).",
                "Choose a payment method and an emergency contact.",
                "Add your profile, vehicle and licence photos.",
                "Tick the consent box for the identity check and live location, then tap “Submit application”."]),
    dict(name="d-dashboard", sec="drv", title="Driver dashboard",
         intro="The dashboard is your home screen when you drive. The earnings, rating and trip figures in these screenshots are sample values for the driver Chanda Mwale.",
         steps=["Tap “Go online” to start receiving requests. Tap “Go offline” to stop.",
                "Check today’s gross earnings, your rating and live location sharing.",
                "Incoming requests are listed on the left. The current trip, with its map, is on the right."]),
    dict(name="d-requests", sec="drv", title="Accept a ride request",
         intro="Requests near you are listed with the pickup, destination, distance and fare estimate. Sample data is shown.",
         steps=["Read the reference, pickup and destination, and the passenger’s name.",
                "Tap “Accept request” to take the job.",
                "If you reject a request, it stays available for other drivers."]),
    dict(name="d-trip-accepted", sec="drv", title="Go to the pickup",
         intro="After you accept, the job card shows the pickup and destination. Update your progress as you travel.",
         steps=["Tap “Navigate to pickup” to open directions.",
                "Tap “Mark approaching” when you are on your way.",
                "Tap “Mark arrived” when you reach the passenger."]),
    dict(name="d-trip-pickup", sec="drv", title="Start the trip with the Trip PIN",
         intro="At pickup, the passenger gives you their Trip PIN. Entering it starts the trip. The PIN in these screenshots is sample data.",
         steps=["Ask the passenger for their Trip PIN.",
                "Enter it in “Passenger trip PIN”, then tap “Verify PIN & start trip”.",
                "The card notes that waiting is free."]),
    dict(name="d-trip-progress", sec="drv", title="Complete the trip",
         intro="While the trip is in progress, the card shows what the passenger owes. Amounts shown are sample values.",
         steps=["Tap “Navigate to destination” to open directions.",
                "Check the amount on the card. The card shows that the passenger pays in cash.",
                "Tap “Complete trip” when the passenger is dropped off."]),
    dict(name="d-deliveries", sec="drv", title="Deliveries",
         intro="Delivery jobs show each parcel’s state and reference. The parcel CMD-3128 in this screenshot is a sample.",
         steps=["When you collect a parcel, tap “Start transit” to leave with it.",
                "Tap “Navigate to destination” to go to the recipient.",
                "At the destination, enter the Recipient delivery PIN and tap “Verify PIN & deliver”."]),
    dict(name="d-delivery-accept", sec="drv", title="Accept a delivery job",
         intro="New delivery jobs show the collection point and the destination before you accept them.",
         steps=["Check the collection point and the destination.",
                "Tap “Accept delivery” to take the job."]),
    dict(name="d-earnings", sec="drv", title="Earnings and withdrawals",
         intro="Earnings are shown for the period you choose. All figures in this screenshot are sample estimates.",
         steps=["Choose the report period: last 24 hours, last 7 days, last 30 days or all time.",
                "Check gross earnings, CMT commission and net earnings.",
                "To withdraw, enter the amount in ZMW under “Request withdrawal”, then tap “Submit withdrawal”."]),
    dict(name="d-account", sec="drv", title="Driver account",
         intro="Your driver details, verification status and payout details. The details in this screenshot are sample values.",
         steps=["Check the verification status. “Approved” means CMT has verified your documents.",
                "Update your phone number, emergency contact and payout method and account, then tap “Save driver details”.",
                "Your identity and vehicle details were checked when you applied."]),
]

SHORT_OVERRIDE = {
    "Name, ID, licence and vehicle (verified by CMT)": "Verified details",
    "Your newest trip — swipe the table sideways for more columns": "Your newest trip",
}


def short_label(label):
    if label in SHORT_OVERRIDE:
        return SHORT_OVERRIDE[label]
    s = label.split(" — ")[0].strip()
    s = s.replace("“", "").replace("”", "")
    if len(s) > 30:
        s = s[:29].rstrip() + "…"
    return s


# ---------------------------------------------------------------- annotate
def annotate(img, callouts):
    d = ImageDraw.Draw(img, "RGBA")
    items = []
    for c in callouts:
        b = c.get("box")
        label = c["label"]
        if not b or "heading" in label.lower():
            continue
        x, y, w, h = (round(b[k] * SCALE) for k in ("x", "y", "w", "h"))
        items.append(dict(text=short_label(label), x=x, y=y, w=w, h=h))
    # de-duplicate boxes that point at the same element
    seen, uniq = set(), []
    for it in items:
        key = (it["x"] // 6, it["y"] // 6, it["w"] // 6, it["h"] // 6)
        if key not in seen:
            seen.add(key)
            uniq.append(it)
    items = uniq

    for it in items:  # outlines first
        d.rounded_rectangle([it["x"] - 6, it["y"] - 6, it["x"] + it["w"] + 6, it["y"] + it["h"] + 6],
                            radius=16, outline=ORANGE + (255,), width=7)

    placed = {"left": [], "right": []}
    pad = 16
    for it in sorted(items, key=lambda i: i["y"]):
        tb = d.textbbox((0, 0), it["text"], font=F["label"])
        lw, lh = tb[2] - tb[0] + 2 * pad, tb[3] - tb[1] + 2 * pad
        cx = it["x"] + it["w"] / 2
        side = "right" if cx < SHOT_W / 2 else "left"
        lx = SHOT_W - lw - 24 if side == "right" else 24
        ly = int(min(max(it["y"] + it["h"] / 2 - lh / 2, 24), SHOT_H - lh - 24))
        # nudge down past any label already on this side
        for _ in range(40):
            clash = [p for p in placed[side] if not (ly + lh < p[0] or ly > p[1])]
            if not clash:
                break
            ly = clash[0][1] + 14
        if ly + lh > SHOT_H - 24:
            continue
        placed[side].append((ly, ly + lh))

        # arrow from label edge to the element edge
        ty = it["y"] + it["h"] / 2
        if side == "right":
            sx, sy = lx, ly + lh / 2
            tx = it["x"] + it["w"] + 8 if it["x"] + it["w"] < lx else it["x"] + it["w"] / 2
        else:
            sx, sy = lx + lw, ly + lh / 2
            tx = it["x"] - 8 if it["x"] > lx + lw else it["x"] + it["w"] / 2
        tx = max(0, min(SHOT_W, tx))
        ang = math.atan2(ty - sy, tx - sx)
        ah = 26
        ex, ey = tx, ty
        bx, by = ex - ah * math.cos(ang - 0.45), ey - ah * math.sin(ang - 0.45)
        cx2, cy2 = ex - ah * math.cos(ang + 0.45), ey - ah * math.sin(ang + 0.45)
        d.line([(sx, sy), (ex - ah * 0.6 * math.cos(ang), ey - ah * 0.6 * math.sin(ang))], fill=ORANGE + (255,), width=9)
        d.polygon([(ex, ey), (bx, by), (cx2, cy2)], fill=ORANGE + (255,))

        # label box
        d.rounded_rectangle([lx, ly, lx + lw, ly + lh], radius=18, fill=(255, 255, 255, 250), outline=ORANGE + (255,), width=5)
        d.text((lx + pad, ly + pad - tb[1]), it["text"], font=F["label"], fill=INK)
    return img


# ---------------------------------------------------------------- layout
def wrap(text, font, width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if font.getlength(t) <= width:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def draw_block(d, y, lines, font, fill=INK, gap=12):
    lh = font.size + gap
    for ln in lines:
        d.text((MARGIN, y), ln, font=font, fill=fill)
        y += lh
    return y


def text_height(lines, font, gap=12):
    return len(lines) * (font.size + gap)


def page_for(fig_title, sec, intro, steps, img):
    """Returns a PIL page: tag, title, intro, full-width image row, steps."""
    intro_lines = wrap(intro, F["body"], CONTENT_W)
    step_blocks = []
    for i, s in enumerate(steps, 1):
        step_blocks.append(wrap(f"{i}.  {s}", F["body"], CONTENT_W - 40))
    h = 120 + text_height(wrap(fig_title, F["h2"], CONTENT_W), F["h2"], 10) + 24
    h += text_height(intro_lines, F["body"]) + 40
    h += IMG_H + 60
    h += 50 + sum(text_height(b, F["body"], 14) + 14 for b in step_blocks) + 120
    page = Image.new("RGB", (PAGE_W, max(1754, int(h))), (255, 255, 255))
    d = ImageDraw.Draw(page)
    y = 90
    d.text((MARGIN, y), SECTIONS[sec].upper(), font=F["tag"], fill=ORANGE)
    y += 58
    y = draw_block(d, y, wrap(fig_title, F["h2"], CONTENT_W), F["h2"], gap=10) + 14
    y = draw_block(d, y, intro_lines, F["body"]) + 36
    x = (PAGE_W - IMG_W) // 2
    page.paste(img.resize((IMG_W, IMG_H), Image.LANCZOS), (x, y))
    d.rectangle([x - 2, y - 2, x + IMG_W + 1, y + IMG_H + 1], outline=(209, 213, 219), width=3)
    y += IMG_H + 44
    d.text((MARGIN, y), "What to do", font=F["h3"], fill=INK)
    y += 56
    for b in step_blocks:
        for j, ln in enumerate(b):
            d.text((MARGIN + (0 if j == 0 else 40), y), ln, font=F["body"], fill=INK)
            y += F["body"].size + 12
        y += 14
    return page


def cover():
    p = Image.new("RGB", (PAGE_W, 1754), (255, 255, 255))
    d = ImageDraw.Draw(p)
    d.rectangle([0, 0, PAGE_W, 520], fill=(17, 24, 39))
    d.text((MARGIN, 190), "CMT", font=F["h1"], fill=(255, 255, 255))
    d.text((MARGIN, 290), "User and Driver Guide", font=F["h2"], fill=(255, 255, 255))
    d.text((MARGIN, 370), "Chama Mobility Transport · Chama, Zambia", font=F["body"], fill=(209, 213, 219))
    y = 600
    intro = ("This guide walks passengers and drivers through the CMT app: booking rides and "
             "deliveries, paying, tracking trips, managing your wallet and account, and "
             "working as a driver. It covers the passenger and driver experiences only.")
    y = draw_block(d, y, wrap(intro, F["body"], CONTENT_W), F["body"], gap=14) + 40
    d.text((MARGIN, y), "How to read the screenshots", font=F["h3"], fill=INK)
    y += 60
    how = ["Each screenshot is taken from the real CMT app.",
           "Orange outlines and arrows point to the control being described; the short label names it.",
           "Screenshots are full width, with the steps written below them."]
    for h in how:
        for j, ln in enumerate(wrap("•  " + h, F["body"], CONTENT_W - 30)):
            d.text((MARGIN + (0 if j == 0 else 30), y), ln, font=F["body"], fill=INK)
            y += 43
    y += 40
    d.rectangle([MARGIN, y, PAGE_W - MARGIN, y + 300], fill=(255, 247, 237), outline=ORANGE, width=4)
    note = ("Sample data. The names, phone numbers, amounts, times, distances and "
            "locations in the screenshots are estimates used for illustration. They are "
            "not real customers, drivers or prices. Your own details and the fares you "
            "are quoted will differ.")
    yy = y + 30
    d.text((MARGIN + 30, yy), "Note on sample figures", font=F["h3"], fill=ORANGE)
    yy += 60
    for ln in wrap(note, F["body"], CONTENT_W - 60):
        d.text((MARGIN + 30, yy), ln, font=F["body"], fill=INK)
        yy += 43
    return p


def contents(figs):
    p = Image.new("RGB", (PAGE_W, 1754), (255, 255, 255))
    d = ImageDraw.Draw(p)
    d.text((MARGIN, 90), "Contents", font=F["h2"], fill=INK)
    y = 200
    current = None
    for i, f in enumerate(figs, 1):
        if f["sec"] != current:
            current = f["sec"]
            y += 30
            d.text((MARGIN, y), SECTIONS[current].upper(), font=F["tag"], fill=ORANGE)
            y += 50
        d.text((MARGIN + 20, y), f["title"], font=F["body"], fill=INK)
        d.text((PAGE_W - MARGIN - 80, y), str(i + 2), font=F["body"], fill=MUTED)
        y += 48
    return p


def main():
    with open(BOXES) as fh:
        boxes = {f["name"]: f for f in json.load(fh)["figures"]}
    pages, missing = [cover(), None], []
    pages[1] = contents(FIGURES)
    for f in FIGURES:
        rec = boxes.get(f["name"])
        if not rec or "error" in rec:
            missing.append(f["name"])
            continue
        img = Image.open(os.path.join(SHOTS, rec["file"])).convert("RGB")
        img = annotate(img, rec["boxes"])
        pages.append(page_for(f["title"], f["sec"], f["intro"], f["steps"], img))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    pages[0].save(OUT, "PDF", resolution=150.0, save_all=True, append_images=pages[1:])
    print(f"wrote {OUT} ({len(pages)} pages)")
    if missing:
        print("missing figures:", ", ".join(missing))


if __name__ == "__main__":
    main()
