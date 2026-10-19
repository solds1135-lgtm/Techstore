"""glbkit — build clean, smooth-shaded product GLBs from parametric primitives.

Conventions (keep them, the helpers assume them):
  * units are millimetres, Y up, the product's "front" faces +Z, its back faces -Z;
    write_glb() puts everything under a root node scaled 0.001 so viewers get metres;
  * every surface carries real normals (smooth inside a strip, flat on caps) and
    consistent winding (fix_winding), so nothing renders faceted or inside-out;
  * material colours are LINEAR (glTF baseColorFactor), not sRGB — use srgb_to_linear().

Typical use:
    from glbkit import *
    m = Mesh(); rounded_slab(m, hw, hh, r, z0, z1, e0, e1)
    meshes = {'Body': (m, 'body')}
    MAT = {'body': dict(c=[0.6, 0.5, 0.4], m=1.0, r=0.3)}
    write_glb('out.glb', meshes, MAT)
"""
import io, json, math, struct
import numpy as np
from PIL import Image

K = 16  # points per rounded corner arc
UV_MM = 10.0  # strips / caps get UVs in units of UV_MM millimetres (for tiling textures)


def srgb_to_linear(rgb255):
    c = np.asarray(rgb255, float) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).round(4).tolist()


def rr_ring(hw, hh, r, z, cx=0.0, cy=0.0, k=K):
    """Rounded-rect ring (counter-clockwise) at height z. hw=hh=r gives a circle."""
    r = max(min(r, hw, hh), 1e-4)
    pts = []
    corners = [(hw - r, hh - r, 0), (-hw + r, hh - r, 90), (-hw + r, -hh + r, 180), (hw - r, -hh + r, 270)]
    for (ox, oy, a0) in corners:
        for i in range(k + 1):
            a = math.radians(a0 + 90 * i / k)
            pts.append((cx + ox + r * math.cos(a), cy + oy + r * math.sin(a), z))
    return np.array(pts, np.float64)


class Mesh:
    def __init__(s):
        s.P, s.N, s.UV, s.I = [], [], [], []

    def add(s, P, N, I, UV=None):
        base = sum(len(p) for p in s.P)
        s.P.append(P); s.N.append(N); s.I.append(I + base)
        s.UV.append(UV if UV is not None else np.zeros((len(P), 2)))

    def merge(s, other):
        P, N, UV, I = other.arrays(); s.add(P, N, I, UV)

    def arrays(s):
        return (np.concatenate(s.P), np.concatenate(s.N), np.concatenate(s.UV), np.concatenate(s.I))


def fix_winding(P, N, I):
    """Flip triangles whose face normal disagrees with their vertex normals."""
    a, b, c = P[I[:, 0]], P[I[:, 1]], P[I[:, 2]]
    fn = np.cross(b - a, c - a)
    vn = N[I[:, 0]] + N[I[:, 1]] + N[I[:, 2]]
    bad = (fn * vn).sum(1) < 0
    I = I.copy(); I[bad] = I[bad][:, [0, 2, 1]]
    return I


def strip(mesh, rings, center):
    """Smooth surface through rings (same point count); normals point away from `center`."""
    R = np.array(rings)
    nr, m, _ = R.shape
    T = np.roll(R, -1, 1) - np.roll(R, 1, 1)
    S = np.empty_like(R)
    S[1:-1] = R[2:] - R[:-2]; S[0] = R[1] - R[0]; S[-1] = R[-1] - R[-2]
    N = np.cross(T, S)
    N /= np.linalg.norm(N, axis=2, keepdims=True) + 1e-12
    if (N * (R - center)).sum() < 0:
        N = -N
    # u = arc length around each ring, v = arc length along the profile (both / UV_MM)
    du = np.linalg.norm(np.diff(R, axis=1), axis=2)
    u = np.concatenate([np.zeros((nr, 1)), np.cumsum(du, 1)], 1) / UV_MM
    dv = np.linalg.norm(np.diff(R, axis=0), axis=2)
    v = np.concatenate([np.zeros((1, m)), np.cumsum(dv, 0)], 0) / UV_MM
    UV = np.stack([u, v], 2).reshape(-1, 2)
    P = R.reshape(-1, 3); N = N.reshape(-1, 3)
    I = []
    for i in range(nr - 1):
        for j in range(m):
            a = i * m + j; b = i * m + (j + 1) % m; c = a + m; d = b + m
            I += [(a, b, d), (a, d, c)]
    mesh.add(P, N, fix_winding(P, N, np.array(I)), UV)


def cap(mesh, ring, up, uvfn=None):
    """Flat fan over a ring, normal (0,0,up). uvfn(P)->(n,2) for textured caps."""
    P = np.vstack([ring.mean(0), ring])
    N = np.tile([0, 0, up], (len(P), 1)).astype(np.float64)
    m = len(ring)
    I = np.array([(0, 1 + j, 1 + (j + 1) % m) for j in range(m)])
    mesh.add(P, N, fix_winding(P, N, I), uvfn(P) if uvfn else P[:, :2] / UV_MM)


def rounded_slab(mesh, hw, hh, r, z0, z1, e0, e1, steps=8, cx=0, cy=0, caps=(True, True)):
    """Rounded-rectangle prism from z0 to z1 with edge fillets e0 (bottom) / e1 (top).
    A fillet can be elliptical: (width, height), e.g. a wide soft "pillow" bevel (2.6, 1.6)."""
    (e0w, e0h), (e1w, e1h) = [(e, e) if not isinstance(e, (tuple, list)) else e for e in (e0, e1)]
    rings = []
    for i in range(steps + 1):
        t = math.pi / 2 * i / steps
        inset = e0w * (1 - math.sin(t)); z = z0 + e0h * (1 - math.cos(t))
        rings.append(rr_ring(hw - inset, hh - inset, r - inset, z, cx, cy))
    for i in range(steps + 1):
        t = math.pi / 2 * i / steps
        inset = e1w * (1 - math.cos(t)); z = z1 - e1h + e1h * math.sin(t)
        rings.append(rr_ring(hw - inset, hh - inset, r - inset, z, cx, cy))
    strip(mesh, rings, np.array([cx, cy, (z0 + z1) / 2]))
    if caps[0]: cap(mesh, rings[0], -1)
    if caps[1]: cap(mesh, rings[-1], 1)


def lathe(mesh, profile, cx, cy, segs=64, facing=-1, closed=None):
    """Surface of revolution around the Z axis at (cx, cy).
    profile: [(radius, z), ...] from the outer edge inwards; end at radius ~0.01 to close it.
    facing: -1 for parts on the back (-Z) of the product, +1 for parts on the front."""
    rings = [rr_ring(r, r, r, z, cx, cy, k=segs // 4) for r, z in profile]
    zc = np.mean([z for _, z in profile])
    strip(mesh, rings, np.array([cx, cy, zc - 50 * facing]))
    if closed is not None:
        cap(mesh, rings[-1], closed)


def transform(mesh, M, t=0):
    """Apply a 3x3 matrix + translation (mirrors keep correct winding)."""
    M = np.asarray(M, float)
    for i in range(len(mesh.P)):
        mesh.P[i] = mesh.P[i] @ M.T + t
        mesh.N[i] = mesh.N[i] @ M.T
        if np.linalg.det(M) < 0:
            mesh.I[i] = mesh.I[i][:, [0, 2, 1]]


# Rotations that turn a part built facing +Z (local z) onto another face.
TO_NEG_X = [[0, 0, -1], [0, 1, 0], [1, 0, 0]]   # local +z -> world -x (left side wall)
TO_POS_X = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]]   # local +z -> world +x (right side wall)
SWAP_YZ = [[1, 0, 0], [0, 0, 1], [0, 1, 0]]     # local z -> world y (top / bottom faces)


def decal(mesh, cx, cy, w, h, z, facing):
    """Textured quad (for logos / prints) at depth z. facing=-1 on the back: the UVs are
    mirrored so the texture reads correctly when the product is viewed from behind."""
    P = np.array([[cx - w / 2, cy - h / 2, z], [cx + w / 2, cy - h / 2, z],
                  [cx + w / 2, cy + h / 2, z], [cx - w / 2, cy + h / 2, z]])
    if facing < 0:
        u = (cx + w / 2 - P[:, 0]) / w
    else:
        u = (P[:, 0] - (cx - w / 2)) / w
    UV = np.stack([u, (cy + h / 2 - P[:, 1]) / h], 1)
    N = np.tile([0, 0, float(facing)], (4, 1))
    mesh.add(P, N, fix_winding(P, N, np.array([(0, 1, 2), (0, 2, 3)])), UV)


def _normal_from_height(h, strength):
    gy, gx = np.gradient(h)
    n = np.stack([-gx * strength, gy * strength, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8), 'RGB')


def brushed_normal_map(w=256, h=1024, seed=1, strength=6.0):
    """Tangent-space normal map of fine brushing lines running along U (use with REPEAT).
    On a rounded_slab side wall U runs around the perimeter, so the lines follow the frame."""
    rng = np.random.default_rng(seed)
    rows = rng.normal(size=h)
    k = np.array([1, 2, 3, 2, 1], float); k /= k.sum()
    rows = np.convolve(np.concatenate([rows[-4:], rows, rows[:4]]), k, 'same')[4:-4]
    along = rng.normal(size=(h, w)) * 0.15
    along = (along + np.roll(along, 1, 1) + np.roll(along, -1, 1)) / 3
    return _normal_from_height(rows[:, None] + along, strength * 0.05)


def frost_normal_map(n=512, seed=2, strength=4.0):
    """Isotropic fine grain normal map for matte (frosted / bead-blasted) glass or metal."""
    rng = np.random.default_rng(seed)
    hgt = rng.normal(size=(n, n))
    for _ in range(2):
        hgt = (hgt + np.roll(hgt, 1, 0) + np.roll(hgt, -1, 0) + np.roll(hgt, 1, 1) + np.roll(hgt, -1, 1)) / 5
    return _normal_from_height(hgt, strength * 0.05)


def shadow_gradient(strength=0.45, n=64):
    """Vertical alpha gradient (dark at v=0) for soft contact-shadow skirts around raised parts.
    Use with a black BLEND material on a strip whose v runs outward from the part's base."""
    t = np.linspace(0, 1, n)
    a = (strength * (1 - t) ** 2 * 255).astype(np.uint8)
    return Image.merge('RGBA', [Image.new('L', (4, n), 0)] * 3 + [Image.fromarray(np.tile(a[:, None], (1, 4)))])


def write_glb(out, meshes, MAT, textures=(), generator='TechStore product builder', root_name='Product'):
    """meshes: {name: (Mesh, material_name)}.
    MAT: {name: dict(c=[r,g,b(,a)] linear, m=metallic, r=roughness,
                     tex=<index into textures>, emissive=bool, mask=bool, blend=bool,
                     normal=<texture index>, nscale=<normal strength>, uvs=<UV multiplier>,
                     cc=<clearcoat 0..1>, cc_r=<clearcoat roughness>,
                     etex=<emissive texture index>, ef=[r,g,b] emissive factor)}.
    cc adds a glossy clear layer (KHR_materials_clearcoat): soft reflections over a matte base,
    which is what makes glass backs and anodised frames look rich instead of painted.
    textures: list of PIL images, or (image, 'repeat') for tiling detail maps (embedded as PNG).
    uvs scales a mesh's UVs at write time (e.g. 3 = the detail map repeats every UV_MM/3 mm)."""
    binbuf = bytearray(); views, accs = [], []

    def push(data, target=None):
        while len(binbuf) % 4: binbuf.append(0)
        off = len(binbuf); binbuf.extend(data)
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target: v['target'] = target
        views.append(v); return len(views) - 1

    def acc(arr, typ, comp, target, minmax=False):
        v = push(arr.tobytes(), target)
        a = {'bufferView': v, 'componentType': comp, 'count': len(arr), 'type': typ}
        if minmax: a['min'] = arr.min(0).tolist(); a['max'] = arr.max(0).tolist()
        accs.append(a); return len(accs) - 1

    mat_names = list(MAT); materials = []; ext_used = set()
    for n in mat_names:
        d = MAT[n]
        c = list(d['c']) + ([1.0] if len(d['c']) == 3 else [])
        pbr = {'baseColorFactor': c, 'metallicFactor': d['m'], 'roughnessFactor': d['r']}
        mm = {'name': n, 'pbrMetallicRoughness': pbr}
        if 'tex' in d: pbr['baseColorTexture'] = {'index': d['tex']}
        if 'normal' in d: mm['normalTexture'] = {'index': d['normal'], 'scale': d.get('nscale', 1.0)}
        if d.get('emissive'):
            mm['emissiveTexture'] = {'index': d['tex']}; mm['emissiveFactor'] = [0.85, 0.85, 0.85]
        if 'etex' in d:
            mm['emissiveTexture'] = {'index': d['etex']}; mm['emissiveFactor'] = d.get('ef', [1, 1, 1])
        elif 'ef' in d:
            mm['emissiveFactor'] = d['ef']   # small constant lift, e.g. a bevel that must read lighter
        if d.get('cc'):
            mm.setdefault('extensions', {})['KHR_materials_clearcoat'] = {
                'clearcoatFactor': d['cc'], 'clearcoatRoughnessFactor': d.get('cc_r', 0.1)}
            ext_used.add('KHR_materials_clearcoat')
        if d.get('mask'): mm['alphaMode'] = 'MASK'; mm['alphaCutoff'] = 0.5
        if d.get('blend'): mm['alphaMode'] = 'BLEND'
        materials.append(mm)

    gl_meshes, nodes = [], []
    for name, (m, mat) in meshes.items():
        P, N, UV, I = m.arrays()
        N = N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-12)
        attrs = {'POSITION': acc(P.astype(np.float32), 'VEC3', 5126, 34962, True),
                 'NORMAL': acc(N.astype(np.float32), 'VEC3', 5126, 34962)}
        if any(k in MAT[mat] for k in ('tex', 'normal', 'etex')):
            attrs['TEXCOORD_0'] = acc((UV * MAT[mat].get('uvs', 1.0)).astype(np.float32), 'VEC2', 5126, 34962)
        # 16-bit indices whenever the mesh allows it: half the index bytes (a phone downloads the file over LTE)
        ind = (acc(I.astype(np.uint16).reshape(-1), 'SCALAR', 5123, 34963) if len(P) < 65536 else
               acc(I.astype(np.uint32).reshape(-1), 'SCALAR', 5125, 34963))
        gl_meshes.append({'name': name, 'primitives': [{'attributes': attrs, 'indices': ind,
                                                         'material': mat_names.index(mat)}]})
        nodes.append({'name': name, 'mesh': len(gl_meshes) - 1})
    ivs, wraps = [], []
    for t in textures:
        im, wrap = t if isinstance(t, tuple) else (t, 'clamp')
        b = io.BytesIO(); im.save(b, 'PNG', optimize=True); ivs.append(push(b.getvalue())); wraps.append(wrap)
    gltf = {
        'asset': {'version': '2.0', 'generator': generator},
        'scene': 0, 'scenes': [{'nodes': [0]}],
        'nodes': [{'name': root_name, 'children': list(range(1, len(nodes) + 1)), 'scale': [0.001] * 3}] + nodes,
        'meshes': gl_meshes, 'materials': materials, 'accessors': accs, 'bufferViews': views,
        'buffers': [{'byteLength': 0}],
    }
    if ext_used:
        gltf['extensionsUsed'] = sorted(ext_used)
    if ivs:
        gltf['images'] = [{'bufferView': v, 'mimeType': 'image/png'} for v in ivs]
        gltf['samplers'] = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071},
                            {'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]
        gltf['textures'] = [{'source': i, 'sampler': 1 if w == 'repeat' else 0} for i, w in enumerate(wraps)]
    while len(binbuf) % 4: binbuf.append(0)
    gltf['buffers'][0]['byteLength'] = len(binbuf)
    js = json.dumps(gltf, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    data = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(binbuf))
    data += struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(binbuf), 0x004E4942) + bytes(binbuf)
    open(out, 'wb').write(data)
    tris = sum(len(np.concatenate(m.I)) for m, _ in meshes.values())
    print(f'wrote {out}: {len(data)} bytes, {tris} triangles, {len(meshes)} meshes')
    return data
