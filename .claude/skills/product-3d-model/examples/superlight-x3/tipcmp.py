"""Front/nose close comparison: sheet crop vs render with the fitted camera, same framing."""
import json, math, os, subprocess, sys
from PIL import Image
K = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
glb, out = sys.argv[1], sys.argv[2]
d = json.load(open('fit_params.json'))
BOX = {'left_ang': (15, 860, 300, 1010), 'front': (670, 140, 850, 320), 'topright': (1050, 95, 1300, 340), 'top_ang': (1065, 860, 1300, 1010)}
SUB = {'left_ang': (0, 0.25, 0.5, 1.0), 'front': (0, 0.2, 1, 1), 'topright': (0, 0.3, 0.6, 1.0), 'top_ang': (0, 0.2, 0.6, 1.0)}
diag = (125 ** 2 + 63.5 ** 2 + 40 ** 2) ** 0.5
views = []
for k in BOX:
    az, el, roll, D, f, cx, cy = d['cams'][k]; b = BOX[k]
    W, H = (b[2] - b[0]) * 4, (b[3] - b[1]) * 4
    # the masks were cut differently from BOX, so the fitted principal point is not used: centre crop
    views.append({'name': k, 'a': az, 'e': el, 'z': D / diag, 'fov': math.degrees(2 * math.atan(1 / f)),
                  'w': 2 * W, 'h': 2 * H, 't': '0,-0.002,0', 'pp': (W / 2, H / 2, W, H)})
subprocess.run(['node', f'{K}/render/render.js', glb, 'rt', json.dumps([{k: v for k, v in x.items() if k != 'pp'} for x in views])], check=True, capture_output=True)
for v in views:
    x0, y0, W, H = v['pp']; Image.open(f"rt/{v['name']}.png").convert('RGB').crop((int(x0), int(y0), int(x0 + W), int(y0 + H))).save(f"rt/{v['name']}.png")
im = Image.open('ref/sheet.png').convert('RGB')
rows = []
for k, b in BOX.items():
    s = SUB[k]; a = im.crop(b); a = a.resize((a.width * 4, a.height * 4), Image.LANCZOS)
    r = Image.open(f'rt/{k}.png').convert('RGB').resize(a.size)
    c = lambda x: x.crop((int(s[0] * x.width), int(s[1] * x.height), int(s[2] * x.width), int(s[3] * x.height)))
    a, r = c(a), c(r); sc = 480 / a.width; a = a.resize((480, int(a.height * sc))); r = r.resize(a.size)
    row = Image.new('RGB', (970, a.height), 'white'); row.paste(a, (0, 0)); row.paste(r, (490, 0)); rows.append(row)
o = Image.new('RGB', (970, sum(r.height + 8 for r in rows)), 'white'); y = 0
for r in rows: o.paste(r, (0, y)); y += r.height + 8
o.save(out, quality=88)
