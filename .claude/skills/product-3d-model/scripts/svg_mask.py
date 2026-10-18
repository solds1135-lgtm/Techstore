"""Rasterise an SVG path (M/m, L/l, H/h, V/v, C/c, Z/z) into a crisp alpha mask PNG.

Use it for logos and prints: take the path from a known vector source (for example the
CC0 Simple Icons set) instead of tracing a low-resolution photo or drawing by hand.

  python3 svg_mask.py out.png --path "M12 0c..." [--height 1300]
  python3 svg_mask.py out.png --path-file logo.path
Prints the mask size and aspect ratio (width / height) so the decal can be sized.
"""
import argparse, re
import numpy as np
from PIL import Image, ImageDraw


def parse(d):
    tok = re.findall(r'[MmLlHhVvCcZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?', d)
    polys, cur, pos, i, cmd = [], [], np.zeros(2), 0, None
    while i < len(tok):
        t = tok[i]
        if t.isalpha():
            cmd = t; i += 1
            if cmd in 'Zz':
                if cur: polys.append(cur)
                cur = []; continue
        if cmd in 'Mm':
            p = np.array([float(tok[i]), float(tok[i + 1])]); i += 2
            pos = pos + p if cmd == 'm' else p
            if cur: polys.append(cur)
            cur = [pos.copy()]; cmd = 'l' if cmd == 'm' else 'L'
        elif cmd in 'Ll':
            p = np.array([float(tok[i]), float(tok[i + 1])]); i += 2
            pos = pos + p if cmd == 'l' else p; cur.append(pos.copy())
        elif cmd in 'Hh':
            v = float(tok[i]); i += 1
            pos = np.array([pos[0] + v if cmd == 'h' else v, pos[1]]); cur.append(pos.copy())
        elif cmd in 'Vv':
            v = float(tok[i]); i += 1
            pos = np.array([pos[0], pos[1] + v if cmd == 'v' else v]); cur.append(pos.copy())
        elif cmd in 'Cc':
            v = np.array([float(x) for x in tok[i:i + 6]]).reshape(3, 2); i += 6
            if cmd == 'c': v = v + pos
            p0 = pos
            for s in np.linspace(0, 1, 40)[1:]:
                cur.append((1 - s) ** 3 * p0 + 3 * (1 - s) ** 2 * s * v[0] + 3 * (1 - s) * s * s * v[1] + s ** 3 * v[2])
            pos = v[2]
        else:
            raise ValueError(f'unsupported SVG command {cmd!r}')
    if cur: polys.append(cur)
    return polys


def rasterise(d, height=1300, ss=4):
    polys = parse(d)
    allp = np.vstack([np.array(p) for p in polys]); mn, mx = allp.min(0), allp.max(0)
    H = height * ss; scale = H / (mx[1] - mn[1]); W = int((mx[0] - mn[0]) * scale) + 1
    im = Image.new('L', (W, H), 0); dr = ImageDraw.Draw(im)
    for p in polys:  # filled with even-odd via XOR so holes in glyphs stay open
        layer = Image.new('L', (W, H), 0)
        ImageDraw.Draw(layer).polygon([tuple((q - mn) * scale) for q in p], fill=255)
        im = Image.fromarray(np.asarray(im) ^ np.asarray(layer))
    return im.resize((W // ss, H // ss), Image.LANCZOS)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('out'); ap.add_argument('--path'); ap.add_argument('--path-file')
    ap.add_argument('--height', type=int, default=1300)
    a = ap.parse_args()
    d = a.path or open(a.path_file).read()
    im = rasterise(d, a.height); im.save(a.out)
    print(im.size, 'aspect', round(im.size[0] / im.size[1], 4))
