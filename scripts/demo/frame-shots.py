"""Puts each raw screenshot in a rounded frame with a soft shadow, for the README.
Usage: python3 frame-shots.py <raw dir> <out dir>   (needs Pillow)"""
import glob
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

PAD = 56          # space around the frame, in image pixels (shots are 2x)
RADIUS = 20
SHADOW_BLUR = 22
SHADOW_OFFSET = 10
BG = (236, 238, 242, 0)  # transparent, so it sits on GitHub's light or dark page
MAX_WIDTH = 1800  # keeps files small; still sharp at README width


def rounded(im: Image.Image, r: int) -> Image.Image:
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, im.width - 1, im.height - 1), r, fill=255)
    im = im.convert('RGBA')
    im.putalpha(mask)
    return im


for path in sorted(glob.glob(os.path.join(src, '*.png'))):
    shot = Image.open(path).convert('RGB')
    if shot.width > MAX_WIDTH:
        shot = shot.resize((MAX_WIDTH, round(shot.height * MAX_WIDTH / shot.width)), Image.LANCZOS)
    shot = rounded(shot, RADIUS)
    w, h = shot.width + 2 * PAD, shot.height + 2 * PAD
    canvas = Image.new('RGBA', (w, h), BG)

    shadow = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (PAD, PAD + SHADOW_OFFSET, PAD + shot.width, PAD + shot.height + SHADOW_OFFSET), RADIUS, fill=(17, 24, 39, 60)
    )
    canvas = Image.alpha_composite(canvas, shadow.filter(ImageFilter.GaussianBlur(SHADOW_BLUR)))

    # A hairline border so white cards don't melt into a white page.
    border = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle(
        (PAD - 1, PAD - 1, PAD + shot.width, PAD + shot.height), RADIUS + 1, outline=(17, 24, 39, 40), width=2
    )
    canvas = Image.alpha_composite(canvas, border)
    canvas.alpha_composite(shot, (PAD, PAD))

    name = os.path.splitext(os.path.basename(path))[0]
    dest = os.path.join(out, f'{name}.png')
    canvas.save(dest, optimize=True)
    print(name, canvas.size, round(os.path.getsize(dest) / 1024), 'KB')
