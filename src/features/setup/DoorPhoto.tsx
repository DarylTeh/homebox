import { useEffect, useRef, useState } from 'react';
import { closeStream } from '../../capture/recorder';
import { explainCameraError } from '../../capture/support';
import { Icon } from '../../ui/common';

export interface RoomPhoto {
  blob: Blob;
  url: string;
  width: number;
  height: number;
  /** Degrees the phone was tilted down from level at the moment of the photo, when the device reports it. */
  pitchDown?: number;
}

/** iOS only hands out tilt readings after a tap; call this from the button that opens the camera. */
export async function requestTiltPermission(): Promise<void> {
  const D = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  try {
    await D?.requestPermission?.();
  } catch { /* declined: the level indicator is simply not shown */ }
}

export async function photoFromFile(file: Blob): Promise<RoomPhoto> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/jpeg', 0.85));
  return { blob, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
}

/**
 * One photo of a whole room, taken standing in a doorway. The overlay shows
 * how to frame it: phone upright, the level line across the middle, both far
 * corners and some floor in the picture. That framing is what lets HomeBox
 * work out which wall each piece of storage stands against.
 */
export function DoorPhoto({ roomName, standAt, onPhoto, onClose }: { roomName: string; standAt: string; onPhoto: (p: RoomPhoto) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<RoomPhoto | null>(null);
  const [tilt, setTilt] = useState<{ pitch: number; roll: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('The live camera is not available in this browser. Use your phone’s camera app instead.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
        if (cancelled) return closeStream(stream);
        streamRef.current = stream;
        const v = videoRef.current!;
        v.srcObject = stream;
        await v.play().catch(() => {});
      } catch (e) {
        setError(explainCameraError(e).replace(/upload (the|a recorded) video.*$/i, 'use your phone’s camera app instead.'));
      }
    })();
    const onTilt = (e: DeviceOrientationEvent) => {
      if (e.beta === null || e.gamma === null || window.innerHeight < window.innerWidth) return setTilt(null);
      setTilt({ pitch: e.beta - 90, roll: e.gamma });
    };
    window.addEventListener('deviceorientation', onTilt);
    return () => {
      cancelled = true;
      window.removeEventListener('deviceorientation', onTilt);
      closeStream(streamRef.current);
    };
  }, []);

  const snap = async () => {
    const v = videoRef.current!;
    if (!v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/jpeg', 0.9));
    // Remember the tilt: it is what turns "where the piece meets the floor" into a distance.
    setShot({ ...(await photoFromFile(blob)), pitchDown: tilt ? Math.max(-10, Math.min(45, -tilt.pitch)) : undefined });
  };

  // Good framing: not leaning sideways, and tilted down a little so the floor is in the picture.
  const level = tilt && Math.abs(tilt.roll) < 6 && tilt.pitch <= -5 && tilt.pitch >= -30;
  const file = (
    <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setShot(await photoFromFile(f)); }} />
  );

  if (shot) {
    return (
      <div className="capture" role="dialog" aria-modal="true" aria-label={`Photo of ${roomName}`}>
        <img src={shot.url} alt={`Photo of ${roomName}`} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }} />
        <div className="top"><strong>Is the whole room in the picture?</strong><span className="small">Both far corners and some floor should be visible.</span></div>
        <div className="bottom">
          <div className="row nowrap">
            <button className="btn grow" onClick={() => { URL.revokeObjectURL(shot.url); setShot(null); }}>Retake</button>
            <button className="btn primary grow" style={{ minHeight: 54 }} onClick={() => onPhoto(shot)}><Icon name="check" /> Use this photo</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="capture" role="dialog" aria-modal="true" aria-label={`Take a photo of ${roomName}`}>
      {file}
      {!error && <video ref={videoRef} playsInline muted />}
      {!error && (
        <svg className="guide" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {/* where the far wall should meet the floor */}
          <line x1="0" y1="62" x2="100" y2="62" className={level ? 'ok' : ''} strokeDasharray="2 1.5" />
          {/* far corners inside these marks */}
          <path d="M8 14 V8 H16 M84 8 H92 V14 M92 86 V92 H84 M16 92 H8 V86" />
          {/* floor band */}
          <rect x="0" y="62" width="100" height="38" className="floor" />
        </svg>
      )}
      <div className="top">
        <strong>{roomName}</strong>
        <span className="small">{standAt}</span>
      </div>
      {!error && (
        <div className="guide-text" style={{ top: '64%' }}>
          <span className={`hint${tilt && !level ? ' warn' : ''}`}>
            {tilt
              ? level ? 'Good. Fit both far corners inside the marks, then take the photo.' : Math.abs(tilt.roll) >= 6 ? 'Straighten the phone (it is leaning sideways).' : tilt.pitch > -5 ? 'Tilt the phone down a little so the floor is in the picture.' : 'Tilt the phone up a little.'
              : 'Hold the phone at chest height, 1× zoom, tilted down slightly. Fit both far corners and some floor in the picture.'}
          </span>
        </div>
      )}
      {error && (
        <div className="top" style={{ marginTop: '20vh' }}>
          <div className="hint warn" role="alert" style={{ maxWidth: 480 }}>{error}</div>
          <div className="hint" style={{ maxWidth: 480 }}>
            Stand in the doorway, hold the phone at chest height on 1× zoom, tilted down slightly, and fit both far corners of the room and some floor in the picture.
          </div>
        </div>
      )}
      <div className="bottom">
        <div className="row nowrap" style={{ alignItems: 'center' }}>
          <button className="btn" onClick={onClose}>Cancel</button>
          {!error && <button className="shutter" onClick={() => void snap()} aria-label="Take the photo" />}
          <button className={`btn${error ? ' primary grow' : ''}`} onClick={() => fileRef.current?.click()}><Icon name="upload" /> {error ? 'Open the camera app' : 'Choose'}</button>
        </div>
      </div>
    </div>
  );
}
