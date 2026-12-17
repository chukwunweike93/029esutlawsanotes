'use strict';
// The Board tab. Wrapped so its names cannot clash with app.js.
(() => {
const $ = (s) => document.querySelector(s);
const view = $('#boardView');
const MAX = 841;
const SENDER = 'auth@mail.myneon.app';

/* ---------- tiny helpers ---------- */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}
const toastEl = $('#toast'); let toastTimer;
function toast(text) { toastEl.textContent = text; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200); }
const len = (s) => [...s].length;
function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 86400 * 60) return Math.floor(s / 86400) + ' d ago';
  return Math.floor(s / (86400 * 30)) + ' mo ago';
}
async function api(a, { method = 'GET', body, qs = '' } = {}) {
  const r = await fetch(`/api/board?a=${a}${qs}`, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Try again.'), { status: r.status });
  return d;
}
async function neon(path, body, method = 'POST') {
  const r = await fetch('/api/auth?p=' + path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}
const errText = (d, fallback) => (d && (d.message || d.error)) || fallback;

const face = (name, src) => src && src.startsWith('data:image/jpeg;base64,')
  ? h('img', { class: 'face', src, alt: '', width: '22', height: '22' })
  : h('span', { class: 'face', 'aria-hidden': 'true' }, name.charAt(0).toUpperCase());

/* ---------- gavel icons (approved design) ---------- */
const G = '<path d="M27 20H6a2 2 0 0 0 0 4h21"/><path d="M11 19.5v5"/><rect x="27" y="12" width="12" height="20" rx="2"/><rect x="25" y="7" width="16" height="6" rx="3"/><rect x="25" y="31" width="16" height="6" rx="3"/>';
function gavel(tilted) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 48 48'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = tilted ? `<g transform="rotate(26 6 22)">${G}</g>` : G;
  return s;
}

/* ---------- state ---------- */
let me = null, posts = [], more = false, pending = null, authMode = 'in', cooldownTimer = null;

/* Runs each time the Board tab opens. Keeps drafts and forms unless the account changed. */
async function show() {
  let next;
  try {
    next = await api('me');
  } catch (e) {
    me = null; view.replaceChildren(h('div', { class: 'msg bad' }, e.message)); return;
  }
  const key = (m) => JSON.stringify({ ...m, avatar: 0 }); // a new photo must not wipe a draft
  if (me && key(next) === key(me)) {
    if (me.signedIn && !me.banned) loadPosts(true);
    return;
  }
  me = next;
  if (!me.signedIn) return renderAuth();
  if (me.banned) return renderBanned();
  posts = []; more = false;
  renderBoard();
  loadPosts(true);
}
const init = () => { me = null; return show(); };

/* ---------- signed out ---------- */
function renderAuth(note) {
  if (authMode === 'verify') return renderVerify();
  const err = h('div', { class: 'msg bad', hidden: true, role: 'alert' });
  const showErr = (t) => { err.textContent = t; err.hidden = !t; };
  const seg = h('div', { class: 'seg' },
    h('button', { type: 'button', 'aria-pressed': String(authMode === 'in'), onclick: () => { authMode = 'in'; renderAuth(); } }, 'Sign in'),
    h('button', { type: 'button', 'aria-pressed': String(authMode === 'up'), onclick: () => { authMode = 'up'; renderAuth(); } }, 'Create account'));
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', required: true, autocapitalize: 'none' });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: authMode === 'up' ? 'new-password' : 'current-password', required: true, minlength: '8' });
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'none', maxlength: '20', pattern: '[A-Za-z0-9_]{3,20}', required: true });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, authMode === 'up' ? 'Create account' : 'Sign in');
  const form = h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault(); showErr(''); btn.disabled = true;
    try {
      if (authMode === 'up') {
        await api('signup', { method: 'POST', body: { username: user.value.trim(), email: email.value.trim(), password: pass.value } });
        pending = { email: email.value.trim(), password: pass.value }; authMode = 'verify'; renderAuth();
      } else {
        const r = await neon('/sign-in/email', { email: email.value.trim(), password: pass.value });
        if (r.ok) return init();
        if (r.data && r.data.code === 'EMAIL_NOT_VERIFIED' || (r.status === 403 && /verif/i.test(errText(r.data, '')))) {
          pending = { email: email.value.trim(), password: pass.value, fresh: true }; authMode = 'verify'; return renderAuth();
        }
        showErr(r.data && r.data.code === 'BANNED_USER' ? errText(r.data) : r.status === 401 ? 'Wrong email or password.' : errText(r.data, 'Could not sign in. Try again.'));
      }
    } catch (e) { showErr(e.message); }
    btn.disabled = false;
  } },
    authMode === 'up' && h('label', {}, 'Username', user),
    h('label', {}, 'Email', email),
    h('label', {}, 'Password', pass),
    authMode === 'up' && h('p', { class: 'note-text' }, h('strong', {}, 'Your username is shown next to every post you resonate or sonate. '), 'Pick a name you are comfortable with. It cannot be changed later.'),
    authMode === 'up' && h('p', { class: 'note-text' }, 'After you sign up, a verification code is emailed to you. It comes from ', h('strong', {}, SENDER), ', not from this site. If you do not see it, check spam and promotions.'),
    err, btn);
  view.replaceChildren(h('section', { class: 'card glass' }, h('h2', {}, 'Members only'),
    h('p', { class: 'note-text' }, 'Create an account to read the board. A class passcode unlocks posting and voting.'), seg, note ? h('div', { class: 'msg' }, note) : null, form));
}

function renderVerify() {
  const err = h('div', { class: 'msg bad', hidden: true, role: 'alert' });
  const ok = h('div', { class: 'msg', hidden: true, role: 'status' });
  const code = h('input', { type: 'text', name: 'otp', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: '12', autocapitalize: 'none' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Confirm email');
  const resend = h('button', { class: 'btn', type: 'button' }, 'Resend code');
  const say = (el, t) => { err.hidden = true; ok.hidden = true; el.textContent = t; el.hidden = !t; };
  let left = 0;
  const tick = () => { resend.disabled = left > 0; resend.textContent = left > 0 ? `Resend code (${left}s)` : 'Resend code'; };
  const cool = () => { left = 60; tick(); clearInterval(cooldownTimer); cooldownTimer = setInterval(() => { left--; tick(); if (left <= 0) clearInterval(cooldownTimer); }, 1000); };
  resend.addEventListener('click', async () => {
    say(err, ''); cool();
    const r = await neon('/email-otp/send-verification-otp', { email: pending.email, type: 'email-verification' });
    if (r.ok) say(ok, 'A new code is on its way from ' + SENDER + '. Check spam too.');
    else say(err, errText(r.data, 'Could not resend the code. Wait a minute and try again.'));
  });
  const form = h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault(); go.disabled = true; say(err, '');
    const v = await neon('/email-otp/verify-email', { email: pending.email, otp: code.value.trim() });
    if (!v.ok) { say(err, errText(v.data, 'That code did not work.')); go.disabled = false; return; }
    const s = await neon('/sign-in/email', { email: pending.email, password: pending.password });
    pending = null; clearInterval(cooldownTimer);
    if (s.ok) { authMode = 'in'; return init(); }
    authMode = 'in'; renderAuth('Email confirmed. Please sign in.');
  } },
    h('label', {}, 'Verification code', code), err, ok, go, resend,
    h('button', { class: 'link', type: 'button', onclick: () => { pending = null; authMode = 'in'; clearInterval(cooldownTimer); renderAuth(); } }, 'Back'));
  view.replaceChildren(h('section', { class: 'card glass' }, h('h2', {}, 'Check your email'),
    h('p', { class: 'note-text' }, 'We sent a code to ', h('strong', {}, pending.email), '. The sender is ', h('strong', {}, SENDER), ' (not this site). Check spam and promotions if it is not in your inbox.'), form));
  if (pending.fresh) { pending.fresh = false; resend.click(); }
}

function renderBanned() {
  view.replaceChildren(h('section', { class: 'card glass' }, h('h2', {}, 'Account banned'), h('p', { class: 'note-text' }, 'This account has been banned from the board. Contact the moderator if you think this is a mistake.'), signOutBtn()));
}
function signOutBtn() { return h('button', { class: 'btn', type: 'button', onclick: async () => { await neon('/sign-out', {}); authMode = 'in'; init(); } }, 'Sign out'); }

/* ---------- board ---------- */
function renderBoard() {
  const parts = [];
  if (!me.unlocked) parts.push(unlockCard());
  else parts.push(composer());
  if (me.mod) parts.push(modPanel());
  parts.push(h('div', { class: 'stack', id: 'feed' }), h('div', { id: 'moreWrap' }));
  parts.push(h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => loadPosts(true) }, 'Refresh'), signOutBtn()));
  view.replaceChildren(...parts);
}

function unlockCard() {
  const err = h('div', { class: 'msg bad', hidden: true, role: 'alert' });
  const pc = h('input', { type: 'password', name: 'passcode', autocomplete: 'off', required: true, autocapitalize: 'none' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Unlock');
  return h('form', { class: 'card glass', onsubmit: async (ev) => {
    ev.preventDefault(); err.hidden = true; btn.disabled = true;
    try { await api('unlock', { method: 'POST', body: { passcode: pc.value } }); toast('Unlocked. You can post and vote.'); init(); }
    catch (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; }
  } }, h('h2', {}, 'Unlock posting and voting'),
    h('p', { class: 'note-text' }, 'You can read the board now. To post, resonate or sonate, enter the class passcode once. Ask the class moderator for it.'),
    h('label', {}, 'Class passcode', pc), err, btn);
}

function composer() {
  const ta = h('textarea', { 'aria-label': 'Write a post', placeholder: 'Write a post…', maxlength: '2000' });
  const count = h('span', { class: 'count' }, `0 / ${MAX}`);
  const err = h('div', { class: 'msg bad', hidden: true, role: 'alert' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Post');
  ta.addEventListener('input', () => { const n = len(ta.value.trim()); count.textContent = `${n} / ${MAX}`; count.classList.toggle('over', n > MAX); btn.disabled = n > MAX; });
  return h('form', { class: 'card glass', onsubmit: async (ev) => {
    ev.preventDefault(); err.hidden = true; btn.disabled = true;
    try {
      const r = await api('post', { method: 'POST', body: { body: ta.value } });
      ta.value = ''; count.textContent = `0 / ${MAX}`; posts.unshift(r.post); drawFeed(); toast('Posted.');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
    btn.disabled = false;
  } }, ta, h('div', { class: 'row' }, count, btn), err);
}

async function loadPosts(reset) {
  try {
    const qs = !reset && posts.length ? `&before=${posts[posts.length - 1].id}` : '';
    const r = await api('posts', { qs });
    posts = reset ? r.posts : posts.concat(r.posts); more = r.more; drawFeed();
  } catch (e) {
    if (e.status === 401 || e.status === 403) return init();
    $('#feed') && $('#feed').replaceChildren(h('div', { class: 'msg bad' }, e.message));
  }
}

function drawFeed() {
  const feed = $('#feed'); if (!feed) return;
  feed.replaceChildren(...(posts.length ? posts.map(postCard) : [h('p', { class: 'empty' }, 'No posts yet.')]));
  $('#moreWrap').replaceChildren(more ? h('button', { class: 'btn', type: 'button', onclick: () => loadPosts(false) }, 'Load older posts') : '');
}

function voteBtn(p, kind) {
  const up = kind === 'up', mine = p.my_vote === (up ? 1 : -1);
  const locked = !me.unlocked || p.own;
  const b = h('button', { class: `vote ${kind}${up && p.net >= 1 ? ' gold' : ''}`, type: 'button', 'aria-pressed': String(mine), 'aria-disabled': locked ? 'true' : false,
    onclick: async () => {
      if (!me.unlocked) return toast('Enter the class passcode to vote.');
      if (p.own) return toast('You cannot vote on your own post.');
      b.style.pointerEvents = 'none';
      try { const r = await api('vote', { method: 'POST', body: { id: p.id, value: mine ? 0 : (up ? 1 : -1) } }); p.net = r.net; p.my_vote = r.my_vote; replaceCard(p); }
      catch (e) { toast(e.message); b.style.pointerEvents = ''; }
    } }, gavel(up), h('span', {}, up ? 'Resonate' : 'Sonate'));
  return b;
}

function scoreBtn(p) {
  return h('button', { class: 'score', type: 'button', 'aria-label': `Net score ${p.net}. See who voted.`, onclick: () => showVoters(p) }, String(p.net));
}

function postCard(p) {
  const foot = [];
  if (!p.own && me.unlocked) foot.push(h('button', { class: 'link', type: 'button', onclick: () => reportPost(p) }, 'Report'));
  if (p.own || me.mod) foot.push(h('button', { class: 'link danger', type: 'button', onclick: () => removePost(p) }, me.mod && !p.own ? 'Remove (mod)' : 'Delete'));
  if (me.mod && !p.own && p.author_id) foot.push(h('button', { class: 'link danger', type: 'button', onclick: () => banAuthor(p.author_id, p.author) }, 'Ban author'));
  return h('article', { class: 'post glass', 'data-id': p.id },
    h('div', { class: 'post-head' }, h('strong', {}, p.own ? p.author + ' (you)' : p.author), h('span', {}, ago(p.at)), p.reports ? h('span', { class: 'flag' }, `⚑ ${p.reports} report${p.reports > 1 ? 's' : ''}`) : null),
    h('p', { class: 'post-body' }, p.body),
    h('div', { class: 'bar' },
      h('div', { class: 'cell' }, voteBtn(p, 'up'), p.net >= 1 ? scoreBtn(p) : null),
      h('div', { class: 'cell' }, voteBtn(p, 'down'), p.net <= -1 ? scoreBtn(p) : null)),
    foot.length ? h('div', { class: 'post-foot' }, foot) : null);
}
function replaceCard(p) {
  const old = document.querySelector(`article[data-id="${p.id}"]`);
  if (old) old.replaceWith(postCard(p));
}

/* ---------- popup, report, moderation ---------- */
const dlg = $('#dlg');
$('#dlgClose').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
async function showVoters(p) {
  $('#dlgBody').replaceChildren(h('p', { class: 'note-text' }, 'Loading…'));
  if (!dlg.open) dlg.showModal();
  try {
    const r = await api('voters', { qs: '&id=' + encodeURIComponent(p.id) });
    const list = (names) => h('ul', {}, names.length ? names.map((v) => h('li', { class: 'voter' }, face(v.name, v.avatar), '@' + v.name)) : h('li', { class: 'note-text' }, 'Nobody'));
    $('#dlgBody').replaceChildren(
      h('p', { class: 'note-text' }, `${r.up.length} resonate${r.up.length === 1 ? '' : 's'}, ${r.down.length} sonate${r.down.length === 1 ? '' : 's'}. Net ${r.up.length - r.down.length}.`),
      h('h3', {}, `Resonated (${r.up.length})`), list(r.up), h('h3', {}, `Sonated (${r.down.length})`), list(r.down));
  } catch (e) { $('#dlgBody').replaceChildren(h('div', { class: 'msg bad' }, e.message)); }
}
async function reportPost(p) {
  const reason = prompt('Why are you reporting this post? (optional, 200 characters max)');
  if (reason === null) return;
  try { await api('report', { method: 'POST', body: { id: p.id, reason } }); toast('Reported. The moderator will take a look.'); } catch (e) { toast(e.message); }
}
async function removePost(p) {
  if (!confirm(p.own ? 'Delete your post?' : 'Remove this post?')) return;
  try { await api('delete', { method: 'POST', body: { id: p.id } }); posts = posts.filter((x) => x.id !== p.id); drawFeed(); if (me.mod) refreshReports(); toast('Post removed.'); } catch (e) { toast(e.message); }
}
async function banAuthor(userId, name) {
  if (!confirm(`Ban @${name}? They are signed out at once and cannot sign in.`)) return;
  const removePosts = confirm(`Also delete all of @${name}'s posts?\nOK = delete them, Cancel = keep them.`);
  try { await api('ban', { method: 'POST', body: { userId, ban: true, removePosts } }); toast(`@${name} banned.`); loadPosts(true); if (me.mod) refreshReports(); } catch (e) { toast(e.message); }
}

function modPanel() {
  const box = h('div', { class: 'stack', id: 'reportsBox' });
  const wrap = h('details', { class: 'card glass' }, h('summary', { style: 'cursor:pointer;font-weight:700' }, 'Moderator: reports'), box);
  wrap.addEventListener('toggle', () => { if (wrap.open) refreshReports(); });
  return wrap;
}
async function refreshReports() {
  const box = $('#reportsBox'); if (!box) return;
  try {
    const r = await api('reports');
    box.replaceChildren(...(r.reports.length ? r.reports.map((x) => h('div', { class: 'msg' },
      h('strong', {}, `@${x.author}`), ` · ${x.n} report${x.n > 1 ? 's' : ''}`, h('p', { class: 'post-body' }, x.body.length > 200 ? x.body.slice(0, 200) + '…' : x.body),
      x.reasons ? h('p', { class: 'note-text' }, 'Reasons: ' + x.reasons) : null,
      h('div', { class: 'post-foot' },
        h('button', { class: 'link danger', type: 'button', onclick: () => removePost({ id: x.id, own: false }) }, 'Remove post'),
        h('button', { class: 'link danger', type: 'button', onclick: () => banAuthor(x.author_id, x.author) }, 'Ban author'),
        h('button', { class: 'link', type: 'button', onclick: async () => { try { await api('dismiss', { method: 'POST', body: { id: x.id } }); refreshReports(); loadPosts(true); } catch (e) { toast(e.message); } } }, 'Dismiss')))) : [h('p', { class: 'note-text' }, 'No reports.')]));
  } catch (e) { box.replaceChildren(h('div', { class: 'msg bad' }, e.message)); }
}

window.showBoard = show;
window.addEventListener('hashchange', () => { if (dlg.open) dlg.close(); });
})();
