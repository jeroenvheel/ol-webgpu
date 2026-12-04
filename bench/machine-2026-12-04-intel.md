# The benchmark on ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11) (2026-12-04)

`npm run bench:machine` at `a844572` (0.1.0-beta.17).

- GPU: ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11)
- WebGPU: true
- Cores: 12
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36

## The benchmark

Milliseconds, lower is better. The median of 3 runs, and the runs.

| Data set | | WebGL2 | WebGPU |
|---|---|---|---|
| 1M points | ready | 480 (818 / 480 / 474) | 533 (657 / 497 / 533) |
|  | stall | 141 (522 / 141 / 137) | 78 (123 / 73 / 78) |
|  | frame | 86.6 (84.4 / 86.6 / 86.8) | 24.6 (24.6 / 24.5 / 24.7) |
|  | pick | 0.07 (0.13 / 0.07 / 0.06) | 0.09 (0.09 / 0.11 / 0.06) |
| 200k lines | ready | 497 (528 / 497 / 453) | 518 (518 / 491 / 530) |
|  | stall | 80 (87 / 77 / 80) | 119 (131 / 119 / 111) |
|  | frame | 33.3 (47.3 / 33.3 / 33.3) | 37.1 (37.1 / 37.2 / 36.8) |
|  | pick | 0.04 (0.04 / 0.05 / 0.04) | 0.03 (0.03 / 0.04 / 0.03) |
| 100k polygons | ready | 424 (424 / 423 / 452) | 406 (461 / 406 / 405) |
|  | stall | 97 (97 / 86 / 101) | 67 (92 / 67 / 67) |
|  | frame | 13.7 (30.5 / 13.7 / 12.4) | 11.5 (11.5 / 12.5 / 11.4) |
|  | pick | 0.02 (0.03 / 0.02 / 0.02) | 0.03 (0.03 / 0.03 / 0.02) |

ol's `WebGLVector` layer, one run:

| Data set | ready | frame | pick |
|---|---|---|---|
| points | 1055 | 137.5 | 0.01 |
| lines | 1667 | 401.5 | 0.00 |
| polygons | 1648 | 277.9 | 0.00 |

## What a frame is made of

A frame while the view moves, in milliseconds, one run each.

| Data set | Setup | WebGL2 | WebGPU |
|---|---|---|---|
| polygons | as the benchmark | 13.7 (30.5 / 13.7 / 12.4) | 11.5 (11.5 / 12.5 / 11.4) |
| | fill only | 8.2 | 9.8 |
| | stroke only | 11.5 | 10.5 |
| | fill and stroke, one colour and width 1 | 10.1 | 11.9 |
| | stroke only, every vertex | 18.3 | 17.9 |
| | stroke only, every vertex, a quarter of the pixels | 18.2 | 18.2 |
| | stroke only, every vertex, all strokes 1 px wide | 15.2 | 15.4 |
| | stroke only, every vertex, a vertex shader that does next to nothing | 19.0 | 20.1 |
| | stroke only, every vertex, a fragment shader that does next to nothing | 15.0 | 14.7 |
| | stroke only, every vertex, both | 16.4 | 17.3 |
| lines | as the benchmark | 33.3 (47.3 / 33.3 / 33.3) | 37.1 (37.1 / 37.2 / 36.8) |
| | one colour and width 1 | 23.6 | 23.8 |
| | every vertex | 31.1 | 32.7 |
| | every vertex, a quarter of the pixels | 26.9 | 27.5 |
| | every vertex, all strokes 1 px wide | 23.6 | 25.7 |
| | every vertex, a vertex shader that does next to nothing | 27.2 | 28.9 |
| | every vertex, a fragment shader that does next to nothing | 21.6 | 21.5 |
| | every vertex, both | 21.4 | 22.2 |
| points | as the benchmark | 86.6 (84.4 / 86.6 / 86.8) | 24.6 (24.6 / 24.5 / 24.7) |
| | one colour and radius 3 | 28.2 | 13.3 |
| | a quarter of the pixels | 32.4 | 15.0 |

"Every vertex" is `simplify: false`. "A quarter of the pixels" is the same map at a pixel ratio of
0.5: what a frame loses there is the cost of pixels (the fragment shaders), what is left that of
the vertices and of the frame itself. The shaders that do next to nothing draw plain quads in one
colour: what a frame loses with them is the most a lighter stroke shader can give on this GPU.

Results of the runs: `results-2026-12-04T08-44-29-377Z.json`, `results-2026-12-04T08-44-57-106Z.json`, `results-2026-12-04T08-45-24-116Z.json`, `results-2026-12-04T08-45-29-552Z.json`, `results-2026-12-04T08-45-37-088Z.json`, `results-2026-12-04T08-45-44-517Z.json`, `results-2026-12-04T08-45-50-177Z.json`, `results-2026-12-04T08-45-55-693Z.json`, `results-2026-12-04T08-46-01-093Z.json`, `results-2026-12-04T08-46-06-658Z.json`, `results-2026-12-04T08-46-12-196Z.json`, `results-2026-12-04T08-46-17-822Z.json`, `results-2026-12-04T08-46-27-264Z.json`, `results-2026-12-04T08-46-37-567Z.json`, `results-2026-12-04T08-46-47-744Z.json`, `results-2026-12-04T08-46-57-696Z.json`, `results-2026-12-04T08-47-08-014Z.json`, `results-2026-12-04T08-47-18-491Z.json`, `results-2026-12-04T08-47-28-828Z.json`, `results-2026-12-04T08-47-36-698Z.json`, `results-2026-12-04T08-47-45-335Z.json` (not committed).
