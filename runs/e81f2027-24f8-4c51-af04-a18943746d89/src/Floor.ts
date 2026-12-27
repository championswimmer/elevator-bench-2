import { DOWN, UP, type Direction, type HallCall } from './types';

/** A landing: knows which call buttons it has and which of them are pending. */
export class Floor {
  private readonly calls = new Map<Direction, HallCall>();

  constructor(
    readonly number: number,
    private readonly topFloor: number,
  ) {}

  hasButton(direction: Direction): boolean {
    return direction === UP ? this.number < this.topFloor : this.number > 0;
  }

  /** Registers a call, or returns null if there is no such button or it is already lit. */
  press(direction: Direction, now: number): HallCall | null {
    if (!this.hasButton(direction) || this.calls.has(direction)) return null;
    const call: HallCall = { floor: this.number, direction, requestedAt: now, elevatorId: null };
    this.calls.set(direction, call);
    return call;
  }

  getCall(direction: Direction): HallCall | undefined {
    return this.calls.get(direction);
  }

  clear(direction: Direction): void {
    this.calls.delete(direction);
  }

  pendingDirections(): Direction[] {
    return [UP, DOWN].filter((d): d is Direction => this.calls.has(d as Direction));
  }

  reset(): void {
    this.calls.clear();
  }
}
