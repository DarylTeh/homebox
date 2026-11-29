import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Base path resolution for GitLab Pages.
 *  - VITE_BASE_PATH wins when set (e.g. "/homebox/").
 *  - Otherwise, in GitLab CI, the path part of CI_PAGES_URL is used
 *    (https://group.gitlab.io/homebox -> "/homebox/").
 *  - Locally it is "/".
 */
function basePath(): string {
  const explicit = process.env.VITE_BASE_PATH;
  if (explicit) return explicit.endsWith('/') ? explicit : explicit + '/';
  const pages = process.env.CI_PAGES_URL;
  if (pages) {
    try {
      const p = new URL(pages).pathname;
      return p.endsWith('/') ? p : p + '/';
    } catch {
      /* fall through */
    }
  }
  return '/';
}

let outDir = 'dist';

export default defineConfig({
  base: basePath(),
  plugins: [
    react(),
    {
      // GitLab Pages serves public/404.html for unknown paths. Shipping the SPA
      // entry as 404.html makes a refresh on a nested route load the app, which
      // then routes client-side.
      name: 'spa-404-fallback',
      configResolved(c: { build: { outDir: string } }) {
        outDir = c.build.outDir;
      },
      closeBundle() {
        const out = resolve(__dirname, outDir);
        try {
          copyFileSync(resolve(out, 'index.html'), resolve(out, '404.html'));
        } catch {
          /* build output missing (e.g. test run) */
        }
      },
    },
  ],
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
} as any);
