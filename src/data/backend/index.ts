import type { Backend } from './types';
import { LocalBackend } from './local';
import { SupabaseBackend } from './supabase';

let instance: Backend | null = null;

/** App base URL including the GitLab Pages path, e.g. https://group.gitlab.io/homebox/ */
export const appUrl = (): string => new URL(import.meta.env.BASE_URL, window.location.origin).toString();

/**
 * Chooses the backend from public build-time configuration. With no
 * configuration HomeBox runs entirely on this device.
 */
export function backend(): Backend {
  if (!instance) {
    const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
    const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    instance = url && key ? new SupabaseBackend(url, key, appUrl()) : new LocalBackend();
  }
  return instance;
}

export type { Backend } from './types';
