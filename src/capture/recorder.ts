import type { ID } from '../domain/types';
import { putChunk } from '../data/db';
import { pickMime } from './support';

/**
 * Records one room segment from a live camera stream.
 *
 * The recorder emits a chunk every few seconds and each chunk is written to
 * IndexedDB immediately, so memory use stays flat for a long walk-through and
 * a refresh or crash loses at most the last few seconds. The camera stream
 * itself stays open across segments; only the recorder restarts.
 */
const TIMESLICE_MS = 4000;

export class SegmentRecorder {
  private rec: MediaRecorder;
  private seq = 0;
  private startedAt = 0;
  private writes: Promise<void>[] = [];
  bytes = 0;
  readonly mime: string;

  constructor(stream: MediaStream, private houseId: ID, readonly mediaId: ID, private onError: (e: unknown) => void) {
    const mime = pickMime();
    this.rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 1_500_000 });
    this.mime = this.rec.mimeType || mime || 'video/webm';
    this.rec.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      const seq = this.seq++;
      this.bytes += e.data.size;
      this.writes.push(
        putChunk({ key: `${this.mediaId}:${seq}`, houseId: this.houseId, mediaId: this.mediaId, seq, blob: e.data, uploaded: false }).catch((err) => this.onError(err)),
      );
    };
    this.rec.onerror = (e) => this.onError((e as unknown as { error?: unknown }).error ?? e);
  }

  start(): void {
    this.startedAt = performance.now();
    this.rec.start(TIMESLICE_MS);
  }

  get elapsedMs(): number {
    return this.startedAt ? performance.now() - this.startedAt : 0;
  }

  get chunkCount(): number {
    return this.seq;
  }

  /** Stops and resolves once the final chunk is safely stored. */
  stop(): Promise<{ durationMs: number; bytes: number; chunkCount: number; mime: string }> {
    const durationMs = this.elapsedMs;
    return new Promise((resolve) => {
      const done = async () => {
        await Promise.all(this.writes);
        resolve({ durationMs, bytes: this.bytes, chunkCount: this.seq, mime: this.mime });
      };
      if (this.rec.state === 'inactive') {
        void done();
        return;
      }
      this.rec.onstop = () => void done();
      try {
        this.rec.stop();
      } catch {
        void done();
      }
    });
  }
}

export async function openCamera(): Promise<MediaStream> {
  // Video only: HomeBox never records audio.
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
  });
}

export function closeStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Stores a selected video file in slices so it survives a refresh without being held in memory. */
export async function storeFile(file: File, houseId: ID, mediaId: ID, onProgress: (fraction: number) => void): Promise<number> {
  const SLICE = 4 * 1024 * 1024;
  let seq = 0;
  for (let offset = 0; offset < file.size; offset += SLICE) {
    await putChunk({ key: `${mediaId}:${seq}`, houseId, mediaId, seq, blob: file.slice(offset, offset + SLICE), uploaded: false });
    seq++;
    onProgress(Math.min(1, (offset + SLICE) / file.size));
  }
  return seq;
}
