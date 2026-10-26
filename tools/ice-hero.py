# "Muzli ko'k" dizayni uchun tepa manzara: tungi osmon, yulduzlar, qorli tog'lar -> icons/t/ice-hero.svg
# Ishga tushirish: python3 tools/ice-hero.py
import random, math, os
random.seed(7)
W, H = 780, 700
BG = '#EEF3FA'
def ridge(y0, amp, n, jag, seed):
    random.seed(seed); pts = []
    peaks = [(x, y0 - amp * (0.35 + 0.65 * random.random())) for x in [(-60 + i * (W + 120) / (n - 1)) for i in range(n)]]
    for i in range(len(peaks) - 1):
        (x1, y1), (x2, y2) = peaks[i], peaks[i + 1]
        mid = ((x1 + x2) / 2, max(y1, y2) + amp * (0.25 + 0.35 * random.random()))
        for (a, b) in [((x1, y1), mid), (mid, (x2, y2))]:
            for k in range(jag):
                t = k / jag; pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + random.uniform(-amp * .05, amp * .05)))
    pts.append(peaks[-1]); return pts, peaks
def path(pts):
    return 'M' + ' L'.join(f'{x:.1f},{y:.1f}' for x, y in pts) + f' L{W+60},{H} L-60,{H} Z'
stars = ''.join(f'<circle cx="{random.uniform(0,W):.0f}" cy="{random.uniform(0,300):.0f}" r="{random.choice([0.7,0.9,1.1,1.5]):.1f}" fill="#fff" opacity="{random.uniform(.35,.95):.2f}"/>' for _ in range(110))
far, _ = ridge(350, 150, 7, 6, 1)
mid, mpk = ridge(420, 190, 6, 7, 2)
near, _ = ridge(500, 120, 8, 5, 3)
snow = ''
for (x, y) in mpk:
    if 0 < x < W:
        snow += f'<path d="M{x:.0f},{y:.0f} L{x-34:.0f},{y+46:.0f} L{x-16:.0f},{y+38:.0f} L{x-6:.0f},{y+52:.0f} L{x+8:.0f},{y+36:.0f} L{x+22:.0f},{y+48:.0f} L{x+38:.0f},{y+44:.0f} Z" fill="#DCE7FA" opacity=".55"/>'
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" preserveAspectRatio="xMidYMin slice">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#040B22"/><stop offset=".45" stop-color="#0B1F4D"/><stop offset=".7" stop-color="#1F4489"/></linearGradient>
<radialGradient id="glow" cx=".5" cy=".62" r=".45"><stop offset="0" stop-color="#FFB46A" stop-opacity=".55"/><stop offset=".35" stop-color="#7AA2F0" stop-opacity=".35"/><stop offset="1" stop-color="#1F4489" stop-opacity="0"/></radialGradient>
<linearGradient id="far" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3B5C9E"/><stop offset="1" stop-color="#20386E"/></linearGradient>
<linearGradient id="mid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22396E"/><stop offset="1" stop-color="#132654"/></linearGradient>
<linearGradient id="near" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#14254F"/><stop offset="1" stop-color="#0C1A3C"/></linearGradient>
<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{BG}" stop-opacity="0"/><stop offset=".55" stop-color="{BG}" stop-opacity=".85"/><stop offset="1" stop-color="{BG}"/></linearGradient>
</defs>
<rect width="{W}" height="{H}" fill="url(#sky)"/>{stars}
<rect width="{W}" height="{H}" fill="url(#glow)"/>
<path d="{path(far)}" fill="url(#far)" opacity=".9"/>
<path d="{path(mid)}" fill="url(#mid)"/>{snow}
<path d="{path(near)}" fill="url(#near)"/>
<rect y="{H*0.52:.0f}" width="{W}" height="{H*0.48:.0f}" fill="url(#fade)"/>
</svg>'''
out = os.path.join(os.path.dirname(__file__), '..', 'icons', 't', 'ice-hero.svg')
open(out, 'w').write(svg); print(out, len(svg))
