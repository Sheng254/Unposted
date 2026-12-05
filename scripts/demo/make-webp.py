"""Builds a looping animated WebP from PNG frames. Usage: python3 make-webp.py <frames dir> <out.webp> <fps> <width> [quality]"""
import sys, glob, os
from PIL import Image, ImageChops
src, out, fps, width = sys.argv[1], sys.argv[2], float(sys.argv[3]), int(sys.argv[4])
quality = int(sys.argv[5]) if len(sys.argv) > 5 else 65
files = sorted(glob.glob(src + '/f*.png'))  # extracted at <fps> by gif-frames.swift
frames = [Image.open(f).convert('RGB') for f in files]
if frames[0].width != width:
    frames = [f.resize((width, round(f.height * width / f.width)), Image.LANCZOS) for f in frames]
ms = round(1000 / fps)
outf, durs = [], []
for im in frames:
    # Merge identical frames into one longer frame.
    if outf and ImageChops.difference(im, outf[-1]).getbbox() is None:
        durs[-1] += ms
    else:
        outf.append(im); durs.append(ms)
durs[-1] += 2000  # hold the last frame before looping
outf[0].save(out, save_all=True, append_images=outf[1:], duration=durs, loop=0, quality=quality, method=6)
print(len(outf), 'frames', os.path.getsize(out) / 1e6, 'MB')
