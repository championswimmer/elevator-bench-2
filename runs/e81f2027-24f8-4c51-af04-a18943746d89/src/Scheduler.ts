import type { Elevator } from './Elevator';
import type { HallCall } from './types';

/** Assigns hall calls to elevators and holds on to the ones nobody can take yet. */
export class Scheduler {
  private deferred: HallCall[] = [];

  constructor(private readonly elevators: readonly Elevator[]) {}

  request(call: HallCall): void {
    this.deferred.push(call);
    this.dispatch();
  }

  /** Retries deferred calls, oldest first. Cheap enough to run after every simulation step. */
  dispatch(): void {
    if (this.deferred.length === 0) return;
    this.deferred = this.deferred.filter((call) => {
      const elevator = this.choose(call);
      elevator?.assign(call);
      return elevator === undefined;
    });
  }

  /** Forgets a call that a passing elevator serviced before it was dispatched. */
  withdraw(call: HallCall): void {
    this.deferred = this.deferred.filter((other) => other !== call);
  }

  get deferredCalls(): readonly HallCall[] {
    return this.deferred;
  }

  reset(): void {
    this.deferred = [];
  }

  /** Closest car already heading there in the call's direction, otherwise the closest idle one. */
  private choose(call: HallCall): Elevator | undefined {
    return (
      closest(this.elevators.filter((e) => e.canServeOnSweep(call)), call.floor) ??
      closest(this.elevators.filter((e) => e.state === 'idle'), call.floor)
    );
  }
}

function closest(elevators: Elevator[], floor: number): Elevator | undefined {
  let best: Elevator | undefined;
  for (const elevator of elevators) {
    if (!best || Math.abs(elevator.position - floor) < Math.abs(best.position - floor)) best = elevator;
  }
  return best;
}
