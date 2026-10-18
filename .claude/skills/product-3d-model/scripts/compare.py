"""Side-by-side sheet: the reference photo (left) next to rendered views (right).

  python3 compare.py sheet.jpg --ref ref.png [--ref-box x0,y0,x1,y1] renders/front.png renders/back.png ...
Each render is tight-cropped to the object and scaled to the same height, so proportions,
detail positions and colours can be checked by eye against the reference.
"""
import argparse
from PIL import Image, ImageChops


def tight(path, pad=6):
    im = Image.open(path).convert('RGB')
    bg = Image.new('RGB', im.size, im.getpixel((0, 0)))
    b = ImageChops.difference(im, bg).convert('L').point(lambda p: 255 if p > 8 else 0).getbbox()
    if not b: return im
    return im.crop((max(b[0] - pad, 0), max(b[1] - pad, 0), min(b[2] + pad, im.width), min(b[3] + pad, im.height)))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('out'); ap.add_argument('renders', nargs='+')
    ap.add_argument('--ref'); ap.add_argument('--ref-box'); ap.add_argument('--height', type=int, default=700)
    a = ap.parse_args()
    H = a.height; tiles = []
    if a.ref:
        ref = Image.open(a.ref).convert('RGB')
        if a.ref_box: ref = ref.crop(tuple(int(v) for v in a.ref_box.split(',')))
        tiles.append(ref.resize((int(ref.width * H / ref.height), H)))
    for r in a.renders:
        t = tight(r); tiles.append(t.resize((int(t.width * H / t.height), H)))
    W = Image.new('RGB', (sum(t.width for t in tiles) + 20 * (len(tiles) + 1), H + 40), (255, 255, 255))
    x = 20
    for t in tiles: W.paste(t, (x, 20)); x += t.width + 20
    W.save(a.out, quality=90); print('wrote', a.out, W.size)
