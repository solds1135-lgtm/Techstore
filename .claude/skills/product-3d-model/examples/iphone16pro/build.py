"""iPhone 16 Pro (Desert Titanium) — the reference example for this skill.

Every position / size below was measured from a 4-view reference sheet (front, back,
both sides, bottom) at ~0.344 mm per pixel; colours were matched with calibrate.py
(under the earlier ACES preview; re-run calibrate.py if exact colours matter).

  python3 build.py iphone16pro.glb
"""
import os, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', 'scripts'))
from glbkit import *          # noqa: E402,F403
from svg_mask import rasterise  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else 'iphone16pro.glb'

# Apple logo: Simple Icons "apple" path (CC0), 24x24 viewBox
APPLE = ("M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 "
         "1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 "
         "3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559"
         "-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052"
         "-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701")

# ---------------- body (mm, Y up, screen faces +Z) ----------------
W, H, T = 71.5, 149.0, 8.3
hw, hh, ht = W / 2, H / 2, T / 2
R = 10.5
meshes = {}

frame = Mesh()
rounded_slab(frame, hw, hh, R, -ht + 0.25, ht - 0.25, 0.9, 0.9, steps=10)
meshes['Titanium frame'] = (frame, 'titanium')

front = Mesh()
rounded_slab(front, hw - 0.45, hh - 0.45, R - 0.45, ht - 0.6, ht + 0.1, 0.05, 0.5, steps=8)
meshes['Front glass'] = (front, 'black_glass')

# display: textured rounded rect slightly above the glass (>=0.1 mm gap avoids z-fighting)
sw, sh, sr, sz = hw - 1.75, hh - 1.75, R - 1.6, ht + 0.22
scr = Mesh()
cap(scr, rr_ring(sw, sh, sr, sz, k=24), 1,
    uvfn=lambda P: np.stack([(P[:, 0] + sw) / (2 * sw), 1 - (P[:, 1] + sh) / (2 * sh)], 1))
meshes['Display'] = (scr, 'screen')

back = Mesh()
rounded_slab(back, hw - 0.45, hh - 0.45, R - 0.45, -ht - 0.12, -ht + 0.6, 0.55, 0.05, steps=8)
meshes['Back glass'] = (back, 'back_glass')

logo = Mesh()
decal(logo, 0.0, -0.7, 16.2, 19.9, -ht - 0.15, facing=-1)
meshes['Logo'] = (logo, 'logo')

# ---------------- camera island (top-left when seen from the back => +X) ----------------
icx, icy, iw, ih, ir = 13.2, 51.2, 17.4, 18.5, 8.6
isl = Mesh()
rounded_slab(isl, iw, ih, ir, -ht - 0.9, -ht - 0.05, 0.45, 0.1, steps=8, cx=icx, cy=icy)
meshes['Camera island rim'] = (isl, 'island_glass')
isl2 = Mesh()
rounded_slab(isl2, iw - 1.0, ih - 1.0, ir - 1.0, -ht - 1.5, -ht - 0.7, 0.35, 0.05, steps=8, cx=icx, cy=icy)
meshes['Camera island plate'] = (isl2, 'island_frost')

zb = -ht - 1.5  # plateau surface
lens_ring, lens_glass, lens_inner, lens_dark = Mesh(), Mesh(), Mesh(), Mesh()
for (cx, cy) in [(21.8, 60.6), (4.8, 51.6), (21.8, 42.0)]:
    lathe(lens_ring, [(7.4, zb + 0.05), (7.4, zb - 0.75), (7.28, zb - 1.08), (7.0, zb - 1.25),
                      (6.65, zb - 1.25), (6.42, zb - 1.1)], cx, cy, segs=96)
    lathe(lens_dark, [(6.45, zb - 1.0), (5.7, zb - 0.95), (4.7, zb - 0.82), (3.6, zb - 0.6),
                      (2.7, zb - 0.5)], cx, cy, segs=96)
    lathe(lens_inner, [(2.7, zb - 0.5), (1.9, zb - 0.62), (0.9, zb - 0.68), (0.01, zb - 0.7)], cx, cy, segs=64)
    lathe(lens_glass, [(6.5, zb - 1.05), (4.5, zb - 1.12), (2.0, zb - 1.15), (0.01, zb - 1.16)], cx, cy, segs=96)
meshes['Lens rings'] = (lens_ring, 'ring_metal')
meshes['Lens optics'] = (lens_dark, 'lens_black')
meshes['Lens element'] = (lens_inner, 'lens_coat')
meshes['Lens sapphire'] = (lens_glass, 'sapphire')

flash = Mesh()
lathe(flash, [(3.1, zb + 0.02), (3.1, zb - 0.15), (2.9, zb - 0.26), (1.5, zb - 0.3), (0.01, zb - 0.31)], 4.8, 64.5)
meshes['Flash'] = (flash, 'flash')
lidar = Mesh()
lathe(lidar, [(3.0, zb + 0.02), (3.0, zb - 0.15), (2.8, zb - 0.25), (0.01, zb - 0.28)], 4.8, 38.3)
meshes['LiDAR'] = (lidar, 'lidar')
mic = Mesh()
cap(mic, rr_ring(0.32, 0.32, 0.32, zb - 0.02, -0.5, 41.5, k=8), -1)
meshes['Mic hole'] = (mic, 'hole')


# ---------------- side buttons (positions measured from the side views) ----------------
def side_button(name, side, y0, y1, h=2.3, d=0.8):
    m = Mesh()
    rounded_slab(m, h / 2, (y1 - y0) / 2, h / 2 - 0.05, 0, d, 0.05, 0.35, steps=6)
    transform(m, TO_NEG_X if side < 0 else TO_POS_X, np.array([side * (hw - 0.2), (y0 + y1) / 2, 0]))
    meshes[name] = (m, 'titanium')


side_button('Action button', -1, 40.4, 46.4)
side_button('Volume up', -1, 25.0, 35.3)
side_button('Volume down', -1, 10.9, 22.5)
side_button('Side button', 1, 12.3, 29.3)
cam_ctl = Mesh()
rounded_slab(cam_ctl, 1.35, 9.8, 1.25, 0, 0.1, 0.02, 0.07, steps=4)
transform(cam_ctl, TO_POS_X, np.array([hw - 0.06, -24.0, 0]))
meshes['Camera control'] = (cam_ctl, 'sapphire_light')

# antenna bands on the flat part of the frame
ant = Mesh()
band = ht - 1.25
for side in (-1, 1):
    for y in (60.0, -60.0):
        m = Mesh(); cap(m, rr_ring(band, 0.42, 0.01, 0, 0, y, k=1), 1)
        transform(m, TO_NEG_X if side < 0 else TO_POS_X, np.array([side * (hw + 0.02), 0, 0]))
        ant.merge(m)
for x in (-22.0, 22.0):
    for top in (False, True):
        m = Mesh(); cap(m, rr_ring(0.42, band, 0.01, 0, x, 0, k=1), 1 if top else -1)
        transform(m, SWAP_YZ, np.array([0, (hh + 0.02) if top else (-hh - 0.02), 0]))
        ant.merge(m)
meshes['Antenna bands'] = (ant, 'antenna')

# ---------------- bottom: USB-C, screws, speaker / mic holes ----------------
usb = Mesh()
cap(usb, rr_ring(4.5, 1.6, 1.55, 0, k=10), -1)
transform(usb, SWAP_YZ, np.array([0, -hh - 0.03, 0]))
meshes['USB-C port'] = (usb, 'hole')
tongue = Mesh()
cap(tongue, rr_ring(3.2, 0.35, 0.3, 0, k=4), -1)
transform(tongue, SWAP_YZ, np.array([0, -hh - 0.05, 0]))
meshes['USB-C tongue'] = (tongue, 'port_inner')
holes, screws = Mesh(), Mesh()
for x in [-16.7, -14.4, -12.1, 11.5, 13.8, 16.1, 18.4, 20.7]:
    cap(holes, rr_ring(0.45, 0.45, 0.45, 0, x, 0, k=6), -1)
for x in (-7.1, 7.1):
    cap(holes, rr_ring(0.25, 0.25, 0.25, 0.0, x, 0, k=4), -1)
    cap(screws, rr_ring(0.55, 0.55, 0.55, 0.0, x, 0, k=6), -1)
transform(holes, SWAP_YZ, np.array([0, -hh - 0.05, 0]))
transform(screws, SWAP_YZ, np.array([0, -hh - 0.03, 0]))
meshes['Speaker holes'] = (holes, 'hole')
meshes['Screws'] = (screws, 'screw')

# ---------------- materials (linear; calibrated against the reference photo) ----------------
MAT = {
    'titanium':     dict(c=[0.7694, 0.6663, 0.5506], m=1.0, r=0.3),
    'black_glass':  dict(c=[0.006, 0.006, 0.007], m=0.0, r=0.04),
    'screen':       dict(c=[1, 1, 1], m=0.0, r=0.08, tex=0, emissive=True),
    'back_glass':   dict(c=[0.7192, 0.579, 0.4432], m=0.0, r=0.42),
    'logo':         dict(c=[0.6305, 0.5153, 0.3958], m=0.0, r=0.1, tex=1, mask=True),
    'island_glass': dict(c=[0.6728, 0.5449, 0.4205], m=0.0, r=0.12),
    'island_frost': dict(c=[0.6959, 0.5677, 0.4318], m=0.0, r=0.35),
    'ring_metal':   dict(c=[0.7, 0.62, 0.5], m=1.0, r=0.2),
    'lens_black':   dict(c=[0.008, 0.008, 0.009], m=0.3, r=0.3),
    'lens_coat':    dict(c=[0.04, 0.05, 0.12], m=0.9, r=0.06),
    'sapphire':     dict(c=[0.02, 0.02, 0.025, 0.3], m=0.0, r=0.02, blend=True),
    'sapphire_light': dict(c=[0.45, 0.39, 0.32], m=0.5, r=0.12),
    'flash':        dict(c=[0.73, 0.68, 0.6], m=0.0, r=0.35),
    'lidar':        dict(c=[0.01, 0.01, 0.012], m=0.0, r=0.06),
    'antenna':      dict(c=[0.42, 0.38, 0.32], m=0.0, r=0.55),
    'hole':         dict(c=[0.008, 0.008, 0.008], m=0.0, r=0.9),
    'port_inner':   dict(c=[0.08, 0.08, 0.08], m=0.5, r=0.5),
    'screw':        dict(c=[0.35, 0.31, 0.26], m=1.0, r=0.4),
}

# ---------------- textures ----------------
screen = Image.open(os.path.join(HERE, 'screen.png')).convert('RGB')
screen = screen.crop((16, 16, screen.width - 16, screen.height - 16)).resize((900, 2000), Image.LANCZOS)
mask = rasterise(APPLE, 1300).resize((1024, 1257), Image.LANCZOS)
logo_tex = Image.merge('RGBA', [Image.new('L', mask.size, 255)] * 3 + [mask])

write_glb(OUT, meshes, MAT, [screen, logo_tex], root_name='iPhone 16 Pro')
