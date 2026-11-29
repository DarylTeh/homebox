import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { init } from './data/store';
import './styles.css';

void init();

createRoot(document.getElementById('root')!).render(
  // No StrictMode: its double-invoked effects would start and stop the camera recorder twice in development.
  // basename follows the GitLab Pages project path (see vite.config.ts).
  <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
    <App />
  </BrowserRouter>,
);

// Offline app shell. Only in production builds and secure contexts.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}
