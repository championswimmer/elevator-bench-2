# Elevator Simulator — Specific Prompt

Build an interactive, animated web-based **Elevator Simulator** for a multi-floor building that adheres strictly to the specification below.

## Configurable Constants

Define these default settings as clearly named constants at the top of your configuration/constants module so they can be changed easily:

- `NUM_FLOORS = 10` (floors numbered `0` = ground floor to `9` = top floor, i.e., `0`..`N-1`)
- `NUM_ELEVATORS = 4` (elevators numbered `0` to `3`, i.e., `0`..`M-1`)
- `FLOOR_TRAVEL_TIME_MS = 1000` (time to travel between two adjacent floors at `1x` speed)
- `DOOR_OPEN_TIME_MS = 500` (door opening animation duration at `1x` speed)
- `DOOR_DWELL_TIME_MS = 2000` (duration doors remain fully open at `1x` speed)
- `DOOR_CLOSE_TIME_MS = 500` (door closing animation duration at `1x` speed)

## Initial State

- All elevators start **idle** at floor `0`.
- All elevator doors start **closed**.
- All hall call queues, cabin destination queues, and metrics start empty/zero.

## Controls & Button Behavior

### Floor Hall Call Buttons

- Intermediate floors (`1` through `N-2`): provide both **Up (`▲`)** and **Down (`▼`)** call buttons.
- Ground floor (`0`): provide the **Up (`▲`)** button only.
- Top floor (`N-1`): provide the **Down (`▼`)** button only.
- Pending hall call buttons must display a clear **active/lit** state.
- Pressing an already-pending hall call button must be **deduplicated** (no duplicate entries in the queue or scheduler).
- A hall call button clears when an elevator stops at that floor to service that direction.

### Interior Elevator Cabin Buttons

- Each elevator cabin has destination buttons for every floor `0` through `N-1`.
- Selected destination buttons must display a clear **active/lit** state until the elevator reaches that floor and opens its doors.
- Pressing an already-selected destination floor must be deduplicated.
- Each elevator must clearly display:
  - Current floor number
  - Direction indicator: `▲` (up), `▼` (down), or `—` (idle)
  - Door state: `closed`, `opening`, `open`, or `closing`

## Scheduling Algorithm (SCAN / LOOK)

Implement a SCAN / LOOK scheduler following these rules:

1. **Assignment**: When a hall call is requested, assign it to the closest elevator already travelling toward that floor in the matching direction. If no elevator qualifies, assign the closest idle elevator.
2. **Deferred dispatch**: If all elevators are currently busy in conflicting directions (or have already passed the requested floor), keep the hall call in a pending queue and dispatch it as soon as an elevator becomes idle or reverses direction.
3. **Direction persistence**: An elevator must **not** reverse direction while unfulfilled requests remain ahead of it in its current direction, or until it reaches the building boundary (`0` or `N-1`).
4. **Door cycle on arrival**:
   - Upon arriving at a requested floor, execute the full cycle: `opening` (`500` ms) → `open` / dwell (`2000` ms) → `closing` (`500` ms) before departing.
   - Pressing the destination button for the elevator's **current floor** while its doors are `opening`, `open`, or `closing` must keep/reopen the doors and reset the dwell timer rather than ignoring the press or queuing a separate trip.

## Visual Animation

- Render vertical shafts for each elevator spanning floors `0` (bottom) through `N-1` (top).
- Animate elevator cars smoothly along their shafts; vertical travel must be proportional to floor height and `FLOOR_TRAVEL_TIME_MS` (scaled by the active speed multiplier).
- Animate elevator doors sliding/opening and closing smoothly in sync with `DOOR_OPEN_TIME_MS`, `DOOR_DWELL_TIME_MS`, and `DOOR_CLOSE_TIME_MS` (scaled by the active speed multiplier).

## Simulation Controls & Live Metrics

Provide controls and a live telemetry/status panel:

- **Pause / Resume** toggle button that freezes/resumes elevator movement, door timers, and wait-time accumulation.
- **Reset** button that immediately stops all timers/animations, returns all elevators to floor `0` with doors closed, clears all pending hall calls and cabin selections, and resets all metrics to zero.
- **Speed multiplier** selector with options: `0.5x`, `1x`, `2x`, `4x` (default `1x`).
- **Live status panel** displaying for each elevator:
  - State (`idle`, `moving`, or `doors`)
  - Current floor
  - Direction (`▲`, `▼`, or `—`)
  - Door state (`closed`, `opening`, `open`, or `closing`)
  - Pending stop queue (ordered floors)
- **Aggregate metrics**:
  - **Completed trips** (number of serviced stops/requests)
  - **Average wait time** (mean elapsed simulation time between a hall/destination request being placed and an elevator arriving to service it, displayed clearly in seconds)

## Code Structure & Build Constraints

1. **Entry files** in the project root:
   - `index.html` — main HTML entry point (referencing `styles.css` and `script.ts`).
   - `styles.css` — plain CSS only (no SASS/SCSS or CSS preprocessors).
   - `script.ts` — TypeScript entry point.
2. **Modular TypeScript**: Organize code into clean, focused `.ts` modules (for example: `Building.ts`, `Elevator.ts`, `Floor.ts`, `Scheduler.ts`, `types.ts`) imported directly or indirectly from `script.ts` so Bun bundles everything automatically.
3. **Zero external dependencies**: Do **not** create a `package.json` or install any `node_modules` packages. Use standard Web APIs, HTML, CSS, and TypeScript only.
4. **Clean build**: The project must build cleanly with:
   ```bash
   mkdir -p ./dist && bun build ./index.html --outdir ./dist
   ```
5. **Runs via static server**: The app must work when served with `bunx serve` (for example, `bunx serve -p 8000` from the project root or `bunx serve ./dist -p 8000`).

Ensure there are no TypeScript or runtime console errors, and verify that all controls, scheduling rules, door cycles, animations, and metrics function accurately.
