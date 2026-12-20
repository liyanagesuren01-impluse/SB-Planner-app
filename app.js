'use strict';
// SB Planner phone app: tasks, budget summary and staff ratios.
// Every rule about who sees or changes what is checked by the database; what is hidden here is only for tidiness.
const C = window.APP_CONFIG || {}, KEY = 'sb-app-session:' + C.url.replace(/^https?:\/\//, '').split('.')[0], VIEWK = 'sb-app-view';
const $ = s => document.querySelector(s), esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ---------- Dates (always Sri Lankan) ----------
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
const utc = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const addDays = (s, n) => new Date(utc(s) + n * 864e5).toISOString().slice(0, 10), left = s => Math.round((utc(s) - utc(today())) / 864e5);
const nice = s => s ? `${+s.slice(8, 10)} ${MON[+s.slice(5, 7) - 1]}` : '', ml = m => MON[+m.slice(5) - 1];
const when = ts => new Date(ts).toLocaleString('en-GB', { timeZone: 'Asia/Colombo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const ymOff = n => { const t = today(), d = new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };

// ---------- Login and database ----------
const Auth = {
  get() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return this.mem || null; } },
  set(s) { this.mem = s; try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch (e) { /* kept in memory */ } },
  async token(grant, body) {
    const r = await fetch(`${C.url}/auth/v1/token?grant_type=${grant}`, { method: 'POST', headers: { apikey: C.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error_code === 'invalid_credentials' || /invalid login/i.test(j.msg || j.error_description || '') ? 'Wrong login name or password.' : j.msg || j.error_description || 'Could not sign in.'); e.refused = r.status >= 400 && r.status < 500; throw e; }
    this.set({ at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
  },
  fresh() { // one refresh at a time
    const s = this.get(); if (!s || Date.now() < s.exp - 60000) return Promise.resolve();
    return this.busy || (this.busy = this.token('refresh_token', { refresh_token: s.rt }).finally(() => { this.busy = null; }));
  }
};
async function api(path, o = {}) {
  let r;
  try { await Auth.fresh(); const s = Auth.get(); if (!s) throw Object.assign(new Error('Please sign in again.'), { refused: true });
    r = await fetch(C.url + path, { ...o, headers: { apikey: C.key, Authorization: 'Bearer ' + s.at, ...(o.raw ? {} : { 'Content-Type': 'application/json' }), ...(o.headers || {}) } });
  } catch (e) { if (e.refused) { signOut(); throw new Error('Please sign in again.'); } throw new Error('No connection. Check your internet and try again.'); }
  if (r.status === 401) { signOut(); throw new Error('Please sign in again.'); }
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { /* not JSON */ }
  if (!r.ok) throw new Error((j && (j.message || j.msg)) || `Something went wrong (${r.status}).`);
  return j;
}
const get = p => api('/rest/v1/' + p), rpc = (f, a) => api('/rest/v1/rpc/' + f, { method: 'POST', body: JSON.stringify(a || {}) });
function signOut() { const s = Auth.get(); if (s) fetch(`${C.url}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: C.key, Authorization: 'Bearer ' + s.at } }).catch(() => {}); Auth.set(null); D = null; S.view = 'tasks'; if (dlg.open) dlg.close(); render(); }

// ---------- State ----------
let D = null; // what the database sent
const S = { view: 'tasks', by: 'due', rg: '', un: '', pct: false, fig: 'bud', rb: 'i', eb: 'u', red: false, d: null, err: '', off: false };
try { const v = JSON.parse(localStorage.getItem(VIEWK) || '{}'); ['by', 'eb', 'fig', 'rb'].forEach(k => { if (v[k]) S[k] = v[k]; }); } catch (e) { /* first use */ }
async function load() {
  const me = (await rpc('app_me'))[0] || null;
  if (!me) { D = { me: null }; S.off = false; return render(); }
  const office = !['bm', 'rm'].includes(me.role), m0 = ymOff(-2), m1 = ymOff(3), done = addDays(today(), -60);
  const [tasks, logs, files, units, figs, effs, weeks, rms, st, people, bps] = await Promise.all([
    get(`tm_tasks?select=*&or=(status.neq.completed,completed_at.gte.${done})&order=due_date.asc,created_at.asc`), get('tm_log?select=*&kind=in.(remark,blocked,return,submit,approve,reported)&order=id.desc').then(l => l.reverse()), get('tm_files?select=*&order=created_at.asc'),
    get('app_units?select=*&order=sort.asc'), get(`app_fig?select=*&ym=gte.${m0}&ym=lte.${m1}`), get(`app_eff?select=*&ym=eq.${ymOff(-1)}`), get(`app_week?select=*&ym=eq.${ymOff(0)}&order=from_day.asc`), get(`app_rm?select=*&ym=eq.${ymOff(-1)}`), get('app_state?select=at'), office ? rpc('tm_people') : [], rpc('tm_bpeople_list')]);
  const F = {}; figs.forEach(f => { F[`${f.scope}|${f.ym}|${f.kind}`] = f.lines; });
  tasks.forEach(t => { const u = units.find(x => x.id === t.branch_id); if (u && t.branch_name && t.branch_name !== u.name) { t.title = t.title.split(t.branch_name).join(u.name); t.branch_name = u.name; } }); // a renamed branch: old titles show its present name
  D = { me, tasks, logs, files, units, F, effs, weeks, rms, at: st[0] && st[0].at, people, bps, regions: [...new Map(units.map(u => [u.region_id, u.region_name]))] };
  S.off = false; render();
}
async function refresh(quiet) { try { await load(); } catch (e) { if (!Auth.get()) return; S.off = true; if (D) { strip(); if (!quiet) toast(e.message); } else { S.err = e.message; render(); } } }

// ---------- Who may do what ----------
const role = () => D.me.role, isRM = () => ['bm', 'rm'].includes(role()), isM = () => ['director', 'exec', 'ops'].includes(role());
const seesBud = () => ['director', 'exec', 'ops', 'accountant', 'rm'].includes(role()), seesEff = () => ['director', 'exec', 'ops', 'accountant', 'hr', 'rm'].includes(role());
const canUpd = t => isRM() ? true : t.assign_type === 'staff' ? t.assignee === D.me.email : ['ops', 'director'].includes(role());
const mine = t => isRM() ? true : t.assign_type === 'staff' ? t.assignee === D.me.email : role() === 'ops';
const uOf = id => D.units.find(u => u.id === id), bp = id => D.bps.find(p => p.id === id);
const uName = id => { const u = uOf(id); return u ? u.name + (u.opens && D.units.filter(x => x.name === u.name).length > 1 ? `, ${u.region_name}` : '') : ''; };
const name = e => { const p = D.people.find(x => x.email === e); return p ? p.name : e === D.me.email ? D.me.name : isRM() ? 'Head office' : (e || '').split('@')[0]; };
const who = t => t.assign_type === 'staff' ? name(t.assignee) : (t.person_id && bp(t.person_id) ? bp(t.person_id).name : uName(t.branch_id) || t.branch_name);
const brName = t => uName(t.branch_id) || t.branch_name || '';
const byId = id => D.tasks.find(t => t.id === id), filesOf = t => D.files.filter(f => f.task_id === t.id), logsOf = t => D.logs.filter(l => l.task_id === t.id && l.text);
const sent = t => t.status === 'pending_approval' || (t.reported_at && t.status !== 'completed'), open = t => t.status !== 'completed' && !sent(t);
const confirms = t => t.confirm_by === 'ops' ? role() === 'ops' && t.assignee !== D.me.email : t.created_by === D.me.email; // whose list it waits in; the person who assigned it can always confirm from the task itself
const forOk = () => D.tasks.filter(t => (t.status === 'pending_approval' && confirms(t)) || (t.reported_at && t.status !== 'completed' && !isRM() && canUpd(t)));
const tone = t => !open(t) ? '' : left(t.due_date) < 0 ? 'red' : left(t.due_date) === 0 ? 'amb' : '';
const dueT = t => { const d = left(t.due_date); return t.status === 'completed' ? 'Done' : sent(t) ? 'Waiting to be confirmed' : d < 0 ? `${-d} day${d < -1 ? 's' : ''} late` : d === 0 ? 'Due today' : d === 1 ? 'Due tomorrow' : `Due ${nice(t.due_date)}`; };

// ---------- Screens ----------
const I = { tasks: '<path d="M4 6l2 2 3-4M4 14l2 2 3-4M12 6h8M12 14h8M12 20h8"/>', team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-4 3-6 6.500-6s6 2 6.500 6M16 4.500a3.500 3.500 0 010 7M18 14.500c2 .8 3.200 2.600 3.500 5.500"/>', add: '<path d="M12 5v14M5 12h14"/>', bud: '<path d="M5 3h14v18H5zM9 8h6M9 12h6M9 16h3"/>', fig: '<path d="M4 20h16M6 20v-7h3v7M11 20V5h3v15M16 20v-10h3v10"/>', eff: '<path d="M19 5L5 19M7.5 9.5a2 2 0 100-4 2 2 0 000 4zM16.5 18.5a2 2 0 100-4 2 2 0 000 4z"/>', done: '<path d="M4 12l5 5L20 6"/>', me: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>' };
const ic = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[k]}</svg>`;
const strip = () => { $('#strip').innerHTML = (C.test ? '<div class="pre"><b>Test copy</b><span>Figures are made up</span></div>' : '') + (S.off ? '<div class="off">No connection. Showing what was last loaded.</div>' : ''); };
const head = (h, p, n) => { $('#top').innerHTML = `${D && D.me ? `<button class="me" data-a="me" aria-label="Account: ${esc(D.me.name)}">${ic('me')}</button>` : ''}<h1>${h}</h1>${p ? `<p>${p}</p>` : ''}${n ? `<div class="sum${/^.?Rs/.test(n[0][0]) ? ' rs' : ''}">${n.map(([v, l, hot]) => `<div class="${hot ? 'hot' : ''}"><b>${v}</b><span>${l}</span></div>`).join('')}</div>` : ''}`; };
const partOf = t => { const p = t.parent_id && D.tasks.find(x => x.id === t.parent_id); return p ? p.title : ''; };
const taskRow = (t, ow) => `<div class="t">${mine(t) && canUpd(t) && open(t) ? `<button class="tick" data-a="done" data-id="${t.id}" aria-label="Mark done: ${esc(t.title)}">${ic('done')}</button>` : `<span class="tick ${t.status === 'completed' ? 'on' : 'wait'}" aria-hidden="true">${t.status === 'completed' ? ic('done') : ''}</span>`}<button class="open" data-a="open" data-id="${t.id}"><strong>${esc(t.title)}</strong>${t.title_si ? `<span class="si" lang="si">${esc(t.title_si)}</span>` : ''}${partOf(t) ? `<span class="m">Part of: ${esc(partOf(t))}</span>` : ''}${(x => x ? `<span class="m">${esc(x)}</span><br>` : '')([...new Set([ow || !mine(t) || (!isRM() && t.assign_type === 'branch') ? who(t) : '', brName(t)])].filter(Boolean).join(', '))}<span class="tag ${tone(t)}">${dueT(t)}</span>${t.priority === 'high' ? '<span class="tag red">High priority</span>' : ''}${t.status === 'in_progress' && !sent(t) ? '<span class="tag">Started</span>' : ''}${t.status === 'blocked' ? '<span class="tag red">Blocked</span>' : ''}${t.proof_needed && !filesOf(t).length && t.status !== 'completed' ? '<span class="tag amb">Photo needed</span>' : ''}${filesOf(t).length ? `<span class="tag">${filesOf(t).length} photo${filesOf(t).length > 1 ? 's' : ''}</span>` : ''}</button></div>`;
function groups(L, ow) {
  return [['Late', 'red', L.filter(t => open(t) && left(t.due_date) < 0)], ['Today', 'amb', L.filter(t => open(t) && left(t.due_date) === 0)], ['Next 7 days', '', L.filter(t => open(t) && left(t.due_date) > 0 && left(t.due_date) < 8)], ['Later', '', L.filter(t => open(t) && left(t.due_date) > 7)], ['Sent, waiting to be confirmed', '', L.filter(sent)], ['Done in the last 60 days', '', L.filter(t => t.status === 'completed').reverse()]]
    .filter(g => g[2].length).map(([h, c, x]) => `<h2 class="g ${c}">${h} (${x.length})</h2>${x.map(t => taskRow(t, ow)).join('')}`).join('');
}
const ROWS = [['sales', 'Sales', 'k'], ['sscl', 'SSCL'], ['cos', 'Cost of sales'], ['gp', 'Gross profit', 'k'], ['direct', 'Other direct costs'], ['gc', 'Gross contribution', 'k'], ['staff', 'Staff cost'], ['oh', 'Overheads'], ['tax', 'Tax'], ['np', 'Net profit', 'n']];
const COSTS = ['sscl', 'cos', 'direct', 'staff', 'oh', 'tax'];
const add = a => a.reduce((x, y) => { if (y) for (const k in y) x[k] = (x[k] || 0) + +y[k]; return x; }, {});
const btn = (on, a, v, l) => `<button aria-pressed="${!!on}" data-a="${a}" data-v="${esc(v)}">${l}</button>`;
function scope() { // regional managers only ever receive their own region
  const rm = isRM(); if (rm) S.rg = D.me.region_id; if (S.rg && !D.regions.some(r => r[0] === S.rg)) S.rg = '';
  const rs = D.units.filter(u => u.region_id === S.rg), un = rs.find(u => u.id === S.un), grp = !S.rg, us = un ? [un] : grp ? D.units : rs;
  const bs = `<div class="scroll">${btn(!un, 'un', '', rm ? 'My region' : 'All branches')}${rs.map(u => btn(un === u, 'un', u.id, esc(u.name) + (u.opens ? `<small>${ml(u.opens)}</small>` : ''))).join('')}</div>`;
  return { un, us, grp, key: un ? 'u:' + un.id : grp ? 'g' : 'r:' + S.rg, ttl: un ? uName(un.id) : grp ? 'All branches' : (D.regions.find(r => r[0] === S.rg) || ['', ''])[1], tabs: rm ? bs : `<div class="scroll">${btn(grp, 'rg', '', 'Group')}${D.regions.map(r => btn(S.rg === r[0], 'rg', r[0], esc(r[1]))).join('')}</div>${grp ? '' : bs}` };
}
const V = {
  tasks() {
    const L = D.tasks.filter(mine), o = L.filter(open);
    head('My tasks', role() === 'ops' ? 'Yours, and the branch tasks you update' : '', [[o.length, 'to do'], [o.filter(t => left(t.due_date) < 0).length, 'late', 1], [L.filter(t => t.status === 'completed').length, 'done']]);
    return groups(L) || `<p class="none">You have no tasks.${isM() ? ' See Team for everyone\'s.' : ''}</p>`;
  },
  team() {
    const A = D.tasks, o = A.filter(open), q = forOk();
    head('Team progress', '', [[A.filter(t => t.status === 'completed').length, 'done'], [o.length, 'open'], [o.filter(t => left(t.due_date) < 0).length, 'late', 1], [o.filter(t => t.status === 'blocked').length, 'blocked', 1]]);
    const row = (n, L, v) => { const c = L.length, f = L.filter(t => !open(t)).length, l = L.filter(t => tone(t) === 'red').length; return c ? `<button class="pp" data-a="list" data-v="${esc(v)}"><span><strong>${esc(n)}</strong><span class="m">${f} of ${c} finished${l ? `, ${l} late` : ''}</span></span><div class="bar"><i style="width:${f / c * 100}%"></i><u style="width:${l / c * 100}%"></u></div></button>` : ''; };
    const b = (v, l) => btn(S.by === v, 'by', v, l);
    return (q.length ? `<h2 class="g">Waiting for you (${q.length})</h2>${q.map(t => { const lg = logsOf(t).pop(); return `<div class="ap"><button class="open" style="all:unset;cursor:pointer;display:block" data-a="open" data-id="${t.id}"><strong>${esc(t.title)}</strong><br><span class="m">${esc(who(t))}${t.reported_note || lg ? ': ' + esc(t.reported_note || lg.text) : ''}</span></button><div class="row"><button class="b" data-a="back" data-id="${t.id}">Send back</button><button class="b p" data-a="ok" data-id="${t.id}">Confirm done</button></div></div>`; }).join('')}` : '')
      + `<div class="seg">${b('due', 'By deadline')}${b('w', 'By staff')}${b('br', 'By branch')}</div>`
      + (S.by === 'due' ? groups(A, 1) || '<p class="none">No tasks yet.</p>' : '<p class="m" style="margin-top:10px">Green is finished or sent, red is late. Tap a name to see the tasks.</p>' + (S.by === 'w' ? D.people.map(p => row(p.name, A.filter(t => t.assignee === p.email), 'p:' + p.email)).join('') + D.bps.map(p => row(p.name, A.filter(t => t.person_id === p.id), 'b:' + p.id)).join('') + row('Branch tasks, nobody named', A.filter(t => t.assign_type === 'branch' && !t.person_id), 'b:') : D.units.map(u => row(uName(u.id), A.filter(t => t.branch_id === u.id), 'u:' + u.id)).join('') + row('Not about one branch', A.filter(t => !t.branch_id), 'u:')));
  },
  bud() {
    const ms = [-2, -1, 1, 2, 3].map(ymOff), kd = ['act', 'act', 'bud', 'bud', 'bud'], { un, grp, key, ttl, tabs } = scope(), f = (k, m, x) => D.F[`${k}|${m}|${x}`] || null;
    const L = ms.map((m, i) => f(key, m, kd[i])), N = add(L.slice(2));
    const n = v => { v = S.pct ? v : v / 1e6; const x = S.pct ? 1 : Math.abs(v) >= 100 ? 1 : 2; return (v < 0 && +v.toFixed(x) !== 0 ? '−' : '') + Math.abs(v).toFixed(x); }, c = (o, k) => !o || !o.sales ? '' : n(S.pct ? (o[k] || 0) / o.sales * 100 : o[k] || 0);
    const sg = v => (v < 0 ? '−' : '') + 'Rs ' + Math.abs(v / 1e6).toFixed(1) + ' Mn', pc = o => (o.np / o.sales * 100).toFixed(1).replace('-', '−') + '%';
    head(esc(ttl), `Budget, ${ml(ms[2])} to ${ml(ms[4])} ${ms[4].slice(0, 4)}${un && un.opens ? `. Opens ${ml(un.opens)} ${un.opens.slice(0, 4)}` : ''}`, N.sales ? [[sg(N.sales), 'sales'], [sg(N.np), `net profit, ${pc(N)} of sales`, 1]] : null);
    if (!L.some(Boolean)) return tabs + '<p class="none">No figures have been published for these months yet.</p>';
    const mx = Math.max(...L.map(d => d ? d.sales : 0), 1), worse = (k, v) => COSTS.includes(k) ? v > .005 : v < -.005;
    const cmp = grp ? D.regions.map(r => [r[1], 'rg', r[0], 'r:' + r[0]]) : un ? [] : D.units.filter(u => u.region_id === S.rg).map(u => [u.name, 'un', u.id, 'u:' + u.id]);
    return tabs + `<div class="ch" role="img" aria-label="Sales by month with net profit inside">${L.map((d, i) => `<div class="${kd[i]}">${d ? `<b>${(d.sales / 1e6).toFixed(1)}</b><i style="height:${d.sales / mx * 94}px"><u style="height:${Math.max(0, d.np / d.sales * 100)}%"></u></i>` : `<span class="m">${un && un.opens && ms[i] < un.opens ? 'Not open' : 'No figures'}</span>`}<span>${ml(ms[i])}<br><span class="m">${i < 2 ? 'Actual' : 'Budget'}</span></span></div>`).join('')}</div><p class="key"><span><i class="act"></i>Actual sales</span><span><i class="bud"></i>Budget sales</span><span><i class="np"></i>Net profit</span> in Rs Mn</p>
    <div class="seg">${btn(!S.pct, 'pct', '', 'Rs million')}${btn(S.pct, 'pct', '1', '% of sales')}</div>
    <table><thead><tr><th></th><th colspan="2" class="h">Last 2, actual</th><th colspan="3" class="h d">Next 3, budget</th></tr><tr><th></th>${ms.map((m, i) => `<th class="${i === 2 ? 'd' : ''}">${ml(m)}</th>`).join('')}</tr></thead><tbody>${ROWS.map(([k, l, x]) => `<tr class="${x || ''}"><td>${l}</td>${L.map((d, i) => `<td class="${d && d[k] < -.5 ? 'neg ' : ''}${i === 2 ? 'd' : ''}">${c(d, k)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="m" style="margin-top:10px">Other direct costs are wastage, gas, packing and branch expenses. Overheads include manager pay and regional costs.${un ? '' : ' New outlets are included from the month they open.'}${L.slice(2).some(d => d && d.plan) ? ' Some months are still a plan: the budget is not approved yet.' : ''}${L.slice(0, 2).some(d => d && d.miss) ? ' <b class="amb">Some branches have not finished their actuals, so the actual months are part totals.</b>' : ''}</p>
    ${L.slice(0, 2).map((a, i) => { const b = a && (a.bl || f(key, ms[i], 'bud')), miss = (a && a.miss) || []; return a && b && a.sales && b.sales ? `<h2 class="g">${ml(ms[i])} ${ms[i].slice(0, 4)}: actual against budget</h2><table class="v"><thead><tr><th></th><th>Actual</th><th>Budget</th><th>Difference</th></tr></thead><tbody>${ROWS.map(([k, l, x]) => { const v = S.pct ? ((a[k] || 0) / a.sales - (b[k] || 0) / b.sales) * 100 : (a[k] || 0) - (b[k] || 0); return `<tr class="${x || ''}"><td>${l}</td><td>${c(a, k)}</td><td>${c(b, k)}</td><td class="${worse(k, S.pct ? v : v / 1e6) ? 'neg' : ''}">${(S.pct ? v : v / 1e6) > .004 ? '+' : ''}${n(v)}</td></tr>`; }).join('')}</tbody></table><p class="m" style="margin-top:6px">Red is worse than budget.${a.est ? ' Regional office costs are not entered yet, so the budgeted amount is used.' : ''}${miss.length ? ` <b>Not finished, so left out of both columns:</b> ${miss.map(esc).join(', ')}.` : ''}</p>` : !a && !(un && un.opens) ? `<h2 class="g">${ml(ms[i])} ${ms[i].slice(0, 4)}: actual against budget</h2><p class="m">The month's actuals are not finished yet${un ? '' : ' for any branch'}.</p>` : ''; }).join('')}
    ${cmp.length ? `<h2 class="g">${grp ? 'Regions' : 'Branches'}, net profit for the next 3 months</h2>${cmp.map(([l, a, v, k]) => { const z = add(ms.slice(2).map(m => f(k, m, 'bud'))); return `<button class="pp" data-a="${a}" data-v="${esc(v)}"><span><strong>${esc(l)}</strong><span>${z.sales ? `${sg(z.np)} <span class="m">${pc(z)}</span>` : 'No figures'}</span></span></button>`; }).join('')}` : ''}`;
  },
  week() {
    const m = ymOff(0), { un, us, grp, key, ttl, tabs } = scope(), days = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate(), mn = v => (v / 1e6).toFixed(2), bud = k => (D.F[`${k}|${m}|bud`] || {}).sales || 0, ids = new Set(us.map(u => u.id));
    const W = D.weeks.filter(w => ids.has(w.unit_id)), B = bud(key), T = W.reduce((a, w) => a + +w.sales, 0), wk = [...new Set(D.weeks.map(w => w.from_day))].sort().map(d => { const x = W.filter(w => w.from_day === d); return x.length ? { a: d, b: x.map(w => w.to_day).sort().pop(), s: x.reduce((a, w) => a + +w.sales, 0), n: x.length } : null; }).filter(Boolean);
    // how far each branch should be: its own budget for the days it has entered
    const st = u => { const w = D.weeks.filter(x => x.unit_id === u.id), s = w.reduce((a, x) => a + +x.sales, 0), d = w.reduce((a, x) => a + left(x.to_day) - left(x.from_day) + 1, 0), b = bud('u:' + u.id); return { u, s, d, b, due: b * d / days, last: w.length ? w.map(x => x.to_day).sort().pop() : '' }; };
    const X = us.map(st).filter(x => x.b || x.s), due = X.reduce((a, x) => a + x.due, 0), lastD = wk.length ? wk[wk.length - 1].b : '', p = (a, b) => b ? Math.round(a / b * 100) + '%' : '—', late = X.filter(x => x.last !== lastD);
    head(esc(ttl), `Weekly sales, ${ml(m)} ${m.slice(0, 4)}`, B || T ? [T ? [`Rs ${(T / 1e6).toFixed(1)} Mn`, 'sold so far'] : ['None yet', 'sales entered'], [`Rs ${(B / 1e6).toFixed(1)} Mn`, `budget for ${ml(m)}`, 1]] : null);
    if (!W.length) return tabs + `<p class="none">No weekly sales entered for ${ml(m)} yet.</p>`;
    const meter = (s, d, b) => `<div class="mt"><i class="${s < d ? 'low' : ''}" style="width:${Math.min(100, b ? s / b * 100 : 0)}%"></i><u style="left:${Math.min(100, b ? d / b * 100 : 0)}%"></u></div>`; let run = 0;
    const row = (l, a, v, s, d, b, x) => `<button class="pp" data-a="${a}" data-v="${esc(v)}"><span><strong>${esc(l)}</strong><span class="${s < d ? 'red' : ''}">${p(s, b)} of budget</span></span>${meter(s, d, b)}<span class="m"><span>Rs ${mn(s)} of ${mn(b)} Mn</span><span>${x || (s < d ? `Rs ${mn(d - s)} Mn behind` : 'On target')}</span></span></button>`;
    const reg = r => { const L = D.units.filter(u => u.region_id === r).map(st); return [L.reduce((a, x) => a + x.s, 0), L.reduce((a, x) => a + x.due, 0), bud('r:' + r)]; };
    return tabs + `<h2 class="g">${p(T, B)} of the month's budget sold</h2>${meter(T, due, B)}<p class="m" style="margin-top:8px">The line marks where sales should be by now, spreading the budget evenly over the month. ${T < due ? `<b class="red">Rs ${mn(due - T)} Mn behind.</b>` : 'On target.'} Sales often pick up in the last week.</p>
    <table class="v"><thead><tr><th>Week</th><th>Sales</th><th>Total so far</th><th>% of budget</th></tr></thead><tbody>${wk.map(w => { run += w.s; return `<tr><td>${nice(w.a)} to ${nice(w.b)}${w.n < us.filter(u => bud('u:' + u.id)).length && !un ? '<br><span class="amb">not all in</span>' : ''}</td><td>${mn(w.s)}</td><td>${mn(run)}</td><td>${p(run, B)}</td></tr>`; }).join('')}<tr class="n"><td>Budget for ${ml(m)}</td><td></td><td>${mn(B)}</td><td>100%</td></tr></tbody></table><p class="m" style="margin-top:6px">Rs million.</p>
    ${un ? '' : late.length ? `<p class="m" style="margin-top:8px"><b>Latest week not entered:</b> ${late.map(x => esc(uName(x.u.id))).join(', ')}.</p>` : ''}${un ? '' : grp ? `<h2 class="g">Regions</h2>${D.regions.map(r => { const v = reg(r[0]); return row(r[1], 'rg', r[0], ...v, v[0] ? '' : 'Nothing entered'); }).join('')}` : ''}${un ? '' : `<h2 class="g">Branches</h2>${X.slice().sort((a, b) => (a.due ? a.s / a.due : 9) - (b.due ? b.s / b.due : 9)).map(x => row(uName(x.u.id), 'go', x.u.id, x.s, x.due, x.b, x.s ? '' : 'Nothing entered')).join('')}`}`;
  },
  rm() {
    const m = ymOff(-1), { us, ttl, tabs, un } = scope(), ids = new Set(us.map(u => u.id)), A = D.rms.filter(x => ids.has(x.unit_id)), rs = v => (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const H = A.filter(x => x.others > 0 && +x.avg_others > 0 && +x.price >= +x.avg_others * 1.1 - 1e-9).map(x => ({ ...x, up: (+x.price / +x.avg_others - 1) * 100 })).sort((a, b) => b.up - a.up);
    head('Raw materials', `${esc(ttl)}, ${ml(m)} ${m.slice(0, 4)}`, A.length ? [[H.length, 'bought too high', 1], [new Set(H.map(x => x.unit_id)).size, 'branches'], [A.length, 'prices checked']] : null);
    const G = S.rb === 'u' ? us.map(u => [uName(u.id), H.filter(x => x.unit_id === u.id), x => x.item]) : [...new Set(H.map(x => x.item))].map(i => [i, H.filter(x => x.item === i), x => uName(x.unit_id)]);
    return tabs + `<div class="seg">${btn(S.rb !== 'u', 'rb', 'i', 'By item')}${btn(S.rb === 'u', 'rb', 'u', 'By branch')}</div><p class="m" style="margin-top:10px">Items bought at 10% or more above the average price the other branches paid that month. Prices in rupees.</p>`
      + (A.length ? G.filter(g => g[1].length).map(([h, L, f]) => `<h2 class="g">${esc(h)}${S.rb === 'u' ? '' : L[0].per ? `, per ${esc(L[0].per)}` : ''}</h2><table class="v"><thead><tr><th></th><th>Paid</th><th>Others paid</th><th>Higher by</th></tr></thead><tbody>${L.map(x => `<tr><td>${esc(f(x))}${S.rb === 'u' && x.per ? `<br><span class="m">per ${esc(x.per)}</span>` : ''}</td><td>${rs(x.price)}</td><td>${rs(x.avg_others)}</td><td class="neg"><b>${x.up.toFixed(0)}%</b></td></tr>`).join('')}</tbody></table>`).join('') || `<p class="none">Nothing was bought 10% or more above the others${un ? ' here' : ''}.</p>` : `<p class="none">No purchase prices entered for ${ml(m)} yet.</p>`);
  },
  eff() {
    const { us, ttl, tabs } = scope(), m = ymOff(-1), E = D.effs.map(e => ({ ...e, u: us.find(u => u.id === e.unit_id), red: e.act != null && e.bench != null && +(+e.act).toFixed(1) > +(+e.bench).toFixed(1) })).filter(e => e.u), bad = E.filter(e => e.red).length, known = E.filter(e => e.act != null && e.bench != null).length;
    head('Staff efficiency', `${esc(ttl)}, ${ml(m)} ${m.slice(0, 4)}`, E.length ? known ? [[bad, 'under performing', 1], [known - bad, 'at or better than benchmark']] : [['None yet', 'actuals entered']] : null);
    const X = E.filter(e => !S.red || e.red), G = S.eb === 'u' ? us.map(u => [uName(u.id), X.filter(e => e.u === u), e => e.staff]) : [...new Set(E.map(e => e.staff))].map(k => [k, X.filter(e => e.staff === k), e => uName(e.u.id)]), p = v => v == null ? '—' : (+v).toFixed(1) + '%';
    return tabs + `<div class="seg">${btn(S.eb === 'u', 'eb', 'u', 'By branch')}${btn(S.eb === 'k', 'eb', 'k', 'By staff type')}</div><label class="chk"><input type="checkbox" id="red" ${S.red ? 'checked' : ''}>Show under performers only</label><p class="m">Staff cost as a % of the sales it is measured on. Lower is better. Red is above the benchmark.</p>`
      + (E.length ? G.filter(g => g[1].length).map(([h, L, f]) => `<h2 class="g">${esc(h)}</h2><table class="v e"><thead><tr><th></th><th>Benchmark</th><th>Budget</th><th>Actual</th></tr></thead><tbody>${L.map(e => `<tr class="${e.red ? 'bad' : ''}"><td>${esc(f(e))}</td><td>${p(e.bench)}</td><td>${p(e.bud)}</td><td>${p(e.act)}</td></tr>`).join('')}</tbody></table>`).join('') || '<p class="none">No under performers here.</p>' : '<p class="none">No staff ratios for last month yet.</p>');
  }
};
function loginHtml() {
  head('SB Planner', 'Sign in with your planner login name');
  return `<form id="lg" class="login"><label class="f">Login name<input id="lg-u" autocomplete="username" autocapitalize="none" spellcheck="false" required></label><label class="f">Password<input id="lg-p" type="password" autocomplete="current-password" required></label><p class="err" id="er" role="alert">${esc(S.err)}</p><button class="b p w" style="margin-top:12px">Sign in</button><p class="m" style="margin-top:14px">Forgotten your password? Ask the super admin for a new one.</p></form>`;
}
function render() {
  strip(); const nav = $('#nav');
  if (!Auth.get()) { nav.style.display = 'none'; nav.innerHTML = ''; $('#main').innerHTML = loginHtml(); return; }
  if (!D) { nav.style.display = 'none'; head('SB Planner'); $('#main').innerHTML = S.err ? `<p class="none">${esc(S.err)}</p><button class="b p w" data-a="again">Try again</button><button class="b w" style="margin-top:8px" data-a="out">Sign out</button>` : '<p class="none">Loading…</p>'; return; }
  if (!D.me) { nav.style.display = 'none'; head('SB Planner'); $('#main').innerHTML = '<p class="none">This login has no role yet. Ask the super admin to add you.</p><button class="b w" data-a="out">Sign out</button>'; return; }
  const n = [['tasks', 'My tasks'], ...(isRM() ? [] : [['team', isM() ? 'Team' : 'Everyone']]), ...(isM() ? [['add', 'Assign']] : []), ...(seesEff() ? [['fig', 'Figures']] : [])];
  const FT = seesBud() ? [['bud', 'Budget'], ['week', 'Weekly sales'], ['eff', 'Staff %'], ['rm', 'Raw materials']] : [['eff', 'Staff %']]; if (!FT.some(x => x[0] === S.fig)) S.fig = FT[0][0];
  if (!n.some(x => x[0] === S.view)) S.view = 'tasks';
  const sc = [...document.querySelectorAll('.scroll')].map(x => x.scrollLeft); $('#main').innerHTML = S.view === 'fig' ? (FT.length > 1 ? `<div class="sub">${FT.map(([k, l]) => `<button ${S.fig === k ? 'aria-current="page"' : ''} data-a="fig" data-v="${k}">${l}</button>`).join('')}</div>` : '') + (D.at ? V[S.fig]() : '<p class="none">No figures yet. They come by themselves once a director, the operations head or an accountant opens the planner.</p>') + (D.at ? `<p class="m" style="margin-top:22px">Figures sent by the planner ${when(D.at)}.</p>` : '') : V[S.view](); document.querySelectorAll('#main .scroll').forEach((x, i) => { x.scrollLeft = sc[i] || 0; const on = x.querySelector('[aria-pressed="true"]'); if (on && (on.offsetLeft < x.scrollLeft || on.offsetLeft + on.offsetWidth > x.scrollLeft + x.clientWidth)) x.scrollLeft = on.offsetLeft - 16; });
  const bd = { tasks: D.tasks.filter(t => mine(t) && tone(t)).length, team: forOk().length };
  nav.style.display = n.length > 1 ? '' : 'none'; nav.innerHTML = n.map(([k, l]) => `<button class="${k === 'add' ? 'plus' : ''}" ${S.view === k ? 'aria-current="page"' : ''} data-a="${k === 'add' ? 'add' : 'view'}" data-v="${k}">${ic(k)}${l}${bd[k] ? `<em>${bd[k]}</em>` : ''}</button>`).join('');
  try { localStorage.setItem(VIEWK, JSON.stringify({ by: S.by, eb: S.eb, fig: S.fig, rb: S.rb })); } catch (e) { /* ignore */ }
}

// ---------- Panels ----------
let th; function toast(m) { $('#toast').innerHTML = `<span>${esc(m)}</span>`; $('#toast').className = 'on'; clearTimeout(th); th = setTimeout(() => { $('#toast').className = ''; }, 5000); }
const dlg = $('#dlg'), show = (h, b, f) => { dlg.innerHTML = `<div class="hd"><h2>${h}</h2><button class="x" data-a="close" aria-label="Close">✕</button></div>${b}${f ? `<div class="ft">${f}</div>` : ''}`; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; };
const err = m => { const e = dlg.open && dlg.querySelector('#er'); if (e) e.textContent = m; else toast(m); };
const KINDS = { remark: '', blocked: 'Blocked: ', return: 'Sent back: ', submit: 'Sent for confirmation: ', approve: 'Confirmed: ', reported: 'Reported done: ' };
function detail(t) {
  const m = mine(t) && canUpd(t) && open(t), fs = filesOf(t), ok = forOk().includes(t) || (t.status === 'pending_approval' && t.created_by === D.me.email);
  show(esc(t.title), `${t.title_si ? `<p lang="si">${esc(t.title_si)}</p>` : ''}<span class="tag ${tone(t)}">${dueT(t)}</span>${t.status === 'blocked' ? '<span class="tag red">Blocked</span>' : ''}${t.description ? `<p style="margin-top:8px;white-space:pre-line">${esc(t.description)}</p>` : ''}<dl>${partOf(t) ? `<dt>Part of</dt><dd>${esc(partOf(t))}</dd>` : ''}<dt>For</dt><dd>${esc(who(t))}</dd>${brName(t) ? `<dt>Branch</dt><dd>${esc(brName(t))}</dd>` : ''}<dt>Given by</dt><dd>${esc(name(t.created_by))}</dd><dt>Deadline</dt><dd>${nice(t.due_date)}</dd>${t.proof_needed ? '<dt>Photo</dt><dd>Needed before it can be done</dd>' : ''}${t.needs_approval ? `<dt>Confirmed by</dt><dd>${t.confirm_by === 'ops' ? 'Operations head' : esc(name(t.created_by))}</dd>` : ''}</dl>${fs.length ? `<div class="x2">${fs.map(f => `<button class="b" data-a="file" data-v="${esc(f.path)}">See photo, ${when(f.created_at)}</button>`).join('')}</div><div id="pv"></div>` : ''}${logsOf(t).map(l => `<p class="log"><b>${esc(l.kind === 'reported' && l.data.by ? l.data.by : name(l.by_email))}</b> <span class="m">${when(l.at)}</span><br>${KINDS[l.kind] || ''}${esc(l.text)}</p>`).join('')}${m && !isRM() ? `<label class="f">Add a remark<textarea id="rem" rows="2" maxlength="500"></textarea></label><div class="row"><button class="b" data-a="rem" data-id="${t.id}">Save remark</button><button class="b" data-a="block" data-id="${t.id}">${t.status === 'blocked' ? 'Not blocked now' : 'I am blocked'}</button>${t.status === 'not_started' ? `<button class="b" data-a="start" data-id="${t.id}">Start</button>` : ''}</div>` : ''}<p class="err" id="er" role="alert"></p>`,
    ok ? `<div class="row"><button class="b" data-a="back" data-id="${t.id}">Send back</button><button class="b p" data-a="ok" data-id="${t.id}">Confirm done</button></div>` : m ? `<button class="b p w" data-a="done" data-id="${t.id}">Mark done</button>` : isRM() && t.reported_at && t.status !== 'completed' ? `<button class="b w" data-a="unreport" data-id="${t.id}">Take back, it is not done</button>` : '');
}
let pic = null;
async function shrink(f) {
  if (/^image\/(jpeg|png|webp)$/.test(f.type)) try { const b = await createImageBitmap(f), s = Math.min(1, 1600 / Math.max(b.width, b.height)), c = document.createElement('canvas'); c.width = Math.round(b.width * s); c.height = Math.round(b.height * s); c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); const o = await new Promise(r => c.toBlob(r, 'image/jpeg', .82)); if (o) return { blob: o, name: f.name.replace(/\.[^.]+$/, '') + '.jpg', type: 'image/jpeg' }; } catch (e) { /* send as it is */ }
  return { blob: f, name: f.name, type: f.type || 'application/octet-stream' };
}
async function upload(tid, f) {
  const x = await shrink(f); if (x.blob.size > 10485760) throw new Error('That photo is too big. The limit is 10 MB.');
  const path = `${tid}/${Date.now().toString(36)}-${x.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-60) || 'photo'}`;
  await api('/storage/v1/object/tm-proof/' + path, { method: 'POST', raw: 1, headers: { 'Content-Type': x.type }, body: x.blob }); await rpc('tm_attach', { tid, path, name: x.name, mime: x.type, size: x.blob.size });
}
function addBox(er) {
  const d = S.d || (S.d = { t: '', si: '', w: '', br: '', due: '', note: '', hi: false, cf: '', proof: false }), t0 = today(), eom = addDays(ymOff(1) + '-01', -1), o = (v, l) => `<option value="${esc(v)}"${d.w === v ? ' selected' : ''}>${esc(l)}</option>`, top = dlg.scrollTop, rm = d.w.startsWith('m:') ? bp(d.w.slice(2)) : null, br = d.w.startsWith('b:'), toOps = d.w.startsWith('p:') && (D.people.find(p => 'p:' + p.email === d.w) || {}).role === 'ops'; if (toOps && d.cf === 'ops') d.cf = 'me';
  const opts = D.units.filter(u => !rm || (rm.kind === 'bm' ? u.id === rm.unit_id : u.region_id === rm.region_id));
  show('Assign a task', `<label class="f">What needs to be done<input id="n-t" maxlength="200" value="${esc(d.t)}" placeholder="e.g. Check the oven at Matale Bakery"></label><label class="f">Who will do it<select id="n-w"><option value="">Choose</option><optgroup label="Head office">${D.people.filter(p => p.assignable).map(p => o('p:' + p.email, p.name)).join('')}</optgroup>${D.bps.some(p => p.active) ? `<optgroup label="Regional and branch managers">${D.bps.filter(p => p.active).map(p => o('m:' + p.id, p.name)).join('')}</optgroup>` : ''}<optgroup label="Branches">${D.units.map(u => o('b:' + u.id, uName(u.id))).join('')}</optgroup></select></label>${br ? '' : `<label class="f">${rm ? 'At which branch' : 'About which branch (optional)'}<select id="n-br"><option value="">${rm ? 'Choose' : 'No particular branch'}</option>${opts.map(u => `<option value="${u.id}"${d.br === u.id ? ' selected' : ''}>${esc(uName(u.id))}</option>`).join('')}</select></label>`}${br || rm ? `<label class="f">In Sinhala (optional)<input id="n-si" lang="si" maxlength="200" value="${esc(d.si)}"></label>` : ''}<label class="f">Deadline<input type="date" id="n-due" value="${d.due}" min="${t0}"></label><div class="scroll">${[['Today', t0], ['Tomorrow', addDays(t0, 1)], ['In a week', addDays(t0, 7)], ['Month end', eom]].map(([l, v]) => btn(d.due === v, 'due', v, l)).join('')}</div><label class="f">Details (optional)<textarea id="n-note" rows="2" maxlength="1000">${esc(d.note)}</textarea></label>${[['hi', 'High priority'], ['proof', 'Photo needed before it is done']].map(([k, l]) => `<label class="chk"><input type="checkbox" id="n-${k}" ${d[k] ? 'checked' : ''}>${l}</label>`).join('')}${br || rm ? '<p class="m" style="margin-top:8px">The operations head confirms branch tasks.</p>' : `<label class="f">Who confirms it is done<select id="n-cf">${[['', 'Nobody, it is done when ticked'], ['me', 'I will confirm'], ...(role() === 'ops' || toOps ? [] : [['ops', 'Operations head will confirm']])].map(([v, l]) => `<option value="${v}"${d.cf === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`}<p class="err" id="er" role="alert">${esc(er || '')}</p>`, '<button class="b p w" data-a="give">Assign task</button>'); dlg.scrollTop = top;
}
const act = async (fn, msg) => { await fn(); if (dlg.open) dlg.close(); toast(msg); refresh(true); }; // reloads behind the scenes, so the next tap is never ignored
const A = {
  view(v) { S.view = v; render(); scrollTo(0, 0); }, add() { addBox(); }, close() { dlg.close(); }, again() { S.err = ''; render(); return refresh(); }, out() { signOut(); },
  open(v, t) { detail(t); },
  done(v, t) { pic = null; const need = t.proof_needed && !filesOf(t).length; show('Mark done', `<p>${esc(t.title)}</p><label class="f">Photo ${need ? '(needed)' : '(optional)'}<input type="file" id="pic" accept="image/*"></label><div id="pv"></div><label class="f">Note (optional)<textarea id="note" rows="2" maxlength="500"></textarea></label><p class="err" id="er" role="alert"></p>`, `<button class="b p w" data-a="fin" data-id="${t.id}">${t.needs_approval || isRM() ? 'Send for confirmation' : 'Mark done'}</button>`); },
  async fin(v, t) { if (t.proof_needed && !filesOf(t).length && !pic) return err('Add a photo first. This task needs one.'); const n = $('#note').value.trim() || null; await act(async () => { if (pic) { await upload(t.id, pic); pic = null; D.files.push({ task_id: t.id, path: '', created_at: new Date().toISOString() }); } if (isRM()) await rpc('tm_report_done', { id: t.id, note: n, undo: false }); else await rpc('tm_set_status', { id: t.id, status: 'completed', note: n }); }, t.needs_approval || isRM() ? 'Sent for confirmation' : 'Marked done'); },
  unreport: (v, t) => act(() => rpc('tm_report_done', { id: t.id, note: null, undo: true }), 'Taken back'),
  async rem(v, t) { const n = $('#rem').value.trim(); if (!n) return err('Write the remark first.'); await act(() => rpc('tm_remark', { id: t.id, note: n }), 'Remark saved'); },
  async block(v, t) { const n = $('#rem').value.trim(), un = t.status === 'blocked'; if (!un && !n) return err('Write in the remark box what is blocking you.'); await act(() => rpc('tm_set_status', { id: t.id, status: un ? 'in_progress' : 'blocked', note: n || null }), un ? 'No longer blocked' : 'Marked as blocked'); },
  start: (v, t) => act(() => rpc('tm_set_status', { id: t.id, status: 'in_progress', note: null }), 'Started'),
  ok: (v, t) => act(() => t.status === 'pending_approval' ? rpc('tm_approve', { id: t.id, ok: true, note: null }) : rpc('tm_set_status', { id: t.id, status: 'completed', note: null }), 'Confirmed done'),
  back(v, t) { show('Send back', `<p>${esc(t.title)}</p><label class="f">What still needs to be done<textarea id="why" rows="3" maxlength="500"></textarea></label><p class="err" id="er" role="alert"></p>`, `<button class="b p w" data-a="sendback" data-id="${t.id}">Send back</button>`); },
  async sendback(v, t) { const n = $('#why').value.trim(); if (!n) return err('Say what still needs to be done.'); await act(() => t.status === 'pending_approval' ? rpc('tm_approve', { id: t.id, ok: false, note: n }) : rpc('tm_report_return', { id: t.id, note: n }), 'Sent back'); },
  async file(v) { const j = await api('/storage/v1/object/sign/tm-proof/' + v, { method: 'POST', body: '{"expiresIn":600}' }), r = await fetch(C.url + '/storage/v1' + (j.signedURL || j.signedUrl)); if (!r.ok) throw new Error('Could not open the photo.'); $('#pv').innerHTML = `<img src="${URL.createObjectURL(await r.blob())}" alt="Attached photo" style="max-width:100%;border-radius:10px;margin-top:10px">`; },
  list(v) { const [k, id] = [v.slice(0, 2), v.slice(2)], L = D.tasks.filter(t => k === 'p:' ? t.assignee === id : k === 'u:' ? (t.branch_id || '') === id : id ? t.person_id === id : t.assign_type === 'branch' && !t.person_id); show(esc(k === 'p:' ? name(id) : k === 'u:' ? (id ? uName(id) : 'Not about one branch') : id ? bp(id).name : 'Branch tasks, nobody named'), groups(L, 1)); },
  due(v) { S.d.due = v; addBox(); },
  async give() {
    const d = S.d, k = d.w.slice(0, 2), id = d.w.slice(2); if (!d.t.trim()) return err('Write what needs to be done.'); if (!d.w) return err('Choose who will do it.'); if (k === 'm:' && !d.br) return err('Choose the branch.'); if (!d.due) return err('Choose the deadline.');
    const task = { title: d.t, title_si: k === 'p:' ? null : d.si, description: d.note, due_date: d.due, start_date: today(), priority: d.hi ? 'high' : 'normal', proof_needed: d.proof, needs_approval: k === 'p:' && !!d.cf, confirm_by: k === 'p:' && d.cf === 'ops' ? 'ops' : null, ...(k === 'p:' ? { assign_type: 'staff', assignee: id, branch_id: d.br || null } : k === 'm:' ? { assign_type: 'branch', branch_id: d.br, person_id: id } : { assign_type: 'branch', branch_id: id }) };
    await act(async () => { await rpc('app_task_create', { task }); S.d = null; S.view = 'team'; }, 'Task assigned');
  },
  rg(v) { S.rg = v; S.un = ''; render(); }, un(v) { S.un = v; render(); }, pct(v) { S.pct = !!v; render(); }, by(v) { S.by = v; render(); }, eb(v) { S.eb = v; render(); }, rb(v) { S.rb = v; render(); }, fig(v) { S.fig = v; render(); scrollTo(0, 0); }, go(v) { S.rg = uOf(v).region_id; S.un = v; render(); scrollTo(0, 0); },
  me() { show(esc(D.me.name), `<p class="m">${esc({ director: 'Super admin', exec: 'Director', ops: 'Operations head', accountant: 'Head office accountant', hr: 'HR executive', marketing: 'Marketing', bm: 'Branch manager', rm: 'Regional manager' }[role()])}${D.me.place ? ', ' + esc(D.me.place) : ''}</p><button class="b w" style="margin-top:14px" data-a="reload">Refresh</button>${ask ? '<button class="b p w" style="margin-top:8px" data-a="install">Install on this phone</button>' : ''}<form id="np"><label class="f">Change my password<input type="password" id="np-1" autocomplete="new-password" minlength="8" placeholder="New password, at least 8 characters" required></label><label class="f">Type it again<input type="password" id="np-2" autocomplete="new-password" minlength="8" required></label><p class="err" id="er" role="alert"></p><button class="b w" style="margin-top:8px">Change password</button></form>`, '<button class="b w" data-a="out">Sign out</button>'); },
  async reload() { dlg.close(); await refresh(); if (!S.off) toast('Up to date'); }, async install() { if (!ask) return; ask.prompt(); await ask.userChoice; ask = null; dlg.close(); }
};
let ask = null; addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; });
let working = false;
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b) { if (e.target === dlg) dlg.close(); return; } if (working) return;
  working = true; try { const r = A[b.dataset.a](b.dataset.v, b.dataset.id && D ? byId(b.dataset.id) : null); if (r && r.then) { b.disabled = true; await r; } } catch (x) { err(x.message); } finally { working = false; b.disabled = false; }
});
document.addEventListener('input', e => { const i = e.target.id; if (/^n-/.test(i) && S.d) S.d[i.slice(2)] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; });
document.addEventListener('change', e => {
  const i = e.target.id; if (i === 'red') { S.red = e.target.checked; render(); } if (i === 'n-w') { S.d.br = ''; addBox(); } if (i === 'n-due') addBox();
  if (i === 'pic') { pic = e.target.files[0] || null; $('#pv').innerHTML = pic ? `<img class="ph" src="${URL.createObjectURL(pic)}" alt="Photo to send">` : ''; err(''); }
});
document.addEventListener('submit', async e => {
  e.preventDefault(); const b = e.target.querySelector('button:not([data-a])'); b.disabled = true;
  try {
    if (e.target.id === 'lg') { const u = $('#lg-u').value.trim().toLowerCase(); $('#er').textContent = ''; await Auth.token('password', { email: u.includes('@') ? u : `${u}@${C.loginDomain}`, password: $('#lg-p').value }).catch(x => { throw x.refused ? x : new Error('No connection. Check your internet and try again.'); }); S.err = ''; D = null; render(); await refresh(); }
    if (e.target.id === 'np') { if ($('#np-1').value !== $('#np-2').value) throw new Error('The two passwords are not the same.'); await api('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password: $('#np-1').value }) }); dlg.close(); toast('Password changed'); }
  } catch (x) { const er = $('#er'); if (er) er.textContent = x.message; else toast(x.message); } finally { b.disabled = false; }
});
const idle = () => document.visibilityState === 'visible' && Auth.get() && !dlg.open && !working;
document.addEventListener('visibilitychange', () => { if (idle()) refresh(true); }); addEventListener('online', () => { if (idle()) refresh(true); }); setInterval(() => { if (idle()) refresh(true); }, 120000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render(); if (Auth.get()) refresh();
