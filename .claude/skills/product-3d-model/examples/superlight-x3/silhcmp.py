"""Silhouette of the CURRENT body (build.py rings) through each fitted camera vs the sheet mask: IoU + overlay."""
import sys, json, numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_erosion
exec(open('projcmp.py').read().split("d = json.load")[0])
d = json.load(open('fit_params.json'))
BOX = {'left_ang': (15, 860, 300, 1010), 'right_ang': (305, 860, 560, 1010), 'back_ang': (808, 860, 1060, 1010), 'top_ang': (1065, 860, 1300, 1010),
       'front': (670, 140, 850, 320), 'back': (855, 140, 1035, 335), 'topright': (1050, 95, 1300, 340), 'backedge': (655, 1045, 860, 1170)}
R = g['rings']; nr, nt = R.shape[:2]
I = [(i * nt + j, i * nt + (j + 1) % nt, (i + 1) * nt + (j + 1) % nt, (i + 1) * nt + j) for i in range(nr - 1) for j in range(nt)]
P = R.reshape(-1, 3); S = 3; tiles = []
for k, b in BOX.items():
    m = np.load(f'ref/m_{k}.npy'); Hh, Ww = m.shape
    uv = project(P, d['cams'][k], Hh) * S
    im = Image.new('L', (Ww * S, Hh * S), 0); dr = ImageDraw.Draw(im)
    for q in I: dr.polygon([tuple(uv[t]) for t in q], fill=1)
    ours = np.asarray(im.resize((Ww, Hh), Image.BILINEAR)) > 0
    iou = (ours & m).sum() / (ours | m).sum()
    ref = Image.open('ref/sheet.png').convert('RGB').crop(b).resize((Ww * S, Hh * S))
    a = np.asarray(ref).copy()
    big = lambda x: np.asarray(Image.fromarray(x.astype(np.uint8) * 255).resize((Ww * S, Hh * S))) > 127
    for mask, col in ((big(m), (0, 255, 0)), (np.asarray(im) > 0, (255, 0, 0))):
        e = mask & ~binary_erosion(mask, iterations=2); a[e] = col
    t = Image.fromarray(a); ImageDraw.Draw(t).text((5, 5), f'{k} IoU {iou:.3f}', fill=(255, 255, 0)); tiles.append(t)
    print(k, round(iou, 3))
W = 2 * 900; rows = []
tiles = [t.resize((900, int(t.height * 900 / t.width))) for t in tiles]
H = sum(max(tiles[i].height, tiles[i + 1].height) for i in range(0, 8, 2))
o = Image.new('RGB', (W, H), 'white'); y = 0
for i in range(0, 8, 2):
    o.paste(tiles[i], (0, y)); o.paste(tiles[i + 1], (900, y)); y += max(tiles[i].height, tiles[i + 1].height)
o.save(sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].endswith('.jpg') else 'silh.jpg', quality=85)
