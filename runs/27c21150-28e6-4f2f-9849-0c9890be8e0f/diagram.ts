import { CAR_COLORS, FLOOR_COUNT, HISTORY_SECONDS } from "./config";
import type { Simulation } from "./simulation";

/**
 * Travel diagram: each car's height over time, drawn on the building's own floor
 * lines. The newest moment touches the building and history drifts to the right.
 */
export class Diagram {
  readonly root = document.createElement("div");
  private canvas = document.createElement("canvas");
  private tip = document.createElement("div");
  private hoverX: number | null = null;
  private width = 0;
  private height = 0;

  constructor(private sim: Simulation) {
    this.root.className = "diagram";
    this.tip.className = "tip";
    this.tip.hidden = true;
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Travel diagram: position of every car over the last 90 seconds");
    this.root.append(this.canvas, this.tip);
    this.root.addEventListener("pointermove", (e) => {
      this.hoverX = e.clientX - this.canvas.getBoundingClientRect().left;
    });
    this.root.addEventListener("pointerleave", () => (this.hoverX = null));
  }

  resize(): void {
    this.width = this.root.clientWidth;
    this.height = this.root.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.canvas.getContext("2d")?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  draw(): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx || this.width < 60) return;
    const { width, height, sim } = this;
    const row = height / FLOOR_COUNT;
    const nowX = 24;
    const scale = (width - nowX) / HISTORY_SECONDS;
    const x = (time: number) => nowX + (sim.time - time) * scale;
    const y = (pos: number) => height - (pos + 0.5) * row;

    ctx.clearRect(0, 0, width, height);
    ctx.font = '12px "Helvetica Neue", Arial, sans-serif';
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;
    for (let s = 15; s < HISTORY_SECONDS; s += 15) {
      const gx = Math.round(nowX + s * scale) + 0.5;
      ctx.strokeStyle = "#e3e9ec";
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
      if (s % 30 === 0 || scale > 4) {
        ctx.fillStyle = "#566470";
        ctx.fillText(`${s} s ago`, gx + 5, 5);
      }
    }

    ctx.lineJoin = "round";
    sim.cars.forEach((car, i) => {
      const color = CAR_COLORS[i % CAR_COLORS.length]!;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(nowX, y(car.pos));
      for (let k = sim.history.length - 1; k >= 0; k--) {
        ctx.lineTo(x(sim.history[k]!.time), y(sim.history[k]!.pos[i]!));
      }
      ctx.stroke();
      // Thicker stretches are stops with the doors open.
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (let k = 1; k < sim.history.length; k++) {
        const a = sim.history[k - 1]!;
        const b = sim.history[k]!;
        if (!a.open[i] || !b.open[i]) continue;
        ctx.moveTo(x(a.time), y(a.pos[i]!));
        ctx.lineTo(x(b.time), y(b.pos[i]!));
      }
      ctx.stroke();
    });

    // Numbered ends. Cars at the same height sit side by side instead of overlapping.
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const placed: { x: number; y: number }[] = [];
    sim.cars.forEach((car, i) => {
      const at = { x: 12, y: y(car.pos) };
      while (placed.some((p) => Math.abs(p.x - at.x) < 17 && Math.abs(p.y - at.y) < 17)) at.x += 18;
      placed.push(at);
      ctx.fillStyle = CAR_COLORS[i % CAR_COLORS.length]!;
      ctx.strokeStyle = "#f7f9fa";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(at.x, at.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = 'bold 12px "Helvetica Neue", Arial, sans-serif';
      ctx.fillText(String(i), at.x, at.y + 0.5);
    });
    ctx.textAlign = "left";

    this.drawTip(ctx, nowX, scale);
  }

  private drawTip(ctx: CanvasRenderingContext2D, nowX: number, scale: number): void {
    const { sim } = this;
    const age = this.hoverX === null ? -1 : (this.hoverX - nowX) / scale;
    const oldest = sim.history[0];
    if (this.hoverX === null || age < 0 || !oldest || sim.time - age < oldest.time) {
      this.tip.hidden = true;
      return;
    }
    const sample = sim.history.find((s) => s.time >= sim.time - age) ?? oldest;
    ctx.strokeStyle = "#1d2730";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.hoverX, 0);
    ctx.lineTo(this.hoverX, this.height);
    ctx.stroke();
    this.tip.hidden = false;
    this.tip.innerHTML = `${age.toFixed(0)} s ago` + sample.pos.map((p, i) =>
      `<span style="--car:${CAR_COLORS[i % CAR_COLORS.length]}"><i></i>Car ${i}: floor ${Math.round(p)}${sample.open[i] ? ", doors open" : ""}</span>`,
    ).join("");
    const flip = this.hoverX > this.width - 190;
    this.tip.style.left = flip ? "" : `${this.hoverX + 12}px`;
    this.tip.style.right = flip ? `${this.width - this.hoverX + 12}px` : "";
  }
}
