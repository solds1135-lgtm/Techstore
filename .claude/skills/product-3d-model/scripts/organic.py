"""organic — curved, sculpted products (mice, earbuds, controllers, remotes) for glbkit.

The phone primitives in glbkit are boxes and lathes. A mouse needs a smooth free-form body,
so this module builds it from two measured curves and paints / projects details onto it:

  * footprint_from_mask()  half-width w(z) from the TOP-view silhouette (symmetrised)
  * dome_body()            closed body: footprint outline + a polar "dome" height field that
                           meets a vertical wall with a vertical tangent (C1), a rounded
                           bottom fillet and a flat bottom cap
  * Projector              maps a 2D point in a view plane (top / side / front) onto the body
  * surface_patch()        a decal / raised part that hugs the body: alpha-masked texture,
                           optional displacement (raised side buttons, feet)

Conventions are glbkit's: mm, Y up, front = +Z, the product's LEFT side = +X (seen from the
top with the front up, +X is on the image LEFT; seen from below it is on the image RIGHT).
"""
import math
import numpy as np
from scipy.interpolate import griddata
from glbkit import Mesh, strip, cap, fix_winding


def footprint_from_mask(mask, sx, sz, cx_px, rear_px):
    """mask: bool array of the top view (True = product). Returns (z_mm, halfwidth_mm) sampled every
    image row, symmetrised (mean of left/right extents). z = (rear_px - row) * sz, x scale sx."""
    zs, ws = [], []
    for row in range(mask.shape[0]):
        xs = np.where(mask[row])[0]
        if len(xs) < 2:
            continue
        w = ((cx_px - xs.min()) + (xs.max() - cx_px)) / 2 * sx
        zs.append((rear_px - row) * sz); ws.append(w)
    z = np.array(zs); w = np.array(ws); o = np.argsort(z)
    return z[o], w[o]


def polar_outline(z, w, zc, n=256, length=None):
    """Radius R(theta) of the footprint seen from the centre (0, zc); theta=0 points to +Z (front),
    theta=+90deg to +X. Returns (theta[n], R[n])."""
    z0, z1 = z.min(), z.max()
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    R = np.zeros(n)
    for i, t in enumerate(th):
        lo, hi = 0.0, 200.0
        for _ in range(40):  # bisection on "inside footprint"
            m = (lo + hi) / 2
            px, pz = m * math.sin(t), zc + m * math.cos(t)
            inside = z0 <= pz <= z1 and abs(px) <= np.interp(pz, z, w)
            lo, hi = (m, hi) if inside else (lo, m)
        R[i] = lo
    return th, R


def smooth_periodic(v, k=5):
    ker = np.ones(k) / k
    return np.convolve(np.concatenate([v[-k:], v, v[:k]]), ker, 'same')[k:-k]


def dome_body(th, R, zc, prof, fillet=2.5, n_dome=48, n_wall=4, n_fil=8):
    """prof(theta) -> (hw, D, p, q): wall height, dome height above the wall and the dome exponents
    along that direction; height = hw + D * (1 - rho**p) ** (1/q), rho = 0..1 from the centre to the
    outline. Returns (Mesh, rings[n_rows, n_theta, 3], bottom_ring)."""
    n = len(th)
    dirs = np.stack([np.sin(th), np.zeros(n), np.cos(th)], 1)
    hw, D, p, q = (np.array(v) for v in zip(*[prof(t) for t in th]))
    rings = []
    for t in np.linspace(0.03, 1.0, n_dome):
        rho = math.sin(t * math.pi / 2)
        y = hw + D * np.clip(1 - rho ** p, 0, 1) ** (1 / q)
        r = rho * R
        rings.append(np.stack([dirs[:, 0] * r, y, zc + dirs[:, 2] * r], 1))
    for t in np.linspace(0, 1, n_wall + 1)[1:]:
        y = hw + (fillet - hw) * t
        rings.append(np.stack([dirs[:, 0] * R, y, zc + dirs[:, 2] * R], 1))
    for a in np.linspace(0, math.pi / 2, n_fil + 1)[1:]:
        r = R - fillet + fillet * math.cos(a); y = fillet - fillet * math.sin(a)
        rings.append(np.stack([dirs[:, 0] * r, np.full(n, y), zc + dirs[:, 2] * r], 1))
    m = Mesh()
    strip(m, rings, np.array([0, 10.0, zc]))
    return m, np.array(rings), rings[-1]


class Projector:
    """Single-valued view of the body from one axis. view='top' maps (x, z) -> y,
    'side+x' / 'side-x' map (z, y) -> x, 'front' maps (x, y) -> z."""
    AX = {'top': (0, 2, 1), 'side+x': (2, 1, 0), 'side-x': (2, 1, 0), 'front': (0, 1, 2), 'bottom': (0, 2, 1)}

    def __init__(self, P, N, view, nmin=0.25):
        self.view = view
        a, b, c = self.AX[view]
        sign = {'top': 1, 'side+x': 1, 'side-x': -1, 'front': 1, 'bottom': -1}[view]
        sel = N[:, c] * sign > nmin
        self.a, self.b, self.c, self.sign = a, b, c, sign
        self.pts = P[sel][:, [a, b]]; self.val = P[sel][:, c]; self.nrm = N[sel]

    def __call__(self, A, B):
        q = np.stack([A.ravel(), B.ravel()], 1)
        v = griddata(self.pts, self.val, q, 'linear')
        bad = np.isnan(v)
        if bad.any():
            v[bad] = griddata(self.pts, self.val, q[bad], 'nearest')
        nr = np.stack([griddata(self.pts, self.nrm[:, k], q, 'nearest') for k in range(3)], 1)
        nr /= np.linalg.norm(nr, axis=1, keepdims=True) + 1e-9
        P = np.zeros((len(q), 3)); P[:, self.a] = q[:, 0]; P[:, self.b] = q[:, 1]; P[:, self.c] = v
        return P, nr


def surface_patch(proj, a0, a1, b0, b1, step=0.2, offset=0.12, disp=None, flip_u=False, flip_v=False):
    """Grid patch over [a0,a1]x[b0,b1] in the projector's view plane, lifted `offset` mm along the
    surface normal, plus disp(A, B) mm (e.g. a raised button). UV spans 0..1 over the box
    (u along a, v along b; flip to match how the texture was painted)."""
    na = max(2, int(round((a1 - a0) / step)) + 1); nb = max(2, int(round((b1 - b0) / step)) + 1)
    A, B = np.meshgrid(np.linspace(a0, a1, na), np.linspace(b0, b1, nb))
    P, Nr = proj(A, B)
    d = offset + (disp(A, B).ravel() if disp is not None else 0)
    P = P + Nr * np.asarray(d)[:, None] if np.ndim(d) else P + Nr * d
    u = (A.ravel() - a0) / (a1 - a0); v = (B.ravel() - b0) / (b1 - b0)
    if flip_u: u = 1 - u
    if flip_v: v = 1 - v
    I = []
    for j in range(nb - 1):
        for i in range(na - 1):
            k = j * na + i
            I += [(k, k + 1, k + na + 1), (k, k + na + 1, k + na)]
    I = np.array(I)
    m = Mesh()
    if disp is not None:  # recompute normals of the displaced grid
        G = P.reshape(nb, na, 3)
        ta = np.gradient(G, axis=1); tb = np.gradient(G, axis=0)
        Nn = np.cross(ta, tb).reshape(-1, 3); Nn /= np.linalg.norm(Nn, axis=1, keepdims=True) + 1e-9
        if (Nn * Nr).sum() < 0: Nn = -Nn
        Nr = Nn
    m.add(P, Nr, fix_winding(P, Nr, I), np.stack([u, v], 1))
    return m


def flat_cap(ring, normal, uv=None):
    """Fan cap over a planar ring with an arbitrary normal (glbkit.cap only handles ±Z)."""
    ring = np.asarray(ring, float)
    P = np.vstack([ring.mean(0), ring])
    N = np.tile(np.asarray(normal, float), (len(P), 1))
    m = len(ring)
    I = np.array([(0, 1 + j, 1 + (j + 1) % m) for j in range(m)])
    out = Mesh(); out.add(P, N, fix_winding(P, N, I), uv(P) if uv else P[:, [0, 2]] / 10.0)
    return out


def profile_from_mask(mask):
    """Side-view silhouette (rear on the image left) -> (s 0..1 from the rear, height 0..1 of max)."""
    ys, xs = np.where(mask)
    x0, x1, y1 = xs.min(), xs.max(), ys.max()
    s, h = [], []
    for x in range(x0, x1 + 1):
        col = np.where(mask[:, x])[0]
        if len(col): s.append((x - x0) / (x1 - x0)); h.append(y1 - col.min())
    h = np.array(h, float)
    return np.array(s), h / h.max()


def height_body(th, R, zc, hfun, hw, fillet=2.5, n_dome=56, n_wall=4, n_fil=8, post=None):
    """Like dome_body, but the top surface is any height field y = hfun(x, z) that equals `hw` on the
    outline with a vertical tangent there (e.g. hw + (Hlong(z) - hw) * (1 - (|x|/w(z))**p) ** (1/q)).
    Below the outline a vertical wall runs from hw down into a bottom fillet. hw may be a scalar or one
    value per theta (e.g. a taller front face); hfun must then return that same hw on the outline."""
    n = len(th)
    hw = np.broadcast_to(np.asarray(hw, float), (n,))
    dirs = np.stack([np.sin(th), np.zeros(n), np.cos(th)], 1)
    rings = []
    for t in np.linspace(0.0, 1.0, n_dome):      # starts AT the pole (rho = 0) so the top is closed
        rho = math.sin(t * math.pi / 2)
        x = dirs[:, 0] * rho * R; zz = zc + dirs[:, 2] * rho * R
        rings.append(np.stack([x, hfun(x, zz), zz], 1))
    for t in np.linspace(0, 1, n_wall + 1)[1:]:
        y = hw + (fillet - hw) * t
        rings.append(np.stack([dirs[:, 0] * R, y, zc + dirs[:, 2] * R], 1))
    for a in np.linspace(0, math.pi / 2, n_fil + 1)[1:]:
        r = R - fillet + fillet * math.cos(a); y = fillet - fillet * math.sin(a)
        rings.append(np.stack([dirs[:, 0] * r, np.full(n, y), zc + dirs[:, 2] * r], 1))
    if post is not None:            # e.g. undercut a chin below the button lip
        rings = [post(r) for r in rings]
    m = Mesh()
    strip(m, rings, np.array([0, 10.0, zc]))
    # the pole ring is degenerate (all points equal): give it the averaged normal of the next ring
    nn = m.N[0][n:2 * n].mean(0); m.N[0][:n] = nn / (np.linalg.norm(nn) + 1e-12)
    return m, np.array(rings), rings[-1]


def ribbon(P, N, width=0.4, lift=0.08):
    """Thin flat strip that follows a 3D polyline on the surface (points P, surface normals N):
    seams / parting lines as real geometry, so nothing smears on steep faces like a planar texture."""
    P = np.asarray(P, float); N = np.asarray(N, float)
    N = N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-12)
    T = np.gradient(P, axis=0); T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
    B = np.cross(N, T); B /= np.linalg.norm(B, axis=1, keepdims=True) + 1e-12
    C = P + N * lift
    V = np.vstack([C - B * width / 2, C + B * width / 2]); NN = np.vstack([N, N])
    n = len(P); I = []
    for i in range(n - 1):
        I += [(i, i + 1, n + i + 1), (i, n + i + 1, n + i)]
    m = Mesh(); m.add(V, NN, fix_winding(V, NN, np.array(I)))
    return m


def resample(P, step=0.25):
    """Even spacing along a polyline (mm)."""
    P = np.asarray(P, float)
    d = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    s = np.arange(0, d[-1], step)
    return np.stack([np.interp(s, d, P[:, k]) for k in range(P.shape[1])], 1)
