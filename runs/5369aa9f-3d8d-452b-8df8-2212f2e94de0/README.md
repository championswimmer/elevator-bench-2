# Elevator Simulator

Plain TypeScript, HTML and CSS with no dependencies.

```bash
mkdir -p ./dist && bun build ./index.html --outdir ./dist
bunx serve -p 8000          # or: bunx serve ./dist -p 8000
```

Build first: `serve.json` points the root server at `dist/`, because browsers cannot run the TypeScript source directly.

## Using it

- **Hall buttons** (▲ ▼) on each floor call a car. The badge shows which car was sent.
- **Car panels** select destinations and open or close doors. Untick *In service* to stop a car taking hall calls; it still drops off its riders.
- **Auto traffic** generates passengers who call, board, ride and leave on their own, in mixed, morning-rush or evening-rush patterns.
- **Keys:** `Space` pause, `R` reset, `T` auto traffic (when no control has focus).

In a shaft, filled dots are floors selected inside that car and rings are hall calls assigned to it.

## Configuration

`FLOOR_COUNT` and `ELEVATOR_COUNT` are at the top of `src/config.ts`, along with speed, capacity and door timings. Rebuild after changing them.

## Scheduling

- Each car runs **LOOK**: it serves everything in its direction of travel, goes as far as the last request, then reverses.
- Each hall call goes to the car with the lowest **estimated arrival time**, found by replaying that car's LOOK route, plus a penalty for crowding.
- Assignments are re-checked every half second and move only if another car is at least 2 s better and the current one is not already braking for the floor.
- Full cars pass hall calls; passengers left behind press the button again.

## Layout

| Path | Role |
| --- | --- |
| `script.ts` | Entry point, controls, fixed-step clock |
| `src/sim/` | Simulation with no DOM access: planner, car, dispatcher, traffic |
| `src/ui/` | Building view, car panels, dashboard |
