# Strategy — Draw the Cutest Puppy

## The idea

One golden-retriever puppy, front-facing, filling the frame: the whole
image is engineered for the first-glance "aww" the judge weighs first.

- **Cuteness first:** oversized glossy eyes with two catchlights each,
  a tiny pink tongue sticking out, a pink bow, rosy cheek blush, and
  little pink toe beans on the front paws. Every element is a classic
  cute trigger, and nothing else competes with the face.
- **Craft:** the puppy is painted by a small software rasterizer with
  soft 3D-style shading — a warm key light from the upper left, rim
  light, a cream blaze, fur fringe, and a creamy bokeh background with
  a warm sun glow. The palette stays warm and photographic (gold,
  cream, blush pink) instead of flat cartoon colours.
- **Originality:** the portrait is drawn entirely with code (shapes,
  pixels, procedural fur) — no photo, no copied artwork. The
  composition (big head, small body, paws forward) is a deliberate
  "puppy portrait" rather than a generic side-view dog.
- **Fit:** one puppy, one image, exactly the brief.

## Execution

`main.ts` renders a 1024x1024 PNG deterministically (fixed seed, no
network, no clock) in ~3 seconds, well inside the 60-second budget and
the 1 MiB / 1024x1024 gate (272,025 bytes). Two runs produce
byte-identical output (same sha256), so the grader's two runs agree.
