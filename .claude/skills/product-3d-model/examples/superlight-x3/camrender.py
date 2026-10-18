"""Render the GLB with the cameras fitted to each sheet view (az, el, D, f) and pair it with the photo."""
import json, math, os, subprocess, sys
from PIL import Image
K = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
fp, glb, out = sys.argv[1], sys.argv[2], sys.argv[3]
d = json.load(open(fp))
BOX = {'left_ang': (15, 860, 300, 1010), 'right_ang': (305, 860, 560, 1010), 'back_ang': (808, 860, 1060, 1010), 'top_ang': (1065, 860, 1300, 1010),
       'front': (670, 140, 850, 320), 'back': (855, 140, 1035, 335), 'topright': (1050, 95, 1300, 340), 'backedge': (655, 1045, 860, 1170)}
diag = (125 ** 2 + 63.5 ** 2 + 40 ** 2) ** 0.5
views = []
for k, (az, el, roll, D, f, cx, cy) in d['cams'].items():
    b = BOX[k]; w, h = (b[2] - b[0]) * 3, (b[3] - b[1]) * 3
    fov = math.degrees(2 * math.atan(1 / (2 * f)))
    views.append({'name': k, 'a': az, 'e': el, 'z': D / diag, 'fov': math.degrees(2 * math.atan(1 / f)), 'w': 2 * w, 'h': 2 * h,
                  't': '0,-0.002,0', 'pp': (w / 2, h / 2, w, h)})
subprocess.run(['node', f'{K}/render/render.js', glb, 'rc', json.dumps([{k: v for k, v in x.items() if k != 'pp'} for x in views])], check=True, capture_output=True)
for v in views:
    x0, y0, w, h = v['pp']; Image.open(f"rc/{v['name']}.png").convert('RGB').crop((int(x0), int(y0), int(x0 + w), int(y0 + h))).save(f"rc/{v['name']}.png")
im = Image.open('ref/sheet.png').convert('RGB')
o = Image.new('RGB', (980, 4 * 310 * 2 // 2 * 2), (255, 255, 255))
o = Image.new('RGB', (1960, 4 * 310), (255, 255, 255))
for i, k in enumerate(d['cams']):
    X = (i % 2) * 980; Y = (i // 2) * 310
    o.paste(im.crop(BOX[k]).resize((480, 300)), (X, Y)); o.paste(Image.open(f'rc/{k}.png').convert('RGB').resize((480, 300)), (X + 490, Y))
o.save(out, quality=85)
