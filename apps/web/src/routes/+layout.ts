// SPA mode: cookie-based auth (tr_session) and API state live outside the
// server, and the API is a separate service. SSR gives no SEO benefit here and
// complicates cookie handling, so we render fully on the client.
export const ssr = false;
