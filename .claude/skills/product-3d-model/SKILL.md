---
name: product-3d-model
description: Build a clean, accurate, high-quality 3D model (.glb) of a store product (phone, tablet, laptop, watch, earbuds, console, accessory…) from reference photos, or fix a low-quality / AI-generated GLB. Use whenever the owner asks to make, improve or "sifatli" a 3D model ("3d model yasa", "3d modelni yaxshila", "rasmdagidek qil") for the TechStore Mini App.
---

# Product 3D model (parametric GLB)

AI image-to-3D (TRELLIS, ChatGPT GLBs) gives blobby geometry, flat vertex colours, no normals
and wrong details. For products with clean industrial shapes, build the model **parametrically**
from measured primitives instead. That is how the reference result here was made:
`examples/iphone16pro/build.py`, an iPhone 16 Pro that the owner approved as "ideal".

Tools in this skill (all paths relative to this folder):

| File | What it does |
|---|---|
| `scripts/glbkit.py` | Primitives: `rr_ring`, `rounded_slab` (rounded box with filleted edges), `lathe` (lens, button, knob), `cap`, `decal` (logo/print quad), `transform` (+ `TO_NEG_X`, `TO_POS_X`, `SWAP_YZ`), `write_glb` (PBR materials, PNG textures, normal maps), `srgb_to_linear`, and the surface-detail maps `brushed_normal_map` and `frost_normal_map`. Strips and caps carry UVs in `UV_MM` millimetre units, so detail maps tile at a real-world scale. |
| `scripts/svg_mask.py` | SVG path → crisp alpha mask, for logos and prints |
| `scripts/render/setup.sh`, `render.js`, `preview.html` | Headless three.js renders: front, back, sides, bottom, hero views |
| `scripts/compare.py` | Sheet with the reference photo next to the renders |
| `scripts/calibrate.py` | Measures reference colours (`--sample`) and tunes material colours until the renders match |
| `examples/iphone16pro/` | Full worked example: measurements, materials and textures |
| `examples/iphone18promax/` | The most detailed example: stacked lenses, brushed frame, polished lips, button gaps, matte back with clearcoat, flash diffuser and glow, contact shadows |
| `scripts/organic.py` | Curved / sculpted products (mice, earbuds, controllers): `footprint_from_mask` (top-view half-width), `profile_from_mask` (side-view height), `polar_outline`, `height_body` (smooth closed body: height field + vertical wall + bottom fillet), `flat_cap` (cap with any normal), `Projector` + `surface_patch` (decals and raised parts that hug the body, e.g. side buttons, prints, ports) |
| `examples/superlight-x3/` | Worked organic example: Logitech PRO X SUPERLIGHT X3 mouse from a product sheet. Body from silhouettes, textures painted in mm (seams, LED, logo, bottom plate/feet/sensor), displaced side buttons, side print, USB-C, tread-block scroll wheel |

For the most detailed result, also look at the iPhone 18 Pro Max techniques described under
"Detail checklist" below.

## Organic products (mouse, earbuds…) — what worked for the Superlight

- **Body:**
  - Take the top-view silhouette from the sheet with a threshold (white product on dark: `L > 70`, then `binary_fill_holes`).
  - Smooth `w(z)` with a Savitzky–Golay filter.
  - Take the centre-line height from the cleanest side-profile panel.
  - Build `height_body` with `y = HW + (Hlong(z) − HW)·(1 − (|x|/w(z))^p)^(1/q)`; p≈3, q≈2.2 gives the broad mouse back.
  - Round the heel off over the last ~9 mm, or the rear gets a vertical face.
  - Better: fit the shape to all sheet silhouettes (see "Silhouette fitting" below).
- **Never smooth the polar outline `R(θ)` after `polar_outline`.** The rim must sit exactly on `w(z)`. The dome has a vertical tangent there, so a 0.1 mm error became mm-high spikes.
- **The dome must start AT the pole** (rho = 0). `height_body` does this and fixes the pole normal. Otherwise a small hole shows the inside, as a grey blob on the top.
- **Compare with the SAME camera as the photos.** Product sheets are close-up perspective shots. With the default near-orthographic preview (fov 12) the shape looked "wrong" in a way that was really the camera. Use `"fov":35, "z":≈1.1–1.2` views next to each angled photo before judging proportions.
- **The cross-section changes along the length.**
  - Make `p` a function of z: ~3.2 at the rear (round back), rising to ~7 at the front (a flat, wide button deck with tight shoulders).
  - Use q≈3, a taller wall (`HW` ≈6.5) and a big bottom fillet (≈5.5) so the sides tuck in towards the base.
  - The owner rejected the version with one constant `p` ("shakli … rasmdagidek emas").
- **Main-button parting lines are 3D `ribbon()`s, not texture.** Build one closed loop:
  - rear seam on the top (`Projector 'top'`);
  - down each side (`'side±x'`), easing from the rear corner height to the lip (`y0 − (y0 − ylip)·u^1.8`);
  - across the front along the level curve `y = YLIP` taken from the body rings;
  - plus the centre split along the top and down the front face.
  - Painted seams smeared on steep faces and stopped short of the front. The owner said the button edges were "not in their place".
- **Undercuts (a chin under overhanging buttons):** shift rings RADIALLY inwards with `post=`, weighted by the
  direction from the centre (front only) and by height below the lip (`chin_recess` in the example). Every
  wall/fillet ring has one height, so the rows stay ordered. An earlier `post` that weighted by z folded the
  near-vertical front rows into each other (holes); weighting fillet rings by z also left a bulging "jaw".
- **Taller front face:** `height_body` takes `hw` per theta. Give `hfun` the same `HWZ(z)` so the outline
  meets the wall, and lower `q` towards the nose so the deck runs down to the lip over a tight edge.
- **Silhouette fitting (`examples/superlight-x3/fit.py`):** one free perspective camera per sheet view plus
  ~18 shape parameters (`Hlong` controls, `p(z)`, q, wall, fillet), maximising IoU of a PIL-rasterised
  low-res mesh (Nelder-Mead for cameras, Powell for shape). Mean IoU 0.92 over 8 views.
  - **Validate thin ends against close-ups.** The fit is dominated by big areas. It drove the tip height
    negative (a sloping nose) and the owner said "uch qismi o'xshamagan". Read the nose from the cleanest side
    profile instead and join it with one monotone `PchipInterpolator` curve. A linear blend between the two
    curves left a kink that showed as a ridge across the deck.
  - **Mirror minima:** for a symmetric product the fit can land on the mirrored side (az −130 vs the true
    front-left). Check each fitted camera's render for the right side features before trusting it.
  - `tipcmp.py` renders nose close-ups with the fitted cameras next to the sheet crops.
- **Placing side details by back-projection (`projcmp.py`, `btnsolve.py`):** project a grid of (z, y) points
  on the side surface through a view's FITTED camera (the fit's own `project()`, no renderer) and pick, for
  each pixel clicked on the photo (button caps, seam points), the nearest projected grid point -> mm on the
  body. Then draw the model's outlines back onto the photo to confirm. This fixed the side buttons ("yon
  tugmalar joyida emas"): they were ~10 mm too far back, too long and not tilted enough, because a stylised
  flat panel of the sheet had been trusted over the angled photos. Buttons on one tilted line
  (`BY(z)`, rear higher) and rounded-rectangle ends match the close-up better than full pills; the side seam
  runs ~3 mm above them, parallel (pchip through back-projected seam points).
- **Button SHAPE and border, not just position ("tugma shakliga … va chegaralarga etibor bermayapsan"):**
  trace each button outline point by point on the clearest photo (centre of the dark gap), back-project the
  points (`btnshape.py`), low-pass the closed curve (keep ~6 Fourier harmonics) and build the face from its
  signed-distance field. Generic pills/rounded rectangles were rejected: the real ends were slanted and
  parallel, the front button tapered, the rear end rounder. Border: near-black gap texture ring ~0.35 mm,
  about twice as wide on the lower edge (shadow); face 0.85 mm proud with a 0.45 mm rounded edge and a slight
  crown. Do NOT sink the gap below the shell with negative displacement: it disappears under the body.
- **Main-button borders ("asosiy tugmalar chegarasi"):** model the parting line like the close-ups, not as a
  flat dark line: `parting()` = near-black gap strip + the button's rounded edge (a strip whose normals tilt
  ~65 deg into the gap -> bright rim) + a smaller shell-side edge. The gap widens towards the front lip
  (~1.6 mm under the overhang) and the side seam rolls into the lip as ONE smooth curve: Gaussian-smooth the
  loop with a large sigma at the front corners, snap it back onto the body, and smooth the snapped normals
  along the curve (nearest-vertex normals jump at the overhang edge -> notches). Never let the KD-tree snap
  onto the recessed chin. Flat ribbons on the 90-degree lip edge broke up into stripes.
- **Re-check silhouettes after every local shape edit** (`silhcmp.py`: current body through each fitted
  camera vs the sheet mask, IoU + red/green outlines). Hand-made nose changes had silently dropped the side
  view IoU 0.946 -> 0.912; `nosefit.py` refits just the front centre-line knots with everything else fixed.
  Use only the views whose camera fit is trustworthy (here back_ang / top_ang / back were mirrored minima).
- **A module-level variable reused later in build.py** (`w` for a texture width) silently broke `halfw`,
  which closes over the footprint `w`; keep footprint names unique.
- **`pkill -f <pattern>` / `pgrep -f` inside a Bash command match that command's own shell** and kill it.
  Use a PID (`$!`) or a pattern that cannot appear in the command line.
- **The preview's ground shadow (`sh`)** can draw radial streak lines near a deep undercut; it is the
  preview's shadow map, not the model (render without `sh` to check).
- **Paint top/bottom details into textures in millimetres** (planar UV from x, z):
  - top: seams, LED, logo, wheel slot;
  - bottom: plate, feet, sensor, text.
  - Keep painted lines ≥1.5 mm inside the outline, and stop them before steep faces (the front). Otherwise the planar texture smears down the near-vertical walls.
- **Side and front details** (side buttons, side print, ports): `Projector(P, N, 'side+x'|'side-x'|'front')` + `surface_patch`. Use an alpha-MASK texture, plus `disp` for raised parts (signed-distance pill → rounded 1 mm bump). Keep the patch box inside the region the projector can see (n·axis > 0.3).
- **Wheels/knobs:** build around the Z axis with `strip` rings (tread = radius modulation: two staggered rows of blocks + centre groove), then `transform(…, TO_POS_X)`.
- **Logos from a large clean close-up:** if no vector source exists, construct the mark from primitives and fit its parameters to the close-up with an IoU optimiser (the Logitech G: half-annulus + L-block). Never trace pixels.
- **Mouse axes:** front = +Z; the user's LEFT side (thumb buttons on a right-handed mouse) = +X. Seen from the top with the front up, +X is on the image left; seen from below, on the image right. Render top/bottom with `"up":"0,0,1"`.

## Workflow

1. **Get references.**
   - Ask for (or find) a clean product sheet: front, back, both sides and bottom, ideally on white.
   - One multi-view image like Apple's product sheet is perfect. The screen wallpaper image is optional.
   - Never invent details you cannot see. Ask instead (the owner's rule: no fabricated data).
2. **Measure — study EVERY part of the sheet before building.** The owner wants a 1:1 copy ("1ga1 kopiya"). Measuring only the obvious parts cost several rounds.
   - Take the real outer size (W×H×T in mm) from the spec sheet and derive mm per pixel from the photo.
     - Use separate X and Y scales when the sheet is stretched.
     - Use each view's own scale: side, top and bottom views are drawn at different scales.
   - Make a gridded zoom of every view: front top, back top, back bottom, each side, top, bottom. Draw red lines every 10 px (5 px for small views) with PIL, ×3–5 upscale, then read coordinates off the grid.
   - Measure:
     - outer edges;
     - corner radii, for the body and for raised blocks, both outer and inner (inner = flat top after the bevel);
     - bevel widths;
     - every hole, button, slot and antenna line, and how many there are;
     - logo bbox.
   - Find thin bands by scanning pixel rows / columns, e.g. metal rim → black border → screen on the front (`a[y, x0:x1]` printed as RGB).
   - Find button positions by scanning the silhouette edge columns of the front/back views for runs that stick out.
   - Use the detail close-ups for structure (lens layers, SIM tray holes, button pockets). If several views disagree, the newest sheet wins.
   - Convert to mm relative to the product centre.
   - Record every number in the build script with a comment saying where it came from.
   - Before delivering, render the SAME framing as each sheet crop and look at them side by side with `compare.py`. Do this for the plateau, the front top, the lens, the buttons, the SIM tray, the top and the bottom.
   - For a close-up the owner sends (e.g. a 341×191 camera crop), derive mm/px from the phone width visible in it. Render a view with the same width, height and centre: `z` = view height / (2·tan 6°) / model diagonal, `t` = crop centre in metres. Then paste both into one image at the same size. `compare.py` tight-crops renders, so it is not a pixel-aligned comparison. Move lenses and blocks until the centres line up within ~1 mm.
3. **Build.**
   - Copy `examples/iphone16pro/build.py` as a template.
   - Keep the conventions: mm units, Y up, front +Z, back −Z. `write_glb` scales to metres.
   - Body: `rounded_slab` with fillets.
   - Glass panels: separate thin slabs.
   - Round parts: `lathe` with ≥64 segments (96 for large lenses).
   - Side parts: build facing +Z, then `transform(..., TO_NEG_X / TO_POS_X / SWAP_YZ)`.
   - Holes and ports: dark flush caps just outside the surface.
   - Logos and prints: `decal` + a mask from `svg_mask.py`.
4. **Render and compare.**
   ```
   bash scripts/render/setup.sh                 # once per session (installs three + playwright-core outside the repo)
   node scripts/render/render.js model.glb renders
   python3 scripts/compare.py sheet.jpg --ref ref.png renders/front.png renders/back.png renders/left.png renders/right.png
   ```
   Look at the sheet with the Read tool and fix every mismatch before showing the owner.
   Add `"sh":1` to a view for a model-viewer-like ground shadow on hero shots. Add close-up views
   (`{"name":"cam","a":180,"z":1.2,"t":"x,y,0"}`, t in metres) for small details.
5. **Match colours.**
   - `python3 scripts/calibrate.py --sample ref.png x0,y0,x1,y1` gives the median sRGB of each part (body, frame, logo…).
   - Put the measured values in a probe config and run `calibrate.py config.json`. See the docstring for the format.
   - Stop when every probe reports "got" equal to "want".
6. **Deliver.**
   - Send the `.glb` plus a preview or compare sheet with SendUserFile.
   - The owner uploads it in Admin → product edit → "🧊 3D model (.glb)". The API is `POST /api/admin/products/:pid/model3d`, raw body, ≤ 40 MB.
   - The models are deliverables, not repo files: don't commit them unless asked.

## Detail checklist (what made the iPhone 18 Pro Max "eng sifatli")

- **Lenses:** a stack of `lathe` rings, not one disc:
  - polished outer ring with a chamfer and a wide flat top;
  - a dark metal step;
  - black glass with a faint grey concentric ring;
  - a dark barrel ring;
  - a coated element: metallic 1.0, dark navy, so the environment paints the blue highlights;
  - a small centre element;
  - a transparent sapphire cover.
  Raise the stack about 1.6 mm above the plateau to give the profile real depth.
- **Frame:**
  - brushed side band: `normal=brushed_normal_map`, lines along the perimeter;
  - polished chamfer "lips" (thin annulus strips, roughness ~0.12) where the frame meets the glass. These give the bright edge lines.
- **Matte back glass:** roughness ~0.55 plus `frost_normal_map` at a low `nscale`.
- **Buttons, SIM tray:** they sit in a shallow pocket ("cheti sal qoraygan", the owner asked for this).
  - Sink the button base 0.25 mm into the frame.
  - Add a thin near-black gap ring of ~0.2 mm.
  - Add a soft `ao_btn` shadow skirt (~0.4 mm, `shadow_gradient(0.6)`) fading out onto the frame.
  - Add a polished lip ring on the button face for the highlight edge.
  - See `pocket()` in the iPhone 18 example.
- **Camera plateau:** measure its bevel on a gridded zoom of the sheet. Draw red lines every 10 px with PIL and read the coordinates; don't eyeball a small crop.
  - The iPhone 18 bevel is a wide soft "pillow" (2.6 mm wide × 1.6 mm high, an elliptical fillet `e0=(w, h)`).
  - Build it as a separate glossy `plateau_rim` mesh with a small `ef` lift so it reads lighter, as in the photo. The flat top is its own cap.
  - Give the base a thin, soft (not black) groove line.
- **Flash:** a polished rim, a white diffuser cap with planar UVs and a colour texture (barely visible Fresnel rings, about ±1%), and an emissive texture: a warm LED core slightly off-centre plus a soft halo. Never cover it with the dark sapphire material, which turns it grey. The owner rejected both the grey version and the one with strong rings.
- **Bezel:** keep the black border around the display about 1.3–1.5 mm. Copying a stylised sheet's thick bezel was rejected ("juda qalin").
- **Avoid the "painted / plain" look ("g'alati oddiy"):**
  - add `cc`/`cc_r` (clearcoat) on glass, the plateau and the frame;
  - add `ao` contact-shadow skirts (strip + `shadow_gradient()`, BLEND black, `uvs` so v spans 0..1) around the plateau base and each lens;
  - add a small polished rim around mics.
- **Close-up renders:** check lens, corner, button and camera-bump-profile renders against the sheet's detail crops, not just the four ortho views.
- **Lighting and shadows:** these come from the viewer (the Mini App's model-viewer already has `shadow-intensity` and a neutral environment). The GLB supplies geometry and materials. `preview.html` matches model-viewer: Neutral tone mapping, exposure 1.05.

## Pitfalls already hit (do not repeat)

- **Mirroring.** Seen from the back, +X is on the viewer's LEFT. An iPhone camera block is top-left from the back, so it sits at +X. The ChatGPT model had it mirrored. The bottom view in product sheets is usually screen-up: speaker on the right.
- **Z-fighting.**
  - Keep ≥0.05 mm between stacked surfaces; 0.1 mm or more is better for big ones.
  - The screen sits 0.12 mm above the front glass.
  - Decals and shadow skirts sit ≥0.1 mm above the surface. At 0.03 mm the logo showed stripes in oblique views.
- **Colours are linear** in glTF, not sRGB. Use `srgb_to_linear()` as a start, then calibrate. Metals render darker than their base colour, so the calibration step matters.
- **Saturated light colours clip.** A light blue's B channel saturates at 1.0. Matching R and G per channel then turns it grey-cyan. `calibrate.py` now blends towards the target hue when a channel clips, the lowest colour error (dE ≈ 3.6) measured on the iPhone 18 blue. Keep a probe's "also" list free of materials that should be darker (e.g. antenna bands), or they get washed out.
- **Lighting is not colour.** A gradient on the reference (bright top, dark bottom) comes from studio light. Keep one flat material colour and say so.
- **Logo the same colour as the body.** If it truly is the same colour, it becomes invisible head-on. Differentiate by finish (lower roughness) plus a few percent brightness, and match the logo colour measured from the photo.
- **Logos.**
  - Rasterise from a vector source, e.g. Simple Icons (CC0), with `svg_mask.py`.
  - Never hand-draw them or trace a blurry photo: the owner rejected both.
  - Only put a brand mark on a model of that brand's genuine product.
- **Textures from AI models:** crop off baked bezels and white corners before reusing them.
- **The Mini App viewer:** it is model-viewer, loaded from the jsdelivr CDN. If the CDN is blocked in the sandbox, verify with `render.js` and tell the owner that the in-app view still needs a look.
- **Keep it light:** ~30k triangles and ~1.4 MB is plenty for a phone; never ship more than ~3–4 MB. The
  owner opens the 3D view on LTE: the 7.5 MB mouse v6 sat on "3D model tayyorlanmoqda…" for ages. The bytes
  were geometry, not textures: an alpha-masked detail patch kept its whole fine grid (crop it to the
  triangles the mask shows), a 480-step outline (360 is enough), and 32-bit indices (`write_glb` now writes
  16-bit when a mesh has < 65536 vertices). Check `len(gzip.compress(glb))` too — that is what travels.

## Communication

The owner writes in Uzbek; answer in Uzbek. Show a picture with every version, list what changed,
and be explicit about what was not verified.
