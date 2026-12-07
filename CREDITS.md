# Credits & Asset Provenance

ASCII Studio is open-source software licensed under the [MIT License](./LICENSE).

## Typography & Fonts
- **Chakra Petch** (Display uppercase headers) — SIL Open Font License (OFL 1.1), loaded via `next/font/google`.
- **Geist** & **Geist Mono** (UI sans & primary monospace engine atlas) — SIL Open Font License (OFL 1.1), loaded via `next/font/google`.
- **JetBrains Mono** (Fallback monospace glyph atlas) — SIL Open Font License (OFL 1.1), loaded via `next/font/google`.

## Core Libraries & Runtime Tooling
- **Next.js 16 & React 19** — MIT License (static App Router export & interactive UI).
- **Tailwind CSS v4** — MIT License.
- **Lucide Icons (`lucide-react`)** — ISC License.
- **WebGL2 Instanced Renderer & GLSL ES 3.00 Kernels** — Built in-house cleanly using standard browser WebGL2, Web Audio API, and Web Worker Transferables.

## Sample Media & Motion Loops (`/public/motion` & `/public/samples`)
- **`public/motion/eye.*`**, **`eye-alt.*`**, **`flower-bloom.*`** — 100% originally synthesized procedural chiaroscuro grayscale loops encoded at `720×900` (`4:5`) via `scripts/prep-media.mjs` + FFmpeg/VP9/H.264/WebP.
  - *TODO (Optional future enhancement):* Replace any source clip in `/media-src/*.mp4` with your own camera-captured monochrome footage and run `npm run prep:media` to regenerate normalized web twins.
- **`public/samples/*.jpg` & `.mp4`** — Studio curated calibration, dance portrait, and procedural mandala loops bundled for offline/local client-side rendering.
