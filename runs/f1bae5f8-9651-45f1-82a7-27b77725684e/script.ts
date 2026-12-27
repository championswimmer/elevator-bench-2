import { Building } from './Building.ts';
import { UIController } from './UIController.ts';

declare global {
  interface Window {
    __elevatorSimulator?: {
      building: Building;
      ui: UIController;
    };
  }
}

const MAX_FRAME_DT_MS = 100;

function bootstrap(): void {
  const building = new Building();
  const ui = new UIController(building);

  window.__elevatorSimulator = { building, ui };

  let lastTimestamp: number | null = null;

  function frame(timestamp: number): void {
    if (lastTimestamp === null) {
      lastTimestamp = timestamp;
    }

    const rawDt = timestamp - lastTimestamp;
    lastTimestamp = timestamp;

    // Clamp frame delta to prevent large jumps if the browser tab was backgrounded
    const dtMs = Math.min(Math.max(0, rawDt), MAX_FRAME_DT_MS);

    if (!building.isPaused()) {
      building.tick(dtMs);
    }

    ui.render(building.getSnapshot());
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
