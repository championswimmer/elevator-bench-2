import type { FloorSnapshot, HallDirection } from './types.ts';

/**
 * Represents a single floor in the building and its Up/Down hall call buttons.
 */
export class Floor {
  readonly floorNumber: number;
  readonly hasUpButton: boolean;
  readonly hasDownButton: boolean;

  private upPressed = false;
  private downPressed = false;

  constructor(floorNumber: number, numFloors: number) {
    this.floorNumber = floorNumber;
    this.hasUpButton = floorNumber < numFloors - 1;
    this.hasDownButton = floorNumber > 0;
  }

  canCall(direction: HallDirection): boolean {
    return direction === 'up' ? this.hasUpButton : this.hasDownButton;
  }

  isActive(direction: HallDirection): boolean {
    return direction === 'up' ? this.upPressed : this.downPressed;
  }

  /**
   * Marks the hall call button active. Returns false if invalid or already active (deduplicated).
   */
  press(direction: HallDirection): boolean {
    if (!this.canCall(direction)) {
      return false;
    }
    if (this.isActive(direction)) {
      return false;
    }
    if (direction === 'up') {
      this.upPressed = true;
    } else {
      this.downPressed = true;
    }
    return true;
  }

  clear(direction: HallDirection): void {
    if (direction === 'up') {
      this.upPressed = false;
    } else {
      this.downPressed = false;
    }
  }

  reset(): void {
    this.upPressed = false;
    this.downPressed = false;
  }

  getSnapshot(): FloorSnapshot {
    return {
      floor: this.floorNumber,
      hasUpButton: this.hasUpButton,
      hasDownButton: this.hasDownButton,
      upActive: this.upPressed,
      downActive: this.downPressed,
    };
  }
}
