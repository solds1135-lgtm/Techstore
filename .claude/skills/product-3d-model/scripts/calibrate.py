"""Match rendered colours to a reference photo by adjusting material colours in a build script.

The build script must define a MAT dict with entries like  'name': dict(c=[r, g, b], ...).
The config (JSON) lists probes; each probe is a material, the sRGB colour it should show in
a render (measure it from the reference with --sample), and where to measure it in a render:

{
  "build": "python3 build.py out.glb",          # run in the build script's directory
  "build_file": "build.py",  "glb": "out.glb",
  "probes": [
    {"material": "back_glass", "target": [184,171,155], "also": ["island_glass"],
     "view": {"name": "back", "a": 180}, "region": [0.15, 0.65, 0.85, 0.92]},
    {"material": "logo", "target": [174,161,145],
     "view": {"name": "logo", "a": 180, "z": 1.2, "t": "0,-0.0007,0"}, "abs_region": [285,420,315,470]}
  ]
}
region = fractions of the object's bounding box in that render; abs_region = pixels.
"also" materials are scaled by the same ratio (keeps parts the same tone as their parent).

  python3 calibrate.py config.json [--iters 4]
  python3 calibrate.py --sample ref.png x0,y0,x1,y1      # median sRGB of a reference region
"""
import argparse, json, os, re, subprocess, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))


def lin(c):
    c = np.asarray(c, float) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def median(a, box):
    x0, y0, x1, y1 = box
    return np.median(a[y0:y1, x0:x1].reshape(-1, 3), 0)


def bbox(a):
    mk = np.abs(a - a[2, 2]).sum(2) > 12
    ys, xs = np.where(mk); return xs.min(), ys.min(), xs.max(), ys.max()


def getc(s, n):
    return np.array(json.loads(re.search(r"'%s':\s+dict\(c=(\[[^\]]+\])" % n, s).group(1)), float)


def setc(s, n, c):
    return re.sub(r"('%s':\s+dict\(c=)\[[^\]]+\]" % n,
                  lambda m: m.group(1) + json.dumps([round(float(x), 4) for x in c]), s)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('config', nargs='?'); ap.add_argument('--iters', type=int, default=4)
    ap.add_argument('--sample', nargs=2, metavar=('IMAGE', 'BOX'))
    a = ap.parse_args()
    if a.sample:
        im = np.asarray(Image.open(a.sample[0]).convert('RGB')).astype(float)
        print(median(im, [int(v) for v in a.sample[1].split(',')]).tolist()); return
    cfg = json.load(open(a.config)); wd = os.path.dirname(os.path.abspath(a.config))
    bf = os.path.join(wd, cfg['build_file']); out = os.path.join(wd, '_calib')
    views = {p['view']['name']: p['view'] for p in cfg['probes']}
    for it in range(a.iters + 1):
        subprocess.run(cfg['build'], shell=True, cwd=wd, check=True, capture_output=True)
        subprocess.run(['node', os.path.join(HERE, 'render', 'render.js'), os.path.join(wd, cfg['glb']), out,
                        json.dumps(list(views.values()))], check=True, capture_output=True)
        s = open(bf).read(); report = []
        for p in cfg['probes']:
            im = np.asarray(Image.open(os.path.join(out, p['view']['name'] + '.png')).convert('RGB')).astype(float)
            if 'abs_region' in p:
                box = p['abs_region']
            else:
                x0, y0, x1, y1 = bbox(im); w, h = x1 - x0, y1 - y0; f = p['region']
                box = [int(x0 + f[0] * w), int(y0 + f[1] * h), int(x0 + f[2] * w), int(y0 + f[3] * h)]
            got = median(im, box); tgt = np.array(p['target'], float)
            report.append(f"{p['material']}: got {got.astype(int).tolist()} want {tgt.astype(int).tolist()}")
            if it == a.iters: continue
            ratio = (lin(tgt) / np.maximum(lin(got), 1e-4)) ** 0.8
            for n in [p['material']] + p.get('also', []):
                c = getc(s, n); new = c[:3] * ratio
                if new.max() > 1:
                    # a channel would clip: per-channel matching would then shift the hue (e.g. light
                    # blue turns grey-cyan). Blend halfway to the target's hue at full brightness,
                    # which measured the smallest colour error (dE) on the iPhone 18 blue.
                    hue = lin(tgt) / lin(tgt).max()
                    new = (np.clip(new / new.max() * 1.0, 0, 1) + hue) / 2
                    new = np.clip(np.minimum(new, 1) * (1 / max(new.max(), 1e-6)), 0, 1)
                c[:3] = np.clip(new, 0, 1); s = setc(s, n, c)
        print(f'iter {it}: ' + ' | '.join(report))
        if it < a.iters: open(bf, 'w').write(s)


if __name__ == '__main__':
    main()
