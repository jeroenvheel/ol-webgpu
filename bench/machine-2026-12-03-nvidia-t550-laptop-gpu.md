# The benchmark on ANGLE (NVIDIA, NVIDIA T550 Laptop GPU (0x00001FB7) Direct3D11 vs_5_0 ps_5_0, D3D11) (2026-12-03)

`npm run bench:machine -- --browser-args=--force_high_performance_gpu` at `02dec7a` (0.1.0-beta.16).

- GPU: ANGLE (NVIDIA, NVIDIA T550 Laptop GPU (0x00001FB7) Direct3D11 vs_5_0 ps_5_0, D3D11)
- WebGPU: true
- Cores: 12
- Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36

## The benchmark

Milliseconds, lower is better. The median of 3 runs, and the runs.

| Data set | | WebGL2 | WebGPU |
|---|---|---|---|
| 1M points | ready | 660 (575 / 660 / 783) | 577 (577 / 589 / 525) |
|  | stall | 230 (81 / 230 / 356) | 97 (97 / 77 / 97) |
|  | frame | 20.4 (21.9 / 20.4 / 20.4) | 20.4 (20.4 / 20.6 / 20.0) |
|  | pick | 0.11 (0.11 / 0.07 / 0.12) | 0.07 (0.11 / 0.07 / 0.07) |
| 200k lines | ready | 764 (764 / 672 / 780) | 481 (523 / 481 / 438) |
|  | stall | 220 (220 / 193 / 263) | 98 (114 / 98 / 97) |
|  | frame | 17.5 (16.8 / 17.5 / 17.7) | 15.4 (15.4 / 15.5 / 15.2) |
|  | pick | 0.05 (0.05 / 0.05 / 0.03) | 0.05 (0.05 / 0.03 / 0.05) |
| 100k polygons | ready | 464 (506 / 464 / 397) | 378 (485 / 378 / 346) |
|  | stall | 106 (106 / 158 / 75) | 73 (73 / 80 / 66) |
|  | frame | 13.9 (13.5 / 13.9 / 19.2) | 11.1 (11.1 / 11.1 / 11.3) |
|  | pick | 0.03 (0.02 / 0.03 / 0.03) | 0.02 (0.02 / 0.02 / 0.02) |

ol's `WebGLVector` layer, one run:

| Data set | ready | frame | pick |
|---|---|---|---|
| points | 1375 | 80.6 | 0.01 |
| lines | 2010 | 474.7 | 0.00 |
| polygons | 1780 | 291.5 | 0.00 |

## What a frame is made of

A frame while the view moves, in milliseconds, one run each.

| Data set | Setup | WebGL2 | WebGPU |
|---|---|---|---|
| polygons | as the benchmark | 13.9 (13.5 / 13.9 / 19.2) | 11.1 (11.1 / 11.1 / 11.3) |
| | fill only | 2.7 | 3.6 |
| | stroke only | 10.7 | 11.3 |
| | fill and stroke, one colour and width 1 | 10.2 | 11.3 |
| | stroke only, map of half the size | 10.9 | 10.8 |
| | stroke only, all strokes 1 px wide | 10.3 | 11.1 |
| | stroke only, both | 10.1 | 10.5 |
| lines | as the benchmark | 17.5 (16.8 / 17.5 / 17.7) | 15.4 (15.4 / 15.5 / 15.2) |
| | one colour and width 1 | 14.8 | 14.9 |
| | map of half the size | 17.5 | 17.7 |
| | all strokes 1 px wide | 17.8 | 16.7 |
| | both | 16.8 | 16.3 |
| points | as the benchmark | 20.4 (21.9 / 20.4 / 20.4) | 20.4 (20.4 / 20.6 / 20.0) |
| | one colour and radius 3 | 16.5 | 11.3 |
| | map of half the size | 17.3 | 13.4 |

A map of half the size has a quarter of the pixels: what a frame loses there is the cost of
pixels (the fragment shaders), what is left that of the vertices and of the frame itself.

Results of the runs: `results-2026-12-03T06-55-21-269Z.json`, `results-2026-12-03T06-55-46-346Z.json`, `results-2026-12-03T06-56-11-671Z.json`, `results-2026-12-03T06-56-17-521Z.json`, `results-2026-12-03T06-56-23-312Z.json`, `results-2026-12-03T06-56-29-140Z.json`, `results-2026-12-03T06-56-34-935Z.json`, `results-2026-12-03T06-56-40-820Z.json`, `results-2026-12-03T06-56-46-741Z.json`, `results-2026-12-03T06-56-57-764Z.json`, `results-2026-12-03T06-57-09-540Z.json`, `results-2026-12-03T06-57-21-339Z.json`, `results-2026-12-03T06-57-32-918Z.json`, `results-2026-12-03T06-57-42-000Z.json`, `results-2026-12-03T06-57-51-258Z.json` (not committed).
