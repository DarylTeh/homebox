import type { ID } from '../domain/types';
import { putFrame } from '../data/db';
import { uid } from '../domain/factory';

export interface FrameStats {
  brightness: number; // 0..255 mean luma
  sharpness: number; // variance of a Laplacian; low = blurry
  motion: number; // mean absolute difference to the previous sample, 0..255
}

export type CaptureHint = 'ok' | 'dark' | 'blurry' | 'fast';

export const HINT_TEXT: Record<CaptureHint, string> = {
  ok: 'Looking good — keep moving steadily and include the walls and doorways.',
  dark: 'It is quite dark. Turn on the lights or open the curtains.',
  blurry: 'The picture is blurry. Hold the phone steady and slow down.',
  fast: 'Too fast. Pan slowly so each wall stays in view for a moment.',
};

const W = 96;
const H = 54;

/**
 * Samples small frames from a <video> element (live camera or a playing
 * file). Each sample gives quality hints; every few samples a reference
 * image is saved. The full video is never decoded into memory.
 */
export class FrameSampler {
  private small = document.createElement('canvas');
  private big = document.createElement('canvas');
  private prev: Uint8ClampedArray | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSaved = -Infinity;
  private saved = 0;
  counts = { samples: 0, dark: 0, blurry: 0, fast: 0 };

  constructor(
    private video: HTMLVideoElement,
    private ctx: () => { houseId: ID; sessionId: ID; segmentId: ID; roomId: ID; tMs: number } | null,
    private onHint: (h: CaptureHint, stats: FrameStats) => void,
    private opts = { everyMs: 1500, saveEveryMs: 5000, maxSavedPerSegment: 10 },
  ) {
    this.small.width = W;
    this.small.height = H;
  }

  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.sample(), this.opts.everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Call when a new segment begins. */
  resetSegment(): void {
    this.prev = null;
    this.lastSaved = -Infinity;
    this.saved = 0;
    this.counts = { samples: 0, dark: 0, blurry: 0, fast: 0 };
  }

  measure(): FrameStats | null {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return null;
    const g = this.small.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(v, 0, 0, W, H);
    const { data } = g.getImageData(0, 0, W, H);
    const luma = new Uint8ClampedArray(W * H);
    let sum = 0;
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      const y = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      luma[j] = y;
      sum += y;
    }
    let lapSum = 0;
    let lapSq = 0;
    let n = 0;
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const l = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - W] - luma[i + W];
        lapSum += l;
        lapSq += l * l;
        n++;
      }
    }
    let motion = 0;
    if (this.prev) {
      let d = 0;
      for (let i = 0; i < luma.length; i++) d += Math.abs(luma[i] - this.prev[i]);
      motion = d / luma.length;
    }
    this.prev = luma;
    const mean = lapSum / n;
    return { brightness: sum / luma.length, sharpness: lapSq / n - mean * mean, motion };
  }

  /**
   * Takes one sample. `still` is for frames reached by seeking in a file:
   * there is no previous frame to compare with, and every frame is kept.
   */
  async sample(still = false): Promise<void> {
    const c = this.ctx();
    if (!c) return;
    if (still) this.prev = null;
    const stats = this.measure();
    if (!stats) return;
    let hint: CaptureHint = 'ok';
    if (stats.brightness < 35) hint = 'dark';
    else if (stats.motion > 38) hint = 'fast';
    else if (stats.sharpness < 25) hint = 'blurry';
    this.counts.samples++;
    if (hint !== 'ok') this.counts[hint]++;
    this.onHint(hint, stats);

    // Keep the clearer frames as reference images for the measuring steps.
    if (still || (hint === 'ok' && c.tMs - this.lastSaved >= this.opts.saveEveryMs && this.saved < this.opts.maxSavedPerSegment)) {
      this.lastSaved = c.tMs;
      this.saved++;
      const scale = Math.min(1, 480 / this.video.videoWidth);
      this.big.width = Math.round(this.video.videoWidth * scale);
      this.big.height = Math.round(this.video.videoHeight * scale);
      this.big.getContext('2d')?.drawImage(this.video, 0, 0, this.big.width, this.big.height);
      const blob = await new Promise<Blob | null>((res) => this.big.toBlob(res, 'image/jpeg', 0.7));
      if (blob) {
        await putFrame({ id: uid(), houseId: c.houseId, sessionId: c.sessionId, segmentId: c.segmentId, roomId: c.roomId, tMs: c.tMs, blob, brightness: stats.brightness, sharpness: stats.sharpness });
      }
    }
  }
}
