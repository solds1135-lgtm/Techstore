"""Back-project the traced side-button outlines (gap centre line, 'Left side (angled)', sheet px) onto the body."""
import json, numpy as np
exec(open('projcmp.py').read().split("d = json.load")[0])
d = json.load(open('fit_params.json')); cam = d['cams']['left_ang']; H = 150
FRONT = [(102.5, 930), (105, 926), (115, 920), (125, 914.5), (132, 912), (134.5, 913.5), (136, 917), (136.5, 922),
         (134.5, 925), (125, 928.5), (115, 932.5), (108.5, 935), (104, 933)]
REAR = [(139.5, 910), (145, 907.5), (155, 904.5), (165, 902.5), (173, 902.5), (177, 905), (177.5, 908), (175.5, 911),
        (165, 915), (155, 918.5), (146, 921), (142, 920), (139.5, 916)]
ZZ, YY = np.meshgrid(np.arange(55, 100, 0.1), np.arange(10, 34, 0.1))
P, Nr = g['side_proj'](ZZ.ravel(), YY.ravel()); UV = project(P, cam, H)
out = {}
for name, pts in (('front', FRONT), ('rear', REAR)):
    res = []
    for x, y in pts:
        u, v = x - 15, y - 860
        i = np.argmin(((UV - [u, v]) ** 2).sum(1)); res.append((round(float(ZZ.ravel()[i]), 2), round(float(YY.ravel()[i]), 2)))
    out[name] = res; print(name, res)
json.dump(out, open('btn_outline.json', 'w'))
