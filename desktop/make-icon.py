#!/usr/bin/env python3
"""Build Tender Night Radio.app icon: a dark squircle, amber signal ring, broadcast arcs."""
import os
import subprocess
import sys
from PIL import Image, ImageDraw, ImageFilter

S = 1024
HERE = os.path.dirname(os.path.abspath(__file__))
AMBER = (232, 161, 60, 255)
BONE = (237, 231, 219, 255)
RED = (226, 87, 75, 255)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# rounded-square mask
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([72, 72, 952, 952], radius=214, fill=255)

# vertical near-black gradient
grad = Image.new("RGBA", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1)
    r = int(21 * (1 - t) + 6 * t)
    g = int(24 * (1 - t) + 7 * t)
    b = int(30 * (1 - t) + 9 * t)
    gd.line([(0, y), (S, y)], fill=(r, g, b, 255))
img.paste(grad, (0, 0), mask)

# inner hairline
border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(border).rounded_rectangle([72, 72, 952, 952], radius=214,
                                         outline=(237, 231, 219, 22), width=3)
img = Image.alpha_composite(img, border)

# amber glow behind the centre
glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(glow).ellipse([512 - 250, 502 - 250, 512 + 250, 502 + 250], fill=(232, 161, 60, 52))
glow = glow.filter(ImageFilter.GaussianBlur(64))
img = Image.alpha_composite(img, glow)

d = ImageDraw.Draw(img)
cx, cy = 512, 502

# faint outer orbit
d.ellipse([cx - 308, cy - 308, cx + 308, cy + 308], outline=(237, 231, 219, 24), width=4)

# broadcast arcs, opening to the right
for radius, alpha, width in [(338, 52, 17), (398, 30, 14)]:
    d.arc([cx - radius, cy - radius, cx + radius, cy + radius],
          start=-54, end=54, fill=(237, 231, 219, alpha), width=width)

# amber ring + core
d.ellipse([cx - 228, cy - 228, cx + 228, cy + 228], outline=AMBER, width=30)
d.ellipse([cx - 86, cy - 86, cx + 86, cy + 86], fill=AMBER)

# on-air indicator
d.ellipse([812, 198, 848, 234], fill=RED)
d.ellipse([796, 182, 864, 250], outline=(226, 87, 75, 40), width=2)

# subtle bottom tick marks (FM dial)
for i in range(-3, 4):
    x = cx + i * 26
    h = 10 if i != 0 else 16
    d.line([(x, 806), (x, 806 + h)], fill=(237, 231, 219, 34 if i else 70), width=2)

master = os.path.join(HERE, "icon-1024.png")
img.save(master)

iconset = os.path.join(HERE, "AppIcon.iconset")
os.makedirs(iconset, exist_ok=True)
for px, name in [
    (16, "icon_16x16.png"), (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png"),
]:
    img.resize((px, px), Image.LANCZOS).save(os.path.join(iconset, name))

icns = os.path.join(HERE, "AppIcon.icns")
subprocess.run(["/usr/bin/iconutil", "-c", "icns", iconset, "-o", icns], check=True)
for name in os.listdir(iconset):
    os.remove(os.path.join(iconset, name))
os.rmdir(iconset)
print("wrote", master)
print("wrote", icns)
