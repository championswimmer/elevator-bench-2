# Elevator Simulator — Abstract Prompt

Build an interactive, animated web-based **Elevator Simulator** for a multi-floor building.

## Core Goal

Simulate a multi-elevator building with:

- **10 floors** by default, numbered `0` (ground floor) through `9` (top floor).
- **4 elevators** by default, numbered `0` through `3`.
- Make both the floor count and elevator count **configurable constants** so they are easy to change.

Users should be able to call elevators from any floor and send elevators to destination floors from inside each car, watching the elevators respond and animate smoothly across the building.

## Open Design Space

Everything beyond the core goal and the build/run constraints below is intentionally left to your creativity and engineering judgment:

- **UI/UX & Layout**: Choose how to present the building shafts, floor controls, elevator interiors/cabins, and any side panels or overlays.
- **Visual Styling**: Pick the aesthetic, color palette, typography, and responsiveness.
- **Animation Style**: Design smooth movement, door transitions, and visual feedback for active calls, arrivals, and idle states.
- **Scheduling Strategy**: Pick and implement an elevator dispatch/scheduling algorithm (e.g., SCAN/LOOK, nearest-car, destination dispatch, or your own heuristic).
- **Door Behavior**: Decide realistic timing and interaction for opening, dwelling, closing, and re-opening doors.
- **Telemetry & Metrics**: Optionally include simulation controls (pause/resume, speed, reset) and live metrics or visualizations (queue state, wait times, trips completed, etc.).
- **Code Architecture**: Structure your TypeScript modules and DOM rendering cleanly however you think best.

## Build & Run Constraints

To ensure the simulator builds and runs uniformly:

1. **Entry files** in the project root:
   - `index.html` — main HTML entry point (referencing `styles.css` and `script.ts`).
   - `styles.css` — plain CSS only (no SASS/SCSS or CSS preprocessors).
   - `script.ts` — TypeScript entry point. Additional `.ts` modules are welcome as long as every module is imported directly or indirectly from `script.ts` so Bun bundles them into the build.
2. **Zero external dependencies**: Do **not** create a `package.json` or install any `node_modules` packages. Use standard Web APIs, HTML, CSS, and TypeScript only.
3. **Clean build**: The project must build cleanly with:
   ```bash
   mkdir -p ./dist && bun build ./index.html --outdir ./dist
   ```
4. **Runs via static server**: The app must work when served with `bunx serve` (for example, `bunx serve -p 8000` from the project root or `bunx serve ./dist -p 8000`).

Ensure there are no TypeScript or runtime console errors, and verify the interactive simulator works smoothly in the browser.
