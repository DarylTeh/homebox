import { useEffect, useMemo, useRef, useState } from 'react';
import type { ID, ScanSession } from '../../domain/types';
import { base, makeRoom, now, uid } from '../../domain/factory';
import { backend } from '../../data/backend';
import { chunksOf, mediaBlob, storageEstimate } from '../../data/db';
import { commit, currentIds, getData, notify } from '../../data/store';
import type { Model } from '../../data/hooks';
import { closeStream, openCamera, storeFile } from '../../capture/recorder';
import { batteryInfo, detectSupport, explainCameraError, formatBytes, formatClock } from '../../capture/support';
import { COVERAGE_LABEL, coverageOf } from '../../capture/reconstruction';
import { runUploads } from '../../capture/uploads';
import { Icon } from '../../ui/common';
import { Capture, type CaptureMedia } from './Capture';

type Active =
  | { mode: 'live'; stream: MediaStream; target: ID | null }
  | { mode: 'upload'; media: CaptureMedia; target: ID | null };

const probeDuration = (url: string): Promise<number> =>
  new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => resolve(isFinite(v.duration) ? v.duration * 1000 : 0);
    v.onerror = () => resolve(-1);
    v.src = url;
  });

/** Closes segments left open by a refresh or crash, using the chunks that were saved. */
async function recoverSegments(sessionId: ID): Promise<void> {
  for (const s of Object.values(getData().segment)) {
    if (s.sessionId !== sessionId || s.deletedAt || s.endMs > s.startMs) continue;
    if (s.source === 'live') {
      const chunks = await chunksOf(s.mediaId);
      if (chunks.length) {
        commit([{ type: 'segment', id: s.id, patch: { endMs: chunks.length * 4000, chunkCount: chunks.length, bytes: chunks.reduce((t, c) => t + c.blob.size, 0) } }]);
        continue;
      }
    }
    commit([{ type: 'segment', id: s.id, remove: true }]);
  }
}

export function CaptureStep({ model }: { model: Model }) {
  const { house, session, rooms, segments } = model;
  const { houseId, userId } = currentIds();
  const support = useMemo(detectSupport, []);
  const [active, setActive] = useState<Active | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [consent, setConsent] = useState(false);
  const [guide, setGuide] = useState<{ battery: string | null; storage: string | null }>({ battery: null, storage: null });
  const fileRef = useRef<HTMLInputElement>(null);
  const fileTarget = useRef<ID | null | 'new'>(null);
  const canUpload = !!backend().assets;

  useEffect(() => {
    void (async () => {
      const b = await batteryInfo();
      const s = await storageEstimate();
      setGuide({
        battery: b ? `Battery ${Math.round(b.level * 100)}%${b.charging ? ', charging' : b.level < 0.3 ? ' — plug in before a long walk-through' : ''}.` : null,
        storage: s && s.quota ? `About ${formatBytes(s.quota - s.usage)} of browser storage is free (video uses roughly 11 MB per minute).` : null,
      });
    })();
  }, []);

  useEffect(() => {
    if (session && !active) void recoverSegments(session.id);
  }, [session?.id, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const ensureSession = (mode: 'live' | 'upload'): ScanSession => {
    if (session) return session;
    const s: ScanSession = {
      ...base('scanSession', houseId, userId),
      mode, status: 'active', startedAt: now(), consentUpload: canUpload && consent, consentAt: canUpload && consent ? now() : undefined,
      doorways: [], device: navigator.userAgent.slice(0, 120), media: null,
    };
    commit([{ put: s }, { type: 'house', id: houseId, patch: { setup: { ...house!.setup, sessionId: s.id } } }]);
    return s;
  };

  const startLive = async (target: ID | null) => {
    setError(null);
    if (!support.secure || !support.camera || !support.recorder) {
      setError(
        !support.secure
          ? 'Live recording needs a secure (https) page. Upload a recorded video instead.'
          : 'This browser cannot record video inside a web page. Record the walk-through with your camera app and upload the video instead.',
      );
      return;
    }
    try {
      const stream = await openCamera();
      ensureSession('live');
      setActive({ mode: 'live', stream, target });
    } catch (e) {
      setError(explainCameraError(e));
    }
  };

  const newRoomTarget = (): ID => {
    const r = makeRoom(houseId, userId, house!.levels[0].id, rooms.length);
    commit([{ put: r }]);
    return r.id;
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const url = URL.createObjectURL(file);
    const durationMs = await probeDuration(url);
    if (durationMs < 0) {
      URL.revokeObjectURL(url);
      setError('This browser cannot play that video file. MP4 (H.264) files work everywhere; try exporting or re-recording in that format.');
      return;
    }
    const whole = fileTarget.current === null;
    const s = ensureSession('upload');
    const mediaId = uid();
    try {
      setProgress(0);
      const chunkCount = await storeFile(file, houseId, mediaId, setProgress);
      setProgress(null);
      const mime = file.type || 'video/mp4';
      if (whole) {
        commit([{ type: 'scanSession', id: s.id, patch: { mode: 'upload', media: { mediaId, mime, bytes: file.size, durationMs, name: file.name, chunkCount } } }]);
      }
      const target = whole ? null : fileTarget.current === 'new' ? newRoomTarget() : (fileTarget.current as ID);
      setActive({ mode: 'upload', media: { url, mediaId, mime, chunkCount, startAtMs: 0 }, target });
    } catch {
      setProgress(null);
      setError('The video could not be saved in this browser — storage may be full. Free some space, or use a shorter video per room.');
    }
  };

  const resume = async () => {
    if (!session) return;
    if (session.mode === 'upload' && session.media) {
      const blob = await mediaBlob(session.media.mediaId, session.media.mime);
      if (!blob) {
        setError('The saved video is no longer on this device. Select it again to continue.');
        return;
      }
      const startAtMs = Math.max(0, ...segments.filter((s) => s.mediaId === session.media!.mediaId).map((s) => s.endMs));
      setActive({ mode: 'upload', media: { url: URL.createObjectURL(blob), mediaId: session.media.mediaId, mime: session.media.mime, chunkCount: session.media.chunkCount, startAtMs }, target: null });
    } else {
      await startLive(null);
    }
  };

  const pick = (target: ID | null | 'new') => {
    fileTarget.current = target;
    fileRef.current?.click();
  };

  const close = () => {
    if (active?.mode === 'live') closeStream(active.stream);
    if (active?.mode === 'upload') URL.revokeObjectURL(active.media.url);
    setActive(null);
  };

  const liveSession = session ? getData().scanSession[session.id] ?? session : null;
  const fileInput = (
    <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
  );

  if (active && liveSession) {
    return active.mode === 'live'
      ? <Capture session={liveSession} mode="live" stream={active.stream} targetRoomId={active.target} onClose={close} />
      : <Capture session={liveSession} mode="upload" media={active.media} targetRoomId={active.target} onClose={close} />;
  }

  const uploadTradeoff =
    'Trade-off: with an uploaded video you mark the rooms afterwards while watching it, which takes a little longer, and HomeBox cannot warn you about dark or shaky footage while you film. The video and the measuring steps are still required.';

  /* ---------- no walk-through yet ---------- */
  if (!session) {
    return (
      <div className="stack lg">
        {fileInput}
        <section className="card raised stack">
          <h2>Walk through the whole house</h2>
          <p>
            Start in any room and walk through every room once with the camera recording. Each time you go through a doorway, tap <strong>Next room</strong>. You can name rooms as you go or afterwards.
          </p>
          <ul className="small muted" style={{ margin: 0, paddingLeft: '1.2rem' }}>
            <li>Move steadily; pan slowly so every wall and doorway is in view for a moment.</li>
            <li>Turn the lights on and keep doors open.</li>
            <li>You can pause. Every room is saved as you go, so an interruption only costs the room you were in.</li>
            <li>Have a tape or laser measure ready: you will measure each room straight after the walk.</li>
          </ul>
          {(guide.battery || guide.storage) && <p className="small muted">{[guide.battery, guide.storage].filter(Boolean).join(' ')}</p>}

          <div className="callout info small">
            <strong>What the video is for.</strong> It makes setup fast: it records which rooms exist, how they connect, and gives you reference pictures while measuring. It does <em>not</em> produce exact dimensions or a photorealistic model — you enter the measurements yourself in the next steps. Video is recorded without sound.
          </div>

          {canUpload ? (
            <label className="row nowrap" style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ width: 22, height: 22, marginTop: 2 }} />
              <span className="small">
                <strong>Also upload the video to this house’s private cloud storage</strong> (optional). Only members of this house can access it. It is kept until someone deletes it in Settings › Video, which removes it from the cloud and this device. Leave unticked to keep the video on this device only.
              </span>
            </label>
          ) : (
            <p className="small muted">The video stays in this browser on this device. Nothing is uploaded. You can delete it at any time in Settings › Video.</p>
          )}

          {error && <div className="callout bad" role="alert">{error}</div>}
          {progress !== null && (
            <div role="status">
              <div className="progress"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
              <p className="small muted">Saving the video on this device… {Math.round(progress * 100)}%</p>
            </div>
          )}

          <button className="btn primary lg" onClick={() => void startLive(null)} disabled={progress !== null}>
            <Icon name="video" /> Start the walk-through
          </button>
          <p className="small muted">Your browser will ask for camera permission when you tap the button.</p>
        </section>

        <section className="card stack">
          <h3>Camera not available here?</h3>
          <p className="small">
            Record one continuous video of the whole house with your phone’s camera app, then select it here. {uploadTradeoff}
          </p>
          <div><button className="btn" onClick={() => pick(null)} disabled={progress !== null}><Icon name="upload" /> Use a recorded house video</button></div>
        </section>
      </div>
    );
  }

  /* ---------- in progress or finished ---------- */
  const finished = session.status === 'finished';
  const totalMs = segments.filter((s) => !s.replaced).reduce((t, s) => t + (s.endMs - s.startMs), 0);
  const uploading = segments.filter((s) => !s.replaced);
  const uploaded = uploading.filter((s) => s.upload.state === 'uploaded').length;
  const failed = uploading.some((s) => s.upload.state === 'failed');

  return (
    <div className="stack lg">
      {fileInput}
      {!finished ? (
        <section className="callout stack">
          <h2>Walk-through in progress</h2>
          <p>
            {rooms.length} room{rooms.length === 1 ? '' : 's'} and {formatClock(totalMs)} of video are saved on this device. Continue from where you stopped; the rooms already recorded are kept.
          </p>
          {error && <div className="callout bad" role="alert">{error}</div>}
          <div className="row">
            <button className="btn primary" onClick={() => void resume()}>
              <Icon name="video" /> {session.mode === 'upload' ? 'Continue marking rooms' : 'Resume the walk-through'}
            </button>
            {session.mode === 'live' && rooms.length > 0 && (
              <button className="btn" onClick={() => commit([{ type: 'scanSession', id: session.id, patch: { status: 'finished', finishedAt: now() } }])}>
                I have recorded every room
              </button>
            )}
          </div>
        </section>
      ) : (
        <section className="callout ok">
          <h2><Icon name="check" /> Walk-through recorded</h2>
          <p style={{ margin: 0 }}>{rooms.length} rooms, {formatClock(totalMs)} of video. Next: confirm the rooms, then measure them.</p>
        </section>
      )}

      <section className="card stack" aria-label="Video per room">
        <h3>Video per room</h3>
        {error && finished && <div className="callout bad" role="alert">{error}</div>}
        {progress !== null && <div className="progress" role="status" aria-label="Saving video"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
        <ul className="list">
          {rooms.map((r) => {
            const c = coverageOf(segments.filter((s) => s.roomId === r.id));
            return (
              <li key={r.id} className="row between">
                <span>
                  <strong>{r.name}</strong>{' '}
                  <span className={`badge ${c.coverage === 'good' ? 'ok' : c.coverage === 'none' ? 'bad' : 'warn'}`}>{COVERAGE_LABEL[c.coverage]}</span>
                  <span className="small muted"> {formatClock(c.seconds * 1000)}{r.scanVersion > 0 ? ` · re-recorded ×${r.scanVersion}` : ''}</span>
                  {c.warnings.map((w) => <div key={w} className="small muted">{w}</div>)}
                </span>
                <span className="row">
                  <button className="btn sm" onClick={() => void startLive(r.id)}><Icon name="video" size={16} /> Re-record</button>
                  <button className="btn sm ghost" onClick={() => pick(r.id)} aria-label={`Upload a video of ${r.name}`}><Icon name="upload" size={16} /></button>
                </span>
              </li>
            );
          })}
        </ul>
        <div className="row">
          <button className="btn sm" onClick={() => void startLive(newRoomTarget())}><Icon name="plus" size={16} /> Record a missed room</button>
          <button className="btn sm ghost" onClick={() => pick('new')}><Icon name="upload" size={16} /> Upload a missed room</button>
        </div>
        <p className="small muted">Re-recording one room replaces only that room’s video. Other rooms, names and measurements are untouched.</p>
      </section>

      {canUpload && (
        <section className="card stack">
          <h3>Cloud copy of the video</h3>
          {session.consentUpload ? (
            <>
              <p className="small" role="status">
                {uploaded}/{uploading.length} clips uploaded{failed ? ' — an upload failed and will resume from where it stopped.' : '.'}
              </p>
              {failed && <div><button className="btn sm" onClick={() => void runUploads(session)}>Retry upload</button></div>}
            </>
          ) : (
            <>
              <p className="small muted">The video is on this device only. Uploading is optional; other members can do every step without it.</p>
              <div>
                <button className="btn sm" onClick={() => { commit([{ type: 'scanSession', id: session.id, patch: { consentUpload: true, consentAt: now() } }]); void runUploads({ ...session, consentUpload: true }); }}>
                  I agree — upload the video to this house’s private storage
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
