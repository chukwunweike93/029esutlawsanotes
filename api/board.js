// Class Board: every action the board page needs. One file, picked by ?a=name.
import { neon } from '@neondatabase/serverless';
import { createHash, timingSafeEqual } from 'node:crypto';

const SITE = 'https://elawsanotes29.vercel.app';
const NEON_AUTH_URL = 'https://ep-wild-breeze-bhpxbrag.neonauth.c-10.eu-central-1.aws.neon.tech/neondb/auth';
const MAX_CHARS = 841;
const MAX_POSTS_PER_DAY = 10;
const MAX_UNLOCK_FAILS = 8;
const MAX_AVATAR_BYTES = 50 * 1024; // 50 KB cap on the stored profile picture

let _sql;
const db = () => (_sql ??= neon(process.env.DATABASE_URL));

class Fail extends Error { constructor(code, message) { super(message); this.code = code; } }
const send = (res, code, body) => res.status(code).json(body);
const same = (a, b) => {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
};

/* ---------- who is asking ---------- */
async function sessionUser(req) {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  const r = await fetch(NEON_AUTH_URL + '/get-session', { headers: { Cookie: cookie, Origin: SITE, Accept: 'application/json' } });
  if (!r.ok) return null;
  const d = await r.json().catch(() => null);
  const u = d && d.user;
  return u ? { id: String(u.id), email: String(u.email || ''), name: String(u.name || ''), verified: !!u.emailVerified } : null;
}

async function makeProfile(auth) {
  const sql = db();
  const base = (auth.name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 17) || 'student').padEnd(3, '_');
  for (let i = 0; i < 6; i++) {
    const name = i === 0 ? base : base + Math.floor(100 + Math.random() * 900);
    try {
      await sql`insert into board_profiles (user_id, username) values (${auth.id}, ${name}) on conflict (user_id) do nothing`;
      break;
    } catch (e) {
      if (!/duplicate|unique|23505/i.test(String(e && (e.code || e.message)))) throw e;
    }
  }
}

async function loadMe(req) {
  const auth = await sessionUser(req);
  if (!auth) return null;
  const sql = db();
  let rows = await sql`select username, unlocked, unlock_fails from board_profiles where user_id = ${auth.id}`;
  if (!rows.length) { await makeProfile(auth); rows = await sql`select username, unlocked, unlock_fails from board_profiles where user_id = ${auth.id}`; }
  if (!rows.length) throw new Fail(500, 'Could not set up your profile.');
  const b = await sql`select coalesce(banned, false) as banned from neon_auth."user" where id::text = ${auth.id}`;
  const mods = String(process.env.MOD_EMAIL || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  return {
    id: auth.id, email: auth.email, username: rows[0].username, unlocked: !!rows[0].unlocked,
    fails: Number(rows[0].unlock_fails) || 0, banned: !!(b[0] && b[0].banned),
    mod: auth.verified && mods.includes(auth.email.toLowerCase())
  };
}
const need = (me) => { if (!me) throw new Fail(401, 'Please sign in.'); if (me.banned) throw new Fail(403, 'This account has been banned.'); return me; };
const needUnlocked = (me) => { need(me); if (!me.unlocked) throw new Fail(403, 'Enter the class passcode first.'); return me; };
const needMod = (me) => { need(me); if (!me.mod) throw new Fail(403, 'Moderators only.'); return me; };
const pub = (me) => ({ signedIn: true, username: me.username, email: me.email, unlocked: me.unlocked, mod: me.mod, banned: me.banned });

/* ---------- actions ---------- */
async function signup(req) {
  const { username, email, password } = req.body || {};
  if (!/^[A-Za-z0-9_]{3,20}$/.test(String(username || ''))) throw new Fail(400, 'Username: 3 to 20 letters, numbers or underscores.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''))) throw new Fail(400, 'Enter a valid email address.');
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new Fail(400, 'Password must be 8 to 128 characters.');
  const sql = db();
  const taken = await sql`select 1 from board_profiles where lower(username) = lower(${username})`;
  if (taken.length) throw new Fail(409, 'That username is taken.');
  const r = await fetch(NEON_AUTH_URL + '/sign-up/email', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE },
    body: JSON.stringify({ name: username, email, password })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.user) throw new Fail(r.ok ? 502 : r.status, d.message || 'Sign-up failed.');
  try {
    await sql`insert into board_profiles (user_id, username) values (${String(d.user.id)}, ${username})`;
  } catch (e) {
    throw new Fail(409, 'That username was just taken. Ask the moderator to remove the half-made account, or use a different email.');
  }
  return { ok: true };
}

async function unlock(req) {
  const me = need(await loadMe(req));
  if (me.unlocked) return { ok: true };
  const real = process.env.CLASS_PASSCODE;
  if (!real) throw new Fail(500, 'The class passcode has not been set up yet.');
  if (me.fails >= MAX_UNLOCK_FAILS) throw new Fail(429, 'Too many wrong tries. Ask the moderator to reset it.');
  const guess = String((req.body || {}).passcode || '').trim();
  const sql = db();
  if (!guess || !same(guess, real.trim())) {
    await sql`update board_profiles set unlock_fails = unlock_fails + 1 where user_id = ${me.id}`;
    throw new Fail(403, 'Wrong passcode.');
  }
  await sql`update board_profiles set unlocked = true, unlock_fails = 0 where user_id = ${me.id}`;
  return { ok: true };
}

async function listPosts(req, url) {
  const me = need(await loadMe(req));
  const before = /^\d{1,18}$/.test(url.searchParams.get('before') || '') ? url.searchParams.get('before') : null;
  const sql = db();
  const rows = await sql`
    select p.id::text as id, p.body,
      to_char(p.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at,
      pr.username as author, p.user_id as author_id,
      coalesce(sum(v.value), 0)::int as net,
      coalesce(max(case when v.user_id = ${me.id} then v.value end), 0)::int as my_vote,
      (select count(*) from board_reports r where r.post_id = p.id)::int as reports
    from board_posts p
    join board_profiles pr on pr.user_id = p.user_id
    left join board_votes v on v.post_id = p.id
    where p.created_at > now() - interval '3 months'
      and (${before}::bigint is null or p.id < ${before}::bigint)
    group by p.id, pr.username
    order by p.id desc
    limit 31`;
  const more = rows.length > 30;
  const posts = rows.slice(0, 30).map((p) => ({
    id: p.id, body: p.body, at: p.at, author: p.author, net: Number(p.net), my_vote: Number(p.my_vote),
    own: p.author_id === me.id, reports: me.mod ? Number(p.reports) : undefined, author_id: me.mod ? p.author_id : undefined
  }));
  return { posts, more };
}

async function createPost(req) {
  const me = needUnlocked(await loadMe(req));
  const body = String((req.body || {}).body || '').replace(/\r\n/g, '\n').trim();
  const len = [...body].length;
  if (!len) throw new Fail(400, 'Write something first.');
  if (len > MAX_CHARS) throw new Fail(400, `Posts are limited to ${MAX_CHARS} characters. Yours is ${len}.`);
  const sql = db();
  const recent = await sql`select count(*)::int as n from board_posts where user_id = ${me.id} and created_at > now() - interval '1 day'`;
  if (Number(recent[0].n) >= MAX_POSTS_PER_DAY) throw new Fail(429, `You can post ${MAX_POSTS_PER_DAY} times a day. Try again tomorrow.`);
  const r = await sql`insert into board_posts (user_id, body) values (${me.id}, ${body})
    returning id::text as id, to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at`;
  return { post: { id: r[0].id, body, at: r[0].at, author: me.username, net: 0, my_vote: 0, own: true } };
}

async function deletePost(req) {
  const me = need(await loadMe(req));
  const id = String((req.body || {}).id || '');
  if (!/^\d{1,18}$/.test(id)) throw new Fail(400, 'Bad post.');
  const sql = db();
  const r = await sql`delete from board_posts where id = ${id}::bigint and (user_id = ${me.id} or ${me.mod}::boolean) returning id`;
  if (!r.length) throw new Fail(403, 'You cannot remove that post.');
  return { ok: true };
}

async function vote(req) {
  const me = needUnlocked(await loadMe(req));
  const id = String((req.body || {}).id || '');
  const value = Number((req.body || {}).value);
  if (!/^\d{1,18}$/.test(id) || ![-1, 0, 1].includes(value)) throw new Fail(400, 'Bad vote.');
  const sql = db();
  const p = await sql`select user_id from board_posts where id = ${id}::bigint and created_at > now() - interval '3 months'`;
  if (!p.length) throw new Fail(404, 'That post is gone.');
  if (p[0].user_id === me.id) throw new Fail(403, 'You cannot vote on your own post.');
  if (value === 0) await sql`delete from board_votes where post_id = ${id}::bigint and user_id = ${me.id}`;
  else await sql`insert into board_votes (post_id, user_id, value) values (${id}::bigint, ${me.id}, ${value})
    on conflict (post_id, user_id) do update set value = excluded.value`;
  const n = await sql`select coalesce(sum(value), 0)::int as net from board_votes where post_id = ${id}::bigint`;
  return { net: Number(n[0].net), my_vote: value };
}

async function voters(req, url) {
  need(await loadMe(req));
  const id = url.searchParams.get('id') || '';
  if (!/^\d{1,18}$/.test(id)) throw new Fail(400, 'Bad post.');
  const rows = await db()`select pr.username, pr.avatar, v.value from board_votes v join board_profiles pr on pr.user_id = v.user_id
    where v.post_id = ${id}::bigint order by lower(pr.username)`;
  const who = (r) => ({ name: r.username, avatar: r.avatar || null });
  return { up: rows.filter((r) => Number(r.value) === 1).map(who), down: rows.filter((r) => Number(r.value) === -1).map(who) };
}

async function setAvatar(req) {
  const me = need(await loadMe(req));
  const img = (req.body || {}).image;
  const sql = db();
  if (img === null) { await sql`update board_profiles set avatar = null where user_id = ${me.id}`; return { ok: true, avatar: null }; }
  if (typeof img !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(img)) throw new Fail(400, 'Please choose a photo (JPEG).');
  if (img.length > MAX_AVATAR_BYTES) throw new Fail(413, 'That picture is too big. The limit is 50 KB.');
  const head = Buffer.from(img.slice(img.indexOf(',') + 1, img.indexOf(',') + 9), 'base64');
  if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) throw new Fail(400, 'That file is not a valid photo.');
  await sql`update board_profiles set avatar = ${img} where user_id = ${me.id}`;
  return { ok: true, avatar: img };
}

async function report(req) {
  const me = needUnlocked(await loadMe(req));
  const id = String((req.body || {}).id || '');
  const reason = String((req.body || {}).reason || '').slice(0, 200) || null;
  if (!/^\d{1,18}$/.test(id)) throw new Fail(400, 'Bad post.');
  const sql = db();
  const p = await sql`select 1 from board_posts where id = ${id}::bigint`;
  if (!p.length) throw new Fail(404, 'That post is gone.');
  await sql`insert into board_reports (post_id, user_id, reason) values (${id}::bigint, ${me.id}, ${reason}) on conflict do nothing`;
  return { ok: true };
}

async function reports(req) {
  needMod(await loadMe(req));
  const rows = await db()`
    select p.id::text as id, p.body, pr.username as author, p.user_id as author_id,
      count(r.user_id)::int as n, coalesce(string_agg(r.reason, ' | ') filter (where r.reason is not null), '') as reasons
    from board_reports r join board_posts p on p.id = r.post_id join board_profiles pr on pr.user_id = p.user_id
    group by p.id, pr.username order by n desc, p.id desc limit 50`;
  return { reports: rows.map((r) => ({ id: r.id, body: r.body, author: r.author, author_id: r.author_id, n: Number(r.n), reasons: r.reasons })) };
}

async function dismiss(req) {
  needMod(await loadMe(req));
  const id = String((req.body || {}).id || '');
  if (!/^\d{1,18}$/.test(id)) throw new Fail(400, 'Bad post.');
  await db()`delete from board_reports where post_id = ${id}::bigint`;
  return { ok: true };
}

async function ban(req) {
  const me = needMod(await loadMe(req));
  const { userId, ban: on, removePosts } = req.body || {};
  const uid = String(userId || '');
  if (!uid) throw new Fail(400, 'Bad user.');
  if (uid === me.id) throw new Fail(400, 'You cannot ban yourself.');
  const sql = db();
  await sql`update neon_auth."user" set banned = ${!!on}::boolean, "banReason" = ${on ? 'Banned by moderator' : null} where id::text = ${uid}`;
  if (on) {
    await sql`delete from neon_auth.session where "userId"::text = ${uid}`;
    if (removePosts) await sql`delete from board_posts where user_id = ${uid}`;
  }
  return { ok: true };
}

async function cleanup(req) {
  const secret = process.env.CRON_SECRET;
  const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!secret || !same(got, secret)) throw new Fail(401, 'Not allowed.');
  const r = await db()`delete from board_posts where created_at < now() - interval '3 months' returning id`;
  return { deleted: r.length };
}

/* ---------- router ---------- */
export default async function handler(req, res) {
  try {
    const url = new URL(req.url, SITE);
    const a = url.searchParams.get('a') || '';
    res.setHeader('Cache-Control', 'no-store');
    const get = req.method === 'GET', post = req.method === 'POST';
    if (!get && !post) throw new Fail(405, 'Method not allowed.');
    if (post && req.headers.origin !== SITE) throw new Fail(403, 'Blocked: request came from another site.');
    if (!process.env.DATABASE_URL) throw new Fail(500, 'The board database is not connected yet (DATABASE_URL is missing in Vercel).');
    let out;
    if (get && a === 'me') {
      const me = await loadMe(req);
      if (!me) out = { signedIn: false };
      else { const av = await db()`select avatar from board_profiles where user_id = ${me.id}`; out = { ...pub(me), avatar: (av[0] && av[0].avatar) || null }; }
    }
    else if (get && a === 'posts') out = await listPosts(req, url);
    else if (get && a === 'voters') out = await voters(req, url);
    else if (get && a === 'reports') out = await reports(req);
    else if (get && a === 'cleanup') out = await cleanup(req);
    else if (post && a === 'signup') out = await signup(req);
    else if (post && a === 'unlock') out = await unlock(req);
    else if (post && a === 'post') out = await createPost(req);
    else if (post && a === 'delete') out = await deletePost(req);
    else if (post && a === 'vote') out = await vote(req);
    else if (post && a === 'avatar') out = await setAvatar(req);
    else if (post && a === 'report') out = await report(req);
    else if (post && a === 'dismiss') out = await dismiss(req);
    else if (post && a === 'ban') out = await ban(req);
    else throw new Fail(404, 'Unknown action.');
    send(res, 200, out);
  } catch (e) {
    if (e instanceof Fail) return send(res, e.code, { error: e.message });
    console.error('board error', e);
    send(res, 500, { error: 'Something went wrong on the server. Try again.' });
  }
}
