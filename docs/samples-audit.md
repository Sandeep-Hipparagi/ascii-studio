# Sample Assets Audit & Optimization Report

## Summary
- Audited 10 raster sample JPGs in `public/samples/`.
- Originals preserved unmodified in `media-src/samples-orig/`.
- Samples with long edge `>= 600px` re-encoded non-destructively via `mozjpeg` (`quality: 82`), longest edge capped at `1600px` (no upscaling), EXIF orientation baked in, and metadata stripped.
- Samples under `600px` on the long edge were left untouched and flagged below for source replacement.

## 3 Worst Pre-Fix Samples

- **`natya-portrait.jpg`** (severity 3.496): shadow-crush(91.85%<0.05), compressed-range(p5..p95=0.0039..0.2317), blocky(0.0836)
- **`luminous-butterfly.jpg`** (severity 2.797): shadow-crush(81.66%<0.05), blocky(0.1159), noisy(lapVar=0.001958)
- **`bharatanatyam-offering.jpg`** (severity 2.727): low-res(540x360), shadow-crush(81.97%<0.05), noisy(lapVar=0.001704)

## Flagged for Replacement (< 600 px Long Edge)

| File | Dimensions | Action Taken | Status |
| :--- | :---: | :--- | :--- |
| `bharatanatyam-offering.jpg` | 540x360 | left as-is (<600px) | **replace with a higher-resolution original** |
| `odissi-trio.jpg` | 450x286 | left as-is (<600px) | **replace with a higher-resolution original** |

## Optimization & Audit Metrics

| File | Dims | Before (KB) | After (KB) | Delta | Mean Luma | Dark <0.05 | LapVar | Blockiness | Action / Status |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `bharatanatyam-offering.jpg` | 540x360 | 21.5 | 21.5 | 0.0% | 0.0660 | 81.97% | 0.001704 | 0.0421 | replace with a higher-resolution original |
| `classical-gaze.jpg` | 736x491 | 64.9 | 45.4 | -30.0% | 0.4349 | 0.18% | 0.002999 | 0.2011 | mozjpeg q82 (stripped/rotated) |
| `cosmic-bloom.jpg` | 736x736 | 108.3 | 78.8 | -27.2% | 0.1789 | 58.88% | 0.002828 | 0.0633 | mozjpeg q82 (stripped/rotated) |
| `golden-lotus.jpg` | 736x736 | 52.6 | 35.6 | -32.2% | 0.1990 | 47.26% | 0.000475 | 0.4051 | mozjpeg q82 (stripped/rotated) |
| `hasta-mudra-silver.jpg` | 736x734 | 50.0 | 33.4 | -33.1% | 0.0741 | 80.01% | 0.001860 | 0.0483 | mozjpeg q82 (stripped/rotated) |
| `hasta-mudra-sketch.jpg` | 736x736 | 51.4 | 36.2 | -29.7% | 0.1211 | 1.32% | 0.001006 | 0.2870 | mozjpeg q82 (stripped/rotated) |
| `luminous-butterfly.jpg` | 736x736 | 54.2 | 32.2 | -40.6% | 0.0837 | 81.66% | 0.001958 | 0.1159 | mozjpeg q82 (stripped/rotated) |
| `natya-portrait.jpg` | 736x491 | 18.7 | 12.1 | -35.4% | 0.0362 | 91.85% | 0.000707 | 0.0836 | mozjpeg q82 (stripped/rotated) |
| `odissi-trio.jpg` | 450x286 | 22.1 | 22.1 | 0.0% | 0.1770 | 23.01% | 0.002303 | 0.1516 | replace with a higher-resolution original |
| `prism-flower.jpg` | 736x736 | 63.1 | 46.6 | -26.3% | 0.1789 | 61.93% | 0.000722 | 0.2007 | mozjpeg q82 (stripped/rotated) |

