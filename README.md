# Blood Prop Studio

**Live Offline-First PWA:** [https://xallace.github.io/blood-prop-studio/](https://xallace.github.io/blood-prop-studio/)

Offline-first **Quadcopter Propeller Design & Auto-Optimization Suite** powered by **Blood (`v0.0.23`)** compiled directly to freestanding **WebAssembly (`wasm32-unknown-unknown`, 0 host imports)**.

## Architecture

- **Blood Core Engine (`src/`):**
  - [src/types.blood](src/types.blood) — Shared `PropParams` (18 geometric, flight & material parameters), `GoalSpec`, `AnalysisReport`, `OptimizeReport`, and 4 blade materials (Polycarbonate, PA12-CF SLS, Carbon Composite, PA66-GF30).
  - [src/bemt.blood](src/bemt.blood) — 24-station coupled Blade Element Momentum Theory (**BEMT**) with Prandtl tip/hub losses, Reynolds/Mach-corrected airfoil polars, IEC 61672 A-weighted Gutin + BPM **aeroacoustic SPL (dBA @ 1 m)**, principal-axis blade-root centrifugal + flapwise/edgewise bending stress, 9-point RPM sweep, and forward max-speed bisection.
  - [src/optimizer.blood](src/optimizer.blood) — Deterministic multi-objective **Goal-Driven Auto-Optimizer** (blade-count sweep + Hooke-Jeeves pattern search with extrapolation across up to 11 continuous dimensions) balancing Quietness, Peak Lift, Top Speed, and Endurance under Diameter/Blade/RPM locks, Minimum Thrust, Max Tip Mach, and Min Safety Factor constraints.
  - [src/stl.blood](src/stl.blood) — Watertight **3D Binary STL generator** (millimeters, ready for Bambu Studio / PrusaSlicer / SLS) with NACA 4-digit cambered twisted/swept/raked blades, exact CW/CCW kinematics, and cylindrical hub with shaft bore.
  - [src/wasm_api.blood](src/wasm_api.blood) — Freestanding C-ABI WASM exports (`b_prop_analyze`, `b_prop_optimize`, `b_prop_stl`, `b_prop_root`).
  - [src/tests.blood](src/tests.blood) — 9 unit & property-based verification tests (`std.Tape`).
- **Offline-First Progressive Web App (`web/`):**
  - [web/prop_engine.wasm](web/prop_engine.wasm) — Compiled freestanding Blood WebAssembly engine (`0` host imports).
  - [web/index.html](web/index.html) & [web/app.js](web/app.js) — Zero-CDN Precision Lab interface with interactive 3D rotatable/spinning propeller stage, aerodynamic load heatmap, Before/After ghost overlay, Planform + NACA cross-section / Radial BEMT / RPM Sweep charts, Goal-Driven Auto-Optimizer, and 1-click Binary `.stl` & `.json` export.
  - [web/manifest.json](web/manifest.json), [web/sw.js](web/sw.js), & `web/icons/` — Full iPhone & Desktop installable offline PWA.

## Run the PWA Locally

Start a local static server from `web/` (Service Workers & WASM require `http://localhost` or HTTPS):

```bash
python3 -m http.server 8090 --directory web
```

Open `http://127.0.0.1:8090/` in Edge, Chrome, or Safari — or open the hosted HTTPS PWA directly at [https://xallace.github.io/blood-prop-studio/](https://xallace.github.io/blood-prop-studio/) (on iPhone Safari, tap **Share → Add to Home Screen**). Once loaded once, the Service Worker caches the Blood WASM module and entire UI for airplane-mode offline use.

## Test & Rebuild Blood Engine (Linux / macOS / WSL2)

```bash
blood check
blood test
blood lint
blood run
blood build prop_studio.b_prop_root --target wasm32 --emit cdylib -o web/prop_engine.wasm
```
