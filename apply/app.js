/* Apply: phone dashboard for the study and work agents.
   Holds no personal data in the code. Everything is read from (and decisions
   written back to) the owner's PRIVATE repository through the GitHub API,
   using a token stored only in this phone's localStorage.

   RELEASING: bump APP_VERSION here, VERSION in sw.js and "version" in
   version.json (all three must match). */
const APP_VERSION = '1.2.1';
const DEFAULT_REPO = 'SAM202301/application-agents';
const LS = { token: 'apply.token', repo: 'apply.repo', cache: 'apply.cache', theme: 'apply.theme', gclient: 'apply.gclient', gtoken: 'apply.gtoken', gstate: 'apply.gstate' };
const OPEN = ['ready', 'approved', 'to_verify'];
const STATUS_LABEL = {
  ready: 'Ready for review', approved: 'Approved', to_verify: 'To check',
  applied: 'Applied', rejected: 'Rejected', closed: 'Closed',
};

const state = {
  tab: 'home', opps: [], actions: [], runs: [], schedule: null, syncedAt: null, inbox: null, inboxAt: null,
  filter: { study: 'open', work: 'open' }, showDone: false, loading: false, error: null,
};

/* ---------- small helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const token = () => localStorage.getItem(LS.token);
const repo = () => localStorage.getItem(LS.repo) || DEFAULT_REPO;
const todayISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };

function daysLeft(deadline) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline || '')) return null;
  const [y, m, d] = deadline.split('-').map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - t) / 864e5);
}
function fmtDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso || '')) return iso || '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
function ago(ts) {
  if (!ts) return 'never';
  const m = Math.round((Date.now() - ts) / 6e4);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  return h < 24 ? h + ' h ago' : Math.round(h / 24) + ' d ago';
}
function urgency(n) { return n == null ? 'none' : n <= 7 ? 'urgent' : n <= 21 ? 'soon' : ''; }
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2600);
}
const b64dec = b => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), c => c.charCodeAt(0)));
function b64enc(s) {
  const bytes = new TextEncoder().encode(s); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const safeUrl = u => /^https:\/\//i.test(u || '') ? u : null;

/* ---------- GitHub API ---------- */
async function gh(path, opts = {}, tok = token()) {
  const r = await fetch(`https://api.github.com/repos/${repo()}/${path}`, {
    ...opts, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) },
  });
  if (!r.ok) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; }
  return r;
}
const encPath = p => p.split('/').map(encodeURIComponent).join('/');
async function getFile(path) {
  try {
    const j = await (await gh('contents/' + encPath(path))).json();
    return { sha: j.sha, text: b64dec(j.content || '') };
  } catch (e) { if (e.status === 404) return null; throw e; }
}
async function updateJson(path, mutate, message) {
  for (let i = 0; i < 3; i++) {
    const f = await getFile(path);
    const data = mutate(f ? JSON.parse(f.text) : []);
    try {
      await gh('contents/' + encPath(path), {
        method: 'PUT',
        body: JSON.stringify({ message, content: b64enc(JSON.stringify(data, null, 2) + '\n'), ...(f ? { sha: f.sha } : {}) }),
      });
      return data;
    } catch (e) { if (![409, 422].includes(e.status) || i === 2) throw e; }
  }
}

/* ---------- data ---------- */
function parseRuns(text) {
  return (text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [ts, agent, ...rest] = l.split(' ');
    const kv = {}; let notes = '';
    const body = rest.join(' ');
    const ni = body.indexOf('notes=');
    (ni >= 0 ? body.slice(0, ni) : body).split(' ').forEach(p => { const [k, v] = p.split('='); if (v) kv[k] = v; });
    if (ni >= 0) notes = body.slice(ni + 6);
    return { ts, agent: agent || '', ...kv, notes };
  }).reverse();
}
function saveCache() {
  localStorage.setItem(LS.cache, JSON.stringify({ opps: state.opps, actions: state.actions, runs: state.runs, schedule: state.schedule, syncedAt: state.syncedAt, inbox: state.inbox, inboxAt: state.inboxAt }));
}
function loadCache() {
  try { Object.assign(state, JSON.parse(localStorage.getItem(LS.cache)) || {}); } catch { }
}
async function sync(quiet) {
  if (!token() || state.loading) return;
  state.loading = true; $('#refresh').classList.add('spin');
  try {
    const [o, a, r, s] = await Promise.all([
      getFile('tracker/opportunities.json'), getFile('tracker/actions.json'),
      getFile('tracker/runs.log'), getFile('tracker/schedule.json'),
    ]);
    state.opps = o ? JSON.parse(o.text) : [];
    state.actions = a ? JSON.parse(a.text) : [];
    state.runs = parseRuns(r?.text);
    state.schedule = s ? JSON.parse(s.text) : null;
    state.syncedAt = Date.now(); state.error = null;
    if (gToken()) await syncInbox().catch(() => { });
    saveCache();
    if (!quiet) toast('Up to date');
  } catch (e) {
    state.error = e.status === 401 ? 'Your key was refused. It may have expired: add a new one in Settings.'
      : e.status === 404 ? 'Repository not found. Check the key has access to ' + repo() + '.'
      : navigator.onLine ? 'Could not reach GitHub (' + e.message + ').' : 'You are offline. Showing what was saved last time.';
  } finally {
    state.loading = false; $('#refresh').classList.remove('spin'); render();
  }
}

/* ---------- writes ---------- */
async function setStatus(id, status, note) {
  const opp = state.opps.find(o => o.id === id); if (!opp) return;
  const before = { ...opp };
  Object.assign(opp, { status, owner_status: true, updated: todayISO() });
  if (note !== undefined) opp.owner_note = note;
  render(); closeSheet();
  try {
    await updateJson('tracker/opportunities.json', list => {
      const o = list.find(x => x.id === id);
      if (o) Object.assign(o, { status, owner_status: true, updated: todayISO() }, note !== undefined ? { owner_note: note } : {});
      return list;
    }, `owner: ${STATUS_LABEL[status].toLowerCase()} ${id}`);
    saveCache(); toast(STATUS_LABEL[status] + ' ✓');
  } catch (e) { Object.assign(opp, before); render(); toast('Not saved: ' + e.message); }
}
async function saveNote(id, note) {
  const opp = state.opps.find(o => o.id === id); if (!opp) return;
  opp.owner_note = note;
  try {
    await updateJson('tracker/opportunities.json', list => { const o = list.find(x => x.id === id); if (o) o.owner_note = note; return list; }, `owner: note on ${id}`);
    saveCache(); toast('Note saved for the agent');
  } catch (e) { toast('Not saved: ' + e.message); }
}
async function toggleAction(id, done) {
  const a = state.actions.find(x => x.id === id); if (!a) return;
  a.done = done; a.done_at = done ? todayISO() : null; render();
  try {
    await updateJson('tracker/actions.json', list => { const x = list.find(y => y.id === id); if (x) { x.done = done; x.done_at = a.done_at; } return list; }, `owner: ${done ? 'done' : 'reopened'} action ${id}`);
    saveCache(); if (done) toast('Nice, done ✓');
  } catch (e) { a.done = !done; render(); toast('Not saved: ' + e.message); }
}
async function addAction(text, due) {
  const a = { id: 'own-' + Date.now(), text, detail: '', due: due || null, related: null, done: false, done_at: null, source: 'owner', added: todayISO() };
  state.actions.push(a); render(); closeSheet();
  try {
    await updateJson('tracker/actions.json', list => (list.push(a), list), 'owner: add action');
    saveCache(); toast('Added');
  } catch (e) { state.actions = state.actions.filter(x => x !== a); render(); toast('Not saved: ' + e.message); }
}

/* ---------- markdown (drafts) ---------- */
function inline(s) {
  return esc(s)
    .replace(/\[NEEDS:([^\]]*)\]/g, '<span class="need">NEEDS:$1</span>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https:\/\/[^\s)<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
}
function markdown(src) {
  const lines = src.replace(/\r/g, '').split('\n'); const out = []; let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const body = rows.filter(r => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      out.push('<table>' + body.map((r, k) => '<tr>' + cells(r).map(c => k ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`).join('') + '</tr>').join('') + '</table>');
    } else if (/^>/.test(l)) {
      const q = []; while (i < lines.length && /^>/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''));
      out.push('<blockquote>' + q.join('\n').split(/\n\s*\n/).map(p => '<p>' + p.split('\n').map(inline).join('<br>') + '</p>').join('') + '</blockquote>');
    } else if (/^#{1,6}\s/.test(l)) { out.push(`<h3>${inline(l.replace(/^#+\s/, ''))}</h3>`); i++; }
    else if (/^\s*([-*]|\d+\.)\s/.test(l)) {
      const ordered = /^\s*\d+\./.test(l); const items = [];
      while (i < lines.length && (/^\s*([-*]|\d+\.)\s/.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        if (/^\s*([-*]|\d+\.)\s/.test(lines[i])) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s/, ''));
        else items[items.length - 1] += ' ' + lines[i].trim();
        i++;
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>` + items.map(t => `<li>${inline(t)}</li>`).join('') + `</${ordered ? 'ol' : 'ul'}>`);
    } else if (!l.trim()) i++;
    else {
      const p = []; while (i < lines.length && lines[i].trim() && !/^(\s*\||>|#|\s*([-*]|\d+\.)\s)/.test(lines[i])) p.push(lines[i++]);
      out.push('<p>' + p.map(inline).join('<br>') + '</p>');
    }
  }
  return out.join('');
}
const letterFrom = md => (md.match(/^>.*$/gm) || []).map(l => l.replace(/^>\s?/, '')).join('\n').trim();

/* ---------- rendering ---------- */
function daysBox(deadline) {
  const n = daysLeft(deadline);
  if (n == null) return `<div class="days none"><b>–</b><small>${esc(deadline || 'no date')}</small></div>`;
  if (n < 0) return `<div class="days none"><b>✕</b><small>passed</small></div>`;
  return `<div class="days ${urgency(n)}"><b>${n}</b><small>${n === 1 ? 'day' : 'days'}</small></div>`;
}
function oppCard(o) {
  return `<div class="card tap" data-opp="${esc(o.id)}"><div class="row">${daysBox(o.deadline)}
    <div class="grow"><div class="ttl clip">${esc(o.title)}</div>
    <div class="sub">${esc(o.organisation || '')}${o.country ? ' · ' + esc(o.country) : ''}</div>
    <span class="pill p-${esc(o.status)}">${esc(STATUS_LABEL[o.status] || o.status)}</span>${o.fit ? `<span class="pill p-${esc(o.fit)}">${esc(o.fit)} fit</span>` : ''}${o.gmail_draft_url ? '<span class="pill p-approved">Gmail draft</span>' : ''}
    </div></div></div>`;
}
function actionRow(a) {
  const n = daysLeft(a.due);
  const due = a.due ? `<span class="due ${a.done ? '' : urgency(n)}">${n != null && n < 0 && !a.done ? 'Overdue · ' : ''}${fmtDate(a.due)}</span>` : '';
  const rel = a.related && state.opps.find(o => o.id === a.related);
  return `<div class="card check ${a.done ? 'done' : ''}"><input type="checkbox" data-action="${esc(a.id)}" ${a.done ? 'checked' : ''} aria-label="Done">
    <div class="grow"><div class="ttl">${esc(a.text)}</div>
    ${a.detail ? `<div class="sub">${esc(a.detail)}</div>` : ''}
    <div class="sub">${due}${due && rel ? ' · ' : ''}${rel ? `<a href="#" data-opp="${esc(rel.id)}">${esc(rel.title.split('(')[0].trim())}</a>` : ''}</div></div></div>`;
}
function nextRun(entry) {
  if (!entry) return null;
  const [hh, mm] = entry.time.split(':').map(Number); // schedule times are Ghana time = UTC
  const now = new Date();
  for (let k = 0; k < 8; k++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + k, hh, mm));
    if (entry.days.includes(d.getUTCDay()) && d > now) return d;
  }
  return null;
}
function whenText(d) {
  if (!d) return '—';
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function renderSetup() {
  $('#title').textContent = 'Welcome';
  $('.tabbar').hidden = true; $('#refresh').hidden = true;
  $('#main').innerHTML = `
  <div class="hero"><img class="logo" src="icons/icon.svg" alt=""><h2>Apply</h2>
    <p class="note">Your study and work agents, in your pocket.</p></div>
  <div class="card">
    <div class="ttl">Connect your private repository</div>
    <p class="note">Your applications stay private in <b>${esc(repo())}</b>. This app needs a GitHub key to read them. The key is saved only on this phone.</p>
    <ol class="steps">
      <li>Open this in your phone's <b>browser</b> (not the GitHub app) and sign in to GitHub if asked:<br>
        <a class="btn" style="display:block;text-align:center;text-decoration:none;margin-top:8px" target="_blank" rel="noopener"
          href="https://github.com/settings/personal-access-tokens/new?name=Apply+app&description=Phone+app+for+application-agents&expires_in=366&contents=write">Create my key on GitHub</a></li>
      <li>The name, expiry and permission are already filled in. Under <b>Repository access</b>, tap <b>Only select repositories</b> and choose <b>application-agents</b>.</li>
      <li>Scroll down, tap <b>Generate token</b> (GitHub may ask for your password or a code first), then tap the copy icon next to the key.</li>
      <li>Come back here and paste it below.</li>
    </ol>
    <details class="note" style="margin:8px 0"><summary><b>Didn't work? Use the simpler key</b></summary>
      <p>Open <a target="_blank" rel="noopener" href="https://github.com/settings/tokens/new?scopes=repo&description=Apply+app">GitHub → classic token (pre-filled)</a>, set <b>Expiration</b> to 1 year, scroll down, tap <b>Generate token</b>, copy it and paste it below. It's simpler but can reach all your repositories, so keep it private.</p>
      <p>GitHub only shows a key once. If you lost it, just make a new one.</p>
    </details>
    <label class="field" for="tok">GitHub key</label>
    <input class="inp" id="tok" type="password" autocomplete="off" placeholder="github_pat_… or ghp_…" autocapitalize="off" autocorrect="off" spellcheck="false">
    <div id="setup-msg"></div>
    <div class="btns"><button class="btn full" id="connect">Connect</button></div>
  </div>`;
  $('#connect').onclick = async () => {
    const t = $('#tok').value.trim(); const msg = $('#setup-msg');
    if (!t) return;
    $('#connect').disabled = true; msg.innerHTML = '<p class="note">Checking…</p>';
    try {
      await gh('contents/tracker', {}, t);
      localStorage.setItem(LS.token, t);
      $('.tabbar').hidden = false; $('#refresh').hidden = false;
      state.tab = 'home'; await sync(true);
    } catch (e) {
      msg.innerHTML = `<div class="warnbox">${e.status === 401 ? 'GitHub refused that key. Copy it again carefully.' : e.status === 404 ? 'The key works but can\'t see application-agents. Check step 3.' : 'Could not reach GitHub. Are you online?'}</div>`;
      $('#connect').disabled = false;
    }
  };
}

function renderHome() {
  const open = state.opps.filter(o => OPEN.includes(o.status));
  const ready = state.opps.filter(o => o.status === 'ready');
  const soon = open.filter(o => { const n = daysLeft(o.deadline); return n != null && n >= 0 && n <= 45; });
  const acts = state.actions.filter(a => !a.done);
  const applied = state.opps.filter(o => o.status === 'applied');
  const h = new Date().getHours();
  const hello = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';

  const urgentActs = acts.filter(a => a.due).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 3);
  const upcoming = open.filter(o => { const n = daysLeft(o.deadline); return n != null && n >= 0; }).sort((a, b) => a.deadline.localeCompare(b.deadline)).slice(0, 5);

  const sched = state.schedule?.agents || [];
  const agentCard = key => {
    const entry = sched.find(s => s.agent === key);
    const last = state.runs.find(r => r.agent.toLowerCase().startsWith(key) || r.agent.startsWith('setup'));
    const found = state.opps.filter(o => o.agent === key);
    return `<div class="card"><div class="row"><div class="grow">
      <div class="ttl">${key === 'study' ? '🎓 Study agent' : '💼 Work agent'}</div>
      <div class="sub">${found.length} looked at · ${found.filter(o => OPEN.includes(o.status)).length} open</div>
      <div class="sub">Last run: ${last ? fmtDate(last.ts) : '—'} · Next: ${whenText(nextRun(entry))}</div></div></div></div>`;
  };
  const missingConn = state.runs.slice(0, 4).some(r => /connector missing/i.test(r.notes));

  $('#main').innerHTML = `
    <p class="hello">${hello}, <b>Samuel</b>. ${ready.length ? `You have <b>${ready.length}</b> application${ready.length > 1 ? 's' : ''} ready to review.` : 'Nothing waiting for review right now.'}</p>
    ${state.error ? `<div class="warnbox">${esc(state.error)}</div>` : ''}
    ${missingConn ? '<div class="warnbox">A recent run could not create Gmail drafts because the scheduled task has no Gmail connector. Emails are in the draft files instead.</div>' : ''}
    <div class="stats">
      <button class="stat hot" data-go="study:ready"><b>${ready.length}</b><span>Ready to review</span></button>
      <button class="stat ${soon.length ? 'alert' : ''}" data-go="study:open"><b>${soon.length}</b><span>Deadlines in 6 weeks</span></button>
      <button class="stat ${acts.length ? 'alert' : ''}" data-go="actions"><b>${acts.length}</b><span>Your actions</span></button>
      <button class="stat" data-go="study:applied"><b>${applied.length}</b><span>Applied</span></button>
    </div>
    ${urgentActs.length ? `<h2 class="section">Do next</h2>${urgentActs.map(actionRow).join('')}` : ''}
    ${inboxSection()}
    <h2 class="section">Upcoming deadlines</h2>
    ${upcoming.length ? upcoming.map(oppCard).join('') : '<div class="card note">No open deadlines yet.</div>'}
    <h2 class="section">Your agents</h2>
    ${agentCard('study')}${agentCard('work')}
    <p class="note" style="text-align:center">Synced ${ago(state.syncedAt)} · agents never send anything without you</p>`;
}

function renderList(agent) {
  const all = state.opps.filter(o => o.agent === agent);
  const groups = [
    ['open', 'Open', o => OPEN.includes(o.status)], ['ready', 'Ready', o => o.status === 'ready'],
    ['approved', 'Approved', o => o.status === 'approved'], ['to_verify', 'To check', o => o.status === 'to_verify'],
    ['applied', 'Applied', o => o.status === 'applied'], ['archive', 'Rejected & closed', o => ['rejected', 'closed'].includes(o.status)],
  ];
  const f = state.filter[agent]; const g = groups.find(x => x[0] === f) || groups[0];
  const items = all.filter(g[2]).sort((a, b) => (a.deadline || '9').localeCompare(b.deadline || '9'));
  $('#main').innerHTML = `
    <div class="chips">${groups.map(([k, label, fn]) => `<button class="chip ${k === f ? 'on' : ''}" data-filter="${agent}:${k}">${label}<em>${all.filter(fn).length}</em></button>`).join('')}</div>
    ${items.length ? items.map(oppCard).join('') : `<div class="empty"><b>${agent === 'study' ? '🎓' : '💼'}</b>Nothing here yet. The ${agent} agent adds new finds on each run.</div>`}`;
}

function renderActions() {
  const open = state.actions.filter(a => !a.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  const done = state.actions.filter(a => a.done);
  const missing = {};
  state.opps.filter(o => OPEN.includes(o.status)).forEach(o => (o.missing || []).forEach(m => { (missing[m] ||= []).push(o); }));
  $('#main').innerHTML = `
    ${open.length ? open.map(actionRow).join('') : '<div class="empty"><b>🎉</b>All caught up.</div>'}
    <div class="btns"><button class="btn secondary full" id="add-action">+ Add my own action</button></div>
    ${Object.keys(missing).length ? `<h2 class="section">Documents still missing</h2><div class="card">${Object.entries(missing).map(([m, os]) =>
      `<div class="run"><span>${esc(m)}</span><span class="note">${os.length} application${os.length > 1 ? 's' : ''}</span></div>`).join('')}</div>` : ''}
    ${done.length ? `<h2 class="section"><a href="#" id="toggle-done">${state.showDone ? 'Hide' : 'Show'} done (${done.length})</a></h2>${state.showDone ? done.map(actionRow).join('') : ''}` : ''}`;
  $('#add-action').onclick = () => openSheet(`<h2>New action</h2>
    <label class="field" for="na-text">What do you need to do?</label><input class="inp" id="na-text">
    <label class="field" for="na-due">Due (optional)</label><input class="inp" id="na-due" type="date">
    <div class="btns"><button class="btn full" id="na-save">Add</button></div>`, () => {
    $('#na-save').onclick = () => { const t = $('#na-text').value.trim(); if (t) addAction(t, $('#na-due').value); };
    $('#na-text').focus();
  });
  const td = $('#toggle-done'); if (td) td.onclick = e => { e.preventDefault(); state.showDone = !state.showDone; render(); };
}

function renderSettings() {
  const theme = localStorage.getItem(LS.theme) || 'auto';
  $('#main').innerHTML = `
    <div class="card"><div class="ttl">Connection</div>
      <dl class="kv"><dt>Repository</dt><dd>${esc(repo())}</dd><dt>Last sync</dt><dd>${ago(state.syncedAt)}</dd><dt>Status</dt><dd>${state.error ? esc(state.error) : 'Connected ✓'}</dd></dl>
      <div class="btns"><button class="btn secondary" id="s-sync">Sync now</button><button class="btn ghost" id="s-key">Replace key</button></div></div>
    <div class="card"><div class="ttl">Gmail</div>
      <dl class="kv"><dt>Status</dt><dd>${gToken() ? 'Connected ✓ (renews with one tap after an hour)' : localStorage.getItem(LS.gclient) ? 'Not connected right now' : 'Not set up yet'}</dd></dl>
      <label class="field" for="s-gcid">Google client ID</label>
      <input class="inp" id="s-gcid" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="…apps.googleusercontent.com" value="${esc(localStorage.getItem(LS.gclient) || '')}">
      <div class="btns">${gToken() ? '<button class="btn ghost" id="s-gout">Disconnect</button><button class="btn secondary" id="s-gsync">Check mail</button>' : '<button class="btn full" id="s-gin">Connect Gmail</button>'}</div>
      <details class="note" style="margin-top:12px"><summary><b>How to set up (once, about 10 minutes, easier on a computer)</b></summary>
        <ol class="steps">
          <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud → New project</a>, signed in with the Gmail you apply from. Name it <b>Apply</b> and tap <b>Create</b>.</li>
          <li>Open <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noopener">Gmail API</a> (project Apply selected) and tap <b>Enable</b>.</li>
          <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noopener">Google Auth Platform</a> → <b>Get started</b>. App name <b>Apply</b>, your email as support email, Audience <b>External</b>, your email as contact, agree, <b>Create</b>.</li>
          <li>Go to <a href="https://console.cloud.google.com/auth/audience" target="_blank" rel="noopener">Audience</a> → <b>Test users</b> → <b>Add users</b> → add your own Gmail address → <b>Save</b>. Leave the app in <b>Testing</b>.</li>
          <li>Go to <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener">Clients</a> → <b>Create client</b> → type <b>Web application</b>, name <b>Apply</b>.<br>
            Authorised JavaScript origins: <code>https://sam202301.github.io</code><br>
            Authorised redirect URIs: <code>${esc(APP_URL())}</code><br>Tap <b>Create</b>.</li>
          <li>Copy the <b>Client ID</b> (ends in <code>.apps.googleusercontent.com</code>), paste it above, and tap <b>Connect Gmail</b>.</li>
          <li>Google will say <i>"Google hasn't verified this app"</i>. That's expected, because it's your own private app: tap <b>Continue</b>, then allow access.</li>
        </ol>
        <p>The app asks only to read your mail and to write and send emails. The connection stays on this phone; nothing goes to Claude or anyone else.</p>
      </details></div>
    <div class="card"><div class="ttl">Appearance</div>
      <label class="field" for="s-theme">Theme</label>
      <select class="inp" id="s-theme">${['auto', 'light', 'dark'].map(t => `<option ${t === theme ? 'selected' : ''} value="${t}">${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select></div>
    <div class="card"><div class="ttl">How it works</div>
      <p class="note">The study agent runs on Mondays and Thursdays and the work agent on Tuesdays and Fridays. They search, check each result on the official page, and prepare letters. <b>Nothing is ever sent or submitted without you.</b> Approve, reject or mark items as applied here, and the agents respect your decision on their next run. Leave a note on an item to tell the agent what to change.</p></div>
    <div class="card"><div class="ttl">App</div>
      <dl class="kv"><dt>Version</dt><dd>${APP_VERSION}</dd></dl>
      <div class="btns"><button class="btn ghost" id="s-upd">Check for update</button><button class="btn danger" id="s-forget">Forget this phone</button></div></div>`;
  $('#s-sync').onclick = () => sync();
  const saveCid = () => { const v = $('#s-gcid').value.trim(); if (v) localStorage.setItem(LS.gclient, v); else localStorage.removeItem(LS.gclient); return v; };
  $('#s-gcid').onchange = saveCid;
  const gin = $('#s-gin'); if (gin) gin.onclick = () => { if (!saveCid()) return toast('Paste your Google client ID first'); gConnect(); };
  const gout = $('#s-gout'); if (gout) gout.onclick = () => { localStorage.removeItem(LS.gtoken); state.inbox = null; saveCache(); render(); toast('Gmail disconnected'); };
  const gs = $('#s-gsync'); if (gs) gs.onclick = () => syncInbox().then(() => { saveCache(); toast('Mail checked'); }, e => toast('Could not check mail: ' + e.message));
  $('#s-key').onclick = () => { localStorage.removeItem(LS.token); render(); };
  $('#s-theme').onchange = e => { localStorage.setItem(LS.theme, e.target.value); applyTheme(); };
  $('#s-upd').onclick = () => checkUpdate(true);
  $('#s-forget').onclick = () => {
    if (!confirm('Remove the key and all saved data from this phone? Your repository is not affected.')) return;
    Object.values(LS).forEach(k => localStorage.removeItem(k));
    Object.assign(state, { opps: [], actions: [], runs: [], schedule: null, syncedAt: null }); render();
  };
}

function render() {
  if (!token()) return renderSetup();
  $('.tabbar').hidden = false; $('#refresh').hidden = false;
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
  const open = state.actions.filter(a => !a.done).length; const badge = $('#actions-badge');
  badge.hidden = !open; badge.textContent = open;
  $('#title').textContent = { home: 'Home', study: 'Study', work: 'Work', actions: 'Your actions', settings: 'Settings' }[state.tab];
  ({ home: renderHome, study: () => renderList('study'), work: () => renderList('work'), actions: renderActions, settings: renderSettings })[state.tab]();
}

/* ---------- detail sheet ---------- */
function openSheet(html, after) {
  $('#sheet-body').innerHTML = html; $('#sheet').hidden = false;
  document.body.style.overflow = 'hidden'; after && after();
}
function closeSheet() { $('#sheet').hidden = true; document.body.style.overflow = ''; }

function openOpp(id) {
  const o = state.opps.find(x => x.id === id); if (!o) return;
  const n = daysLeft(o.deadline);
  const links = [['Official page', o.official_url], ['Apply here', o.apply_url !== o.official_url ? o.apply_url : null], ['Open Gmail draft', o.gmail_draft_url]]
    .filter(([, u]) => safeUrl(u)).map(([t, u]) => `<a class="btn secondary" href="${esc(u)}" target="_blank" rel="noopener" style="display:block;text-align:center;text-decoration:none">${t}</a>`).join('');
  const em = o.email && /@/.test(o.email.to || '') ? o.email : null;
  const q = encodeURIComponent;
  const emailBlock = em ? `<div class="card" style="background:var(--bg);box-shadow:none;margin-top:12px">
      <div class="ttl">Email application</div>
      <div class="sub">To ${esc(em.to)} · “${esc(em.subject)}”. Nothing is sent until you press Send.</div>
      <div class="btns" style="grid-template-columns:1fr">
        <button class="btn" id="compose-btn">${o.sent_at ? 'Send again with Gmail' : 'Review &amp; send with Gmail'}</button>
        ${o.sent_at ? `<div class="okbox">Sent from the app on ${fmtDate(o.sent_at)}.</div>` : ''}
        <a class="btn secondary" style="text-align:center;text-decoration:none" href="googlegmail://co?to=${q(em.to)}&subject=${q(em.subject)}&body=${q(em.body)}">Open in Gmail app instead</a>
        <a class="btn ghost" style="text-align:center;text-decoration:none" target="_blank" rel="noopener" href="https://mail.google.com/mail/?view=cm&fs=1&to=${q(em.to)}&su=${q(em.subject)}&body=${q(em.body)}">Open Gmail in browser</a>
        ${em.attachment ? `<button class="btn ghost" id="get-cv">Save CV to attach</button>` : ''}
      </div></div>` : '';
  const btn = (s, label, cls = '') => `<button class="btn ${cls}" data-set="${s}">${label}</button>`;
  const actions = {
    ready: btn('approved', 'Approve') + btn('rejected', 'Reject', 'danger') + btn('applied', 'I applied', 'secondary full'),
    to_verify: btn('approved', 'Approve') + btn('rejected', 'Reject', 'danger'),
    approved: btn('applied', 'I applied') + btn('ready', 'Undo approval', 'ghost'),
    applied: btn('approved', 'Not applied yet', 'ghost full'),
    rejected: btn('ready', 'Restore', 'ghost full'),
    closed: '',
  }[o.status] || '';
  openSheet(`
    <h2>${esc(o.title)}</h2>
    <span class="pill p-${esc(o.status)}">${esc(STATUS_LABEL[o.status] || o.status)}</span>${o.fit ? `<span class="pill p-${esc(o.fit)}">${esc(o.fit)} fit</span>` : ''}
    <dl class="kv">
      <dt>Organisation</dt><dd>${esc(o.organisation)}</dd>
      <dt>Where</dt><dd>${esc(o.country)}</dd>
      <dt>${o.agent === 'work' ? 'Pay' : 'Funding'}</dt><dd>${esc(o.funding_or_pay)}</dd>
      <dt>Deadline</dt><dd>${fmtDate(o.deadline)}${n != null && n >= 0 ? ` · <b class="due ${urgency(n)}">${n} days left</b>` : ''}</dd>
      <dt>How</dt><dd>${esc({ portal: 'Online portal (you submit)', email: 'By email (you press Send)', platform: 'Sign up on platform (you)' }[o.apply_method] || o.apply_method)}</dd>
    </dl>
    <div class="${o.status === 'rejected' || o.status === 'closed' ? 'warnbox' : 'okbox'}">${esc(o.reason)}</div>
    ${(o.missing || []).length ? `<div class="ttl" style="margin-top:12px">Still missing</div><ul class="steps">${o.missing.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
    ${actions ? `<div class="btns">${actions}</div>` : ''}
    ${emailBlock}
    ${links ? `<div class="btns" style="grid-template-columns:1fr">${links}</div>` : ''}
    <label class="field" for="o-note">Note for the agent (e.g. "make the letter shorter")</label>
    <textarea class="inp" id="o-note">${esc(o.owner_note || '')}</textarea>
    <div class="btns"><button class="btn ghost full" id="o-save-note">Save note</button></div>
    ${o.draft ? '<div id="draft" class="md"><p class="note">Loading draft…</p></div>' : ''}`, async () => {
    document.querySelectorAll('[data-set]').forEach(b => b.onclick = () => setStatus(o.id, b.dataset.set, $('#o-note').value.trim() || undefined));
    $('#o-save-note').onclick = () => saveNote(o.id, $('#o-note').value.trim());
    const cvBtn = $('#get-cv'); if (cvBtn) cvBtn.onclick = () => saveAttachment(em.attachment, cvBtn);
    const cmp = $('#compose-btn'); if (cmp) cmp.onclick = () => openCompose(o);
    if (!o.draft) return;
    const box = $('#draft'); const key = 'apply.draft.' + o.draft;
    let md = null;
    try { md = (await getFile(o.draft))?.text; if (md) localStorage.setItem(key, md); }
    catch { md = localStorage.getItem(key); }
    if (!box.isConnected) return;
    if (!md) { box.innerHTML = '<p class="note">Draft not available offline.</p>'; return; }
    const letter = letterFrom(md);
    box.innerHTML = `<h3 style="margin-top:22px">Prepared application ${letter ? '<button class="copy" id="copy-letter">Copy letter</button>' : ''}</h3>` + markdown(md.replace(/^# .*\n/, ''));
    const cb = $('#copy-letter');
    if (cb) cb.onclick = () => navigator.clipboard.writeText(letter).then(() => toast('Letter copied'), () => toast('Copy failed'));
  });
}

/* The CV lives in the private repo; fetch it and hand it to the phone's share
   sheet (Save to Files, or share straight into Gmail) so it can be attached. */
async function saveAttachment(path, button) {
  button.disabled = true; button.textContent = 'Getting file…';
  try {
    const j = await (await gh('contents/' + encPath(path))).json();
    const bytes = Uint8Array.from(atob(j.content.replace(/\s/g, '')), c => c.charCodeAt(0));
    const name = path.split('/').pop();
    const file = new File([bytes], name, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
    else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
  } catch (e) { if (e.name !== 'AbortError') toast('Could not get the file: ' + e.message); }
  button.disabled = false; button.textContent = 'Save CV to attach';
}

/* ---------- Gmail (the owner's own Google client ID, set in Settings) ----------
   Uses Google's redirect sign-in (works inside a home-screen app, where pop-ups
   don't). Access lasts about an hour; after that one tap reconnects. Nothing
   is sent without the owner tapping Send and confirming. */
const G_SCOPES = 'https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.readonly';
const APP_URL = () => new URL('./', location.href).href;
function gToken() {
  try { const t = JSON.parse(localStorage.getItem(LS.gtoken)); return t && t.exp > Date.now() + 60e3 ? t.token : null; } catch { return null; }
}
function gConnect(back) {
  const cid = (localStorage.getItem(LS.gclient) || '').trim();
  if (!cid) { closeSheet(); state.tab = 'settings'; render(); return toast('First add your Google client ID (see "How to set up")'); }
  const st = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(LS.gstate, JSON.stringify({ st, tab: state.tab, ...(back || {}) }));
  location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: cid, redirect_uri: APP_URL(), response_type: 'token', scope: G_SCOPES, state: st, include_granted_scopes: 'true',
  });
}
function gHandleRedirect() {
  if (!/(access_token|error)=/.test(location.hash)) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(LS.gstate)) || {}; } catch { }
  localStorage.removeItem(LS.gstate);
  if (saved.tab) state.tab = saved.tab;
  if (p.get('error')) { setTimeout(() => toast('Gmail not connected (' + p.get('error') + ')'), 300); return null; }
  if (!saved.st || p.get('state') !== saved.st) { setTimeout(() => toast('Gmail sign-in check failed. Please try again.'), 300); return null; }
  localStorage.setItem(LS.gtoken, JSON.stringify({ token: p.get('access_token'), exp: Date.now() + (+p.get('expires_in') || 3600) * 1000 }));
  setTimeout(() => toast('Gmail connected ✓'), 300);
  return saved;
}
async function gm(path, opts = {}) {
  const t = gToken();
  if (!t) { const e = new Error('Gmail is not connected'); e.status = 401; throw e; }
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
    ...opts, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (r.status === 401) localStorage.removeItem(LS.gtoken);
  if (!r.ok) { const e = new Error('Gmail ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
const b64url = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function bytesB64(bytes) { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); }
function buildMime({ to, subject, body, file }) {
  const wrap = x => x.replace(/.{76}/g, '$&\r\n');
  const head = [`To: ${to.replace(/[\r\n]/g, '')}`, `Subject: =?UTF-8?B?${b64enc(subject.replace(/[\r\n]/g, ' '))}?=`, 'MIME-Version: 1.0'];
  const text = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64enc(body))];
  let lines;
  if (!file) lines = [...head, ...text];
  else {
    const bnd = 'apply' + Date.now().toString(36);
    lines = [...head, `Content-Type: multipart/mixed; boundary="${bnd}"`, '', `--${bnd}`, ...text, `--${bnd}`,
      `Content-Type: application/pdf; name="${file.name}"`, `Content-Disposition: attachment; filename="${file.name}"`,
      'Content-Transfer-Encoding: base64', '', wrap(bytesB64(file.bytes)), `--${bnd}--`];
  }
  return b64url(b64enc(lines.join('\r\n')));
}
async function repoBytes(path) {
  const j = await (await gh('contents/' + encPath(path))).json();
  return { name: path.split('/').pop(), bytes: Uint8Array.from(atob(j.content.replace(/\s/g, '')), c => c.charCodeAt(0)) };
}

function openCompose(o) {
  const em = o.email;
  if (!gToken()) {
    return openSheet(`<h2>Connect Gmail</h2>
      <p class="note">To send from the app, Apply needs to connect to your Gmail. Google will ask you to sign in and allow it. This lasts about an hour, then one tap reconnects.</p>
      <div class="btns"><button class="btn full" id="g-go">Connect Gmail</button></div>`, () => { $('#g-go').onclick = () => gConnect({ compose: o.id }); });
  }
  openSheet(`<h2>Review email</h2>
    <label class="field" for="c-to">To</label><input class="inp" id="c-to" type="email" value="${esc(em.to)}">
    <label class="field" for="c-sub">Subject</label><input class="inp" id="c-sub" value="${esc(em.subject)}">
    <label class="field" for="c-body">Message</label><textarea class="inp" id="c-body" style="min-height:260px">${esc(em.body)}</textarea>
    ${/\[NEEDS:/.test(em.body) ? '<div class="warnbox">This message still has <b>[NEEDS: …]</b> gaps. Fill them in before sending.</div>' : ''}
    ${em.attachment ? `<label class="check" style="margin-top:12px"><input type="checkbox" id="c-att" checked><span class="grow">📎 Attach <b>${esc(em.attachment.split('/').pop())}</b></span></label>` : ''}
    <div class="btns"><button class="btn" id="c-send">Send now</button><button class="btn secondary" id="c-draft">Save to Gmail Drafts</button></div>
    <p class="note">Sent from your own Gmail. A copy appears in your Sent folder.</p>`, () => {
    const go = async kind => {
      const to = $('#c-to').value.trim(), subject = $('#c-sub').value.trim(), body = $('#c-body').value;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return toast('Check the email address');
      if (kind === 'send' && /\[NEEDS:/.test(body) && !confirm('The message still has [NEEDS: …] gaps. Send anyway?')) return;
      if (kind === 'send' && !confirm(`Send this email to ${to} now?`)) return;
      document.querySelectorAll('#c-send,#c-draft').forEach(b => b.disabled = true);
      toast(kind === 'send' ? 'Sending…' : 'Saving…');
      try {
        const file = $('#c-att')?.checked ? await repoBytes(em.attachment) : null;
        const raw = buildMime({ to, subject, body, file });
        if (kind === 'send') {
          const m = await gm('messages/send', { method: 'POST', body: JSON.stringify({ raw }) });
          closeSheet(); toast('Sent ✓');
          await markSent(o.id, m.id);
        } else {
          const d = await gm('drafts', { method: 'POST', body: JSON.stringify({ message: { raw } }) });
          closeSheet(); toast('Saved in Gmail Drafts ✓');
          await updateJson('tracker/opportunities.json', l => { const x = l.find(y => y.id === o.id); if (x) x.gmail_draft_url = 'https://mail.google.com/mail/u/0/#drafts?compose=' + d.message.id; return l; }, `owner: saved Gmail draft for ${o.id}`).catch(() => { });
        }
      } catch (e) {
        document.querySelectorAll('#c-send,#c-draft').forEach(b => b.disabled = false);
        if (e.status === 401) { toast('Gmail connection expired'); gConnect({ compose: o.id }); }
        else toast('Not sent: ' + e.message);
      }
    };
    $('#c-send').onclick = () => go('send');
    $('#c-draft').onclick = () => go('draft');
  });
}
async function markSent(id, msgId) {
  const opp = state.opps.find(x => x.id === id);
  const patch = { status: 'applied', owner_status: true, sent_at: todayISO(), gmail_message_id: msgId, updated: todayISO() };
  if (opp) Object.assign(opp, patch);
  render();
  try { await updateJson('tracker/opportunities.json', l => { const x = l.find(y => y.id === id); if (x) Object.assign(x, patch); return l; }, `owner: emailed application ${id}`); saveCache(); }
  catch (e) { toast('Sent, but the tracker was not updated: ' + e.message); }
}

/* Inbox: recent mail from the organisations being applied to, plus anything
   that looks like an admissions, scholarship or job reply. */
function orgDomains() {
  const out = new Set();
  for (const o of state.opps) {
    if (['rejected', 'closed'].includes(o.status)) continue;
    const add = h => { if (!h) return; const p = h.toLowerCase().replace(/^www\./, '').split('.'); const two = /^(ac|co|gov|org|edu)$/.test(p[p.length - 2]); out.add(p.slice(two ? -3 : -2).join('.')); };
    if (o.email?.to) add(o.email.to.split('@')[1]);
    try { if (o.official_url) add(new URL(o.official_url).hostname); } catch { }
  }
  ['jobs.workable.com', 'opentrain.ai', 'talent.com', 'google.com', 'github.com'].forEach(d => out.delete(d.split('.').slice(-2).join('.')));
  return [...out].slice(0, 25);
}
async function syncInbox() {
  const doms = orgDomains();
  const words = 'subject:(scholarship OR admission OR admissions OR erasmus OR studentship OR interview OR offer OR "your application" OR applicant OR stipendium)';
  const q = `newer_than:60d -from:me -category:promotions (${doms.length ? `{${doms.map(d => 'from:' + d).join(' ')}} OR ` : ''}${words})`;
  const list = await gm('messages?maxResults=12&q=' + encodeURIComponent(q));
  const msgs = await Promise.all((list.messages || []).map(m =>
    gm(`messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)));
  state.inbox = msgs.map(m => {
    const h = n => (m.payload.headers.find(x => x.name.toLowerCase() === n) || {}).value || '';
    return { id: m.id, thread: m.threadId, from: h('from').replace(/<.*>/, '').replace(/"/g, '').trim() || h('from'), subject: h('subject'), date: +m.internalDate, snippet: m.snippet, unread: (m.labelIds || []).includes('UNREAD') };
  });
  state.inboxAt = Date.now();
}
function mailRow(m) {
  return `<a class="card tap" style="display:block;text-decoration:none;color:inherit" target="_blank" rel="noopener" href="https://mail.google.com/mail/u/0/#all/${esc(m.thread)}">
    <div class="row"><div class="grow"><div class="ttl clip" style="${m.unread ? '' : 'font-weight:500'}">${m.unread ? '● ' : ''}${esc(m.subject || '(no subject)')}</div>
    <div class="sub">${esc(m.from)} · ${new Date(m.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</div>
    <div class="sub clip">${esc(m.snippet).replace(/&amp;#39;/g, "'")}</div></div></div></a>`;
}
function inboxSection() {
  if (!localStorage.getItem(LS.gclient)) return '';
  if (!gToken()) return `<h2 class="section">Gmail updates</h2><div class="card"><div class="row"><div class="grow"><div class="ttl">Gmail not connected</div><div class="sub">${state.inbox ? 'Showing what was saved last time. ' : ''}Reconnect to check for replies.</div></div><button class="btn secondary" style="width:auto" data-gconnect>Connect</button></div></div>${(state.inbox || []).slice(0, 3).map(mailRow).join('')}`;
  const items = state.inbox || [];
  return `<h2 class="section">Gmail updates</h2>${items.length ? items.slice(0, 5).map(mailRow).join('') : '<div class="card note">No replies from universities, funders or employers in the last 60 days yet.</div>'}`;
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  if (e.target.closest('[data-gconnect]')) return gConnect();
  const t = e.target.closest('[data-tab],[data-opp],[data-filter],[data-go],[data-close]');
  if (!t) return;
  if (t.dataset.close !== undefined) return closeSheet();
  if (t.dataset.opp) { e.preventDefault(); return openOpp(t.dataset.opp); }
  if (t.dataset.tab) { state.tab = t.dataset.tab; render(); return scrollTo(0, 0); }
  if (t.dataset.filter) { const [a, f] = t.dataset.filter.split(':'); state.filter[a] = f; return render(); }
  if (t.dataset.go) {
    const [tab, f] = t.dataset.go.split(':'); state.tab = tab;
    if (f) state.filter[tab] = f;
    render(); scrollTo(0, 0);
  }
});
document.addEventListener('change', e => {
  if (e.target.dataset.action) toggleAction(e.target.dataset.action, e.target.checked);
});
$('#refresh').onclick = () => sync();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (Date.now() - (state.syncedAt || 0) > 5 * 6e4) sync(true);
    checkUpdate();
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

function applyTheme() {
  const t = localStorage.getItem(LS.theme) || 'auto';
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = t;
}

/* ---------- updates (same idea as Habits) ---------- */
async function checkUpdate(manual) {
  try {
    const v = await (await fetch('version.json', { cache: 'no-store' })).json();
    if (v.version && v.version !== APP_VERSION) {
      const b = $('#banner');
      b.innerHTML = `<span><b>Update available</b> · ${esc(v.notes || '')}</span><button id="do-upd">Install update</button>`;
      b.hidden = false;
      $('#do-upd').onclick = async () => {
        const reg = await navigator.serviceWorker?.getRegistration();
        if (reg) await reg.update().catch(() => { });
        location.reload();
      };
    } else if (manual) toast('You have the latest version');
  } catch { if (manual) toast('Could not check (offline?)'); }
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { });
  // Reload only when a new version replaces a running one, not on first install.
  const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
}

applyTheme();
loadCache();
const gBack = gHandleRedirect();
render();
if (gBack?.compose && token()) { const o = state.opps.find(x => x.id === gBack.compose); if (o) openCompose(o); }
if (token()) sync(true);
checkUpdate();
