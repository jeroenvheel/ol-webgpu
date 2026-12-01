# ol-webgpu next to the WebGPU renderer of OpenLayers (2026-12-01)

OpenLayers has a WebGPU renderer in the making, on the branch
[`webgpu-renderer`](https://github.com/openlayers/openlayers/tree/webgpu-renderer)
(`new VectorLayer({source, style, renderer: 'webgpu'})`). This is how it does
with the data sets of our benchmark, next to ol-webgpu. Measured twice: the
branch at `14c72d71e0` on 26 November next to 0.1.0-beta.13, and at
`64132135c9` on 1 December next to 0.1.0-beta.16.

The branch is work in progress and changes every day: these numbers are those
of the two days, and say nothing of what it will be. Its own benchmarks are
about vector tiles and how smooth navigating is, which was not run here.

## How

- A page in a checkout of the branch with the measurements of
  `examples/bench.ts`: the same data (`examples/synthetic.ts`), the same map
  (1100×900 window, zoom 1), the time from `addLayer` to `rendercomplete`
  with the GPU done, 30 frames while the view moves, 200 picks with
  `forEachFeatureAtPixel`. Served with the dev setup of the branch (its
  sources, its worker plugin).
- The style of the benchmark per kind of geometry (the circle for points, the
  stroke for lines, fill and stroke for polygons): with the whole style the
  renderer threw on 26 November ("Expected a number for stroke-width"), as
  points have no `width`.
- The heap a layer adds: the heap after the layer is drawn, picked and
  garbage is collected, less the heap before `addLayer` (the features are
  there before).
- The branch and ol-webgpu in turns, two rounds, one page after the other.
  AMD Radeon R9 200 Series, D3D11, Playwright Chromium, the machine of
  [history-2026-11-26.md](history-2026-11-26.md), with 7.9 GB of 16 GB free.
- 200 000 lines do not draw on the branch (below), so lines were also
  measured with 100 000.

## 1 December: `64132135c9` and 0.1.0-beta.16

The two rounds.

| | OpenLayers WebGPU | ol-webgpu WebGPU | ol-webgpu WebGL2 |
|---|---|---|---|
| **1M points** | | | |
| first render | 4.24 / 3.87 s | 0.66 / 0.64 s | 0.68 / 0.64 s |
| longest time without a frame | 1.94 / 1.71 s | 0.07 / 0.07 s | 0.10 / 0.08 s |
| frame while panning | 10.6 / 10.7 ms | 11.4 / 11.4 ms | 12.4 / 12.3 ms |
| pick | 278 / 323 ms | 0.09 / 0.08 ms | 0.09 / 0.09 ms |
| heap added by the layer | 816 MB | 85 MB | 108 MB |
| **100k polygons** | | | |
| first render | 3.49 / 3.55 s | 0.44 / 0.43 s | 0.45 / 0.45 s |
| longest time without a frame | 0.57 / 0.57 s | 0.08 / 0.07 s | 0.06 / 0.07 s |
| frame while panning | 7.4 / 7.4 ms | 11.6 / 10.7 ms | 11.6 / 11.5 ms |
| pick | 88 / 100 ms | 0.02 / 0.03 ms | 0.07 / 0.02 ms |
| heap added by the layer | 250 MB | 28 MB | 28 MB |
| **100k lines** | | | |
| first render | 3.29 / 3.28 s | 0.48 / 0.48 s | 0.39 / 0.39 s |
| longest time without a frame | 0.75 / 0.75 s | 0.14 / 0.14 s | 0.08 / 0.08 s |
| frame while panning | 7.4 / 8.1 ms | 9.8 / 9.9 ms | 9.7 / 9.1 ms |
| pick | 62 / 64 ms | 0.02 / 0.04 ms | 0.07 / 0.04 ms |
| heap added by the layer | 328 MB | 11 MB | 11 MB |

ol's `WebGLVector` layer of the same checkout, 100k lines: first render 0.89
/ 0.86 s, 0.37 / 0.29 s without a frame, a frame 144 / 140 ms, a pick 0.76 /
0.77 ms (183 and 178 of 200 hit), 95 MB.

- **Frames.** The branch is ahead: 4 ms a frame for polygons, 2 ms for
  lines, within 1 ms for points.
- **First render.** 6 to 8 times as long as ours, and the page gets no frame
  for 0.6 to 1.9 s of it. The branch evaluates the style of every feature on
  the main thread.
- **200 000 lines do not draw.** The renderer asks for a buffer of 335 MB,
  over the 256 MB a WebGPU device has without asking for more, and the layer
  stays empty (a "frame" of 2 ms). ol-webgpu shows them in 0.56 to 0.58 s
  (it asks the device for what the adapter has, since beta.14).
- **Picks.** 60 to 320 ms each. For lines none of 200 hit, on both sizes,
  where ol's WebGL layer hit 178 to 183 times and ours 178 to 184.
  `layer.getFeatures()` is not there for this renderer.
- **Memory.** 9 to 30 times what our layer adds.

## 26 November: `14c72d71e0` and 0.1.0-beta.13

Two rounds for speed, one run for memory.

| | OpenLayers WebGPU | ol-webgpu WebGPU | ol's WebGL layer |
|---|---|---|---|
| **1M points** | | | |
| first render | 5.3–6.0 s | 0.60–0.61 s | 0.90 s |
| longest time without a frame | 2.5 s | 0.24–0.25 s | |
| frame while panning | 10.7–11.4 ms | 11.2 ms | 39.8 ms |
| pick | 291–305 ms | 0.10–0.13 ms | 0.35 ms |
| heap added by the layer | 656 MB | 81 MB | 186 MB |
| **100k polygons** | | | |
| first render | 3.7–3.9 s | 0.47 s | 1.84 s |
| longest time without a frame | 0.6 s | 0.08 s | |
| frame while panning | 8.2–9.0 ms | 11.7–11.9 ms | 186 ms |
| pick | 100–120 ms | 0.02–0.03 ms | 1.2 ms |
| heap added by the layer | 282 MB | 28 MB | 190 MB |
| **100k lines** | | | |
| first render | 3.1–3.2 s | 0.41 s | 0.91–0.93 s |
| longest time without a frame | 0.65 s | 0.16 s | 0.27–0.30 s |
| frame while panning | 8.8 ms | 9.4–9.6 ms | 141–145 ms |
| pick | 74–75 ms | 0.06–0.07 ms | 0.66 ms |

200 000 lines asked for a buffer of 367 MB then, and did not draw either.

## What changed on the branch between the two

- First render of a million points: 5.3–6.0 s to 3.9–4.2 s, and 2.5 s
  without a frame to 1.7–1.9 s. Polygons 3.7–3.9 to 3.5 s; 100k lines 3.1–3.2
  to 3.3 s.
- Frames: ahead for all three kinds now, for polygons only before.
- The heap for a million points: 656 to 816 MB. Polygons 282 to 250 MB.
- The buffer for 200 000 lines: 367 to 335 MB, still over the limit.

## What we took from the branch

Reading the branch gave some of what ol-webgpu has now: asking the device for
its `maxBufferSize` (beta.14), the `extent` of a layer cutting it off
(beta.15), and keeping the layout of point labels from one layout to the next
(beta.16). Not taken: simplifying geometries for the resolution of the view
before they are tessellated, and cutting the loops out of a stroke with an
offset. Both tie the buffers of a layer to one resolution, so a zoom means a
rebuild.
