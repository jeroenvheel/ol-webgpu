# Benchmark

`npm run bench -- --layers=ol,webgl2,webgpu` (examples/bench.html in
Playwright Chromium, AMD Radeon R9 200, D3D11, 1100×900 map, all features in
view, one layer). Milliseconds, lower is better. A frame is `renderSync()`
plus a 1-pixel readback of the canvas, so it includes the GPU work. The
numbers are those of 0.1.0-beta.17, the median of three runs (ol's layer:
two).

**End to end per layer**

| Data set | | ol WebGLVector | WebGL2 | WebGPU |
|---|---|---|---|---|
| 1M points | ready (add layer → rendercomplete) | 847 | **609** | 617 |
| | frame (pan, no rebuild) | 47.8 | 12.5 | **11.4** |
| | pick (`forEachFeatureAtPixel`) | 0.00 | 0.09 | 0.09 |
| 200k lines | ready | 1717 | 548 | **545** |
| | frame | 359.8 | 14.8 | **14.0** |
| | pick | 0.01 | 0.03 | 0.03 |
| 100k polygons | ready | 1826 | 436 | **433** |
| | frame | 237.9 | **6.7** | **6.7** |
| | pick | 0.01 | 0.02 | 0.02 |

**Strokes with fewer vertices**

Since beta.17 a layer of many segments gets its strokes again with the
vertices left out that do not show in a view (the `simplify` option, on by
default; [how it works](how-it-works.md)). With and without, WebGL2 / WebGPU:

| | beta.16 | beta.17 |
|---|---|---|
| 100k polygons, frame | 11.5 / 11.6 | 6.7 / 6.7 |
| 200k lines, frame | 15.0 / 14.4 | 14.8 / 14.0 |
| 100k polygons, ready | 445 / 447 | 436 / 433 |
| 200k lines, ready | 567 / 566 | 548 / 545 |
| big layer, heap added (MB, `ol/Feature`) | 235 / 235 | 235 / 235 |
| big layer, GPU process (MB, one run) | 518 / 467 | 655 / 541 |

- The outlines of the polygons are drawn with 485 000 of their 1.2 million
  segments in the view of the benchmark: a frame takes 4.8 ms less.
- The lines of the benchmark are random walks, which keep over 60% of their
  segments at the zoom of the benchmark: they get strokes with fewer
  vertices for views 4 and 8 times coarser only, and a frame at the zoom of
  the benchmark is what it was.
- They are made in the worker after the first frame (440 to 480 ms for these
  layers), so the first render is not later.
- They cost GPU memory, at most as much again as the strokes themselves: 74
  MB on WebGPU and 138 MB on WebGL2 for the big layer of the memory test
  (300 000 points, 200 000 lines, 50 000 polygons). The heap is the same.
- The full report of this machine:
  [bench/machine-2026-12-03-amd-radeon-r9-200-series.md](../bench/machine-2026-12-03-amd-radeon-r9-200-series.md).

**On other GPUs**

The same benchmark of 0.1.0-beta.17 on a laptop with two GPUs (`npm run
bench:machine`, 12 cores, median of three runs; ol's layer one run), next to
the numbers above. WebGL2 / WebGPU:

| Data set | | AMD Radeon R9 200 | Intel Iris Xe | NVIDIA T550 Laptop GPU |
|---|---|---|---|---|
| 1M points | ready | 609 / 617 | 480 / 533 | 542 / 389 |
| | longest time without a frame | 77 / 171 | 141 / 78 | 175 / 71 |
| | frame | 12.5 / 11.4 | 86.6 / 24.6 | 21.1 / 20.1 |
| | frame, ol WebGLVector | 47.8 | 137.5 | 65.6 |
| 200k lines | ready | 548 / 545 | 497 / 518 | 643 / 423 |
| | longest time without a frame | 79 / 89 | 80 / 119 | 191 / 88 |
| | frame | 14.8 / 14.0 | 33.3 / 37.1 | 17.5 / 15.4 |
| | frame, ol WebGLVector | 359.8 | 401.5 | 400.3 |
| 100k polygons | ready | 436 / 433 | 424 / 406 | 424 / 347 |
| | longest time without a frame | 62 / 66 | 97 / 67 | 122 / 64 |
| | frame | 6.7 / 6.7 | 13.7 / 11.5 | 8.3 / 7.8 |
| | frame, ol WebGLVector | 237.9 | 277.9 | 271.1 |

- The first render is 350 to 650 ms on all three. A pick is 0.02 to 0.09 ms
  everywhere.
- A frame of polygons is 30 to 46% shorter than in beta.16 on all three, with
  the strokes with fewer vertices: 22.4 / 21.4 to 13.7 / 11.5 ms on the Intel
  GPU, 13.9 / 11.1 to 8.3 / 7.8 ms on the NVIDIA GPU. Lines and points are
  what they were.
- The Intel GPU needs 33 to 37 ms for a frame of lines, and for a million
  points 87 ms on WebGL2 where WebGPU needs 25.
- WebGPU is the backend to take on both GPUs of the laptop: as fast or faster
  a frame but for lines on the Intel GPU (37 against 33 ms), and 70 to 120 ms
  without a frame where WebGL2 has up to 190.

What a frame of strokes is made of differs per GPU. With every vertex
(`simplify: false`), WebGL2 / WebGPU:

| | AMD Radeon R9 200 | Intel Iris Xe | NVIDIA T550 Laptop GPU |
|---|---|---|---|
| 200k lines, frame | 14.4 / 14.0 | 31.1 / 32.7 | 17.4 / 18.3 |
| a quarter of the pixels | 14.4 / 12.6 | 26.9 / 27.5 | 15.9 / 17.1 |
| all strokes 1 px wide | 15.2 / 12.8 | 23.6 / 25.7 | 18.2 / 16.9 |
| a vertex shader that does next to nothing | 13.4 / 13.3 | 27.2 / 28.9 | 13.0 / 13.3 |
| a fragment shader that does next to nothing | 13.7 / 13.6 | 21.6 / 21.5 | 14.2 / 14.9 |
| both | 13.3 / 13.5 | 21.4 / 22.2 | 12.2 / 9.4 |

- On the Radeon a frame of strokes is the number of segments and little
  else: plain quads in one colour take over 90% of the time.
- On the Intel GPU a third of the frame is the fragment shader (31 to 22 ms
  without it), and the width of a stroke counts.
- On the NVIDIA GPU the vertex shader is a quarter of the frame, and both
  shaders together 30 to 50%.
- The shaders that do next to nothing draw no joins, no caps and no smooth
  edge: they are the most a lighter stroke shader could give, not what one
  would give.
- For points the pixels count on all three: a million points with a quarter
  of the pixels take 8.9 / 9.1 ms on the Radeon, 32.4 / 15.0 on the Intel and
  12.8 / 9.8 on the NVIDIA GPU.

The reports: [Radeon](../bench/machine-2026-12-03-amd-radeon-r9-200-series.md),
[Intel](../bench/machine-2026-12-04-intel.md) and
[NVIDIA](../bench/machine-2026-12-04-nvidia-t550-laptop-gpu.md); those of
beta.16: [Intel](../bench/machine-2026-12-02-intel.md) and
[NVIDIA](../bench/machine-2026-12-03-nvidia-t550-laptop-gpu.md) (their rows
"map of half the size" say little: at the zoom of the benchmark the data
fits a map of half the size nearly whole).

**Per release**

![Time to first render per release: 1M points, 200k lines and 100k polygons on WebGL2 and WebGPU, with ol's WebGLVector layer as a reference](../bench/first-render.svg)

Every release was built again and measured on the same machine on one day
([bench/history-2026-11-26.md](../bench/history-2026-11-26.md), numbers in
`bench/history.json`, chart by `node bench/chart.js`). Time to first render,
median of three runs:

| Release | Points WebGL2 | Points WebGPU | Lines WebGL2 | Lines WebGPU | Polygons WebGL2 | Polygons WebGPU | What changed for speed |
|---|---|---|---|---|---|---|---|
| beta.0 | 901 | 1162 | 833 | 901 | 731 | 755 | |
| beta.5 | 877 | 1093 | 838 | 870 | 733 | 767 | |
| beta.6 | 670 | 893 | 784 | 824 | 672 | 700 | the layer's refs instead of ol's uid map; attributes kept per feature |
| beta.10 | 653 | 909 | 776 | 838 | 670 | 699 | |
| beta.11 | 609 | 708 | 555 | 578 | 436 | 440 | the first frame does not wait for the hit index; the layer's own batch of features |
| beta.12 | 593 | 601 | 551 | 571 | 440 | 456 | shaders compiled and the device requested ahead |
| beta.13 | 587 | 603 | 552 | 560 | 434 | 452 | |
| beta.14 | 625 | 594 | 563 | 570 | 454 | 473 | 10–38 ms later, for a page that keeps moving: the features go into the layer in slices |
| beta.15 | 617 | 618 | 551 | 555 | 440 | 452 | the build starts when the features are in, not a frame later |
| beta.16 | 612 | 575 | 567 | 566 | 445 | 447 | |
| beta.17 | 609 | 617 | 548 | 545 | 436 | 433 | |
| beta.0 → beta.17 | −32% | −47% | −34% | −40% | −40% | −43% | |

Frame times did not change up to beta.16 (11–13 ms for points and polygons,
14–16 ms for lines, on both backends), nor did a pick. In beta.17 a frame of
polygons went from 11.5 to 6.7 ms: their outlines are drawn with fewer
vertices (above).

**Memory per release**

![Memory of a big layer per release: the heap that 300 000 points, 200 000 lines and 50 000 polygons take on top of the features, as ol/Feature and as RenderFeatures, on WebGL2 and WebGPU, with ol's WebGLVector layer as a reference](../bench/memory.svg)

The JavaScript heap that a layer of 300 000 points, 200 000 lines and 50 000
polygons adds to its features, in MB: once with the features as `ol/Feature`
(609 MB themselves) and once as RenderFeatures (`ol/render/Feature`, 174 MB
themselves, what vector tile formats read and what a GeoJSON format can
make). Every release was built again and measured on the same machine, one
run each; the heap differs by 0.1 MB between runs.

| Release | WebGL2, ol/Feature | WebGPU, ol/Feature | WebGL2, RenderFeatures | WebGPU, RenderFeatures | What changed for memory |
|---|---|---|---|---|---|
| beta.0 | 528 | 528 | 417 | 417 |  |
| beta.1 | 528 | 528 | 417 | 417 |  |
| beta.2 | 528 | 528 | 417 | 417 |  |
| beta.3 | 528 | 528 | 417 | 417 |  |
| beta.4 | 528 | 528 | 417 | 417 |  |
| beta.5 | 528 | 363 | 417 | 252 | WebGPU keeps no copy of its buffers |
| beta.6 | 518 | 354 | 407 | 243 | the refs of the features without ol's map of uids |
| beta.7 | 518 | 354 | 407 | 243 |  |
| beta.8 | 518 | 354 | 407 | 243 |  |
| beta.9 | 518 | 354 | 407 | 243 |  |
| beta.10 | 518 | 354 | 407 | 243 |  |
| beta.11 | 398 | 233 | 280 | 116 | the layer's own batch of features instead of ol's |
| beta.12 | 398 | 233 | 280 | 116 |  |
| beta.13 | 398 | 233 | 280 | 116 |  |
| beta.14 | 235 | 235 | 117 | 118 | WebGL2 keeps no copy of buffers over 32 MB |
| beta.15 | 235 | 235 | 117 | 118 | |
| beta.16 | 235 | 235 | 117 | 118 | |
| beta.17 | 235 | 235 | 117 | 118 | |
| ol/layer/WebGLVector | 541 | | 430 | | |

- From beta.0 to beta.17 the layer takes 55% less with `ol/Feature` and 72%
  less with RenderFeatures, on both backends: less than half, and close to a
  quarter, of what ol's own layer takes.
- Part of every number is ol's vector source, the same in every release:
  175 MB with `ol/Feature` (it listens to each of them) and 57 MB with
  RenderFeatures. Without it the layer went from about 355 MB to 60 MB with
  either kind.
- With RenderFeatures the features and the layer together are 292 MB where
  they are 844 MB with `ol/Feature`: for layers that are only shown and
  picked, that is the largest saving there is.
- `keepBuffers: true` on WebGL2 brings back the copy of the buffers that
  beta.14 leaves out for large layers: 398 and 280 MB.

**Buffer generation (worker), ol's JS vs Rust/WASM**

| | ol JS | Rust/WASM |
|---|---|---|
| 200k lines | 1003 | **270** (3.7×) |
| 100k polygons (earcut) | 526 | **51** (10×) |
| hit index build, 1M points / 200k lines / 100k polygons | – | 167 / 56 / 29 |

What this shows:

- **Frames** are 24× faster than ol's layer for lines, 36× for polygons, and
  about 4× for points, with the same shaders and buffers. The gap is in how
  frames are drawn (ol renders into an offscreen framebuffer and copies it,
  among other things); it has not been profiled further.
- **Time to first render** is 3× shorter than ol's for lines, 4× for
  polygons and 1.4× for points. The tessellation is Rust's, the features are
  read into typed arrays of the layer's own instead of ol's
  `MixedGeometryBatch`, and the first frame waits for neither the hit index
  nor, on WebGPU, the shaders.
- **WebGPU and WebGL2 are level** on this GPU since beta.12, for the first
  frame and for the frames after it. On other GPUs they are not: on an Intel
  Iris Xe a frame of a million points takes 87 ms on WebGL2 and 25 ms on
  WebGPU, and on an NVIDIA T550 WebGPU draws lines and polygons faster (the
  table of other GPUs above; for beta.12
  [bench/beta12-2026-11-26.md](../bench/beta12-2026-11-26.md)).
- **Picking** costs about 0.1 ms or less, like ol's GPU readback, but works
  on WebGPU and is correct in the two cases where ol's is not. The first
  pick after a rebuild is slower (a few ms, up to about 50 ms for 1M
  points) while feature-dependent sizes are still being measured.
- Point buffers are a plain copy, so WASM gains nothing there.
- This benchmark has one layer. On maps with many layers, the shared
  canvases matter more: on a real map with 24 vector layers (660k
  features, Intel Iris Xe, 60 Hz), zooming with the whole map in view ran
  at 16 fps with ol's layers, 18 fps with WebGL2 and 29 fps with WebGPU
  (measured with an early release).

**Labels** (`examples/labels.html`: country names and random place names,
1100×900 map, decluttered, AMD Radeon R9 200, Chromium). A frame is
`renderSync()` while panning:

| Places | | ol Canvas layer | GPU text |
|---|---|---|---|
| 20 000 (5 900 in view) | frame while panning | 20 | **0.9** |
| | label layout after a zoom | (in the frame) | 34, over 3 frames |
| | the same without decluttering | | 32 (77 before beta.16) |
| 200 000 (59 000 in view) | frame while panning | 168 | **4.8** |
| | label layout after a zoom | (in the frame) | 190, over 18 frames (238 before beta.16) |
| | the same without decluttering | | 411 (767 before beta.16) |
| | worst frame while panning | 330 | 15 |

The Canvas layer lays out and declutters all labels in every frame; GPU
text measures them once per layout, gives glyphs to the 1 700 to 2 300 that
can win a place, and declutters those per frame (0.4 ms). A layout is made
in steps of at most 10 ms a frame (4 ms while the view moves): collecting
the features of the area, measuring them, choosing the labels that can win a
place, and laying those out. Up to 0.1.0-beta.12 the first and the third of
those were done in one go each, and the worst frame was 121 ms.

## Next to the WebGPU renderer of OpenLayers

OpenLayers has a WebGPU renderer of its own in the making, on a branch. How
it does with the data sets above, next to this layer, is in
[bench/compare-openlayers-webgpu-2026-12-01.md](../bench/compare-openlayers-webgpu-2026-12-01.md):
its frames are as fast or faster, the first render takes 6 to 8 times as
long, and a pick 60 to 320 ms.

[Back to the README](../README.md)
