import type { Direction } from './types';

/**
 * Zero-dependency Web Audio API arrival chime generator.
 * Lazy-initializes AudioContext only after explicit user interaction.
 */
export class SoundController {
  private ctx: AudioContext | null = null;
  private enabled = false;

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      try {
        if (!this.ctx) {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          if (AudioCtx) {
            this.ctx = new AudioCtx();
          }
        }
        if (this.ctx && this.ctx.state === 'suspended') {
          void this.ctx.resume();
        }
      } catch {
        this.enabled = false;
      }
    }
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  playArrivalChime(direction: Direction): void {
    if (!this.enabled || !this.ctx) return;

    try {
      const now = this.ctx.currentTime;
      const firstFreq = direction === 'DOWN' ? 1318.51 : 1046.5; // E6 / C6
      const secondFreq = direction === 'DOWN' ? 1046.5 : 1318.51;

      this.playTone(firstFreq, now, 0.35, 0.05);
      this.playTone(secondFreq, now + 0.14, 0.38, 0.045);
    } catch {
      // Ignore audio errors on restricted devices/browsers.
    }
  }

  private playTone(freq: number, startTime: number, duration: number, peakGain: number): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}
