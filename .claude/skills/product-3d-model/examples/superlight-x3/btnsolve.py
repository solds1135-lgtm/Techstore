import sys, runpy, json, math, numpy as np
import time; T0 = time.time()
from scipy.optimize import minimize
exec(open('projcmp.py').read().split("d = json.load")[0])
d = json.load(open('fit_params.json')); cam = d['cams']['left_ang']; H = 150; S = 4
REF = {'front_btn_front_cap': (370, 268), 'front_btn_rear_cap': (470, 232), 'rear_btn_front_cap': (512, 212), 'rear_btn_rear_cap': (630, 188),
       'front_btn_top_mid': (425, 228), 'front_btn_bot_mid': (418, 290)}
print("t", time.time() - T0, flush=True)
ZZ, YY = np.meshgrid(np.arange(40, 105, 0.5), np.arange(6, 38, 0.5))
P, Nr = g['side_proj'](ZZ.ravel(), YY.ravel()); UV = project(P + Nr * 0.6, cam, H) * S
print("t", time.time() - T0, flush=True)
for k, (u, v) in REF.items():
    i = np.argmin(((UV - [u, v]) ** 2).sum(1)); print(k, 'z=%.1f y=%.1f' % (ZZ.ravel()[i], YY.ravel()[i]), 'err px %.1f' % np.sqrt(((UV[i] - [u, v]) ** 2).sum()))
