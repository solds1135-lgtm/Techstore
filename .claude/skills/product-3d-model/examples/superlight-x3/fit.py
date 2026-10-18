"""Fit the mouse body shape + one camera per reference view to the sheet's silhouettes (IoU).
Writes fit_params.json used by build.py."""
import json, math, os, sys, time
import numpy as np
from PIL import Image, ImageDraw
from scipy.optimize import minimize
from scipy.ndimage import binary_fill_holes
from scipy.signal import savgol_filter
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
from organic import footprint_from_mask, polar_outline

L, W, HMAX = 125.0, 63.5, 40.0
sheet = np.asarray(Image.open('ref/sheet.png').convert('L')).astype(float)
top = binary_fill_holes(sheet[100:392, 15:175] > 70)
z, w = footprint_from_mask(top, sx=W / 147, sz=L / 278, cx_px=93.5 - 15, rear_px=385 - 100)
w = savgol_filter(w, 31, 3); w = np.clip(w, 0, None)
z = z - z.min(); z = z * (L / z.max()); w = w * (W / 2 / w.max())
halfw = lambda zz: np.interp(zz, z, w, left=0, right=0)
ZC = 55.0
NT = 96
th, R = polar_outline(z, w, ZC, n=NT)

S_CTRL = np.array([0, .05, .15, .3, .45, .6, .75, .88, .95, 1.0])
Z_P = np.array([0, 40, 70, 100, 125.0])


def unpack(sp):
    h = np.clip(sp[:10], 0.05, 1.2)
    p = np.clip(sp[10:15], 1.5, 12)
    q, hw, fil = np.clip(sp[15], 1.2, 6), np.clip(sp[16], 2, 14), np.clip(sp[17], 1, 8)
    return h, p, q, hw, fil


def body_points(sp, n_dome=22, n_fil=6):
    h, p, q, hw, fil = unpack(sp)
    hn = h / h.max()                                   # max height = HMAX exactly
    Hl = lambda zz: HMAX * np.interp(zz / L, S_CTRL, hn)
    Px = lambda zz: np.interp(zz, Z_P, p)
    dirs = np.stack([np.sin(th), np.cos(th)], 1)
    rows = []
    for t in np.linspace(0, 1, n_dome):
        rho = math.sin(t * math.pi / 2)
        x = dirs[:, 0] * rho * R; zz = ZC + dirs[:, 1] * rho * R
        tt = np.clip(np.abs(x) / np.maximum(halfw(zz), 1e-6), 0, 1)
        y = hw + (np.maximum(Hl(zz), hw) - hw) * (1 - tt ** Px(zz)) ** (1 / q)
        rows.append(np.stack([x, y, zz], 1))
    rows.append(np.stack([dirs[:, 0] * R, np.full(NT, fil), ZC + dirs[:, 1] * R], 1))
    for a in np.linspace(0, math.pi / 2, n_fil + 1)[1:]:
        r = R - fil + fil * math.cos(a); y = fil - fil * math.sin(a)
        rows.append(np.stack([dirs[:, 0] * r, np.full(NT, y), ZC + dirs[:, 1] * r], 1))
    return np.array(rows)          # (nr, NT, 3)


def tris(nr):
    I = []
    for i in range(nr - 1):
        for j in range(NT):
            a = i * NT + j; b = i * NT + (j + 1) % NT
            I += [(a, b, b + NT), (a, b + NT, a + NT)]
    return np.array(I)


def project(P, cam, H):
    az, el, roll, D, f, cx, cy = cam
    az, el, roll = math.radians(az), math.radians(el), math.radians(roll)
    tgt = np.array([0, 18.0, 62.5])
    eye = tgt + D * np.array([math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)])
    fwd = tgt - eye; fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, [0, 1, 0]); right /= np.linalg.norm(right)
    up = np.cross(right, fwd)
    c, s = math.cos(roll), math.sin(roll)
    right, up = right * c + up * s, up * c - right * s
    Q = P - eye
    X, Y, Zc = Q @ right, Q @ up, Q @ fwd
    return np.stack([cx * H + f * H * X / Zc, cy * H - f * H * Y / Zc], 1)


def silhouette(P3, I, cam, Wd, Hd):
    uv = project(P3.reshape(-1, 3), cam, Hd)
    im = Image.new('L', (Wd, Hd), 0); d = ImageDraw.Draw(im)
    for t in I:
        d.polygon([tuple(uv[k]) for k in t], fill=1)
    return np.asarray(im, bool)


VIEWS = {  # name: initial camera (az, el, roll, D, f, cx, cy)
    'left_ang':  (72, 16, 0, 160, 1.6, .55, .55),
    'right_ang': (-112, 16, 0, 160, 1.6, .55, .55),
    'back_ang':  (160, 25, 0, 160, 1.6, .5, .55),
    'top_ang':   (-20, 28, 0, 160, 1.6, .55, .5),
    'front':     (0, 10, 0, 160, 2.3, .5, .55),
    'back':      (180, 30, 0, 160, 2.3, .5, .5),
    'topright':  (-45, 38, -15, 160, 1.4, .55, .5),
    'backedge':  (90, 4, 0, 300, 3.0, .5, .55),
}
TW = 150
masks = {}
for k in VIEWS:
    m = np.load(f'ref/m_{k}.npy')
    Hd = int(TW * m.shape[0] / m.shape[1])
    masks[k] = np.asarray(Image.fromarray(m.astype(np.uint8) * 255).resize((TW, Hd), Image.BILINEAR)) > 127


def iou(a, b):
    return (a & b).sum() / max((a | b).sum(), 1)


SP0 = np.array([.25, .55, .8, .95, 1.0, .97, .85, .62, .45, .33, 3.2, 3.4, 4.2, 6.0, 7.0, 3.0, 6.5, 5.5])
nr = body_points(SP0).shape[0]
I = tris(nr)


def view_loss(cam, P3, k):
    m = masks[k]; return 1 - iou(silhouette(P3, I, cam, m.shape[1], m.shape[0]), m)


def fit_cams(P3, cams, iters=600):
    out = {}
    for k, c0 in cams.items():
        best = None
        for daz in ((0, -20, 20) if iters > 300 else (0,)):
            c = np.array(c0, float); c[0] += daz
            r = minimize(lambda c: view_loss(c, P3, k), c, method='Nelder-Mead',
                         options={'maxiter': iters, 'xatol': 1e-3, 'fatol': 1e-5, 'initial_simplex': None})
            if best is None or r.fun < best.fun: best = r
        out[k] = best.x; print(f'  cam {k:10s} IoU {1 - best.fun:.3f}', flush=True)
    return out


def shape_loss(sp, cams):
    P3 = body_points(sp)
    return np.mean([view_loss(cams[k], P3, k) for k in cams])


if __name__ == '__main__':
    t0 = time.time()
    sp = SP0.copy()
    cams = fit_cams(body_points(sp), VIEWS)
    for rnd in range(3):
        print(f'round {rnd}: shape fit (mean IoU before {1 - shape_loss(sp, cams):.3f})', flush=True)
        r = minimize(lambda s: shape_loss(s, cams), sp, method='Powell', options={'maxiter': 3, 'xtol': 1e-3, 'ftol': 1e-4})
        sp = r.x; print(f'   mean IoU {1 - r.fun:.3f}  t={time.time() - t0:.0f}s', flush=True)
        cams = fit_cams(body_points(sp), {k: tuple(v) for k, v in cams.items()}, iters=300)
    json.dump({'shape': sp.tolist(), 'cams': {k: list(map(float, v)) for k, v in cams.items()},
               'iou': {k: 1 - view_loss(cams[k], body_points(sp), k) for k in cams}}, open('fit_params.json', 'w'), indent=1)
    print('done', time.time() - t0)
