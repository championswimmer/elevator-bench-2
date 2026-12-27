/** Aggregates over every serviced hall call and cabin destination. */
export class Metrics {
  private completed = 0;
  private totalWaitMs = 0;

  record(waitMs: number): void {
    this.completed += 1;
    this.totalWaitMs += waitMs;
  }

  get completedTrips(): number {
    return this.completed;
  }

  get averageWaitSeconds(): number {
    return this.completed === 0 ? 0 : this.totalWaitMs / this.completed / 1000;
  }

  reset(): void {
    this.completed = 0;
    this.totalWaitMs = 0;
  }
}
