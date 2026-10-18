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
| `scripts/glbkit.py` | Primitives: `rr_ring`, `rounded_slab` (rounded box with filleted edges), `lathe` (lens, button, knob), `cap`, `decal` (logo/print quad), `transform` (+ `TO_NEG_X`, `TO_POS_X`, `SWAP_YZ`), `write_glb` (PBR materials + PNG textures), `srgb_to_linear` |
| `scripts/svg_mask.py` | SVG path → crisp alpha mask, for logos and prints |
| `scripts/render/setup.sh`, `render.js`, `preview.html` | Headless three.js renders: front, back, sides, bottom, hero views |
| `scripts/compare.py` | Sheet with the reference photo next to the renders |
| `scripts/calibrate.py` | Measures reference colours (`--sample`) and tunes material colours until the renders match |
| `examples/iphone16pro/` | Full worked example: measurements, materials and textures |

## Workflow

1. **Get references.**
   - Ask for (or find) a clean product sheet: front, back, both sides and bottom, ideally on white.
   - One multi-view image like Apple's product sheet is perfect. The screen wallpaper image is optional.
   - Never invent details you cannot see. Ask instead (the owner's rule: no fabricated data).
2. **Measure.**
   - Take the real outer size (W×H×T in mm) from the spec sheet and derive mm per pixel from the photo.
   - Crop and zoom each area (camera block, buttons, ports) with PIL and read pixel positions.
   - Convert to mm relative to the product centre.
   - Record every number in the build script with a comment saying where it came from.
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
   Look at the sheet with the Read tool and fix every mismatch before showing the owner. Add close-up views
   (`{"name":"cam","a":180,"z":1.2,"t":"x,y,0"}`, t in metres) for small details.
5. **Match colours.**
   - `python3 scripts/calibrate.py --sample ref.png x0,y0,x1,y1` gives the median sRGB of each part (body, frame, logo…).
   - Put the measured values in a probe config and run `calibrate.py config.json`. See the docstring for the format.
   - Stop when every probe reports "got" equal to "want".
6. **Deliver.**
   - Send the `.glb` plus a preview or compare sheet with SendUserFile.
   - The owner uploads it in Admin → product edit → "🧊 3D model (.glb)". The API is `POST /api/admin/products/:pid/model3d`, raw body, ≤ 40 MB.
   - The models are deliverables, not repo files: don't commit them unless asked.

## Pitfalls already hit (do not repeat)

- **Mirroring.** Seen from the back, +X is on the viewer's LEFT. An iPhone camera block is top-left from the back, so it sits at +X. The ChatGPT model had it mirrored. The bottom view in product sheets is usually screen-up: speaker on the right.
- **Z-fighting.**
  - Keep ≥0.05 mm between stacked surfaces; 0.1 mm or more is better for big ones.
  - The screen sits 0.12 mm above the front glass.
  - Decals sit 0.03 mm above the surface.
- **Colours are linear** in glTF, not sRGB. Use `srgb_to_linear()` as a start, then calibrate. Metals render darker than their base colour, so the calibration step matters.
- **Lighting is not colour.** A gradient on the reference (bright top, dark bottom) comes from studio light. Keep one flat material colour and say so.
- **Logo the same colour as the body.** If it truly is the same colour, it becomes invisible head-on. Differentiate by finish (lower roughness) plus a few percent brightness, and match the logo colour measured from the photo.
- **Logos.**
  - Rasterise from a vector source, e.g. Simple Icons (CC0), with `svg_mask.py`.
  - Never hand-draw them or trace a blurry photo: the owner rejected both.
  - Only put a brand mark on a model of that brand's genuine product.
- **Textures from AI models:** crop off baked bezels and white corners before reusing them.
- **The Mini App viewer:** it is model-viewer, loaded from the jsdelivr CDN. If the CDN is blocked in the sandbox, verify with `render.js` and tell the owner that the in-app view still needs a look.
- **Keep it light:** ~30k triangles and ~1.4 MB is plenty for a phone.

## Communication

The owner writes in Uzbek; answer in Uzbek. Show a picture with every version, list what changed,
and be explicit about what was not verified.
