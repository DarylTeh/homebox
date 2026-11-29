/** Runtime capability detection. Nothing here assumes a particular browser. */

export interface CaptureSupport {
  secure: boolean;
  camera: boolean;
  recorder: boolean;
  mime: string | null;
  wakeLock: boolean;
  barcode: boolean;
  speech: boolean;
  webxr: boolean;
}

const CANDIDATES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export function pickMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const m of CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch { /* keep looking */ }
  }
  return '';
}

export function detectSupport(): CaptureSupport {
  const w = window as unknown as Record<string, unknown>;
  const mime = pickMime();
  return {
    secure: window.isSecureContext,
    camera: !!navigator.mediaDevices?.getUserMedia,
    recorder: mime !== null,
    mime,
    wakeLock: 'wakeLock' in navigator,
    barcode: 'BarcodeDetector' in window,
    speech: !!(w.SpeechRecognition || w.webkitSpeechRecognition),
    webxr: 'xr' in navigator,
  };
}

/** Plain-language explanation of a getUserMedia / recorder failure. */
export function explainCameraError(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission was denied. You can allow the camera for this site in your browser settings and try again, or record the walk-through with your phone’s camera app and upload the video.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No usable camera was found on this device. Record the walk-through on a phone and upload the video instead.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is in use by another app or could not be started. Close other camera apps and try again, or upload a recorded video.';
    default:
      return 'The camera could not be started in this browser. You can upload a recorded video of the house instead.';
  }
}

export async function batteryInfo(): Promise<{ level: number; charging: boolean } | null> {
  const nav = navigator as Navigator & { getBattery?: () => Promise<{ level: number; charging: boolean }> };
  if (!nav.getBattery) return null;
  try {
    const b = await nav.getBattery();
    return { level: b.level, charging: b.charging };
  } catch {
    return null;
  }
}

export const formatBytes = (n: number): string =>
  n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;

export const formatClock = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
