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
sys.path.insert(0, os.path.join(HERE, '..', '..', 'scripts'))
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
th, R = polar_outline(z, w, ZC, n=480)
# R is NOT smoothed: the rim must sit exactly on w(z) (smooth w instead), or the vertical-tangent
# dome jumps by millimetres near the edge


# centre-line height from the sheet's side profile ("Back edge" panel, x 663..857, y 1071..1140 px;
# rear on the left, peak at ~55 %, front lip ~39 %, heel ~25 % of the 40 mm height)
side_m = sheet[1045:1170, 655:860] > 70
ps, ph = profile_from_mask(side_m)
ph = savgol_filter(ph, 21, 3)
def Hlong(zz):
    """profile height; the heel is rounded off over the last 9 mm so the rear has no vertical face"""
    h = HMAX * np.interp(zz / L, ps, ph)
    k = np.clip(zz / 9.0, 0, 1)
    return HW + (h - HW) * np.sqrt(1 - (1 - k) ** 2)
HW, P_X, Q_X = 4.0, 3.0, 2.2                  # wall height, cross-section exponents (back view)


def hfun(x, zz):
    t = np.clip(np.abs(x) / np.maximum(halfw(zz), 1e-6), 0, 1)
    return HW + (np.maximum(Hlong(zz), HW) - HW) * (1 - t ** P_X) ** (1 / Q_X)


body, rings, bottom_ring = height_body(th, R, ZC, hfun, HW, fillet=3.0, n_dome=72)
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
# side seams: straight x = 26.6..27.5 (top view y 140..230 px), kept >=1.6 mm inside the outline
side = [(min(26.6 + (zz - ZS) * 0.02, halfw(zz) - 1.6), zz) for zz in np.linspace(ZS + 3.3, 110.0, 40)]   # stops before the front rounding (else it smears down the steep face)
for sgn in (1, -1):
    pts = [(sgn * x, zz) for x, zz in side[::-1]]
    pts += [(sgn * (side[0][0] - 3.3 + 3.3 * math.cos(a)), ZS + 3.3 - 3.3 * math.sin(a)) for a in np.linspace(0, math.pi / 2, 10)]
    pts += [(0, ZS)]
    top_tex.line(pts, SEAM, 0.36)
top_tex.line([(0, ZS), (0, 123.6)], SEAM, 0.36)   # stops before the near-vertical front face                       # centre split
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
bot.poly(offset_poly(5.6, 5.4, 116.0), (60, 60, 62, 255))           # parting line around the base plate
bot.poly(offset_poly(6.0, 5.8, 115.4), (22, 22, 24, 255))           # black base plate (white rim visible ~4.5 mm from below incl. the 3 mm fillet; plate ends z 115.4)
foot = Image.new('L', bot.im.size, 0); fd = ImageDraw.Draw(foot)
fd.polygon([bot.px(x, t) for x, t in offset_poly(6.6, 6.4, 34.0)], fill=255)
fd.polygon([bot.px(x, t) for x, t in offset_poly(15.5, 15.3, 40.0)], fill=0)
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
BTN = [(79.0, 18.5), (59.5, 18.5)]          # (centre z, length) from the Left view: z 70..88 and 50..68
BY, BH, TILT = 24.0, 5.0, -0.10               # centre height, pill height, dy/dz (rear end higher, 'Side buttons' close-up)
za0, za1, yb0, yb1 = 47.0, 91.0, 18.5, 29.5


def pill_sd(A, Bv):
    """signed distance (mm, negative inside) to the nearest side button pill."""
    best = np.full(A.shape, 1e9)
    for cz, ln in BTN:
        r = BH / 2; hx = ln / 2 - r
        dx = np.maximum(np.abs(A - cz) - hx, 0); dy = Bv - (BY + TILT * (A - cz))
        best = np.minimum(best, np.sqrt(dx ** 2 + dy ** 2) - r)
    return best


def btn_disp(A, Bv):
    s = pill_sd(A, Bv)
    return 1.1 * np.clip(-s / 1.3, 0, 1) ** 0.6           # 1.1 mm proud, rounded edge


btn = surface_patch(side_proj, za0, za1, yb0, yb1, step=0.22, offset=0.06, disp=btn_disp, flip_v=True)
nb = 512
AA, BB = np.meshgrid(np.linspace(za0, za1, nb * 4), np.linspace(yb1, yb0, int(nb * 4 * (yb1 - yb0) / (za1 - za0))))
sd = pill_sd(AA, BB)
alpha = (sd < 0.32).astype(np.uint8) * 255
col = np.where(np.abs(sd - 0.12) < 0.14, 95, 255).astype(np.uint8)     # thin dark gap around each pill
btn_tex = Image.merge('RGBA', [Image.fromarray(col)] * 3 + [Image.fromarray(alpha)]).resize((nb * 4 // 2, AA.shape[0] // 2), Image.LANCZOS)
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
ux0, ux1, uy0, uy1 = -20.0, 20.0, 3.0, 17.0
usb = surface_patch(fproj, ux0, ux1, uy0, uy1, step=0.25, offset=0.1, flip_u=True, flip_v=True)
ui = Image.new('RGBA', (2000, 700), (0, 0, 0, 0)); ud = ImageDraw.Draw(ui)
sc = 2000 / (ux1 - ux0)
def ur(wm, hm, r, fill, cyy=8.0):
    cx, cy = 1000, (uy1 - cyy) * sc
    ud.rounded_rectangle([cx - wm / 2 * sc, cy - hm / 2 * sc, cx + wm / 2 * sc, cy + hm / 2 * sc], radius=r * sc, fill=fill)
ud.rounded_rectangle([1000 - 17 * sc, (uy1 - 14.9) * sc, 1000 + 17 * sc, (uy1 - 14.5) * sc], radius=0.2 * sc, fill=(110, 110, 112, 255))  # buttons' lower gap
ur(16.0, 6.4, 2.2, (214, 214, 216, 255))      # recessed front panel (slightly shaded)
ud.rectangle([1000 - 0.18 * sc, 0, 1000 + 0.18 * sc, (uy1 - 14.7) * sc], fill=(120, 120, 122, 255))   # centre split on the button fronts
ur(11.0, 4.6, 2.3, (200, 200, 202, 255))      # port surround
ur(9.4, 3.5, 1.75, (12, 12, 14, 255))         # port opening
ur(6.4, 0.75, 0.37, (70, 70, 74, 255))        # tongue
meshes['USB-C'] = (usb, 'usb')

# ---------------- scroll wheel ----------------
tproj = Projector(P, N, 'top', nmin=0.3)
ys, _ = tproj(np.array([0.0]), np.array([100.6]))
WR, WW = 10.2, 7.0
wcy = ys[0, 1] + 2.8 - WR
tire = Mesh()
phi = np.linspace(0, 2 * np.pi, 545)[:-1]
rings_w = []
for t in np.linspace(-1, 1, 21):
    # two staggered rows of rectangular tread blocks with a centre groove (wheel close-up)
    ph0 = 0.0 if t < 0 else np.pi
    blk = np.clip((np.cos(phi * 34 + ph0) - 0.05) * 6, 0, 1) * np.clip((abs(t) - 0.08) * 12, 0, 1)
    rad = WR - 1.4 * abs(t) ** 4 + 0.65 * blk * (1 - abs(t) ** 6)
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

# ---------------- materials ----------------
MAT = {
    'shell':   dict(c=[0.86, 0.86, 0.85], m=0.0, r=0.48, tex=0, cc=0.25, cc_r=0.35),
    'bottom':  dict(c=[1, 1, 1], m=0.0, r=0.6, tex=1),
    'buttons': dict(c=[0.86, 0.86, 0.85], m=0.0, r=0.42, tex=2, mask=True, cc=0.25, cc_r=0.3),
    'print':   dict(c=[1, 1, 1], m=0.0, r=0.5, tex=3, mask=True),
    'usb':     dict(c=[1, 1, 1], m=0.2, r=0.4, tex=4, mask=True),
    'rubber':  dict(c=[0.02, 0.02, 0.022], m=0.0, r=0.75),
    'hub':     dict(c=[0.62, 0.62, 0.62], m=0.1, r=0.35),
}
write_glb(OUT, meshes, MAT, [top_img, bot_img, btn_tex, txt_tex, ui], root_name='PRO X SUPERLIGHT X3')
