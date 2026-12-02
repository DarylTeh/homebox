import { CLUTTER_PROMPTS, DEFAULT_FILTER, STORAGE_PROMPTS, selectStorage, type RawDetection, type StorageCandidate } from '../domain/storageDetect';

/**
 * Finds storage furniture in a photo.
 *
 * The interface is deliberately small so another detector (a hosted vision
 * model, a depth-based one) can replace the bundled one. Whatever it returns
 * is only ever a *proposal*: the user confirms, corrects or redraws every
 * box, and each confirmed piece still has to be measured.
 */
export interface StorageDetector {
  readonly name: string;
  /** True if the photo leaves the device. */
  readonly remote: boolean;
  /** Approximate one-time download, for the consent text. */
  readonly downloadMb: number;
  detect(image: Blob, onProgress?: (p: DetectProgress) => void): Promise<StorageCandidate[]>;
  /** Unfiltered detector output, for testing the filtering rules against real photos. */
  detectRaw?(image: Blob, onProgress?: (p: DetectProgress) => void): Promise<RawDetection[]>;
}

export interface DetectProgress {
  stage: 'download' | 'load' | 'detect';
  /** 0..1 for the download stage. */
  fraction?: number;
}

const MODEL = 'Xenova/owlvit-base-patch32';

type Pipeline = (image: unknown, labels: string[], options: { threshold: number; top_k: number; percentage: boolean }) => Promise<
  { label: string; score: number; box: { xmin: number; ymin: number; xmax: number; ymax: number } }[]
>;

let pipelineP: Promise<Pipeline> | null = null;

/**
 * On-device open-vocabulary detector (OWL-ViT via transformers.js, ONNX
 * Runtime Web). The photo never leaves the browser. The model is fetched
 * once from the Hugging Face hub and cached by the browser afterwards.
 */
export const onDeviceStorageDetector: StorageDetector = {
  name: 'On-device storage finder',
  remote: false,
  downloadMb: 155,

  async detect(image, onProgress) {
    const raw = await this.detectRaw!(image, onProgress);
    // The photo's shape matters: it is how a door-narrow box is told from a wide wardrobe.
    const bitmap = await createImageBitmap(image);
    const aspect = bitmap.width / bitmap.height;
    bitmap.close?.();
    return selectStorage(raw, DEFAULT_FILTER, aspect);
  },

  async detectRaw(image, onProgress) {
    if (!pipelineP) {
      pipelineP = (async () => {
        const tf = await import('@huggingface/transformers');
        const files = new Map<string, { loaded: number; total: number }>();
        const pipe = await tf.pipeline('zero-shot-object-detection', MODEL, {
          dtype: 'q8',
          progress_callback: (e: { status?: string; file?: string; loaded?: number; total?: number }) => {
            if (e.status === 'progress' && e.file && e.total) {
              files.set(e.file, { loaded: e.loaded ?? 0, total: e.total });
              let loaded = 0;
              let total = 0;
              for (const f of files.values()) {
                loaded += f.loaded;
                total += f.total;
              }
              onProgress?.({ stage: 'download', fraction: total ? loaded / total : 0 });
            } else if (e.status === 'ready') onProgress?.({ stage: 'load' });
          },
        } as never);
        return pipe as unknown as Pipeline;
      })();
      pipelineP.catch(() => (pipelineP = null));
    }
    const pipe = await pipelineP;
    onProgress?.({ stage: 'detect' });

    // Downscale: the model works at 768 px and phone photos are far larger.
    const bitmap = await createImageBitmap(image);
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();

    const labels = [...STORAGE_PROMPTS.map((p) => p.prompt), ...CLUTTER_PROMPTS];
    const out = await pipe(canvas, labels, { threshold: 0.06, top_k: 160, percentage: true });
    const raw: RawDetection[] = out.map((d) => ({ label: d.label, score: d.score, box: { x0: d.box.xmin, y0: d.box.ymin, x1: d.box.xmax, y1: d.box.ymax } }));
    return raw;
  },
};

export function detectorSupported(): boolean {
  return typeof WebAssembly !== 'undefined' && typeof createImageBitmap !== 'undefined';
}
