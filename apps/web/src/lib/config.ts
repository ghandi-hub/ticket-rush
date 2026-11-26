// API/WS endpoints.
//
// In production the web app is served by nginx on the same origin as the API
// (/api/* is proxied), so relative paths are correct and survive any domain
// change without a rebuild. During `vite dev` the API runs on its own port, so
// an absolute URL is required.
//
// Override with VITE_API_BASE / VITE_WS_URL when the API lives on another host.

const DEV = import.meta.env.DEV;

export const API_BASE: string =
  import.meta.env.VITE_API_BASE ?? (DEV ? 'http://localhost:4000/api/v1' : '/api/v1');

export const WS_URL: string =
  import.meta.env.VITE_WS_URL ?? (DEV ? 'http://localhost:4000' : '');
