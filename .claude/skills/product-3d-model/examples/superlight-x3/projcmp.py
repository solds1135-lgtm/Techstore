"""Draw the model's side-button outlines, seams and silhouette, projected with the FITTED camera, on the sheet crop."""
import sys, os, runpy, json, math
import numpy as np
from PIL import Image, ImageDraw
sys.argv = ['build.py', '/dev/null']
g = runpy.run_path('build.py')
fitm = {}
exec(open('fit.py').read().split("VIEWS = {")[0].split("def project")[0], fitm)  # constants only
def project(P, cam, H):
    az, el, roll, D, f, cx, cy = cam
    az, el, roll = math.radians(az), math.radians(el), math.radians(roll)
    tgt = np.array([0, 18.0, 62.5])
    eye = tgt + D * np.array([math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)])
    fwd = tgt - eye; fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, [0, 1, 0]); right /= np.linalg.norm(right); up = np.cross(right, fwd)
    c, s = math.cos(roll), math.sin(roll); right, up = right * c + up * s, up * c - right * s
    Q = P - eye; X, Y, Zc = Q @ right, Q @ up, Q @ fwd
    return np.stack([cx * H + f * H * X / Zc, cy * H - f * H * Y / Zc], 1)
d = json.load(open('fit_params.json'))
views = sys.argv_views if hasattr(sys, 'argv_views') else ['left_ang']
BOX = {'left_ang': (15, 860, 300, 1010), 'top_ang': (1065, 860, 1300, 1010), 'topright': (1050, 95, 1300, 340)}
S = 4; out = []
for k in ['left_ang']:
    b = BOX[k]; H = b[3] - b[1]
    im = Image.open('ref/sheet.png').convert('RGB').crop(b).resize(((b[2] - b[0]) * S, H * S), Image.LANCZOS)
    dr = ImageDraw.Draw(im)
    pr = lambda P: project(np.asarray(P), d['cams'][k], H) * S
    # buttons: zero level of pill_sd, lifted by the displacement
    for pts in g['BTN_TRACE'].values():
        Q = np.asarray(pts, float); Q = np.vstack([Q, Q[:1]]); P, Nr = g['side_proj'](Q[:, 0], Q[:, 1])
        dr.line([tuple(p) for p in pr(P + Nr * 0.6)], fill=(40, 200, 40), width=1)
    for pts in g['BTN_OUTLINE'].values():
        Q = np.asarray(pts, float); Q = np.vstack([Q, Q[:1]])
        P, Nr = g['side_proj'](Q[:, 0], Q[:, 1]); P = P + Nr * 0.6
        dr.line([tuple(p) for p in pr(P)], fill=(255, 40, 40), width=2)
    dr.line([tuple(p) for p in pr(g['loop_P'])], fill=(40, 120, 255), width=2)
    im.save('proj_' + k + '.png')
