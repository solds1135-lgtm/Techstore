"""Logitech PRO X SUPERLIGHT X3 (white) — built from the owner's product sheet (1312x1199 px).

Size from the sheet's "Dimensions" panel: 125.0 x 63.5 x 40.0 mm.
Top view (sheet x 20..167, y 107..385): x scale 63.5/147 = 0.432 mm/px, z scale 125/278 = 0.4496 mm/px.
Bottom view (x 201..347, y 110..385): 0.435 / 0.4545 mm/px.
  python3 build.py mouse.glb
"""
import os, sys, math
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from scipy.ndimage import binary_fill_holes

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
from glbkit import *            # noqa: F401,F403
from organic import *           # noqa: F401,F403

OUT = sys.argv[1] if len(sys.argv) > 1 else 'mouse.glb'
SHEET = os.path.join(HERE, 'ref', 'sheet.png')
L, W, HMAX = 125.0, 63.5, 40.0

# ---------------- footprint from the top view ----------------
sheet = np.asarray(Image.open(SHEET).convert('L')).astype(float)
top = sheet[100:392, 15:175] > 70
top = binary_fill_holes(top)
z, w = footprint_from_mask(top, sx=W / 147, sz=L / 278, cx_px=93.5 - 15, rear_px=385 - 100)
from scipy.signal import savgol_filter
w = savgol_filter(w, 31, 3); w = np.clip(w, 0, None)                    # remove pixel-step ripples
z = z - z.min(); z = z * (L / z.max())
w = w * (W / 2 / w.max())
halfw = lambda zz: np.interp(zz, z, w, left=0, right=0)

ZC = 55.0                      # hump / dome centre, from the rear
th, R = polar_outline(z, w, ZC, n=360)
# R is NOT smoothed: the rim must sit exactly on w(z) (smooth w instead), or the vertical-tangent
# dome jumps by millimetres near the edge


# centre-line height from the sheet's side profile ("Back edge" panel, x 663..857, y 1071..1140 px;
# rear on the left, peak at ~55 %, front lip ~39 %, heel ~25 % of the 40 mm height)
side_m = sheet[1045:1170, 655:860] > 70
ps, ph = profile_from_mask(side_m)
ph = savgol_filter(ph, 21, 3)
# Body shape fitted to 8 silhouettes of the sheet (fit.py: one free camera per view + these shape
# parameters, maximising IoU). Height profile at s = z/L, cross-section exponent p(z), q, wall, fillet.
import json
FIT = json.load(open(os.path.join(HERE, 'fit_params.json')))['shape']
S_CTRL = np.array([0, .05, .15, .3, .45, .6, .75, .88, .95, 1.0])
H_CTRL = np.clip(np.array(FIT[:10]), 0.05, 1.2); H_CTRL = H_CTRL / H_CTRL.max()
# Front half of the centre line refitted (nosefit.py) to the 5 reliably-fitted silhouettes (Left/Right side
# angled, Front, Top-Right, Back edge) with the nose wall and chin in place: IoU left_ang 0.912 -> 0.931,
# backedge 0.963 -> 0.971. The deck falls steadily to a ~12.4 mm tip (a wedge, as the side photos show).
NOSE_Z = np.array([80.0, 87.0, 93.75, 100.0, 106.0, 110.0, 116.0, 118.6, 120.5, 122.4, 123.7, 125.0])
NOSE_Y = np.array([38.13, 36.45, 33.95, 30.52, 27.17, 24.38, 21.27, 19.01, 17.43, 15.54, 14.0, 12.4])
_fit = lambda zz: HMAX * np.interp(np.asarray(zz) / L, S_CTRL, H_CTRL)
from scipy.interpolate import PchipInterpolator
_kz = NOSE_Z; _nose = PchipInterpolator(NOSE_Z, NOSE_Y)


P_CTRL = np.clip(np.array(FIT[10:15]), 1.5, 12)
Q_X, HW, FIL = float(np.clip(FIT[15], 1.2, 6)), float(np.clip(FIT[16], 2, 14)), float(np.clip(FIT[17], 1, 8))
REAR_P = float(os.environ.get('REAR_P', 2.4))
_P_fit = lambda zz: np.interp(zz, [0, 40, 70, 100, 125], P_CTRL)
# rear 25 mm: a softer cross-section (p ~2.4 instead of the fitted 4.2) so the back rolls round in one curve
# instead of a flat top that drops in a near-vertical band (seen as a flat facet from the rear-side)
P_X = lambda zz: _P_fit(zz) + (REAR_P - _P_fit(zz)) * np.clip((28.0 - np.asarray(zz)) / 24.0, 0, 1) ** 1.5


HEEL = float(os.environ.get('HEEL', 18.0))   # heel rounding length (mm)


def Hlong(zz):
    zz = np.asarray(zz, float)
    h = np.where(zz < 80.0, _fit(zz), _nose(np.clip(zz, 80.0, 125.0)))
    # rounded heel: the fitted curve starts at 16 mm right at z = 0, which left a flat vertical face at the
    # back (seen from the rear-side); a quarter ellipse down to the wall height instead
    hh = _fit(HEEL); u = np.clip((HEEL - zz) / HEEL, 0, 1)
    heel = HW + (hh - HW) * np.sqrt(np.clip(1 - u * u, 0, 1))
    return np.where(zz < HEEL, np.minimum(h, heel), h)


YLIP = 12.0            # buttons' lower edge at the front = the most forward point of the side profile
FRONT_HW = 13.12  # the front face runs vertical down to the lip (front view: boxy front, flat face)


REAR_HW = float(os.environ.get('REAR_HW', FIL + 0.3))   # no vertical wall at the back: the rear is one curve
REAR_Q = float(os.environ.get('REAR_Q', 2.2))


def HWZ(zz):
    s = np.clip((zz - 98.0) / 16.0, 0, 1); s = s * s * (3 - 2 * s)
    r = np.clip((30.0 - zz) / 22.0, 0, 1); r = r * r * (3 - 2 * r)
    return HW + (FRONT_HW - HW) * s + (REAR_HW - HW) * r


def hfun(x, zz):
    t = np.clip(np.abs(x) / np.maximum(halfw(zz), 1e-6), 0, 1)
    hw = HWZ(zz)
    return hw + (np.maximum(Hlong(zz), hw) - hw) * (1 - t ** P_X(zz)) ** (1 / Q_Z(zz))


def Q_Z(zz):
    # the fitted q (3.5) keeps a tall vertical-tangent rim; at the nose the deck runs down to the lip over
    # a tight rounded edge instead ('Front angled' / 'Left side angled' close-ups)
    s = np.clip((zz - 104.0) / 14.0, 0, 1); s = s * s * (3 - 2 * s)
    r = np.clip((30.0 - zz) / 22.0, 0, 1); r = r * r * (3 - 2 * r)      # rounder 'pillow' rear (Back views)
    return Q_X + (3.62 - Q_X) * s + (REAR_Q - Q_X) * r


CHIN = 2.0             # chin set back below the lip (side profile: 1.3 mm at 2 mm under the tip, ~2.6 at 4 mm)


def chin_recess(ring):
    """pull the front below the lip radially inwards -> the buttons overhang the USB chin. Every ring has
    one height below the dome, so the shift keeps the rows in order (no folds)."""
    r = ring.copy()
    d = np.stack([r[:, 0], np.zeros(len(r)), r[:, 2] - ZC], 1)
    d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
    # weight by direction (not by z): the fillet rings sit further back but must recede just as much
    front = np.clip((d[:, 2] - 0.78) / 0.17, 0, 1); front = front * front * (3 - 2 * front)
    below = np.clip((YLIP - r[:, 1]) / 1.6, 0, 1); below = below * below * (3 - 2 * below)
    return r - d * (CHIN * front * below)[:, None]


body, rings, bottom_ring = height_body(th, R, ZC, hfun, HWZ(ZC + np.cos(th) * R), fillet=FIL, n_dome=72,
                                      n_wall=14, n_fil=12, post=chin_recess)
P, N, _, _ = body.arrays()
N = N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-9)

# ---------------- textures painted in millimetres ----------------
XM, ZT, ZB, PPM = 34.0, 128.0, -3.0, 14


class Canvas:
    """Paint in mm. view='top': image left = +x (as the top view); 'bottom': image right = +x."""
    def __init__(self, view, bg):
        self.view = view; self.S = 3
        self.w = int(2 * XM * PPM); self.h = int((ZT - ZB) * PPM)
        self.im = Image.new('RGBA', (self.w * self.S, self.h * self.S), bg); self.d = ImageDraw.Draw(self.im)

    def px(self, x, zz):
        u = (XM - x) / (2 * XM) if self.view == 'top' else (x + XM) / (2 * XM)
        return (u * self.w * self.S, (ZT - zz) / (ZT - ZB) * self.h * self.S)

    def poly(self, pts, fill): self.d.polygon([self.px(x, zz) for x, zz in pts], fill=fill)

    def line(self, pts, fill, width_mm):
        self.d.line([self.px(x, zz) for x, zz in pts], fill=fill, width=max(1, int(width_mm * PPM * self.S)), joint='curve')

    def rrect(self, cx, cz, wx, wz, r, fill, outline=None, ow=0):
        a = self.px(cx + wx / 2, cz + wz / 2); b = self.px(cx - wx / 2, cz - wz / 2)
        if self.view != 'top': a, b = self.px(cx - wx / 2, cz + wz / 2), self.px(cx + wx / 2, cz - wz / 2)
        self.d.rounded_rectangle([a, b], radius=r * PPM * self.S, fill=fill, outline=outline,
                                 width=int(ow * PPM * self.S) if outline else 0)

    def ellipse(self, cx, cz, rx, rz, fill):
        a = self.px(cx + rx, cz + rz) if self.view == 'top' else self.px(cx - rx, cz + rz)
        b = self.px(cx - rx, cz - rz) if self.view == 'top' else self.px(cx + rx, cz - rz)
        self.d.ellipse([a, b], fill=fill)

    def paste_mask(self, mask, cx, cz, hz, color):
        """mask (L image, upright as seen in this view) scaled to height hz mm, centred at (cx, cz)."""
        s = hz * PPM * self.S / mask.height
        m = mask.resize((max(1, int(mask.width * s)), max(1, int(mask.height * s))), Image.LANCZOS)
        x, y = self.px(cx, cz)
        self.im.paste(Image.new('RGBA', m.size, color), (int(x - m.width / 2), int(y - m.height / 2)), m)

    def image(self):
        return self.im.resize((self.w, self.h), Image.LANCZOS)


def g_logo(height_px=600):
    """Logitech G mark, geometry fitted to the sheet's logo close-up (IoU-optimised, tilt removed):
    left half-annulus r/R=0.584 + L-block (bar x 0.075..0.934, y -0.17..0.246; stem x 0.516.., down to 0.745)."""
    Rr, rr = 1.0, 0.584
    bx0, by0, bx1, by1, vx0, vb = 0.075, -0.17, 0.934, 0.246, 0.516, 0.745
    S = height_px / 2.0; W_ = int((1 + bx1) * S) + 4; H_ = height_px + 4
    im = Image.new('L', (W_, H_), 0); d = ImageDraw.Draw(im)
    T = lambda x, y: (2 + (x + 1) * S, 2 + (y + 1) * S)
    t = np.linspace(np.pi / 2, 3 * np.pi / 2, 120)
    d.polygon([T(math.cos(a), -math.sin(a)) for a in t] + [T(rr * math.cos(a), -rr * math.sin(a)) for a in t[::-1]], fill=255)
    d.polygon([T(bx0, by0), T(bx1, by0), T(bx1, vb), T(vx0, vb), T(vx0, by1), T(bx0, by1)], fill=255)
    return im


G = g_logo()
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'


def text_mask(txt, cap_px=200, spacing=0.08):
    f = ImageFont.truetype(FONT, int(cap_px * 1.38))
    bb = f.getbbox(txt); tw = bb[2] - bb[0] + int(len(txt) * spacing * cap_px)
    im = Image.new('L', (tw + 20, int(cap_px * 1.6)), 0); d = ImageDraw.Draw(im)
    x = 10
    for ch in txt:
        d.text((x, -bb[1] + 10), ch, font=f, fill=255); x += f.getlength(ch) + spacing * cap_px
    return im.crop(im.getbbox())


# --- top texture: seams, wheel slot, LED, logo (top view grid readings) ---
SEAM = (120, 120, 122, 255)
top_tex = Canvas('top', (255, 255, 255, 255))
ZS = 69.1                                   # buttons' rear seam (y 231 px)
top_tex.rrect(0, 100.6, 10.2, 20.7, 5.1, (205, 205, 207, 255))                                  # slot inner wall (light)
top_tex.rrect(0, 100.6, 8.4, 18.9, 4.2, (32, 32, 34, 255))                                     # wheel slot opening
top_tex.ellipse(0, 61.0, 0.55, 0.55, (60, 215, 225, 255))           # status LED
top_tex.paste_mask(G, 0.0, 30.9, 11.9, (150, 150, 150, 255))        # G logo 11.2 x 11.9 mm
top_img = top_tex.image().convert('RGB')

# --- bottom texture (bottom view grid readings; seen from below, +x on the right) ---
bot = Canvas('bottom', (255, 255, 255, 255))
zz = np.linspace(0, L, 400)
def offset_poly(dside, zmin, zmax):
    pts = [(halfw(t) - dside, t) for t in zz if zmin <= t <= zmax and halfw(t) - dside > 0]
    return pts + [(-x, t) for x, t in pts[::-1]]
bot.poly(offset_poly(FIL + 0.1, FIL - 0.1, 116.0), (60, 60, 62, 255))           # parting line around the base plate
bot.poly(offset_poly(FIL + 0.5, FIL + 0.3, 115.4), (22, 22, 24, 255))           # black base plate (white rim visible ~4.5 mm from below incl. the 3 mm fillet; plate ends z 115.4)
foot = Image.new('L', bot.im.size, 0); fd = ImageDraw.Draw(foot)
fd.polygon([bot.px(x, t) for x, t in offset_poly(FIL + 1.1, FIL + 0.9, 34.0)], fill=255)
fd.polygon([bot.px(x, t) for x, t in offset_poly(FIL + 10.0, FIL + 9.8, 40.0)], fill=0)
foot = foot.filter(ImageFilter.GaussianBlur(PPM * bot.S * 0.9)).point(lambda v: 255 if v > 128 else 0)
bot.im.paste(Image.new('RGBA', bot.im.size, (226, 226, 228, 255)), (0, 0), foot)   # rear PTFE foot (horseshoe)
bot.ellipse(0, 71.4, 7.05, 8.1, (205, 205, 208, 255))               # sensor ring 14.1 x 16.2 mm
bot.ellipse(0, 71.4, 4.9, 5.7, (14, 14, 16, 255))                   # sensor window 9.8 x 11.4 mm
bot.ellipse(0, 72.6, 0.9, 0.9, (120, 120, 125, 255))                # lens
bot.rrect(17.2, 71.4, 7.0, 4.5, 2.2, (48, 48, 50, 255))             # power switch
bot.rrect(15.9, 71.4, 2.6, 3.0, 1.0, (95, 95, 98, 255))
bot.paste_mask(text_mask('PRO X3'), 0, 51.0, 3.4, (178, 178, 180, 255))
bot.paste_mask(text_mask('SUPERLIGHT'), 0, 46.1, 2.9, (178, 178, 180, 255))
bot.paste_mask(G, 0.5, 28.0, 11.3, (196, 196, 198, 255))
bot_img = bot.image().convert('RGB')

# ---------------- body UVs ----------------
U = np.stack([(XM - P[:, 0]) / (2 * XM), (ZT - P[:, 2]) / (ZT - ZB)], 1)
body.UV = [U[:len(body.P[0])]]
meshes = {'Shell': (body, 'shell')}

# bottom cap (flat, planar UV as seen from below)
bcap = flat_cap(bottom_ring, (0, -1, 0), uv=lambda Q: np.stack([(Q[:, 0] + XM) / (2 * XM), (ZT - Q[:, 2]) / (ZT - ZB)], 1))
meshes['Bottom'] = (bcap, 'bottom')

# ---------------- side buttons (left side, +x) ----------------
side_proj = Projector(P, N, 'side+x', nmin=0.3)
# Outlines traced point by point on the 'Left side (angled)' photo (centre of the dark gap, sheet px) and
# back-projected through that view's fitted camera onto the body (btnshape.py), in (z, y) mm. They are NOT
# pills: the ends are cut on a slant (parallel to each other across the 1.3 mm gap), the front button tapers
# to a narrow nose, the rear button's rear end is the roundest corner ('Side buttons (left)' close-up).
BTN_TRACE = {   # raw back-projected points (kept for reference / projcmp.py)
    'front': [(93.7, 17.5), (92.7, 19.0), (88.8, 21.1), (84.8, 23.2), (82.1, 24.1), (81.1, 23.4), (80.5, 22.0), (80.4, 20.0),
              (81.2, 18.9), (85.0, 17.6), (88.9, 16.2), (91.5, 15.3), (93.1, 16.2)],
    'rear': [(79.1, 24.8), (76.9, 25.7), (72.8, 26.7), (68.7, 27.4), (65.3, 27.3), (63.7, 26.3), (63.6, 25.1), (64.4, 23.9),
             (68.8, 22.4), (72.9, 21.2), (76.6, 20.3), (78.2, 20.8), (79.1, 22.4)],
}
# The trace is ~0.8 mm/px noisy: resample it evenly and keep the low Fourier harmonics of the closed curve.
# That keeps what the photo shows (slanted parallel ends, a tapering front nose, a round rear end, straight
# long edges) and gives smooth corners instead of facets.
def _btn_poly(pts, keep=6, n=240):
    P = np.vstack([np.asarray(pts, float), pts[0]])
    dl = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.linspace(0, dl[-1], n, endpoint=False)
    c = np.interp(t, dl, P[:, 0]) + 1j * np.interp(t, dl, P[:, 1])
    F = np.fft.fft(c); k = np.fft.fftfreq(n, 1 / n); F[np.abs(k) > keep] = 0
    c = np.fft.ifft(F); return np.stack([c.real, c.imag], 1)


BTN_OUTLINE = {k: _btn_poly(v) for k, v in BTN_TRACE.items()}
za0, za1, yb0, yb1 = 58.0, 98.0, 11.0, 32.0


def _chaikin(P, n=4):
    P = np.asarray(P, float)
    for _ in range(n):
        Q = np.roll(P, -1, 0); P = np.stack([0.75 * P + 0.25 * Q, 0.25 * P + 0.75 * Q], 1).reshape(-1, 2)
    return P


def _btn_sd_grid(res=0.02, r_round=0.0):
    """signed distance (mm) to the button faces on a fine (z, y) grid; corners rounded by r_round."""
    from scipy.ndimage import distance_transform_edt
    nz, ny = int((za1 - za0) / res) + 1, int((yb1 - yb0) / res) + 1
    im = Image.new('L', (nz, ny), 0); dr = ImageDraw.Draw(im)
    for pts in BTN_OUTLINE.values():
        Q = np.asarray(pts, float)              # traced corners kept; rounding below
        dr.polygon([((z - za0) / res, (y - yb0) / res) for z, y in Q], fill=255)
    m = np.asarray(im) > 127                                  # rows = y, cols = z
    sd = (distance_transform_edt(~m) - distance_transform_edt(m)) * res
    return sd + 0.18                                          # traced line = gap centre; face edge 0.18 mm inside


_SD = _btn_sd_grid()


def pill_sd(A, Bv):
    """signed distance (mm, negative inside) to the nearest side-button face."""
    from scipy.ndimage import map_coordinates
    return map_coordinates(_SD, [(np.asarray(Bv) - yb0) / 0.02, (np.asarray(A) - za0) / 0.02], order=1, mode='nearest')


def btn_disp(A, Bv):
    s = pill_sd(A, Bv)
    t = np.clip(-s / 0.45, 0, 1); face = 0.85 * t * t * (3 - 2 * t)      # face 0.85 mm proud, 0.45 mm rounded edge
    face = face + 0.3 * np.sqrt(np.clip(-s / 2.2, 0, 1))                   # slightly crowned face (highlight on top)
    return face                                       # the gap itself is the near-black texture ring (a sunk gap
                                                      # would drop under the shell and vanish)


btn = surface_patch(side_proj, za0, za1, yb0, yb1, step=0.12, offset=0.1, disp=btn_disp, flip_v=True)
nb = 512
AA, BB = np.meshgrid(np.linspace(za0, za1, nb * 4), np.linspace(yb1, yb0, int(nb * 4 * (yb1 - yb0) / (za1 - za0))))
sd = pill_sd(AA, BB)
alpha = (sd < 0.85).astype(np.uint8) * 255                              # face + gap + a thin halo
# near-black gap as in the close-up: thin along the top edge, about twice as wide along the lower edge where
# the raised button shades it (outward normal of the outline pointing down = image rows going down)
from scipy.ndimage import gaussian_filter
sds = gaussian_filter(sd, 6); gy = np.gradient(sds, axis=0); gz = np.gradient(sds, axis=1); down = np.clip(gy / (np.hypot(gy, gz) + 1e-9), 0, 1)
gw = 0.17 + 0.22 * down
gap = np.clip(1 - np.abs(sd - gw) / gw, 0, 1) ** 0.6
col = (255 - 238 * gap).astype(np.uint8)
btn_tex = Image.merge('RGBA', [Image.fromarray(col)] * 3 + [Image.fromarray(alpha)]).resize((nb * 4 // 2, AA.shape[0] // 2), Image.LANCZOS)
# keep only the triangles the alpha mask shows (buttons + gap + halo): the rest of the 0.12 mm grid is invisible
# and was ~45 % of the whole file (a phone downloads it over LTE)
def crop_patch(m, keep_v):
    Pm, Nm, Um, Im = m.arrays()
    tri = Im[np.any(keep_v[Im], axis=1)]
    idx = np.unique(tri); rm = -np.ones(len(Pm), int); rm[idx] = np.arange(len(idx))
    out = Mesh(); out.add(Pm[idx], Nm[idx], rm[tri], Um[idx]); return out


_Pb, _Nb, _Ub, _Ib = btn.arrays()
btn = crop_patch(btn, pill_sd(za0 + _Ub[:, 0] * (za1 - za0), yb1 - _Ub[:, 1] * (yb1 - yb0)) < 1.0)
meshes['Side buttons'] = (btn, 'buttons')

# ---------------- "SUPERLIGHT" on the right side (-x), z 17.5..46 ----------------
sproj = Projector(P, N, 'side-x', nmin=0.3)
tm = text_mask('SUPERLIGHT', cap_px=160, spacing=0.12)
tz0, tz1, ty0, ty1 = 23.0, 51.5, 13.2, 17.6
txt = surface_patch(sproj, tz0, tz1, ty0, ty1, step=0.2, offset=0.12, flip_v=True)
canvas = Image.new('L', (1200, int(1200 * (ty1 - ty0) / (tz1 - tz0))), 0)
tm2 = tm.resize((int(canvas.width * 0.98), int(canvas.width * 0.98 * tm.height / tm.width)), Image.LANCZOS)
canvas.paste(tm2, ((canvas.width - tm2.width) // 2, (canvas.height - tm2.height) // 2))
txt_tex = Image.merge('RGBA', [Image.new('L', canvas.size, 172)] * 3 + [canvas])
meshes['Side print'] = (txt, 'print')

# ---------------- USB-C port on the front face ----------------
fproj = Projector(P, N, 'front', nmin=0.35)
ux0, ux1, uy0, uy1 = -12.0, 12.0, 1.6, YLIP - 0.7
usb = surface_patch(fproj, ux0, ux1, uy0, uy1, step=0.25, offset=0.1, flip_u=True, flip_v=True)
ui = Image.new('RGBA', (1600, int(1600 * (uy1 - uy0) / (ux1 - ux0))), (0, 0, 0, 0)); ud = ImageDraw.Draw(ui)
sc = 1600 / (ux1 - ux0)
def ur(wm, hm, r, fill, cyy=6.4):
    cx, cy = 800, (uy1 - cyy) * sc
    ud.rounded_rectangle([cx - wm / 2 * sc, cy - hm / 2 * sc, cx + wm / 2 * sc, cy + hm / 2 * sc], radius=r * sc, fill=fill)
ur(16.0, 6.4, 2.2, (214, 214, 216, 255))      # recessed front panel (slightly shaded)
ur(11.0, 4.6, 2.3, (200, 200, 202, 255))      # port surround
ur(9.4, 3.5, 1.75, (12, 12, 14, 255))         # port opening
ur(6.4, 0.75, 0.37, (70, 70, 74, 255))        # tongue
meshes['USB-C'] = (usb, 'usb')

# ---------------- scroll wheel ----------------
tproj = Projector(P, N, 'top', nmin=0.3)
ys, _ = tproj(np.array([0.0]), np.array([100.6]))
WR, WW = 10.2, 7.0
wcy = ys[0, 1] + 3.8 - WR
tire = Mesh()
phi = np.linspace(0, 2 * np.pi, 401)[:-1]
rings_w = []
for t in np.linspace(-1, 1, 21):
    # two staggered rows of rectangular tread blocks with a centre groove (wheel close-up)
    ph0 = 0.0 if t < 0 else np.pi
    blk = np.clip((np.cos(phi * 40 + ph0) - 0.05) * 6, 0, 1) * np.clip((abs(t) - 0.08) * 12, 0, 1)
    rad = WR - 1.4 * abs(t) ** 4 + 0.38 * blk * (1 - abs(t) ** 6)
    rings_w.append(np.stack([np.cos(phi) * rad, np.sin(phi) * rad, np.full_like(phi, t * WW / 2)], 1))
strip(tire, rings_w, np.array([0, 0, 0.0]))
for sgn in (-1, 1):
    cap(tire, rr_ring(8.4, 8.4, 8.4, sgn * (WW / 2 + 0.05), k=24), sgn)
transform(tire, TO_POS_X, np.array([0, wcy, 100.6]))
P_t, N_t, U_t, I_t = tire.arrays()
side_disc = np.abs(N_t[:, 0]) > 0.9
tread, hub = Mesh(), Mesh()
keep = lambda m: np.all(m[I_t], axis=1)
for msk, mesh in ((~side_disc, tread), (side_disc, hub)):
    tri = I_t[keep(msk)]
    idx = np.unique(tri); remap = -np.ones(len(P_t), int); remap[idx] = np.arange(len(idx))
    mesh.add(P_t[idx], N_t[idx], remap[tri])
meshes['Wheel tire'] = (tread, 'rubber')
meshes['Wheel hub'] = (hub, 'hub')

# ---------------- main-button parting lines (3D ribbons on the surface) ----------------
# Loop around the two main buttons: rear seam across the top (top view y 231 px -> z 69.1), down each
# side (top view x = 26.6 mm), into the lip at YLIP and across the front face; plus the centre split.
P, N, _, _ = body.arrays(); N = N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-9)
ptop = Projector(P, N, 'top', nmin=0.12)
XS, RC = 27.2, 2.0                             # top view: side seams at x 31 / 157.5 px, corner r ~4.5 px
nr, nt = rings.shape[0], rings.shape[1]
NR = N[:nr * nt].reshape(nr, nt, 3)


def on_top(xz):
    xz = np.asarray(xz, float); Q, Nq = ptop(xz[:, 0], xz[:, 1]); return Q, Nq


def lip_curve(zmin):
    """level curve y = YLIP on the body, front part (z > zmin), ordered from +x round the front to -x"""
    pts, nrm, ang = [], [], []
    for j in range(nt):
        ys = rings[:, j, 1]
        for i in range(nr - 1):
            if ys[i] >= YLIP > ys[i + 1]:
                t = (ys[i] - YLIP) / (ys[i] - ys[i + 1])
                q = rings[i, j] + (rings[i + 1, j] - rings[i, j]) * t
                if q[2] > zmin:
                    nv = NR[i, j] + (NR[i + 1, j] - NR[i, j]) * t
                    pts.append(q); nrm.append(nv); ang.append(math.atan2(q[0], q[2] - ZC))
                break
    o = np.argsort(ang)[::-1]                 # +x side first
    return np.array(pts)[o], np.array(nrm)[o]


def side_seam(sgn, z0, y0, z1, n=60):
    proj = Projector(P, N, 'side+x' if sgn > 0 else 'side-x', nmin=0.2)
    zz = np.linspace(z0, z1, n); u = (zz - z0) / (z1 - z0)
    # side seam heights back-projected from 'Left side (angled)' through its fitted camera (seamsolve.py):
    # (85.5, 26.5), (97.5, 23.5), (112, 15.5) -> it runs ~3 mm above the side buttons, parallel to them
    yy = PchipInterpolator([z0, 85.5, 97.5, 112.0, z1], [y0, 26.5, 23.5, 15.5, YLIP])(zz)
    return proj(zz, yy)


ZF = 118.0                                    # where the side seam meets the lip (front corner)
loop_P, loop_N = [], []
c0, n0 = on_top([[XS, ZS + RC]])              # start: +x end of the rear seam corner
sP, sN = side_seam(1, ZS + RC, c0[0, 1], ZF)
lP, lN = lip_curve(ZF)
mP, mN = side_seam(-1, ZS + RC, on_top([[-XS, ZS + RC]])[0][0, 1], ZF)
arc = lambda sg, rev: [(sg * (XS - RC + RC * math.cos(a)), ZS + RC - RC * math.sin(a)) for a in (np.linspace(0, math.pi / 2, 12)[::-1] if rev else np.linspace(0, math.pi / 2, 12))]
rear = [*arc(-1, False)[::-1], *[(x, ZS) for x in np.linspace(-(XS - RC), XS - RC, 60)], *arc(1, True)[::-1]]
rP, rN = on_top(rear)
loop_P = np.vstack([sP, lP, mP[::-1], rP]); loop_N = np.vstack([sN, lN, mN[::-1], rN])


def smooth_on_body(Pl, sig_fn, step=0.25):
    """Closed polyline -> even spacing, Gaussian smoothing with a per-point sigma (mm of arc), snapped back
    onto the body (nearest shell vertex + its tangent plane). The 'Left/Right buttons (detail)' close-ups show
    the side seam rolling into the front lip as ONE smooth curve, not the corner where two curves meet."""
    from scipy.spatial import cKDTree
    Q = np.vstack([Pl, Pl[:1]]); dl = np.r_[0, np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))]
    t = np.arange(0, dl[-1], step); C = np.stack([np.interp(t, dl, Q[:, k]) for k in range(3)], 1); n = len(C)
    sig = sig_fn(C); out = np.empty_like(C); idx = np.arange(n)
    for i in range(n):
        k = int(3 * sig[i] / step) + 1; j = (idx[:2 * k + 1] - k + i) % n
        wgt = np.exp(-0.5 * ((idx[:2 * k + 1] - k) * step / sig[i]) ** 2); out[i] = (C[j] * wgt[:, None]).sum(0) / wgt.sum()
    ok = ~((P[:, 2] > 105) & (P[:, 1] < YLIP - 0.2))          # never snap onto the recessed chin
    Pk, Nk = P[ok], N[ok]; tree = cKDTree(Pk); _, nn = tree.query(out); nv = Nk[nn]
    out = out - nv * ((out - Pk[nn]) * nv).sum(1)[:, None]
    # nearest-vertex normals jump where the lip runs along the overhang edge (front face vs deck): smooth them
    # along the curve (~2 mm), or the strips offset along N x T jump sideways (a visible notch in the gap)
    from scipy.ndimage import gaussian_filter1d
    nv = gaussian_filter1d(nv, 2.0 / step, axis=0, mode='wrap'); nv /= np.linalg.norm(nv, axis=1, keepdims=True)
    return out, nv


# big radius where the side seam rolls into the lip (front corners), the measured 2 mm corners at the rear
loop_P, loop_N = smooth_on_body(loop_P, lambda C: np.where(C[:, 2] > 100, 0.6 + 4.5 * np.clip((C[:, 2] - 100) / 10, 0, 1), 0.6))
lip_sel = loop_P[:, 2] > 112
lP, lN = loop_P[lip_sel], loop_N[lip_sel]


def _frame(Pp, Nn):
    Pp = np.asarray(Pp, float); Nn = np.asarray(Nn, float); Nn = Nn / (np.linalg.norm(Nn, axis=1, keepdims=True) + 1e-12)
    T = np.gradient(Pp, axis=0); T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
    B = np.cross(Nn, T); B /= np.linalg.norm(B, axis=1, keepdims=True) + 1e-12
    return Pp, Nn, B


def _strip(Pp, Nn, B, o0, o1, n0, n1, lift, k=4):
    """strip between offsets o0..o1 (mm along B) whose normals turn from n0 to n1 (angles, rad, towards -B)."""
    rows, nrm = [], []
    o0 = np.broadcast_to(np.asarray(o0, float), (len(Pp), 1)) if np.ndim(o0) else o0
    o1 = np.broadcast_to(np.asarray(o1, float), (len(Pp), 1)) if np.ndim(o1) else o1
    for t in np.linspace(0, 1, k):
        o = o0 + (o1 - o0) * t; a = n0 + (n1 - n0) * t
        rows.append(Pp + B * o + Nn * lift); nn = Nn * np.cos(a) - B * np.sin(a); nrm.append(nn)
    V = np.vstack(rows); NN = np.vstack(nrm); n = len(Pp); I = []
    for r in range(k - 1):
        for i in range(n - 1):
            a0 = r * n + i; I += [(a0, a0 + 1, a0 + n + 1), (a0, a0 + n + 1, a0 + n)]
    m = Mesh(); m.add(V, NN, fix_winding(V, NN, np.array(I))); return m


def parting(Pp, Nn, gap, both=False, centre=np.array([0.0, 32.0, 100.0]), bev=0.6, bev_body=0.35, extra=0.0):
    """A main-button border as the close-ups show it: a near-black gap, the button's rounded edge rolling
    down into it (a strip whose normals tilt ~65 deg towards the gap -> the bright edge line) and a smaller
    rounded edge on the shell side. B is flipped per point so +B points into the button."""
    Pp, Nn, B = _frame(Pp, Nn)
    if not both:
        B = B * np.sign(((centre - Pp) * B).sum(1))[:, None]
    ex = np.broadcast_to(np.asarray(extra, float), (len(Pp),))[:, None]   # gap widened towards the shell
    gapm = _strip(Pp, Nn, B, -gap / 2 - ex, gap / 2, 0, 0, 0.075, k=2)
    edge = _strip(Pp, Nn, B, gap / 2 + bev, gap / 2, 0.0, 1.15, 0.085)
    other = (_strip(Pp, Nn, -B, gap / 2 + bev, gap / 2, 0.0, 1.15, 0.085) if both else
             _strip(Pp, Nn, -B, gap / 2 + ex + bev_body, gap / 2 + ex, 0.0, 0.8, 0.08))
    edge.merge(other)
    return gapm, edge


# widths read off the top view (rear seam / centre split ~1.3 px = 0.55 mm) and the 'Left / Right buttons
# (detail)' close-ups (the front lip gap is the widest, ~1.3 mm, a deep black band under the overhanging buttons)
# the gap opens up towards the front: ~1.6 mm (incl. the 0.5 mm line) under the overhanging lip, rolling
# smoothly into the 0.5 mm side seam ('Left / Right buttons (detail)')
seams, bevels = parting(loop_P, loop_N, 0.5, extra=1.1 * np.clip((loop_P[:, 2] - 106.0) / 12.0, 0, 1) ** 1.5)
# centre split: along the top from the rear seam to the front face, then down the front to the lip
c0 = rings[:, 0]; cn = NR[:, 0]                 # theta = 0 column: x = 0, from the pole to the front
kc = (c0[:, 2] >= ZS) & (c0[:, 1] >= YLIP)
g3, b3 = parting(c0[kc], cn[kc], 0.5, both=True); seams.merge(g3); bevels.merge(b3)
meshes['Button edges'] = (bevels, 'bevel')
meshes['Button seams'] = (seams, 'seam')

# ---------------- materials ----------------
MAT = {
    'shell':   dict(c=[0.86, 0.86, 0.85], m=0.0, r=0.48, tex=0, cc=0.25, cc_r=0.35),
    'bottom':  dict(c=[1, 1, 1], m=0.0, r=0.6, tex=1),
    'buttons': dict(c=[0.86, 0.86, 0.85], m=0.0, r=0.42, tex=2, mask=True, cc=0.25, cc_r=0.3),
    'print':   dict(c=[1, 1, 1], m=0.0, r=0.5, tex=3, mask=True),
    'usb':     dict(c=[1, 1, 1], m=0.2, r=0.4, tex=4, mask=True),
    'rubber':  dict(c=[0.02, 0.02, 0.022], m=0.0, r=0.75),
    'seam':    dict(c=[0.012, 0.012, 0.014], m=0.0, r=0.9),
    'bevel':   dict(c=[0.86, 0.86, 0.85], m=0.0, r=0.3, cc=0.4, cc_r=0.2),
    'hub':     dict(c=[0.62, 0.62, 0.62], m=0.1, r=0.35),
}
top_img.save('dbg_top.png'); bot_img.save('dbg_bot.png'); btn_tex.save('dbg_btn.png')
write_glb(OUT, meshes, MAT, [top_img, bot_img, btn_tex, txt_tex, ui], root_name='PRO X SUPERLIGHT X3')
