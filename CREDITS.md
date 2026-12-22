# Credits & Open-Source Attributions

This file tracks all third-party libraries, algorithm references, APIs, and visual inspirations used in **桌面微景观与视觉展馆 (`desk-diorama`)**.

## Core Dependencies

| Package | License | Purpose |
| --- | --- | --- |
| [React](https://github.com/facebook/react) | MIT | UI runtime & component lifecycle |
| [Vite](https://github.com/vitejs/vite) | MIT | Static bundling & dev server |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) | MIT | Utility-first styling (`@tailwindcss/vite` v4) |
| [lucide-react](https://github.com/lucide-icons/lucide) | ISC | Minimal vector UI icons |
| [TypeScript](https://github.com/microsoft/TypeScript) | Apache-2.0 | Static typing |
| [Three.js](https://github.com/mrdoob/three.js) | MIT | Real-time 3D WebGL rendering, OrbitControls, `EffectComposer`, `UnrealBloomPass`, `OutputPass`, `RoomEnvironment`, procedural geometries & shaders |
| [@dimforge/rapier3d-compat](https://github.com/dimforge/rapier) | Apache-2.0 | Real-time WASM rigid-body physics for blast detonation & tabletop collisions in `mechanical-exploded` and `brass-orrery` |
| [Tone.js](https://github.com/Tonejs/Tone.js) | MIT | Lazily loaded acoustic shimmer reverb/delay & warm celesta/marimba voices for music-box chimes and figurine greetings |
| [simplex-noise](https://github.com/jwagner/simplex-noise.js) | MIT | Procedural terrain & organic variation for meadow/diorama scenes |

## Built-In Procedural Systems (Original)

- `src/utils/postFX.ts`: Half-resolution selective bloom pipeline tuned for integrated GPUs (`dpr <= 1.25`).
- `src/utils/pbrTextures.ts`: Deterministic seeded `256×256` albedo, roughness, and Sobel tangent-space normal map generator (`walnut`, `brushed-brass`, `stone-cobble`, `plaster-stucco`, `ceramic-glaze`, `quartz-sand`).
- `src/utils/miniPeople.ts`: Stylized N-scale interactive diorama figurines with grounded feet, props (umbrella, lantern, flag, easel, coffee, suitcase), idle loops, and click emote reactions.

## Public Data APIs (Keyless, Zero Paid Backend)

| Service | License / Terms | Purpose |
| --- | --- | --- |
| [Open-Meteo](https://open-meteo.com/) | CC BY 4.0 (free non-commercial) | Optional real-time temperature & weather code lookup in `storm-glass` when clicking「同步实时天气」 |

## Algorithm & Visual Inspirations

All scenes are implemented independently in TypeScript, Three.js, GLSL, and native Web Audio API.

| Reference | License / Type | Notes |
| --- | --- | --- |
| [PavelDoGreat/WebGL-Fluid-Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation) | MIT | Architectural reference for the 2D Eulerian Navier-Stokes multi-pass pipeline in `fluid-canvas`. |
| [cambecc/earth](https://github.com/cambecc/earth) | MIT | Visual inspiration for spherical wind/current flow streamline particles in `flow-globe`. |
| Townscaper (Oskar Stålberg) | Design inspiration | Pastel coastal town silhouettes, arches, and pitched-roof adjacency feel for `townscaper-mini`. |
| Tiny Glade (Pounce Light) | Design inspiration | Freeform mossy cobblestone ruins, arches, and peaceful meadow mood for `meadow-ruins`. |
| Dorfromantik (Toukana Interactive) | Design inspiration | Relaxed hexagonal tile placement and color harmony for `hex-island`. |
| Bartosz Ciechanowski interactive essays | Design inspiration | Clean exploded mechanical horology aesthetic and accurate gear ratios for `mechanical-exploded`. |
| Rosensweig instability / Admiral FitzRoy Storm Glass | Scientific inspiration | Classic physics references for `ferrofluid`, `pendulum-wave`, and `storm-glass`. |
