# The benchmark on ANGLE (NVIDIA, NVIDIA T550 Laptop GPU (0x00001FB7) Direct3D11 vs_5_0 ps_5_0, D3D11) (2026-12-04)

`npm run bench:machine -- --browser-args=--force_high_performance_gpu` at `a844572` (0.1.0-beta.17).

- GPU: ANGLE (NVIDIA, NVIDIA T550 Laptop GPU (0x00001FB7) Direct3D11 vs_5_0 ps_5_0, D3D11)
- WebGPU: true
- Cores: 12
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36

## The benchmark

Milliseconds, lower is better. The median of 3 runs, and the runs.

| Data set | | WebGL2 | WebGPU |
|---|---|---|---|
| 1M points | ready | 542 (385 / 542 / 765) | 389 (389 / 381 / 416) |
|  | stall | 175 (61 / 175 / 223) | 71 (71 / 71 / 74) |
|  | frame | 21.1 (19.8 / 22.3 / 21.1) | 20.1 (19.8 / 20.1 / 20.3) |
|  | pick | 0.06 (0.06 / 0.08 / 0.06) | 0.06 (0.07 / 0.06 / 0.06) |
| 200k lines | ready | 643 (643 / 558 / 650) | 423 (423 / 421 / 523) |
|  | stall | 191 (270 / 168 / 191) | 88 (86 / 88 / 106) |
|  | frame | 17.5 (17.2 / 17.5 / 17.5) | 15.4 (15.3 / 15.4 / 15.5) |
|  | pick | 0.04 (0.03 / 0.04 / 0.04) | 0.03 (0.03 / 0.03 / 0.04) |
| 100k polygons | ready | 424 (375 / 424 / 447) | 347 (325 / 347 / 376) |
|  | stall | 122 (87 / 122 / 128) | 64 (62 / 72 / 64) |
|  | frame | 8.3 (7.7 / 11.8 / 8.3) | 7.8 (7.8 / 7.5 / 8.0) |
|  | pick | 0.02 (0.02 / 0.02 / 0.02) | 0.02 (0.02 / 0.02 / 0.02) |

ol's `WebGLVector` layer, one run:

| Data set | ready | frame | pick |
|---|---|---|---|
| points | 956 | 65.6 | 0.00 |
| lines | 1645 | 400.3 | 0.00 |
| polygons | 1585 | 271.1 | 0.00 |

## What a frame is made of

A frame while the view moves, in milliseconds, one run each.

| Data set | Setup | WebGL2 | WebGPU |
|---|---|---|---|
| polygons | as the benchmark | 8.3 (7.7 / 11.8 / 8.3) | 7.8 (7.8 / 7.5 / 8.0) |
| | fill only | 2.7 | 3.6 |
| | stroke only | 11.6 | 7.6 |
| | fill and stroke, one colour and width 1 | 9.3 | 7.5 |
| | stroke only, every vertex | 10.8 | 11.3 |
| | stroke only, every vertex, a quarter of the pixels | 11.7 | 10.0 |
| | stroke only, every vertex, all strokes 1 px wide | 10.5 | 11.2 |
| | stroke only, every vertex, a vertex shader that does next to nothing | 9.3 | 8.9 |
| | stroke only, every vertex, a fragment shader that does next to nothing | 8.7 | 11.7 |
| | stroke only, every vertex, both | 7.9 | 7.6 |
| lines | as the benchmark | 17.5 (17.2 / 17.5 / 17.5) | 15.4 (15.3 / 15.4 / 15.5) |
| | one colour and width 1 | 14.6 | 14.4 |
| | every vertex | 17.4 | 18.3 |
| | every vertex, a quarter of the pixels | 15.9 | 17.1 |
| | every vertex, all strokes 1 px wide | 18.2 | 16.9 |
| | every vertex, a vertex shader that does next to nothing | 13.0 | 13.3 |
| | every vertex, a fragment shader that does next to nothing | 14.2 | 14.9 |
| | every vertex, both | 12.2 | 9.4 |
| points | as the benchmark | 21.1 (19.8 / 22.3 / 21.1) | 20.1 (19.8 / 20.1 / 20.3) |
| | one colour and radius 3 | 15.1 | 11.6 |
| | a quarter of the pixels | 12.8 | 9.8 |

"Every vertex" is `simplify: false`. "A quarter of the pixels" is the same map at a pixel ratio of
0.5: what a frame loses there is the cost of pixels (the fragment shaders), what is left that of
the vertices and of the frame itself. The shaders that do next to nothing draw plain quads in one
colour: what a frame loses with them is the most a lighter stroke shader can give on this GPU.

Results of the runs: `results-2026-12-04T08-49-20-347Z.json`, `results-2026-12-04T08-49-42-878Z.json`, `results-2026-12-04T08-50-07-876Z.json`, `results-2026-12-04T08-50-13-675Z.json`, `results-2026-12-04T08-50-21-511Z.json`, `results-2026-12-04T08-50-29-352Z.json`, `results-2026-12-04T08-50-35-193Z.json`, `results-2026-12-04T08-50-41-058Z.json`, `results-2026-12-04T08-50-46-910Z.json`, `results-2026-12-04T08-50-52-777Z.json`, `results-2026-12-04T08-50-58-627Z.json`, `results-2026-12-04T08-51-04-464Z.json`, `results-2026-12-04T08-51-14-694Z.json`, `results-2026-12-04T08-51-25-831Z.json`, `results-2026-12-04T08-51-36-837Z.json`, `results-2026-12-04T08-51-47-738Z.json`, `results-2026-12-04T08-51-58-683Z.json`, `results-2026-12-04T08-52-09-633Z.json`, `results-2026-12-04T08-52-20-656Z.json`, `results-2026-12-04T08-52-28-856Z.json`, `results-2026-12-04T08-52-37-918Z.json` (not committed).
