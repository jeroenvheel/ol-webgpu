# The benchmark on ANGLE (AMD, AMD Radeon R9 200 Series (0x000067B1) Direct3D11 vs_5_0 ps_5_0, D3D11) (2026-12-03)

`npm run bench:machine` on what became 0.1.0-beta.17: `716f874` (0.1.0-beta.16) with the strokes with fewer vertices (`simplify`), not committed then.

- GPU: ANGLE (AMD, AMD Radeon R9 200 Series (0x000067B1) Direct3D11 vs_5_0 ps_5_0, D3D11)
- WebGPU: true
- Cores: 6
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36

## The benchmark

Milliseconds, lower is better. The median of 3 runs, and the runs.

| Data set | | WebGL2 | WebGPU |
|---|---|---|---|
| 1M points | ready | 591 (584 / 591 / 607) | 589 (589 / 613 / 582) |
|  | stall | 77 (73 / 77 / 78) | 163 (155 / 163 / 185) |
|  | frame | 12.5 (12.7 / 12.5 / 12.4) | 11.3 (11.4 / 11.3 / 11.3) |
|  | pick | 0.09 (0.09 / 0.09 / 0.09) | 0.08 (0.08 / 0.09 / 0.08) |
| 200k lines | ready | 550 (525 / 554 / 550) | 549 (556 / 546 / 549) |
|  | stall | 71 (65 / 87 / 71) | 89 (90 / 89 / 89) |
|  | frame | 15.1 (15.1 / 15.2 / 15.0) | 14.2 (14.2 / 13.6 / 14.2) |
|  | pick | 0.03 (0.03 / 0.03 / 0.03) | 0.03 (0.03 / 0.03 / 0.03) |
| 100k polygons | ready | 438 (510 / 435 / 438) | 435 (436 / 432 / 435) |
|  | stall | 63 (77 / 62 / 63) | 66 (65 / 66 / 66) |
|  | frame | 6.7 (6.5 / 6.7 / 6.7) | 6.6 (6.6 / 6.6 / 6.7) |
|  | pick | 0.02 (0.02 / 0.02 / 0.02) | 0.02 (0.02 / 0.02 / 0.02) |

ol's `WebGLVector` layer, one run:

| Data set | ready | frame | pick |
|---|---|---|---|
| points | 895 | 47.9 | 0.00 |
| lines | 1723 | 344.6 | 0.00 |
| polygons | 1822 | 201.7 | 0.00 |

## What a frame is made of

A frame while the view moves, in milliseconds, one run each.

| Data set | Setup | WebGL2 | WebGPU |
|---|---|---|---|
| polygons | as the benchmark | 6.7 (6.5 / 6.7 / 6.7) | 6.6 (6.6 / 6.6 / 6.7) |
| | fill only | 2.6 | 3.1 |
| | stroke only | 5.5 | 5.3 |
| | fill and stroke, one colour and width 1 | 6.4 | 6.0 |
| | stroke only, map of half the size | 5.4 | 5.1 |
| | stroke only, all strokes 1 px wide | 5.5 | 5.3 |
| | stroke only, both | 5.3 | 5.4 |
| lines | as the benchmark | 15.1 (15.1 / 15.2 / 15.0) | 14.2 (14.2 / 13.6 / 14.2) |
| | one colour and width 1 | 14.5 | 13.2 |
| | map of half the size | 14.6 | 13.9 |
| | all strokes 1 px wide | 15.2 | 12.8 |
| | both | 14.4 | 13.3 |
| points | as the benchmark | 12.5 (12.7 / 12.5 / 12.4) | 11.3 (11.4 / 11.3 / 11.3) |
| | one colour and radius 3 | 9.1 | 8.9 |
| | map of half the size | 12.4 | 11.3 |

A map of half the size has a quarter of the pixels: what a frame loses there is the cost of
pixels (the fragment shaders), what is left that of the vertices and of the frame itself.

Results of the runs: `results-2026-12-03T23-22-11-141Z.json`, `results-2026-12-03T23-22-37-937Z.json`, `results-2026-12-03T23-23-04-558Z.json`, `results-2026-12-03T23-23-10-359Z.json`, `results-2026-12-03T23-23-18-430Z.json`, `results-2026-12-03T23-23-26-194Z.json`, `results-2026-12-03T23-23-34-197Z.json`, `results-2026-12-03T23-23-42-041Z.json`, `results-2026-12-03T23-23-49-909Z.json`, `results-2026-12-03T23-24-00-749Z.json`, `results-2026-12-03T23-24-12-278Z.json`, `results-2026-12-03T23-24-23-713Z.json`, `results-2026-12-03T23-24-35-207Z.json`, `results-2026-12-03T23-24-44-304Z.json`, `results-2026-12-03T23-24-53-518Z.json` (not committed).
