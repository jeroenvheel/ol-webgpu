# The benchmark on ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11) (2026-12-02)

`npm run bench:machine` at `5688655` (0.1.0-beta.16).

- GPU: ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11)
- WebGPU: true
- Cores: 12
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36

## The benchmark

Milliseconds, lower is better. The median of 3 runs, and the runs.

| Data set | | WebGL2 | WebGPU |
|---|---|---|---|
| 1M points | ready | 536 (542 / 504 / 536) | 548 (428 / 548 / 567) |
|  | stall | 234 (343 / 234 / 224) | 98 (98 / 100 / 96) |
|  | frame | 88.9 (88.9 / 85.2 / 91.4) | 24.3 (23.8 / 24.5 / 24.3) |
|  | pick | 0.13 (0.07 / 0.15 / 0.13) | 0.07 (0.07 / 0.07 / 0.06) |
| 200k lines | ready | 535 (651 / 440 / 535) | 526 (484 / 526 / 558) |
|  | stall | 86 (152 / 86 / 86) | 144 (133 / 149 / 144) |
|  | frame | 31.1 (51.7 / 31.0 / 31.1) | 36.8 (37.0 / 36.8 / 36.7) |
|  | pick | 0.04 (0.04 / 0.05 / 0.04) | 0.04 (0.04 / 0.04 / 0.05) |
| 100k polygons | ready | 474 (494 / 474 / 460) | 405 (470 / 405 / 377) |
|  | stall | 92 (89 / 99 / 92) | 71 (93 / 71 / 69) |
|  | frame | 22.4 (41.0 / 22.4 / 22.3) | 21.4 (21.4 / 21.9 / 21.2) |
|  | pick | 0.03 (0.04 / 0.03 / 0.03) | 0.03 (0.03 / 0.03 / 0.02) |

ol's `WebGLVector` layer, one run:

| Data set | ready | frame | pick |
|---|---|---|---|
| points | 801 | 133.1 | 0.00 |
| lines | 2095 | 407.9 | 0.00 |
| polygons | 1709 | 278.8 | 0.00 |

## What a frame is made of

A frame while the view moves, in milliseconds, one run each.

| Data set | Setup | WebGL2 | WebGPU |
|---|---|---|---|
| polygons | as the benchmark | 22.4 (41.0 / 22.4 / 22.3) | 21.4 (21.4 / 21.9 / 21.2) |
| | fill only | 8.3 | 10.2 |
| | stroke only | 17.5 | 18.1 |
| | fill and stroke, one colour and width 1 | 17.2 | 17.5 |
| | stroke only, map of half the size | 19.0 | 17.9 |
| | stroke only, all strokes 1 px wide | 15.8 | 16.4 |
| | stroke only, both | 16.5 | 16.2 |
| lines | as the benchmark | 31.1 (51.7 / 31.0 / 31.1) | 36.8 (37.0 / 36.8 / 36.7) |
| | one colour and width 1 | 22.5 | 24.2 |
| | map of half the size | 32.7 | 33.0 |
| | all strokes 1 px wide | 24.1 | 25.7 |
| | both | 24.1 | 25.1 |
| points | as the benchmark | 88.9 (88.9 / 85.2 / 91.4) | 24.3 (23.8 / 24.5 / 24.3) |
| | one colour and radius 3 | 28.2 | 12.0 |
| | map of half the size | 75.6 | 22.4 |

A map of half the size has a quarter of the pixels: what a frame loses there is the cost of
pixels (the fragment shaders), what is left that of the vertices and of the frame itself.

Results of the runs: `results-2026-12-02T13-17-34-589Z.json`, `results-2026-12-02T13-18-01-779Z.json`, `results-2026-12-02T13-18-29-581Z.json`, `results-2026-12-02T13-18-34-973Z.json`, `results-2026-12-02T13-18-40-503Z.json`, `results-2026-12-02T13-18-48-150Z.json`, `results-2026-12-02T13-18-56-291Z.json`, `results-2026-12-02T13-19-04-044Z.json`, `results-2026-12-02T13-19-10-061Z.json`, `results-2026-12-02T13-19-21-214Z.json`, `results-2026-12-02T13-19-35-678Z.json`, `results-2026-12-02T13-19-47-291Z.json`, `results-2026-12-02T13-19-57-971Z.json`, `results-2026-12-02T13-20-06-994Z.json`, `results-2026-12-02T13-20-19-265Z.json` (not committed).
