import fs from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { config } from '../config.js';
import { sendEmail } from '../email.js';
import { contentTypeFor, filePath } from '../storage.js';
import { createRateLimiter, logError, reportStatus } from '../services/problemReports.js';

// Private developer page at /logs: problem reports and the error log. Plain server-rendered HTML,
// guarded by LOGS_PASSWORD from .env and independent of the site's own sign-in.
// If LOGS_PASSWORD is not set, every /logs URL answers 404.

const COOKIE = 'khat_logs';
const SESSION_HOURS = 12;
const loginLimiter = createRateLimiter(10, 15 * 60 * 1000); // 10 failed attempts per IP per 15 minutes

const esc = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const fmt = (value: unknown) => {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? esc(value) : esc(d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
};

function sessionKey(): Buffer {
  // Changing LOGS_PASSWORD (or JWT_SECRET) signs everyone out of /logs.
  return createHash('sha256').update(`${config.logsPassword}\n${config.jwtSecret}`).digest();
}

function makeSession(): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  return `${exp}.${createHmac('sha256', sessionKey()).update(String(exp)).digest('base64url')}`;
}

function hasSession(request: FastifyRequest): boolean {
  const raw = (request.headers.cookie ?? '').split(';').map((p) => p.trim()).find((p) => p.startsWith(`${COOKIE}=`));
  if (!raw) return false;
  const [exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const expected = Buffer.from(createHmac('sha256', sessionKey()).update(exp).digest('base64url'));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

function passwordMatches(given: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(config.logsPassword ?? '').digest();
  return timingSafeEqual(a, b);
}

function cookieHeader(request: FastifyRequest, value: string, maxAge: number): string {
  const secure = request.protocol === 'https' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/logs; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Libre+Baskerville:wght@400;700&display=swap"><style>
:root{--ink:#003049;--muted:#566c7b;--bg:#f6f9fb;--card:#fff;--line:#dce4e9;--deep:#003049;--accent:#0077b6;--red:#c4313a;--green:#28775f;--amber:#a65f00}
*{box-sizing:border-box}body{margin:0;font:15px/1.55 'DM Sans',system-ui,sans-serif;background:var(--bg);color:var(--ink)}
h1,h2{font-family:'Libre Baskerville',Georgia,serif;font-weight:400;margin:0 0 4px}h1{font-size:30px}h2{font-size:22px}
.eyebrow{color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;margin:0 0 6px}
:focus-visible{outline:3px solid #7cc4ea;outline-offset:2px}
header{background:var(--deep);color:#fff;padding:12px 24px;display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap}
header img{height:40px;width:auto}header strong{font:700 15px 'Libre Baskerville',Georgia,serif;margin-right:auto}
header strong small{display:block;font:700 10px 'DM Sans',sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#d4e0e5}
header a{color:#d4e0e5;text-decoration:none;font-weight:600;padding:8px 14px;border-radius:10px}header a.on{color:#fff;background:#ffffff26}
header form{margin:0}header button{background:transparent;border:1px solid #ffffff59}
main{max-width:1100px;margin:0 auto;padding:28px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px;margin-bottom:16px;box-shadow:0 2px 8px #0030490a}
.meta{color:var(--muted);font-size:13px;display:flex;flex-wrap:wrap;gap:6px 16px;margin:8px 0 10px;overflow-wrap:anywhere}
.text{white-space:pre-wrap;word-break:break-word;background:#f3f8fb;border-radius:10px;padding:12px 14px;margin:8px 0}
.badge{display:inline-block;padding:3px 12px;border-radius:99px;font-size:12px;font-weight:700;color:#fff}
.b-New{background:var(--accent)}.b-Fixed{background:var(--amber)}.b-Confirmed{background:var(--green)}.b-Still{background:var(--red)}
.shot img{max-width:220px;max-height:160px;border:1px solid var(--line);border-radius:10px;display:block;margin-top:6px}
details{margin:8px 0}summary{cursor:pointer;color:var(--accent);font-size:13px;font-weight:600}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;background:#f3f8fb;padding:12px;border-radius:10px;max-height:300px;overflow:auto}
textarea,input,select{font:inherit;color:var(--ink);background:#fff;padding:10px 12px;border:1px solid var(--line);border-radius:10px}
textarea{display:block;width:100%;min-height:70px;margin:4px 0 10px}
button{background:var(--accent);color:#fff;border:0;border-radius:10px;padding:10px 16px;font:inherit;font-weight:700;cursor:pointer}button:hover{filter:brightness(.92)}
.reply{border-left:4px solid var(--red);padding-left:12px;margin-top:12px}.reply.works{border-color:var(--green)}
.note{border-left:4px solid var(--amber);padding-left:12px;margin-top:12px}
.flash{background:#e2f0e9;border:1px solid #b5d8c8;padding:12px 16px;border-radius:10px;margin-bottom:16px}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 12px}
.chips a{color:var(--ink);background:#fff;border:1px solid var(--line);border-radius:99px;padding:8px 16px;font-weight:600;text-decoration:none}
.chips a:hover{border-color:var(--accent)}.chips a.on{background:var(--accent);border-color:var(--accent);color:#fff}.chips b{margin-left:6px}
.find{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}.find input{flex:1 1 220px;min-width:0}.find a{color:var(--accent);font-weight:600}
.count{color:var(--muted);margin:0 0 14px}
.err{font-family:ui-monospace,Consolas,monospace;font-size:13px;overflow-wrap:anywhere}
.src{font-weight:700;text-transform:uppercase;font-size:11px;letter-spacing:.06em;color:var(--accent)}
.login{max-width:360px;margin:12vh auto}.login input{width:100%;margin:6px 0 14px}.login button{width:100%}.bad{color:var(--red)}
</style></head><body>${body}</body></html>`;
}

function sendHtml(reply: FastifyReply, html: string, code = 200) {
  return reply
    .code(code)
    .header('Content-Type', 'text/html; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .header('X-Frame-Options', 'DENY')
    .header('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'none'")
    .send(html);
}

function loginPage(error = '') {
  return page(
    'Logs: sign in',
    `<form class="card login" method="post" action="/logs/login"><p class="eyebrow">Tehseen al-Khat</p><h2>Developer logs</h2>
${error ? `<p class="bad" role="alert">${esc(error)}</p>` : ''}
<label>Password<input type="password" name="password" autocomplete="current-password" autofocus required></label>
<button type="submit">Sign in</button></form>`
  );
}

function shotLink(key: string | null, label: string) {
  if (!key) return '';
  const url = `/logs/shot?key=${encodeURIComponent(key)}`;
  return `<div class="shot"><small>${esc(label)} (click to enlarge)</small><a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${esc(label)}"></a></div>`;
}

function browserSummary(raw: string | null): string {
  if (!raw) return '';
  try {
    const info = JSON.parse(raw);
    return esc([info.userAgent, info.screen && `screen ${info.screen}`, info.viewport && `window ${info.viewport}`, info.language, info.time]
      .filter(Boolean)
      .join(' · '));
  } catch {
    return esc(raw);
  }
}

type Filters = { tab: 'reports' | 'errors'; show: string; q: string; days: string };

const REPORT_FILTERS: Record<string, { label: string; where: string }> = {
  all: { label: 'All', where: '1 = 1' },
  // Same rules as reportStatus() in problemReports.ts.
  new: { label: 'New', where: 'answer IS NULL AND fixed_at IS NULL' },
  still: { label: 'Still a problem', where: "answer = 'still'" },
  fixed: { label: 'Fixed', where: 'answer IS NULL AND fixed_at IS NOT NULL' },
  works: { label: 'Confirmed working', where: "answer = 'works'" },
};
const ERROR_FILTERS: Record<string, { label: string; where: string }> = {
  all: { label: 'All', where: '1 = 1' },
  server: { label: 'Server', where: "source = 'server' AND message NOT LIKE 'Startup:%'" },
  browser: { label: 'Browser', where: "source = 'browser'" },
  startup: { label: 'Startup notes', where: "source = 'server' AND message LIKE 'Startup:%'" },
};
const PERIODS: Record<string, string> = { '': 'Any time', '1': 'Last 24 hours', '7': 'Last 7 days', '30': 'Last 30 days' };

/** Only known values get through, so they are safe to use in SQL and links. */
function readFilters(query: Record<string, unknown>): Filters {
  const tab = query.tab === 'errors' ? 'errors' : 'reports';
  const show = String(query.show ?? '');
  const days = String(query.days ?? '');
  return {
    tab,
    show: Object.prototype.hasOwnProperty.call(tab === 'errors' ? ERROR_FILTERS : REPORT_FILTERS, show) ? show : 'all',
    q: String(query.q ?? '').trim().slice(0, 200),
    days: Object.prototype.hasOwnProperty.call(PERIODS, days) ? days : '',
  };
}

function filterUrl(f: Filters, extra: Record<string, string> = {}): string {
  const all: Record<string, string> = { ...f, ...extra };
  return `/logs?${new URLSearchParams(Object.entries(all).filter(([, v]) => v))}`;
}

/** Runs the filtered list plus the number on each filter button (for the same search and period). */
async function loadFiltered(f: Filters, limit: number) {
  const errors = f.tab === 'errors';
  const table = errors ? 'error_log' : 'problem_reports';
  const options = errors ? ERROR_FILTERS : REPORT_FILTERS;
  const columns = errors ? ['message', 'url', 'person', 'stack'] : ['text', 'name', 'page', 'fix_note', 'reply'];
  const where: string[] = ['1 = 1'];
  const params: string[] = [];
  if (f.days) where.push(`created_at >= CURRENT_TIMESTAMP - INTERVAL ${Number(f.days)} DAY`);
  if (f.q) {
    params.push(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(${columns.map((c) => `${c} LIKE $1`).join(' OR ')})`);
  }
  const base = where.join(' AND ');
  const sums = Object.entries(options).map(([key, o]) => `COALESCE(SUM(CASE WHEN ${o.where} THEN 1 ELSE 0 END), 0) AS n_${key}`);
  const { rows: [counts] } = await pool.query(`SELECT ${sums.join(', ')} FROM ${table} WHERE ${base}`, params);
  const { rows } = await pool.query(
    `SELECT * FROM ${table} WHERE ${base} AND ${options[f.show].where} ORDER BY created_at DESC, id DESC LIMIT ${limit}`,
    params
  );
  const total = Number(counts[`n_${f.show}`]);
  const chips = Object.entries(options)
    .map(([key, o]) => `<a href="${esc(filterUrl({ ...f, show: key }))}"${f.show === key ? ' class="on" aria-current="true"' : ''}>${o.label}<b>${Number(counts[`n_${key}`])}</b></a>`)
    .join('');
  const periods = Object.entries(PERIODS)
    .map(([value, label]) => `<option value="${value}"${f.days === value ? ' selected' : ''}>${label}</option>`)
    .join('');
  const bar = `<nav class="chips" aria-label="Filter">${chips}</nav>
<form class="find" method="get" action="/logs"><input type="hidden" name="tab" value="${f.tab}"><input type="hidden" name="show" value="${f.show}">
<input type="search" name="q" value="${esc(f.q)}" aria-label="Search" placeholder="${errors ? 'Search message, page or person' : 'Search text, person or page'}">
<select name="days" aria-label="Period">${periods}</select><button type="submit">Search</button>
${f.q || f.days || f.show !== 'all' ? `<a href="/logs?tab=${f.tab}">Clear filters</a>` : ''}</form>
<p class="count">${rows.length < total ? `Showing the newest ${rows.length} of ${total}` : `Showing ${total}`}</p>`;
  return { rows, bar };
}

function reportCard(r: any, f: Filters): string {
  const status = reportStatus(r);
  const badgeClass = status.split(' ')[0];
  const who = r.person_id ? `${esc(r.name ?? 'Unknown')} (${esc(r.person_role)}, ${esc(r.person_id)})` : 'Anonymous';
  let errors = '';
  if (r.recent_errors && r.recent_errors !== '[]') {
    let pretty = r.recent_errors;
    try {
      pretty = JSON.stringify(JSON.parse(r.recent_errors), null, 2);
    } catch {
      /* show as stored */
    }
    errors = `<details><summary>Recent browser errors</summary><pre>${esc(pretty)}</pre></details>`;
  }
  const note = r.fix_note || r.fixed_at
    ? `<div class="note"><strong>Marked fixed</strong> ${fmt(r.fixed_at)}${r.fix_note ? `<div class="text">${esc(r.fix_note)}</div>` : ''}</div>`
    : '';
  const answer = r.answer
    ? `<div class="reply ${r.answer === 'works' ? 'works' : ''}"><strong>${r.answer === 'works' ? 'They said: it works now' : 'They said: still a problem'}</strong> ${fmt(r.answered_at)}${
        r.answer === 'still' && r.reply ? `<div class="text">${esc(r.reply)}</div>${shotLink(r.reply_shot, 'Reply screenshot')}` : ''
      }</div>`
    : r.reply
      ? `<div class="reply"><strong>Earlier reply</strong><div class="text">${esc(r.reply)}</div>${shotLink(r.reply_shot, 'Earlier reply screenshot')}</div>`
      : '';
  const fixForm = `<form method="post" action="/logs/reports/${esc(r.id)}/fix" style="margin-top:14px">
<input type="hidden" name="back" value="${esc(filterUrl(f).split('?')[1])}">
<label><small>What I changed</small><textarea name="note" maxlength="5000" placeholder="Short note for the reporter"></textarea></label>
<button type="submit">${r.fixed_at ? 'Mark as fixed again and tell them' : 'Mark as fixed and tell them'}</button></form>`;
  return `<article class="card" id="r-${esc(r.id)}">
<span class="badge b-${badgeClass}">${esc(status)}</span>
<div class="meta"><span>${who}</span><span>${fmt(r.created_at)}</span><span>Page: ${esc(r.page ?? '')}</span></div>
<div class="meta"><span>${browserSummary(r.browser_info)}</span></div>
<div class="text">${esc(r.text)}</div>
${shotLink(r.screenshot, 'Screenshot')}${errors}${note}${answer}${fixForm}</article>`;
}

export async function logsRoutes(app: FastifyInstance) {
  // HTML forms post urlencoded bodies; only this /logs plugin parses them.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  app.addHook('onRequest', async (_request, reply) => {
    if (!config.logsPassword) return reply.code(404).send({ error: 'Not found' });
  });

  app.post<{ Body: { password?: string } }>('/login', async (request, reply) => {
    if (!loginLimiter(request.ip)) return sendHtml(reply, loginPage('Too many attempts. Wait 15 minutes and try again.'), 429);
    if (!passwordMatches(String(request.body?.password ?? ''))) return sendHtml(reply, loginPage('Wrong password.'), 401);
    reply.header('Set-Cookie', cookieHeader(request, makeSession(), SESSION_HOURS * 3600));
    return reply.redirect(303, '/logs');
  });

  app.post('/logout', async (request, reply) => {
    reply.header('Set-Cookie', cookieHeader(request, '', 0));
    return reply.redirect(303, '/logs');
  });

  app.get<{ Querystring: Record<string, unknown> }>('/', async (request, reply) => {
    if (!hasSession(request)) return sendHtml(reply, loginPage());
    const f = readFilters(request.query);
    const flash = request.query.flash ? `<div class="flash" role="status">${esc(request.query.flash)}</div>` : '';
    const tabLink = (tab: string, label: string) => `<a href="/logs?tab=${tab}"${f.tab === tab ? ' class="on" aria-current="page"' : ''}>${label}</a>`;
    const nav = `<header><img src="/funun-logo-white.png" alt=""><strong>Tehseen al-Khat<small>Developer logs</small></strong>
${tabLink('reports', 'Reports')}${tabLink('errors', 'Errors')}
<form method="post" action="/logs/logout"><button type="submit">Sign out</button></form></header>`;
    const { rows, bar } = await loadFiltered(f, f.tab === 'errors' ? 300 : 200);

    const list = f.tab === 'reports'
      ? rows.map((r: any) => reportCard(r, f)).join('')
      : rows
          .map(
            (e: any) => `<article class="card"><span class="src">${esc(e.source)}</span>
<div class="meta"><span>${fmt(e.created_at)}</span><span>${esc(e.url ?? '')}</span><span>${esc(e.person ?? '')}</span></div>
<div class="err">${esc(e.message)}</div>${e.stack ? `<details><summary>Stack</summary><pre>${esc(e.stack)}</pre></details>` : ''}</article>`
          )
          .join('');
    const title = f.tab === 'reports' ? 'Reports' : 'Errors';
    const sub = f.tab === 'reports' ? 'Sent with “Report a problem”' : 'Noticed by the site itself';
    return sendHtml(
      reply,
      page(`Logs: ${title.toLowerCase()}`, `${nav}<main>${flash}<p class="eyebrow">${sub}</p><h1>${title}</h1>${bar}${list || '<div class="card">Nothing matches.</div>'}</main>`)
    );
  });

  app.post<{ Params: { id: string }; Body: { note?: string; back?: string } }>('/reports/:id/fix', async (request, reply) => {
    if (!hasSession(request)) return reply.redirect(303, '/logs');
    const back = readFilters(Object.fromEntries(new URLSearchParams(String(request.body?.back ?? ''))));
    const note = String(request.body?.note ?? '').trim().slice(0, 5000);
    const { rows } = await pool.query(`SELECT id, person_id, text FROM problem_reports WHERE id = $1`, [request.params.id]);
    const report = rows[0];
    if (!report) return reply.redirect(303, filterUrl(back, { flash: 'Report not found.' }));

    // Marking fixed (again) asks the reporter for a fresh answer; an earlier reply stays visible.
    await pool.query(
      `UPDATE problem_reports SET fixed_at = CURRENT_TIMESTAMP(6), fix_note = $1, answer = NULL, answered_at = NULL WHERE id = $2`,
      [note || null, report.id]
    );

    let emailStatus = 'They will see it next time they open the site.';
    if (report.person_id) {
      const { rows: users } = await pool.query(`SELECT email FROM users WHERE id = $1`, [report.person_id]);
      const email = users[0]?.email;
      if (email) {
        try {
          await sendEmail(
            email,
            'We fixed the problem you reported',
            `We fixed the problem you reported:\n\n"${report.text}"\n\n${note ? `What we changed: ${note}\n\n` : ''}Please check and tell us whether it works now: ${config.frontendUrl}\n\n— Tehseen al-Khat`
          );
          emailStatus = config.resendApiKey ? `Email sent to ${email}.` : 'Email printed to the server log (RESEND_API_KEY is not set).';
        } catch (err) {
          request.log.error(err);
          await logError({ source: 'server', message: `Fix email failed: ${(err as Error).message}`, stack: (err as Error).stack, url: request.url });
          emailStatus = 'The email could not be sent (see Errors).';
        }
      }
    }
    return reply.redirect(303, `${filterUrl(back, { flash: `Marked as fixed. ${emailStatus}` })}#r-${report.id}`);
  });

  // Screenshots are only reachable through this password-protected route.
  app.get<{ Querystring: { key?: string } }>('/shot', async (request, reply) => {
    if (!hasSession(request)) return reply.code(401).send({ error: 'Sign in at /logs first' });
    const key = String(request.query.key ?? '');
    if (!key.startsWith('reports/')) return reply.code(400).send({ error: 'Invalid key' });
    let target: string;
    try {
      target = filePath(key);
    } catch {
      return reply.code(400).send({ error: 'Invalid key' });
    }
    if (!fs.existsSync(target)) return reply.code(404).send({ error: 'Screenshot not found' });
    return reply
      .header('Content-Type', contentTypeFor(key))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=3600')
      .send(fs.createReadStream(target));
  });
}
