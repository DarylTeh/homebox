import type { CoverageQuality, ID, Room, Segment } from '../domain/types';

/**
 * Reconstruction pipeline boundary.
 *
 *   footage (Segment + chunks)  ->  ReconstructionService  ->  RoomEstimate
 *
 * A RoomEstimate is *generated geometry*: it is stored on measurements with
 * source "estimate" and is never treated as verified. A person must enter or
 * confirm every dimension with a tape or laser measure.
 *
 * HomeBox ships with the heuristic service below, which runs in the browser
 * and produces coverage/quality information only. A real structure-from-
 * motion or depth service can be plugged in by implementing this interface;
 * footage is only ever sent to it after explicit upload consent.
 */
export interface RoomEstimate {
  roomId: ID;
  /** Estimated wall lengths in mm by wall id, when the service can provide them. */
  wallLengths: Record<ID, number> | null;
  ceilingMm: number | null;
  coverage: CoverageQuality;
  /** Human-readable reasons the footage is weak. */
  warnings: string[];
}

export interface ReconstructionService {
  readonly name: string;
  /** True if footage leaves the device. */
  readonly remote: boolean;
  estimateRoom(room: Room, segments: Segment[]): Promise<RoomEstimate>;
}

export function coverageOf(segments: Segment[]): { coverage: CoverageQuality; warnings: string[]; seconds: number } {
  const live = segments.filter((s) => !s.replaced);
  const seconds = live.reduce((t, s) => t + (s.endMs - s.startMs), 0) / 1000;
  const q = live.reduce(
    (a, s) => ({ samples: a.samples + s.quality.samples, dark: a.dark + s.quality.dark, blurry: a.blurry + s.quality.blurry, fast: a.fast + s.quality.fast }),
    { samples: 0, dark: 0, blurry: 0, fast: 0 },
  );
  const warnings: string[] = [];
  if (seconds < 3) return { coverage: 'none', warnings: ['No usable video of this room.'], seconds };
  const bad = q.samples ? (q.dark + q.blurry + q.fast) / q.samples : 0;
  if (seconds < 8) warnings.push('Very short clip — the walls may not all be visible.');
  if (q.samples && q.dark / q.samples > 0.4) warnings.push('Much of the clip is dark.');
  if (q.samples && q.fast / q.samples > 0.4) warnings.push('The camera moved quickly for much of the clip.');
  if (q.samples && q.blurry / q.samples > 0.4) warnings.push('Much of the clip is blurry.');
  const coverage: CoverageQuality = bad > 0.5 || seconds < 8 ? 'poor' : bad > 0.2 || seconds < 15 ? 'fair' : 'good';
  return { coverage, warnings, seconds };
}

/**
 * Default, on-device service. It does not attempt metric reconstruction:
 * monocular browser video without depth or camera calibration cannot give
 * trustworthy dimensions, so it honestly returns none.
 */
export const heuristicReconstruction: ReconstructionService = {
  name: 'On-device coverage check',
  remote: false,
  async estimateRoom(room, segments) {
    const { coverage, warnings } = coverageOf(segments.filter((s) => s.roomId === room.id));
    return { roomId: room.id, wallLengths: null, ceilingMm: null, coverage, warnings };
  },
};

export const COVERAGE_LABEL: Record<CoverageQuality, string> = {
  none: 'No video',
  poor: 'Weak coverage',
  fair: 'Fair coverage',
  good: 'Good coverage',
};
