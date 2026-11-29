import type { ID, ScanSession, Segment } from '../domain/types';
import { backend } from '../data/backend';
import { chunksOf, deleteMedia, putChunk } from '../data/db';
import { commit, getData, notify } from '../data/store';

/**
 * Uploads recorded footage to the backend's asset storage, chunk by chunk.
 * Runs only when (a) the backend can store assets and (b) the user gave
 * explicit upload consent for the session. Each chunk records its own
 * "uploaded" flag, so an interrupted upload resumes where it stopped.
 */
let running = false;

export const assetPath = (houseId: ID, sessionId: ID, mediaId: ID, seq: number): string =>
  `${houseId}/${sessionId}/${mediaId}/${String(seq).padStart(5, '0')}`;

export function uploadsPossible(session: ScanSession | null): boolean {
  return !!backend().assets && !!session?.consentUpload;
}

export async function runUploads(session: ScanSession | null): Promise<void> {
  const assets = backend().assets;
  if (!assets || !session?.consentUpload || running || !navigator.onLine) return;
  running = true;
  try {
    const segments = Object.values(getData().segment).filter(
      (s) => s.sessionId === session.id && !s.deletedAt && s.upload.state !== 'uploaded' && s.upload.state !== 'deleted',
    );
    const doneMedia = new Set<ID>();
    for (const seg of segments) {
      if (doneMedia.has(seg.mediaId)) {
        setState(seg, 'uploaded', seg.chunkCount);
        continue;
      }
      try {
        setState(seg, 'uploading', seg.upload.uploadedChunks);
        const chunks = await chunksOf(seg.mediaId);
        let uploaded = chunks.filter((c) => c.uploaded).length;
        for (const c of chunks) {
          if (c.uploaded) continue;
          await assets.upload(assetPath(seg.houseId, seg.sessionId, seg.mediaId, c.seq), c.blob);
          await putChunk({ ...c, uploaded: true });
          uploaded++;
          if (uploaded % 5 === 0) setState(seg, 'uploading', uploaded);
        }
        setState(seg, 'uploaded', uploaded);
        doneMedia.add(seg.mediaId);
      } catch (e) {
        setState(seg, 'failed', seg.upload.uploadedChunks, e instanceof Error ? e.message : 'Upload failed');
        break; // try again later; completed chunks are kept
      }
    }
  } finally {
    running = false;
  }
}

function setState(seg: Segment, state: Segment['upload']['state'], uploadedChunks: number, error?: string): void {
  commit([{ type: 'segment', id: seg.id, patch: { upload: { state, uploadedChunks, ...(error ? { error } : {}) } } }]);
}

/** Deletes footage: always from this device, and from the backend when it was uploaded. */
export async function deleteFootage(session: ScanSession, scope: 'device' | 'everywhere'): Promise<void> {
  const segments = Object.values(getData().segment).filter((s) => s.sessionId === session.id && !s.deletedAt);
  for (const mediaId of new Set(segments.map((s) => s.mediaId))) await deleteMedia(mediaId);
  if (scope === 'everywhere') {
    const assets = backend().assets;
    if (assets) {
      try {
        await assets.removeAll(`${session.houseId}/${session.id}`);
      } catch {
        notify('The uploaded video could not be deleted right now. Try again when you are online.', 'error');
        return;
      }
    }
    commit(segments.map((s) => ({ type: 'segment' as const, id: s.id, patch: { upload: { state: 'deleted', uploadedChunks: 0 } } })));
    commit([{ type: 'scanSession', id: session.id, patch: { consentUpload: false } }]);
  }
  notify(scope === 'everywhere' ? 'Video deleted from this device and from the cloud.' : 'Video deleted from this device.', 'success');
}
