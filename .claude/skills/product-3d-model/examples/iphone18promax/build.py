"""iPhone 18 Pro Max (blue) — built from the owner's 6-view sheet (1536x1024).

Outer size assumed from iPhone 17 Pro Max (163.4 x 78.0 x 8.75 mm): the sheet is a stylised
render (its phone is ~11% wider than real), so X positions use 78.0/320 = 0.2438 mm/px and
Y positions 163.4/604 = 0.2705 mm/px, measured from the back view (body x 616..935, y 21..625).
"""
import os, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', 'scripts'))
from glbkit import *          # noqa: E402,F403
from svg_mask import rasterise  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else 'iphone18promax.glb'

# Apple logo: Simple Icons "apple" path (CC0), 24x24 viewBox
APPLE = ("M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 "
         "1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 "
         "3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559"
         "-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052"
         "-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701")

# ---------------- body (mm, Y up, screen faces +Z) ----------------
# ---------------- body (mm, Y up, screen faces +Z) ----------------
W, H, T = 78.0, 163.4, 8.75
hw, hh, ht = W / 2, H / 2, T / 2
R = 11.5          # corner radius: fitted 45 px on the back view
meshes = {}

frame = Mesh()    # brushed side band (normal map lines run around the perimeter)
rounded_slab(frame, hw, hh, R, -ht + 0.25, ht - 0.25, 1.0, 1.0, steps=12)
meshes['Frame'] = (frame, 'frame')


def annulus(mesh, r_out, r_in, z, up, cx=0.0, cy=0.0, ho=None, hi=None):
    """Flat ring between two rounded rects (polished chamfer lips, button gaps)."""
    ho = ho or (hw - (R - r_out), hh - (R - r_out))
    a = rr_ring(ho[0], ho[1], r_out, z, cx, cy); b = rr_ring(hi[0], hi[1], r_in, z, cx, cy)
    strip(mesh, [a, b], np.array([cx, cy, z - up * 10.0]))


# polished chamfer lips where the frame meets the front / back glass (the bright edge lines)
lips = Mesh()
FG = 1.1   # metal visible around the front glass (3 px on the 2nd sheet)
for zz, up, inset in ((ht - 0.24, 1, FG + 0.02), (-ht + 0.24, -1, 0.62)):
    a = rr_ring(hw - 0.08, hh - 0.08, R - 0.08, zz); b = rr_ring(hw - inset, hh - inset, R - inset, zz + up * 0.06)
    strip(lips, [a, b], np.array([0, 0, zz - up * 10.0]))
meshes['Polished lips'] = (lips, 'lip_blue')   # front view shows light-blue metal, not silver

front = Mesh()
rounded_slab(front, hw - FG, hh - FG, R - FG, ht - 0.6, ht + 0.12, 0.05, 0.45, steps=8)
meshes['Front glass'] = (front, 'black_glass')

sw, sh, sr, sz = hw - 3.3, hh - 3.45, R - 3.0, ht + 0.24   # 1.1 mm metal + 2.2 mm black, as on the sheet
scr = Mesh()
cap(scr, rr_ring(sw, sh, sr, sz, k=24), 1,
    uvfn=lambda P: np.stack([(P[:, 0] + sw) / (2 * sw), 1 - (P[:, 1] + sh) / (2 * sh)], 1))
meshes['Display'] = (scr, 'screen')

back = Mesh()      # matte (frosted) glass
rounded_slab(back, hw - 0.6, hh - 0.6, R - 0.6, -ht - 0.12, -ht + 0.6, 0.5, 0.05, steps=8)
meshes['Back glass'] = (back, 'back_glass')

logo = Mesh()
decal(logo, 0.3, -3.1, 18.2, 22.4, -ht - 0.24, facing=-1)   # 2nd sheet x 350..398, y 212..271 px
meshes['Logo'] = (logo, 'logo')

# ---------------- camera plateau: full-width bar, back view x 633..917, y 35..192 px ----------------
pcx, pcy, pw, ph, pr = -0.8, 58.9, 34.8, 19.7, 8.0   # owner's camera close-up (341x191 px, 0.2364 mm/px): x 20..322, y 10..181 px
plate = Mesh()
PEW, PEH = 2.2, 1.6   # wide soft pillow bevel (7 px on the 2nd sheet): glossy, catches a bright rim highlight
rounded_slab(plate, pw, ph, pr, -ht - 1.9, -ht - 0.05, (PEW, PEH), 0.12, steps=16, cx=pcx, cy=pcy, caps=(False, False))
meshes['Camera plateau rim'] = (plate, 'plateau_rim')
plate_top = Mesh()
cap(plate_top, rr_ring(pw - PEW, ph - PEW, pr - PEW, -ht - 1.9, pcx, pcy), -1)
meshes['Camera plateau'] = (plate_top, 'plateau')
zb = -ht - 1.9  # plateau surface
skirt = Mesh()   # soft contact shadow on the back glass around the plateau base
strip(skirt, [rr_ring(pw - 0.1, ph - 0.1, pr - 0.1, -ht - 0.18, pcx, pcy), rr_ring(pw + 1.8, ph + 1.8, pr + 1.8, -ht - 0.18, pcx, pcy)],
      np.array([pcx, pcy, 10.0]))
meshes['Plateau shadow'] = (skirt, 'ao')
groove = Mesh()  # thin dark line where the plateau meets the back glass
strip(groove, [rr_ring(pw - 0.05, ph - 0.05, pr - 0.05, -ht - 0.2, pcx, pcy), rr_ring(pw + 0.12, ph + 0.12, pr + 0.12, -ht - 0.2, pcx, pcy)],
      np.array([pcx, pcy, 10.0]))
meshes['Plateau groove'] = (groove, 'groove')

# lenses: stacked rings as in the "Kamera linzalari" / "Kamera bo'rtmasi" close-ups
L_ring, L_step, L_black, L_grey, L_barrel, L_coat, L_center, L_glass = (Mesh() for _ in range(8))
for (cx, cy) in [(22.6, 68.0), (3.8, 59.4), (22.6, 49.4)]:
    # outer ring r 8.5 (36 px): thin bright polished band ~0.8 mm, then black glass
    lathe(L_ring, [(8.5, zb + 0.05), (8.5, zb - 1.05), (8.42, zb - 1.38), (8.25, zb - 1.56), (8.0, zb - 1.64),
                   (7.75, zb - 1.64), (7.6, zb - 1.58)], cx, cy, segs=128)
    lathe(L_step, [(7.6, zb - 1.58), (7.5, zb - 1.42), (7.4, zb - 1.36)], cx, cy, segs=128)
    lathe(L_black, [(7.4, zb - 1.36), (6.9, zb - 1.3), (6.45, zb - 1.24)], cx, cy, segs=128)
    lathe(L_grey, [(6.45, zb - 1.24), (6.2, zb - 1.2), (5.85, zb - 1.12)], cx, cy, segs=128)
    lathe(L_black, [(5.85, zb - 1.12), (4.8, zb - 0.98), (3.2, zb - 0.84), (2.25, zb - 0.78)], cx, cy, segs=128)
    lathe(L_barrel, [(2.25, zb - 0.78), (2.12, zb - 0.7), (2.0, zb - 0.66)], cx, cy, segs=96)
    lathe(L_coat, [(2.0, zb - 0.66), (1.6, zb - 0.76), (1.0, zb - 0.83), (0.7, zb - 0.86)], cx, cy, segs=96)
    lathe(L_center, [(0.7, zb - 0.86), (0.4, zb - 0.92), (0.01, zb - 0.94)], cx, cy, segs=64)
    lathe(L_glass, [(7.45, zb - 1.38), (5.0, zb - 1.47), (2.0, zb - 1.51), (0.01, zb - 1.52)], cx, cy, segs=128)
meshes['Lens rings'] = (L_ring, 'polished')
lens_ao = Mesh()
for (cx, cy) in [(22.6, 68.0), (3.8, 59.4), (22.6, 49.4)]:
    lathe(lens_ao, [(8.4, zb - 0.05), (10.0, zb - 0.05)], cx, cy, segs=128)
meshes['Lens shadows'] = (lens_ao, 'ao')
meshes['Lens ring step'] = (L_step, 'dark_metal')
meshes['Lens black glass'] = (L_black, 'lens_black')
meshes['Lens inner ring'] = (L_grey, 'lens_grey')
meshes['Lens barrel'] = (L_barrel, 'dark_metal')
meshes['Lens element'] = (L_coat, 'lens_coat')
meshes['Lens centre'] = (L_center, 'lens_center')
meshes['Lens sapphire'] = (L_glass, 'sapphire')

# flash: frosted diffuser with a warm LED in the middle; LiDAR: glossy black glass
fx, fy = -24.2, 69.9
flash_rim = Mesh()
lathe(flash_rim, [(3.45, zb + 0.02), (3.45, zb - 0.22), (3.35, zb - 0.3), (3.1, zb - 0.3)], fx, fy, segs=96)
meshes['Flash rim'] = (flash_rim, 'polished')
FR = 3.1
flash = Mesh()
cap(flash, rr_ring(FR, FR, FR, zb - 0.28, fx, fy, k=24), -1,
    uvfn=lambda P: np.stack([(fx - P[:, 0]) / (2 * FR) + 0.5, (fy - P[:, 1]) / (2 * FR) + 0.5], 1))
meshes['Flash diffuser'] = (flash, 'flash')
flash_cover = Mesh()
lathe(flash_cover, [(3.2, zb - 0.3), (2.0, zb - 0.36), (0.01, zb - 0.38)], fx, fy, segs=96)
meshes['Flash cover'] = (flash_cover, 'clear')
lidar = Mesh()
lathe(lidar, [(3.6, zb + 0.02), (3.6, zb - 0.18), (3.4, zb - 0.28), (0.01, zb - 0.31)], -24.3, 48.4)
meshes['LiDAR'] = (lidar, 'lidar')
mic = Mesh()
cap(mic, rr_ring(0.3, 0.3, 0.3, zb - 0.05, -24.2, 59.4, k=8), -1)
meshes['Mic hole'] = (mic, 'hole')
mic_rim = Mesh()   # small polished ring around the mic, as in the close-up
lathe(mic_rim, [(0.62, zb - 0.02), (0.55, zb - 0.06), (0.3, zb - 0.06)], -24.2, 59.4, segs=32)
meshes['Mic rim'] = (mic_rim, 'polished')

# ---------------- side buttons with a dark gap line around each ----------------
gaps, btn_ao, btn_lips, sim_gap = Mesh(), Mesh(), Mesh(), Mesh()


def side_button(name, side, y0, y1, h=2.6, d=0.8):
    L = (y1 - y0) / 2
    m = Mesh()
    rounded_slab(m, h / 2, L, h / 2 - 0.05, -0.25, d - 0.25, 0.05, 0.38, steps=6)   # base sunk into the pocket
    M, t = (TO_NEG_X if side < 0 else TO_POS_X), np.array([side * (hw - 0.2), (y0 + y1) / 2, 0])
    transform(m, M, t)
    meshes[name] = (m, 'frame_btn')
    lip = Mesh()   # bright polished edge on the button face (the highlight ring in the close-up)
    strip(lip, [rr_ring(h / 2 - 0.12, L - 0.12, h / 2 - 0.17, d - 0.27, k=10), rr_ring(h / 2 - 0.42, L - 0.42, h / 2 - 0.47, d - 0.25, k=10)],
          np.array([0, 0, -10.0]))
    transform(lip, M, t)
    btn_lips.merge(lip)
    pocket(M, side, h / 2, L, (y0 + y1) / 2)


def pocket(M, side, a, b, yc, soft=False):
    """Shallow recess around a button: dark gap ring + soft shadow skirt on the frame."""
    g = Mesh()
    strip(g, [rr_ring(a - 0.05, b - 0.05, a - 0.1, 0, k=10), rr_ring(a + 0.18, b + 0.18, a + 0.12, 0, k=10)],
          np.array([0, 0, -10.0]))
    transform(g, M, np.array([side * (hw + 0.04), yc, 0]))
    if soft:
        sim_gap.merge(g)
        return
    gaps.merge(g)
    sk = Mesh()
    strip(sk, [rr_ring(a + 0.16, b + 0.16, a + 0.1, 0, k=10), rr_ring(a + 0.55, b + 0.55, a + 0.47, 0, k=10)],
          np.array([0, 0, -10.0]))
    transform(sk, M, np.array([side * (hw + 0.03), yc, 0]))
    btn_ao.merge(sk)


side_button('Action button', -1, 46.1, 53.9)
side_button('Volume up', -1, 28.8, 41.2)
side_button('Volume down', -1, 13.3, 25.9)
side_button('Side button', 1, 12.5, 34.0)

# SIM tray (right side, y -12.9..7.9 on the side view): flush panel in a shallow pocket, a hole at each end
SY, SL = -2.5, 10.4
tray = Mesh()
rounded_slab(tray, 1.25, SL, 1.2, 0, 0.1, 0.02, 0.08, steps=5)
transform(tray, TO_POS_X, np.array([hw + 0.02, SY, 0]))
meshes['SIM tray'] = (tray, 'frame_btn')
pocket(TO_POS_X, 1, 1.25, SL, SY, soft=True)
meshes['SIM tray outline'] = (sim_gap, 'groove')
meshes['Button gaps'] = (gaps, 'gap')
meshes['Button shadows'] = (btn_ao, 'ao_btn')
meshes['Button lips'] = (btn_lips, 'polished')
pin = Mesh()
for yy in (SY + SL - 1.6, SY - SL + 1.6):
    cap(pin, rr_ring(0.32, 0.32, 0.32, 0, 0, yy, k=6), 1)
transform(pin, TO_POS_X, np.array([hw + 0.1, 0, 0]))
meshes['SIM pin hole'] = (pin, 'hole')

# antenna bands (side view lines at y 63.7 / -73.6 mm, top / bottom near the corners)
ant = Mesh()
band = ht - 1.35
for side in (-1, 1):
    for y in (72.4, -65.0):
        m = Mesh(); cap(m, rr_ring(band, 0.45, 0.01, 0, 0, y, k=1), 1)
        transform(m, TO_NEG_X if side < 0 else TO_POS_X, np.array([side * (hw + 0.02), 0, 0]))
        ant.merge(m)
for x in (-25.3, 25.3):
    for top in (False, True):
        m = Mesh(); cap(m, rr_ring(0.45, band, 0.01, 0, x, 0, k=1), 1 if top else -1)
        transform(m, SWAP_YZ, np.array([0, (hh + 0.02) if top else (-hh - 0.02), 0]))
        ant.merge(m)
meshes['Antenna bands'] = (ant, 'antenna')

# ---------------- top mic; bottom: 4 + 4 speaker holes, screws, USB-C (detail close-up) ----------------
topmic = Mesh()
cap(topmic, rr_ring(0.5, 0.5, 0.5, 0, -20.1, 0, k=8), 1)
transform(topmic, SWAP_YZ, np.array([0, hh + 0.05, 0]))
meshes['Top mic'] = (topmic, 'hole')
usb = Mesh()
UX = -1.7
cap(usb, rr_ring(4.7, 1.5, 1.45, 0, UX, 0, k=10), -1)
transform(usb, SWAP_YZ, np.array([0, -hh - 0.03, 0]))
meshes['USB-C port'] = (usb, 'hole')
usb_rim = Mesh()
a = rr_ring(5.0, 1.8, 1.75, 0, UX, 0, k=10); b = rr_ring(4.7, 1.5, 1.45, 0, UX, 0, k=10)
strip(usb_rim, [a, b], np.array([0, 0, 10.0]))
transform(usb_rim, SWAP_YZ, np.array([0, -hh - 0.02, 0]))
meshes['USB-C rim'] = (usb_rim, 'polished')
tongue = Mesh()
cap(tongue, rr_ring(3.3, 0.35, 0.3, 0, UX, 0, k=4), -1)
transform(tongue, SWAP_YZ, np.array([0, -hh - 0.05, 0]))
meshes['USB-C tongue'] = (tongue, 'port_inner')
holes, screws = Mesh(), Mesh()
for x in [-23.8, -21.0, -18.1, -15.3, 12.2, 15.1, 18.0, 20.9, 23.7]:
    cap(holes, rr_ring(0.7, 0.7, 0.7, 0, x, 0, k=8), -1)
for x in (-11.0, 7.6):
    cap(holes, rr_ring(0.22, 0.22, 0.22, 0.0, x, 0, k=4), -1)
    cap(screws, rr_ring(0.6, 0.6, 0.6, 0.0, x, 0, k=8), -1)
transform(holes, SWAP_YZ, np.array([0, -hh - 0.05, 0]))
transform(screws, SWAP_YZ, np.array([0, -hh - 0.03, 0]))
meshes['Speaker holes'] = (holes, 'hole')
meshes['Screws'] = (screws, 'screw')

# ---------------- materials (linear; colours calibrated with calibrate.py) ----------------
# textures: 0 screen, 1 logo mask, 2 brushed normal, 3 frost normal, 4 flash colour, 5 flash glow, 6 shadow gradient
MAT = {
    'frame':        dict(c=[0.5794, 0.7933, 1.0], m=0.3, r=0.33, normal=2, nscale=0.6, uvs=1.0, cc=0.5, cc_r=0.18),
    'frame_btn':    dict(c=[0.5794, 0.7933, 1.0], m=0.3, r=0.3, normal=2, nscale=0.4, uvs=1.0, cc=0.5, cc_r=0.15),
    'polished':     dict(c=[0.7, 0.8, 0.92], m=1.0, r=0.08),
    'black_glass':  dict(c=[0.006, 0.006, 0.007], m=0.0, r=0.04),
    'screen':       dict(c=[1, 1, 1], m=0.0, r=0.08, tex=0, emissive=True),
    'back_glass':   dict(c=[0.5932, 0.8073, 1.0], m=0.0, r=0.55, normal=3, nscale=0.35, uvs=2.0, cc=1.0, cc_r=0.18),
    'logo':         dict(c=[0.2978, 0.4429, 0.6387], m=0.0, r=0.2, tex=1, mask=True),
    'plateau':      dict(c=[0.5932, 0.8073, 1.0], m=0.0, r=0.3, normal=3, nscale=0.2, uvs=2.0, cc=1.0, cc_r=0.08),
    'lip_blue':     dict(c=[0.5, 0.72, 1.0], m=0.55, r=0.16, cc=0.6, cc_r=0.08),
    'plateau_rim':  dict(c=[0.7, 0.88, 1.0], m=0.0, r=0.15, cc=1.0, cc_r=0.04, ef=[0.06, 0.08, 0.1]),
    'groove':       dict(c=[0.12, 0.17, 0.25], m=0.0, r=0.6),
    'dark_metal':   dict(c=[0.05, 0.06, 0.08], m=1.0, r=0.3),
    'lens_black':   dict(c=[0.004, 0.004, 0.005], m=0.2, r=0.18),
    'lens_grey':    dict(c=[0.018, 0.02, 0.025], m=0.6, r=0.3),
    'lens_coat':    dict(c=[0.015, 0.04, 0.2], m=1.0, r=0.05),
    'lens_center':  dict(c=[0.05, 0.07, 0.12], m=1.0, r=0.05),
    'sapphire':     dict(c=[0.02, 0.02, 0.03, 0.22], m=0.0, r=0.0, blend=True),
    'flash':        dict(c=[1, 1, 1], m=0.0, r=0.45, tex=4, etex=5, ef=[1.0, 1.0, 1.0]),
    'clear':        dict(c=[1, 1, 1, 0.06], m=0.0, r=0.0, blend=True),
    'ao_btn':       dict(c=[0, 0, 0], m=0.0, r=1.0, tex=7, blend=True, uvs=25.0),
    'ao':           dict(c=[0, 0, 0], m=0.0, r=1.0, tex=6, blend=True, uvs=5.6),
    'lidar':        dict(c=[0.006, 0.006, 0.008], m=0.0, r=0.04),
    'antenna':      dict(c=[0.5932, 0.8072, 1.0], m=0.3, r=0.45),
    'gap':          dict(c=[0.015, 0.02, 0.03], m=0.0, r=0.8),
    'hole':         dict(c=[0.008, 0.008, 0.008], m=0.0, r=0.9),
    'port_inner':   dict(c=[0.08, 0.08, 0.08], m=0.5, r=0.5),
    'screw':        dict(c=[0.5794, 0.7933, 1.0], m=1.0, r=0.4),
}

# ---------------- textures ----------------
screen = Image.open(os.path.join(HERE, 'screen.png')).convert('RGB')
mask = rasterise(APPLE, 1300).resize((1024, 1257), Image.LANCZOS)
logo_tex = Image.merge('RGBA', [Image.new('L', mask.size, 255)] * 3 + [mask])
# flash: frosted white diffuser with faint Fresnel rings; warm LED glow slightly up-left of centre
yy, xx = np.mgrid[-1:1:256j, -1:1:256j]; rr = np.hypot(xx, yy)
fres = 0.985 + 0.012 * np.cos(rr * 30) * (rr > 0.3) - 0.06 * np.clip((rr - 0.88) / 0.12, 0, 1)
base = np.stack([fres, fres, fres * 0.99], -1)
glow = np.exp(-((xx + 0.1) ** 2 + (yy + 0.1) ** 2) / 0.065)          # warm LED, slightly up-left
halo = np.exp(-((xx + 0.05) ** 2 + (yy + 0.05) ** 2) / 0.35)         # soft light spreading in the diffuser
core = (np.stack([glow * 1.0, glow * 0.8, glow * 0.48], -1) * 0.9 +
        np.stack([halo, halo, halo * 0.97], -1) * 0.38 + 0.12)
flash_col = Image.fromarray((np.clip(base, 0, 1) * 255).astype(np.uint8))
flash_glow = Image.fromarray((np.clip(core, 0, 1) * 255).astype(np.uint8))
write_glb(OUT, meshes, MAT, [screen, logo_tex, (brushed_normal_map(), 'repeat'), (frost_normal_map(), 'repeat'),
                             flash_col, flash_glow, shadow_gradient(0.4), shadow_gradient(0.6)],
          root_name='iPhone 18 Pro Max')
