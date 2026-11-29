import { useEffect, useRef, useState } from 'react';
import type { ConnectionKind, ID, ScanSession, Segment } from '../../domain/types';
import { base, makeConnection, makeRoom, now, uid } from '../../domain/factory';
import { commit, currentIds, getData, notify, type Change } from '../../data/store';
import { useHouse, useList } from '../../data/hooks';
import { closeStream, SegmentRecorder } from '../../capture/recorder';
import { FrameSampler, HINT_TEXT, type CaptureHint } from '../../capture/frameSampler';
import { formatClock } from '../../capture/support';
import { runUploads } from '../../capture/uploads';
import { Icon } from '../../ui/common';

export interface CaptureMedia {
  url: string;
  mediaId: ID;
  mime: string;
  chunkCount: number;
  /** Where to continue marking after an interruption. */
  startAtMs: number;
}

interface Props {
  session: ScanSession;
  mode: 'live' | 'upload';
  stream?: MediaStream;
  media?: CaptureMedia;
  /** Re-record (or add) a single room instead of walking the whole house. */
  targetRoomId?: ID | null;
  onClose: () => void;
}

interface Current {
  segId: ID;
  roomId: ID;
  recorder?: SegmentRecorder;
  startMs: number;
}

type Through = ConnectionKind | 'none';

const liveSegments = (sessionId: ID): Segment[] =>
  Object.values(getData().segment).filter((s) => s.sessionId === sessionId && !s.deletedAt);

/**
 * The guided walk-through. One camera stream (or one video file) for the
 * whole house; a new segment with a stable id starts at every room change,
 * pause or resume, and is saved as it is recorded.
 */
export function Capture({ session, mode, stream, media, targetRoomId, onClose }: Props) {
  const { houseId, userId } = currentIds();
  const house = useHouse()!;
  const rooms = useList('room').sort((a, b) => a.order - b.order);
  const segments = useList('segment');
  const connections = useList('connection');
  const videoRef = useRef<HTMLVideoElement>(null);
  const cur = useRef<Current | null>(null);
  const sampler = useRef<FrameSampler | null>(null);
  const sampleCtx = useRef<{ segmentId: ID; roomId: ID; tMs: number } | null>(null);
  const oldSegmentIds = useRef<ID[]>([]);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);
  const [roomId, setRoomId] = useState<ID | null>(null);
  const [paused, setPaused] = useState(false);
  const [hint, setHint] = useState<CaptureHint>('ok');
  const [, setTick] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState<string | null>(mode === 'upload' ? 'Loading video…' : null);
  const single = !!targetRoomId;
  const live = mode === 'live';

  const room = rooms.find((r) => r.id === roomId) ?? null;
  const [nameDraft, setNameDraft] = useState('');
  useEffect(() => setNameDraft(room && room.nameConfirmed ? room.name : ''), [room?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const nowMs = (): number => {
    const c = cur.current;
    if (!c) return 0;
    if (c.recorder) return c.recorder.elapsedMs;
    return Math.max(0, (videoRef.current?.currentTime ?? 0) * 1000 - c.startMs);
  };

  const begin = (toRoomId: ID) => {
    const segId = uid();
    let recorder: SegmentRecorder | undefined;
    let startMs = 0;
    let mediaId = segId;
    let mime = media?.mime ?? '';
    if (live && stream) {
      recorder = new SegmentRecorder(stream, houseId, segId, () => notify('Saving video failed — storage may be full. Finish now and free some space.', 'error'));
      recorder.start();
      mime = recorder.mime;
    } else if (media) {
      startMs = Math.round((videoRef.current?.currentTime ?? 0) * 1000);
      mediaId = media.mediaId;
    }
    cur.current = { segId, roomId: toRoomId, recorder, startMs };
    sampler.current?.resetSegment();
    const seg: Segment = {
      ...base('segment', houseId, userId, segId),
      sessionId: session.id, roomId: toRoomId, index: liveSegments(session.id).length, source: mode, mediaId,
      startMs, endMs: startMs, mime, bytes: 0, chunkCount: 0, replaced: false,
      quality: { samples: 0, dark: 0, blurry: 0, fast: 0 }, upload: { state: 'local', uploadedChunks: 0 },
    };
    commit([{ put: seg }]);
    setRoomId(toRoomId);
  };

  const end = async () => {
    const c = cur.current;
    if (!c) return;
    cur.current = null;
    if (c.recorder) {
      const r = await c.recorder.stop();
      commit([{ type: 'segment', id: c.segId, patch: { endMs: Math.round(r.durationMs), bytes: r.bytes, chunkCount: r.chunkCount, mime: r.mime, quality: { ...sampler.current!.counts } } }]);
    } else {
      const v = videoRef.current;
      // A single-room file is that room from start to end, however far it was played.
      const t = single && v && isFinite(v.duration) ? v.duration : v?.currentTime ?? 0;
      const endMs = Math.max(c.startMs, Math.round(t * 1000));
      commit([{ type: 'segment', id: c.segId, patch: { endMs, chunkCount: media?.chunkCount ?? 0 } }]);
    }
  };

  /* ----- mount / unmount ----- */
  useEffect(() => {
    const video = videoRef.current!;
    let cancelled = false;
    sampler.current = new FrameSampler(
      video,
      () => {
        if (!live) return sampleCtx.current ? { houseId, sessionId: session.id, ...sampleCtx.current } : null;
        const c = cur.current;
        return c ? { houseId, sessionId: session.id, segmentId: c.segId, roomId: c.roomId, tMs: c.recorder?.elapsedMs ?? 0 } : null;
      },
      (h) => setHint(h),
    );

    const firstRoom = (): ID => {
      if (targetRoomId) return targetRoomId;
      const segs = liveSegments(session.id).sort((a, b) => a.index - b.index);
      const last = segs[segs.length - 1];
      if (last && getData().room[last.roomId] && !getData().room[last.roomId].deletedAt) return last.roomId;
      const existing = Object.values(getData().room).filter((r) => !r.deletedAt);
      if (existing.length) return existing.sort((a, b) => a.order - b.order)[0].id;
      const r = makeRoom(houseId, userId, house.levels[0].id, 0);
      commit([{ put: r }]);
      return r.id;
    };
    if (targetRoomId) oldSegmentIds.current = liveSegments(session.id).filter((s) => s.roomId === targetRoomId && !s.replaced).map((s) => s.id);

    if (live && stream) {
      video.srcObject = stream;
      void video.play().catch(() => {});
      begin(firstRoom());
      sampler.current.start();
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        notify('The camera stopped. Your recording so far is saved — resume or finish from the setup page.', 'warn');
        void end().then(onClose);
      });
    } else if (media) {
      video.src = media.url;
      const ready = () => {
        if (cancelled) return;
        video.currentTime = media.startAtMs / 1000;
        begin(firstRoom());
        setBusy(null);
      };
      if (video.readyState >= 1) ready();
      else video.addEventListener('loadedmetadata', ready, { once: true });
      video.addEventListener('error', () => {
        setBusy(null);
        notify('This browser cannot play that video file. Try an MP4 (H.264) file, or record live instead.', 'error');
      }, { once: true });
    }

    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request('screen').then((w) => (wake.current = w)).catch(() => {});

    const timer = setInterval(() => setTick((t) => t + 1), 500);
    const onHide = () => {
      // Mobile browsers suspend the camera in the background: close the segment cleanly.
      if (document.visibilityState === 'hidden' && live && cur.current) {
        void end();
        setPaused(true);
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      sampler.current?.stop();
      void end();
      if (live) closeStream(stream ?? null);
      void wake.current?.release().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ----- actions ----- */
  const saveName = () => {
    const name = nameDraft.trim();
    if (room && name && name !== room.name) commit([{ type: 'room', id: room.id, patch: { name, nameConfirmed: true } }]);
  };

  const nextRoom = async (choice: { existingId: ID | null; name: string; through: Through }) => {
    if (!roomId || !cur.current) return;
    if (!live && nowMs() < 500) {
      notify('Move forward in the video to the moment you enter the next room, then mark it.', 'warn');
      return;
    }
    setSheet(false);
    saveName();
    const fromId = roomId;
    const fromSeg = cur.current.segId;
    const atMs = Math.round(nowMs());
    await end();
    const changes: Change[] = [];
    let toId = choice.existingId;
    if (!toId) {
      const count = Object.values(getData().room).filter((r) => !r.deletedAt).length;
      const r = makeRoom(houseId, userId, getData().room[fromId]?.levelId ?? house.levels[0].id, count, choice.name);
      toId = r.id;
      changes.push({ put: r });
    }
    let connectionId: ID | null = null;
    if (choice.through !== 'none' && toId !== fromId) {
      const existing = connections.find((c) => c.b && ((c.a.roomId === fromId && c.b.roomId === toId) || (c.a.roomId === toId && c.b.roomId === fromId)));
      if (existing) connectionId = existing.id;
      else {
        const c = makeConnection(houseId, userId, choice.through, fromId, toId, true);
        connectionId = c.id;
        changes.push({ put: c });
      }
    }
    const s = getData().scanSession[session.id];
    changes.push({ type: 'scanSession', id: session.id, patch: { doorways: [...(s?.doorways ?? []), { id: uid(), segmentId: fromSeg, atMs, fromRoomId: fromId, toRoomId: toId, connectionId }] } });
    commit(changes);
    begin(toId);
  };

  const togglePause = async () => {
    if (!roomId) return;
    if (paused) {
      begin(roomId);
      setPaused(false);
    } else {
      await end();
      setPaused(true);
    }
  };

  /** Uploaded video: pull reference frames and quality stats by seeking, not by decoding it all. */
  const sampleBySeeking = async () => {
    const video = videoRef.current!;
    video.pause();
    const todo = liveSegments(session.id).filter((s) => s.source === 'upload' && !s.replaced && s.quality.samples === 0 && s.endMs - s.startMs >= 1000);
    let done = 0;
    for (const seg of todo) {
      setBusy(`Checking the video and saving reference frames… ${++done}/${todo.length}`);
      const n = Math.max(2, Math.min(8, Math.round((seg.endMs - seg.startMs) / 4000)));
      sampler.current!.resetSegment();
      for (let i = 0; i < n; i++) {
        const t = seg.startMs + ((i + 0.5) / n) * (seg.endMs - seg.startMs);
        await new Promise<void>((res) => {
          const timeout = setTimeout(res, 3000);
          video.addEventListener('seeked', () => { clearTimeout(timeout); res(); }, { once: true });
          video.currentTime = t / 1000;
        });
        sampleCtx.current = { segmentId: seg.id, roomId: seg.roomId, tMs: t - seg.startMs };
        await sampler.current!.sample(true);
      }
      commit([{ type: 'segment', id: seg.id, patch: { quality: { ...sampler.current!.counts } } }]);
    }
    sampleCtx.current = null;
  };

  const finish = async () => {
    setBusy('Saving…');
    saveName();
    await end();
    if (!live) await sampleBySeeking();
    if (single && targetRoomId) {
      const fresh = liveSegments(session.id).filter((s) => s.roomId === targetRoomId && !s.replaced && !oldSegmentIds.current.includes(s.id));
      const ms = fresh.reduce((t, s) => t + (s.endMs - s.startMs), 0);
      if (ms >= 3000) {
        // The new footage supersedes the old; only this room's scan version changes.
        const r = getData().room[targetRoomId];
        commit([
          ...oldSegmentIds.current.map((id) => ({ type: 'segment' as const, id, patch: { replaced: true } })),
          { type: 'room', id: targetRoomId, patch: { scanVersion: (r?.scanVersion ?? 0) + 1 } },
        ]);
        notify(`New video saved for ${r?.name ?? 'the room'}.`, 'success');
      } else if (oldSegmentIds.current.length) {
        notify('That clip was too short to use, so the previous video was kept.', 'warn');
      }
    } else {
      commit([{ type: 'scanSession', id: session.id, patch: { status: 'finished', finishedAt: now() } }]);
    }
    void runUploads(getData().scanSession[session.id] ?? null);
    onClose();
  };

  const total = segments.filter((s) => s.sessionId === session.id && !s.replaced).reduce((t, s) => t + (s.endMs - s.startMs), 0) + nowMs();
  const inRoom = segments.filter((s) => s.sessionId === session.id && s.roomId === roomId && !s.replaced).reduce((t, s) => t + (s.endMs - s.startMs), 0) + nowMs();
  const visited = rooms.filter((r) => segments.some((s) => s.roomId === r.id && s.sessionId === session.id));
  const noTransitionYet = !single && live && rooms.length === 1 && nowMs() > 90_000;

  return (
    <div className={`capture${live ? '' : ' file'}`} role="dialog" aria-label="House walk-through" aria-modal="true">
      <video ref={videoRef} playsInline muted controls={!live} />
      <div className="top">
        <div className="row between nowrap">
          <span className={`rec${paused || !live ? ' paused' : ''}`} role="status">
            <i /> {live ? (paused ? 'Paused' : 'REC') : 'Marking rooms'} · {formatClock(total)}
          </span>
          <span className="small">{room ? `${formatClock(inRoom)} in this room` : ''}</span>
        </div>
        <label className="sr-only" htmlFor="cap-room">Name of the room you are in</label>
        <input
          id="cap-room" className="roomname" value={nameDraft} placeholder={room ? `${room.name} — tap to name` : ''}
          onChange={(e) => setNameDraft(e.target.value)} onBlur={saveName}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          enterKeyHint="done" autoComplete="off"
        />
        {!single && (
          <div className="chips" aria-label="Rooms recorded so far">
            {visited.map((r) => <span key={r.id} className={r.id === roomId ? 'cur' : ''}>{r.name}</span>)}
          </div>
        )}
        {live && !paused && <div className={`hint${hint === 'ok' ? '' : ' warn'}`} role="status">{HINT_TEXT[hint]}</div>}
        {live && paused && <div className="hint">Paused. Everything recorded so far is saved on this device.</div>}
        {!live && <div className="hint">Play or scrub the video. When you walk into another room, tap “Next room”.</div>}
        {noTransitionYet && <div className="hint warn">Still in the first room? Tap “Next room” each time you go through a doorway.</div>}
      </div>

      {!sheet && (
        <div className="bottom">
          {!single && (
            <button className="btn primary block" onClick={() => setSheet(true)} disabled={paused || !!busy}>
              <Icon name="door" /> Next room / mark doorway
            </button>
          )}
          <div className="row nowrap">
            {live && (
              <button className="btn grow" onClick={() => void togglePause()} disabled={!!busy}>
                <Icon name={paused ? 'play' : 'pause'} /> {paused ? 'Resume' : 'Pause'}
              </button>
            )}
            <button className="btn stop grow" onClick={() => void finish()} disabled={!!busy}>
              <Icon name="check" /> {single ? 'Done with this room' : 'Finish walk-through'}
            </button>
          </div>
        </div>
      )}

      {sheet && room && (
        <NextRoomSheet
          fromName={nameDraft.trim() || room.name}
          short={inRoom < 6000}
          others={rooms.filter((r) => r.id !== roomId)}
          suggestion={`Room ${rooms.length + 1}`}
          onCancel={() => setSheet(false)}
          onGo={(c) => void nextRoom(c)}
        />
      )}
      {busy && (
        <div className="capture-sheet" role="status">
          <div className="spin" style={{ margin: '0.5rem auto' }} />
          <p style={{ textAlign: 'center' }}>{busy}</p>
        </div>
      )}
    </div>
  );
}

function NextRoomSheet({
  fromName, short, others, suggestion, onCancel, onGo,
}: {
  fromName: string;
  short: boolean;
  others: { id: ID; name: string }[];
  suggestion: string;
  onCancel: () => void;
  onGo: (c: { existingId: ID | null; name: string; through: Through }) => void;
}) {
  const [name, setName] = useState('');
  const [existingId, setExistingId] = useState<ID | null>(null);
  const [through, setThrough] = useState<Through>('door');
  const options: [Through, string][] = [['door', 'Door'], ['opening', 'Open archway'], ['stairs', 'Stairs'], ['none', 'No doorway']];
  return (
    <form className="capture-sheet stack" onSubmit={(e) => { e.preventDefault(); onGo({ existingId, name, through }); }}>
      <h2>Leaving {fromName}</h2>
      {short && (
        <div className="callout">Only a few seconds of video here. Pan slowly around the walls before moving on, or this room will need re-recording.</div>
      )}
      <div className="field">
        <span className="label" id="through-label">You are going through a…</span>
        <div className="seg" role="group" aria-labelledby="through-label">
          {options.map(([k, label]) => (
            <button type="button" key={k} aria-pressed={through === k} onClick={() => setThrough(k)}>{label}</button>
          ))}
        </div>
        {through === 'none' && <span className="small muted">Every room needs a way in. You will be asked to add the doorway after the walk-through.</span>}
      </div>
      <div className="field">
        <label htmlFor="next-name">Into which room?</label>
        <input
          id="next-name" className="input" value={existingId ? '' : name} placeholder={`New room — name it, or leave blank for “${suggestion}”`}
          onChange={(e) => { setExistingId(null); setName(e.target.value); }} autoComplete="off" enterKeyHint="go"
        />
        {others.length > 0 && (
          <div className="row" role="group" aria-label="Or back into a room already recorded">
            {others.map((r) => (
              <button type="button" key={r.id} className="btn sm" aria-pressed={existingId === r.id} onClick={() => setExistingId(existingId === r.id ? null : r.id)}>
                Back to {r.name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="row">
        <button type="button" className="btn" onClick={onCancel}>Stay here</button>
        <button className="btn primary grow">Start {existingId ? others.find((r) => r.id === existingId)?.name : name.trim() || suggestion}</button>
      </div>
    </form>
  );
}
