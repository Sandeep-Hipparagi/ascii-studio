# ASCII Studio — Phase 0 Performance & Audit Baseline

**Target:** `https://ascii-studio-brown.vercel.app` (`main` @ `007486c`)  
**Date:** 2026-12-07  
**Tooling note:** `Perf Profiler`, `audit-suite`, `Design plugin`, `frontend-design` skill, and the `Vercel` MCP connector are not installed in this workspace environment. Baseline metrics and checks were captured directly using **Lighthouse CLI** (Headless Chrome), **GitHub CLI (`gh`)**, live HTTP header probes, and repository code inspection.

---

## 1. Lighthouse Baseline Metrics

| Route & Profile | Performance | Accessibility | Best Practices | SEO | FCP | LCP | TBT | CLS | Max Potential FID / INP | Transfer Size |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `/` (Mobile) | **74** | **95** | 100 | 100 | 1.0 s | 1.3 s | **1,480 ms** | 0.008 | 670 ms | 762 KB |
| `/` (Desktop) | **95** | **96** | 100 | 100 | 0.3 s | 0.3 s | 180 ms | 0.002 | 150 ms | 761 KB |
| `/styles` (Mobile) | **78** | 100 | 100 | 100 | 1.0 s | 1.8 s | **950 ms** | 0.000 | 320 ms | 764 KB |
| `/styles` (Desktop) | **81** | 100 | 100 | 100 | 0.3 s | 0.5 s | **430 ms** | 0.000 | 210 ms | 1,251 KB |

### Key Bottleneck Breakdown
- **Main-thread JS bootup (`6.45 s – 7.41 s` on throttled mobile):** On initial load, every `AsciiEngine` instance allocates a `2048×2048` offscreen `GlyphAtlas` (`16 MB` RGBA clear + upload) and synchronously calls `sortRampByVisualDensity` over all 70 `dense` ramp characters (`70 × fillText + getImageData`). On `/`, both the Hero `<AsciiMotion>` and the below-the-fold `#studio` `useAsciiEngine` execute this eagerly during hydration; on `/styles`, the 3 Motion Showcase instances + thumbnail host execute it 4 times.
- **`/styles` LCP Discovery:** The first Motion Showcase poster (`eye.webp`, `470px` top) uses `loading="lazy"` and `fetchpriority="low"`.

---

## 2. Deployment & Cache-Control Header Inspection

- **Production build verification:** `https://ascii-studio-brown.vercel.app/styles` returns `200 OK` and contains both `Motion Showcase` and `Poster Glyph` (10 styles).
- **GitHub CI:** Latest push (`007486c`) passed `.github/workflows/ci.yml` (`47868574759`).

| Path Pattern | Observed `Cache-Control` | `x-vercel-cache` | Status |
| :--- | :--- | :---: | :--- |
| `/` (HTML) | `public, max-age=0, must-revalidate` | `HIT` | OK (fresh HTML) |
| `/styles` (HTML) | `public, max-age=0, must-revalidate` | `HIT` | OK (fresh HTML) |
| `/_next/static/immutable/chunks/*.css` | `public,max-age=31536000,immutable` | — | OK |
| `/motion/eye.mp4` | `public, max-age=0, must-revalidate` | `MISS` | **Needs long-lived cache rule** |
| `/motion/eye.webp` | `public, max-age=0, must-revalidate` | `HIT` | **Needs long-lived cache rule** |

---

## 3. Audit Findings by Severity

### Critical / High
1. **Mobile TBT (`1,480 ms` on `/`, `950 ms` on `/styles`)**: Eager `2048×2048` atlas allocation, synchronous 70-glyph `getImageData` density sorting on every `AsciiEngine` construction, and eager hydration of the full Studio engine + exporters + audio/worker modules below the fold on `/`.
2. **Third-party reference footage provenance (`media-src/` & `public/motion/`)**: Current `eye`, `eye-alt`, and `flower-bloom` clips were derived from user-uploaded third-party reference videos; must be replaced with owned/original procedural or licensed footage and purged from repo history/artifacts if needed.
3. **WCAG 2.5.8 Target Size failure on `/` zoom buttons**: `−` (`22.6×28.5px`) and `+` (`22.6×28.5px`) in `StudioViewport` fail the `24×24px` minimum target size.

### Medium
4. **WCAG 2.5.3 Label in Name (`label-content-name-mismatch`)**: `Samples` (`aria-label="Choose sample preset"`), `Compare` (`aria-label="Toggle before and after split comparison"`), and `/styles` cards (`aria-label="Try <Name> in Studio"` on visible `"Try this style"`) do not contain their visible text inside the accessible name.
5. **Hero Typewriter DOM duplication**: `TypewriterCopy` renders three text copies (`invisible` ghost `<p>`, `sr-only` `<span>`, `aria-hidden` typed `<span>`), causing crawlers/text extractors to read the paragraph multiple times.
6. **Hero `<figcaption>` text concatenation**: `FIG.01 / POSTER-GLYPH / 64×80` + `5 BANDS · EMA 0.35` concatenates as `64×805 BANDS` in `textContent` due to missing separator text.
7. **Keyboard shortcut hint mismatch**: `HeaderBar` still prints `1–9: Styles` even though 10 styles are registered (`0` maps to the 10th style).
8. **Missing skip-link & global `:focus-visible` indicator**: No skip-to-main-content link in `HeaderBar`/pages and several custom controls lack explicit `:focus-visible` outlines.
9. **Missing per-route SEO metadata, OG/Twitter 1200×630 card, JSON-LD, `robots.txt`, `sitemap.xml`, `manifest`**: `/styles` falls back to root `<title>`/`<description>`; no `og:image`, `SoftwareApplication` schema, or web manifest exists.
10. **Cache-Control on `/motion/*` and `/samples/*`**: Missing `Cache-Control` header rules in `vercel.json` result in `max-age=0, must-revalidate`.
11. **Data-saver (`navigator.connection.saveData`) & GPU-less / low-power handling**: `<AsciiMotion>` does not yet skip video preloading/autoplay on `saveData`, nor drop frame-rate/cell resolution cleanly under low-power/software rendering.

### Low
12. **`/styles` LCP priority**: First Motion Showcase poster (`eye.webp`) on `/styles` uses `loading="lazy"` and `fetchpriority="low"`.
13. **Same eye clip across `/styles` cards**: All real-time cards preview `/motion/eye.mp4` instead of distinct per-style clips/sources.
14. **Header/Footer GitHub link, MIT license badge & privacy note**: Missing repository link, license badge, and `"100% client-side, media never uploaded"` privacy note.
