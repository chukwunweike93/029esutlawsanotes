// Go-between: the page talks to /api/auth on OUR site; this passes it on to Neon.
// Neon's sign-in address is public (not a secret), so it is written here directly.
const NEON_AUTH_URL = 'https://ep-wild-breeze-bhpxbrag.neonauth.c-10.eu-central-1.aws.neon.tech/neondb/auth';
const SITE = 'https://elawsanotes29.vercel.app';

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, SITE);
    const path = url.searchParams.get('p') || '';
    if (!/^\/[A-Za-z0-9\-_\/]*$/.test(path) || path.includes('..')) {
      res.status(400).json({ error: 'bad path' });
      return;
    }
    // Sign-up goes through the board (it checks usernames), not straight to Neon.
    if (path === '/sign-up/email') {
      res.status(404).json({ error: 'Create accounts on the Class Board page.' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.status(405).json({ error: 'method not allowed' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && origin !== SITE) {
      res.status(403).json({ error: 'origin not allowed' });
      return;
    }

    const rest = new URLSearchParams(url.searchParams);
    rest.delete('p');
    const qs = rest.toString();
    const target = NEON_AUTH_URL + path + (qs ? '?' + qs : '');

    const headers = { Origin: SITE, Accept: 'application/json' };
    if (req.headers.cookie) headers.Cookie = req.headers.cookie;
    let body;
    if (req.method === 'POST') {
      headers['Content-Type'] = 'application/json';
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
    }

    const up = await fetch(target, { method: req.method, headers, body, redirect: 'manual' });
    const text = await up.text();

    // Make Neon's cookie belong to OUR site, so browsers treat it as first-party.
    const cookies = typeof up.headers.getSetCookie === 'function' ? up.headers.getSetCookie() : [];
    if (cookies.length) {
      res.setHeader('Set-Cookie', cookies.map((c) =>
        c.split(';').map((s) => s.trim())
          .filter((s) => !/^domain=/i.test(s))
          .map((s) => (/^samesite=/i.test(s) ? 'SameSite=Lax' : s))
          .join('; ')));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', up.headers.get('content-type') || 'application/json');
    res.status(up.status).send(text);
  } catch (e) {
    res.status(502).json({ error: 'go-between could not reach Neon', detail: String(e && e.message || e) });
  }
}
