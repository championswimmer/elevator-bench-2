/** Read-only telemetry: headline numbers, pending calls and the event log. */
import { arrow, floorName, type Simulation } from "../sim/simulation";
import { byId, carHue, el, setText } from "./dom";

const seconds = (value: number) => `${value.toFixed(1)}s`;
const average = (total: number, count: number) => (count ? seconds(total / count) : "—");

const clock = (time: number) => {
  const whole = Math.floor(time);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
};

export class Dashboard {
  private readonly clock = byId("clock");
  private readonly metrics = byId("metrics");
  private readonly spark = byId("spark");
  private readonly queue = byId("call-queue");
  private readonly log = byId("event-log");
  private readonly values: HTMLElement[] = [];
  private logHead = -1;
  private sparkKey = "";

  private readonly definitions: [string, (sim: Simulation) => string][] = [
    ["Calls answered", (s) => String(s.stats.callsAnswered)],
    ["Avg response", (s) => average(s.stats.totalResponse, s.stats.callsAnswered)],
    ["Worst response", (s) => (s.stats.callsAnswered ? seconds(s.stats.longestResponse) : "—")],
    ["Waiting now", (s) => String(s.waitingCount)],
    ["Trips completed", (s) => String(s.stats.delivered)],
    ["Avg wait", (s) => average(s.stats.totalWait, s.stats.boarded)],
    ["Avg journey", (s) => average(s.stats.totalJourney, s.stats.delivered)],
    ["Floors travelled", (s) => String(Math.round(s.cars.reduce((sum, c) => sum + c.floorsTravelled, 0)))],
  ];

  constructor(private readonly sim: Simulation) {
    for (const [label] of this.definitions) {
      const tile = el("div", "metric");
      const value = el("strong");
      tile.append(value, el("span", "", label));
      this.metrics.append(tile);
      this.values.push(value);
    }
  }

  invalidate(): void {
    this.logHead = -1;
    this.sparkKey = "";
  }

  render(): void {
    const { sim } = this;
    setText(this.clock, clock(sim.time));
    this.definitions.forEach(([, read], i) => setText(this.values[i], read(sim)));
    this.renderSpark();
    this.renderQueue();
    this.renderLog();
  }

  private renderSpark(): void {
    const { recentResponses, callsAnswered } = this.sim.stats;
    const key = `${callsAnswered}`;
    if (key === this.sparkKey) return;
    this.sparkKey = key;
    const peak = Math.max(10, ...recentResponses);
    this.spark.replaceChildren(
      ...recentResponses.map((value) => {
        const bar = el("i");
        bar.style.height = `${Math.max(4, (value / peak) * 100)}%`;
        bar.title = seconds(value);
        return bar;
      }),
    );
    if (recentResponses.length === 0) this.spark.append(el("span", "empty", "No calls answered yet"));
  }

  private renderQueue(): void {
    const calls = [...this.sim.hallCalls.values()].sort((a, b) => a.createdAt - b.createdAt);
    if (calls.length === 0) {
      if (!this.queue.querySelector(".empty")) this.queue.replaceChildren(el("li", "empty", "No pending hall calls"));
      return;
    }
    const rows = calls.map((call) => {
      const row = el("li");
      const car = el("span", "chip", call.carId === null ? "unassigned" : `Car ${call.carId}`);
      if (call.carId !== null) car.style.setProperty("--hue", String(carHue(call.carId)));
      const eta = this.sim.callEta(call);
      row.append(
        el("strong", "", `${floorName(call.floor)} ${arrow(call.direction)}`),
        car,
        el("span", "", `waited ${seconds(this.sim.time - call.createdAt)}`),
        el("span", "eta", eta === null || !Number.isFinite(eta) ? "—" : `ETA ${Math.ceil(eta)}s`),
      );
      return row;
    });
    this.queue.replaceChildren(...rows);
  }

  private renderLog(): void {
    const head = this.sim.log[0]?.id ?? 0;
    if (head === this.logHead) return;
    this.logHead = head;
    this.log.replaceChildren(
      ...this.sim.log.map((entry) => {
        const row = el("li");
        row.append(el("time", "", clock(entry.time)), el("span", "", entry.message));
        return row;
      }),
    );
  }
}
