"""Refit the front half of the centre-line height (and the nose wall / q) to the reliable silhouettes."""
import sys, json, time, numpy as np
from PIL import Image, ImageDraw
from scipy.optimize import minimize
from scipy.interpolate import PchipInterpolator
exec(open('projcmp.py').read().split("d = json.load")[0])
from organic import height_body, polar_outline
d = json.load(open('fit_params.json'))
VIEWS = ['left_ang', 'right_ang', 'front', 'topright', 'backedge']
masks = {k: np.load(f'ref/m_{k}.npy') for k in VIEWS}
th, R = g['th'][::4], g['R'][::4]
KZ = np.array([80.0, 87.0, 93.75, 100, 106, 110, 116, 118.6, 120.5, 122.4, 123.7, 125])
y0 = np.array(list(g['_fit']([80.0, 87.0, 93.75])) + [float(g['Hlong'](z)) for z in KZ[3:]])
x0 = np.concatenate([y0[2:], [g['FRONT_HW'], 1.7]])


def body(x):
    ys = np.concatenate([y0[:2], x[:10]]); fhw, qf = x[10], x[11]
    nose = PchipInterpolator(KZ, ys)
    Hl = lambda zz: np.where(zz < 80, g['_fit'](zz), nose(np.clip(zz, 80, 125)))
    def HWZ(zz):
        s = np.clip((zz - 98.0) / 16.0, 0, 1); s = s * s * (3 - 2 * s); return g['HW'] + (fhw - g['HW']) * s
    def QZ(zz):
        s = np.clip((zz - 104.0) / 14.0, 0, 1); s = s * s * (3 - 2 * s); return g['Q_X'] + (qf - g['Q_X']) * s
    def hf(xx, zz):
        t = np.clip(np.abs(xx) / np.maximum(g['halfw'](zz), 1e-6), 0, 1); hw = HWZ(zz)
        return hw + (np.maximum(Hl(zz), hw) - hw) * (1 - t ** g['P_X'](zz)) ** (1 / QZ(zz))
    _, rings, _ = height_body(th, R, g['ZC'], hf, HWZ(g['ZC'] + np.cos(th) * R), fillet=g['FIL'], n_dome=26, n_wall=8, n_fil=5, post=g['chin_recess'])
    return np.asarray(rings)


def ious(x):
    Rg = body(x); nr, nt = Rg.shape[:2]; P = Rg.reshape(-1, 3); out = {}
    for k in VIEWS:
        m = masks[k]; uv = project(P, d['cams'][k], m.shape[0])
        im = Image.new('L', (m.shape[1], m.shape[0]), 0); dr = ImageDraw.Draw(im)
        for i in range(nr - 1):
            for j in range(nt):
                a, b = i * nt + j, i * nt + (j + 1) % nt
                dr.polygon([tuple(uv[a]), tuple(uv[b]), tuple(uv[b + nt]), tuple(uv[a + nt])], fill=1)
        o = np.asarray(im, bool); out[k] = (o & m).sum() / (o | m).sum()
    return out


def loss(x):
    v = ious(x); smooth = np.sum(np.diff(np.concatenate([y0[:2], x[:10]]), 2) ** 2) * 1e-4
    return 1 - np.mean(list(v.values())) + smooth


t0 = time.time()
print('start', {k: round(v, 3) for k, v in ious(x0).items()}, flush=True)
bnds = [(6, 42)] * 10 + [(8.0, 14.0), (1.2, 4.0)]
r = minimize(loss, x0, method='Powell', bounds=bnds, options={'maxiter': 12, 'xtol': 0.02, 'ftol': 1e-6})
print('end', {k: round(v, 3) for k, v in ious(r.x).items()}, round(time.time() - t0), 's', flush=True)
print('x', [round(float(v), 2) for v in r.x], flush=True)
json.dump({'KZ': KZ.tolist(), 'Y': [float(v) for v in np.concatenate([y0[:2], r.x[:10]])], 'FRONT_HW': float(r.x[10]), 'QF': float(r.x[11])}, open('nose_fit.json', 'w'))
