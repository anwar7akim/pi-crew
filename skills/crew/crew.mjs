#!/usr/bin/env node
// crew: chatroom server + herdr spawner + agent CLI. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const HOME = path.join(os.homedir(), '.pi', 'crew');
const [cmd, ...rest] = process.argv.slice(2);

function parse(args) {
  const flags = {}, pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) flags[k] = true;
      else { flags[k] = next; i++; }
    } else pos.push(a);
  }
  return { flags, pos };
}
const { flags, pos } = parse(rest);
const die = (m) => { console.error(m); process.exit(1); };
const runDir = () => {
  const d = flags.dir || process.env.CREW_DIR || (fs.existsSync(path.join(HOME, 'current')) ? fs.realpathSync(path.join(HOME, 'current')) : null);
  if (!d) die('No crew run. Run: crew.mjs start');
  return d;
};
const roomUrl = () => process.env.CREW_URL || JSON.parse(fs.readFileSync(path.join(runDir(), 'room.json'), 'utf8')).url;
const me = () => flags.as || process.env.CREW_NAME || 'lead';
const api = async (p, body) => {
  const r = await fetch(roomUrl() + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  return r.json();
};
const fmt = (m) => `#${m.id} [${m.kind}] ${m.from}${m.to && m.to !== 'all' ? ' -> ' + m.to : ''}: ${m.text}${m.files?.length ? '  (files: ' + m.files.join(', ') + ')' : ''}`;

// ---------- server ----------
if (cmd === 'serve') {
  const dir = flags.dir;
  const logFile = path.join(dir, 'log.jsonl');
  const msgs = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
  const roster = {}, claims = {}, waiters = new Set(), sse = new Set();
  for (const m of msgs) {  // rebuild state after a restart
    if (m.kind === 'join') roster[m.from] = { task: (m.text.split('task: ')[1] || ''), since: m.ts, seen: m.ts, status: 'joined' };
    if (m.kind === 'done') delete claims[m.from];
    if (m.kind === 'claim' && m.files) claims[m.from] = [...new Set([...(claims[m.from] || []), ...m.files])];
  }
  const add = (m) => {
    m = { id: msgs.length + 1, ts: Date.now(), kind: 'info', to: 'all', ...m };
    msgs.push(m); fs.appendFileSync(logFile, JSON.stringify(m) + '\n');
    for (const s of sse) s.write(`data: ${JSON.stringify(m)}\n\n`);
    for (const w of [...waiters]) w();
    return m;
  };
  const visible = (m, name) => m.from !== name && (m.to === 'all' || m.to === name || (m.kind === 'conflict' && m.text.includes(`@${name}`)));
  const body = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });
  const send = (res, o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(UI); }
    if (u.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      sse.add(res); req.on('close', () => sse.delete(res)); return;
    }
    if (u.pathname === '/state') return send(res, { msgs, roster, claims });
    if (u.pathname === '/msgs') {
      const since = +u.searchParams.get('since') || 0, name = u.searchParams.get('as') || '';
      const wait = +u.searchParams.get('wait') || 0, all = u.searchParams.get('all') === '1';
      const pick = () => msgs.filter((m) => m.id > since && (all ? m.from !== name : visible(m, name)));
      if (roster[name]) { roster[name].seen = Date.now(); if (wait && !roster[name].waitingSince) roster[name].waitingSince = Date.now(); }
      let out = pick();
      if (out.length && wait && roster[name]) roster[name].waitingSince = null;
      if (out.length || !wait) return send(res, out);
      let done = false;
      const fin = () => { if (done) return; done = true; waiters.delete(check); clearTimeout(t); const o = pick(); if (o.length && roster[name]) roster[name].waitingSince = null; send(res, o); };
      const check = () => { if (pick().length) fin(); };
      const t = setTimeout(fin, wait * 1000);
      waiters.add(check); req.on('close', () => { done = true; waiters.delete(check); clearTimeout(t); });
      return;
    }
    if (req.method === 'POST') {
      const b = await body(req);
      if (u.pathname === '/join') { roster[b.name] = { task: b.task || '', since: Date.now(), seen: Date.now(), status: 'joined' }; add({ from: b.name, kind: 'join', text: `joined. task: ${b.task || ''}` }); return send(res, { ok: true }); }
      if (u.pathname === '/status') { if (roster[b.name]) roster[b.name].status = b.status; return send(res, { ok: true }); }
      if (u.pathname === '/say') { if (roster[b.from]) roster[b.from].waitingSince = null; if (b.kind === 'done') delete claims[b.from]; return send(res, add({ from: b.from, to: b.to || 'all', kind: b.kind || 'info', text: b.text || '', files: b.files })); }
      if (u.pathname === '/claim') {
        const conflicts = [];
        for (const f of b.files || []) {
          const norm = (x) => x.replace(/\/+$/, '');
          const overlap = (x, y) => norm(x) === norm(y) || norm(x).startsWith(norm(y) + '/') || norm(y).startsWith(norm(x) + '/');
          for (const [other, fl] of Object.entries(claims)) { const hit = fl.find((g) => overlap(f, g)); if (other !== b.from && hit) conflicts.push({ file: hit === f ? f : `${f} (overlaps ${hit})`, owner: other }); }
          claims[b.from] = [...new Set([...(claims[b.from] || []), f])];
        }
        for (const c of conflicts) add({ from: 'room', kind: 'conflict', to: 'all', text: `@${b.from} and @${c.owner} both touch ${c.file}. Agree on who edits it and how. Talk here.`, files: [c.file] });
        add({ from: b.from, kind: 'claim', text: `touching ${(b.files || []).join(', ')}`, files: b.files });
        return send(res, { conflicts });
      }
      if (u.pathname === '/release') { claims[b.from] = (claims[b.from] || []).filter((f) => !(b.files || []).includes(f)); if (!b.files) delete claims[b.from]; return send(res, { ok: true }); }
    }
    send(res, { error: 'not found' }, 404);
  }).listen(+flags.port || 0, '127.0.0.1', function () {
    fs.writeFileSync(path.join(dir, 'room.json'), JSON.stringify({ url: `http://127.0.0.1:${this.address().port}`, pid: process.pid }));
  });
}

// ---------- start / stop ----------
else if (cmd === 'start') {
  const id = flags.name || new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(HOME, id);
  fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'briefs'), { recursive: true });
  const link = path.join(HOME, 'current');
  try { fs.unlinkSync(link); } catch {}
  fs.symlinkSync(dir, link);
  try { fs.unlinkSync(path.join(dir, 'room.json')); } catch {}
  const child = spawn(process.execPath, [SELF, 'serve', '--dir', dir], { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, 'room.json')); i++) await new Promise((r) => setTimeout(r, 100));
  if (!fs.existsSync(path.join(dir, 'room.json'))) die('Room did not start.');
  const { url } = JSON.parse(fs.readFileSync(path.join(dir, 'room.json'), 'utf8'));
  let watcher = null;
  if (process.env.HERDR_PANE_ID) {
    const w = spawn(process.execPath, [SELF, 'watch', '--dir', dir, '--lead-pane', process.env.HERDR_PANE_ID], { detached: true, stdio: 'ignore', env: { ...process.env, CREW_DIR: dir, CREW_URL: url } });
    w.unref(); fs.writeFileSync(path.join(dir, 'watch.pid'), String(w.pid)); watcher = w.pid;
  }
  console.log(JSON.stringify({ dir, url, watcher, ui: url, use: `export CREW_DIR=${dir}` }, null, 2));
}
else if (cmd === 'stop') {
  const d = runDir();
  try { process.kill(+fs.readFileSync(path.join(d, 'watch.pid'), 'utf8')); } catch {}
  try { process.kill(JSON.parse(fs.readFileSync(path.join(d, 'room.json'), 'utf8')).pid); console.log('stopped'); } catch { console.log('not running'); }
}

// ---------- spawn ----------
else if (cmd === 'spawn') {
  // crew.mjs spawn <name> --brief <file> [--cwd dir] [--workspace id] [--kind pi] [--task "short label"]
  const name = pos[0];
  if (!name || !/^[a-z][a-z0-9_-]{0,31}$/.test(name)) die('Name must match [a-z][a-z0-9_-]{0,31}');
  if (!flags.brief) die('--brief <file> required');
  const dir = runDir(), url = roomUrl();
  const cwd = path.resolve(flags.cwd || process.cwd());
  const briefDst = path.join(dir, 'briefs', `${name}.md`);
  const protocol = fs.readFileSync(path.join(path.dirname(SELF), 'protocol.md'), 'utf8')
    .replaceAll('{{NAME}}', name).replaceAll('{{CREW}}', `node ${SELF}`).replaceAll('{{PLAN}}', path.join(dir, 'plans', `${name}.md`)).replaceAll('{{URL}}', url);
  fs.writeFileSync(briefDst, protocol + '\n---\n\n# Your task\n\n' + fs.readFileSync(flags.brief, 'utf8').replaceAll('{{CREW_DIR}}', dir).replaceAll('~/.pi/crew/current', dir));
  const h = (...a) => JSON.parse(execFileSync('herdr', a, { encoding: 'utf8' }));
  const tabArgs = ['tab', 'create', '--cwd', cwd, '--label', name, '--no-focus', '--env', `CREW_DIR=${dir}`, '--env', `CREW_URL=${url}`, '--env', `CREW_NAME=${name}`];
  const ws = flags.workspace || process.env.HERDR_WORKSPACE_ID;
  if (ws) tabArgs.push('--workspace', ws);
  const tab = h(...tabArgs).result;
  const pane = tab.root_pane.pane_id;
  const kind = flags.kind || 'pi';
  let started = false, lastErr = '';
  for (let i = 0; i < 6 && !started; i++) {
    await new Promise((r) => setTimeout(r, i === 0 ? 1500 : 3000));  // let the new shell reach its prompt
    try {
      execFileSync('herdr', ['agent', 'start', name, '--kind', kind, '--pane', pane, ...(flags.args ? ['--', ...String(flags.args).split(' ')] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      started = true;
    } catch (e) { lastErr = String(e.stderr || e.message); }
  }
  if (!started) {
    try { execFileSync('herdr', ['tab', 'close', tab.tab.tab_id], { stdio: 'ignore' }); } catch {}
    die(`Agent ${name} did not start after 6 tries. Tab closed. Last error: ${lastErr.slice(0, 300)}`);
  }
  await fetch(url + '/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, task: flags.task || '' }) });
  execFileSync('herdr', ['agent', 'prompt', name, `Read ${briefDst} and follow it. Your name is ${name}.`], { encoding: 'utf8' });
  const reg = path.join(dir, 'agents.json');
  const agents = fs.existsSync(reg) ? JSON.parse(fs.readFileSync(reg, 'utf8')) : {};
  agents[name] = { tab: tab.tab.tab_id, cwd };
  fs.writeFileSync(reg, JSON.stringify(agents, null, 2));
  console.log(JSON.stringify({ name, tab: tab.tab.tab_id, pane, brief: briefDst, plan: path.join(dir, 'plans', `${name}.md`) }));
}

// ---------- worktree / cleanup ----------
else if (cmd === 'worktree') {
  // worktree <name> --repo <path> [--base ref] [--link node_modules,venv]  -> creates <run>/wt/<name> on branch crew/<name>
  const name = pos[0]; if (!name || !flags.repo) die('worktree <name> --repo <path> [--base ref]');
  const dir = runDir(), repo = path.resolve(flags.repo), wt = path.join(dir, 'wt', name), branch = `crew/${name}`;
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-b', branch, wt, flags.base || 'HEAD'], { stdio: 'inherit' });
  // --link node_modules,venv : symlink from the repo, and hide the links from git (a .gitignore entry like 'node_modules/' does not match a symlink)
  for (const l of flags.link ? String(flags.link).split(',') : []) {
    if (!fs.existsSync(path.join(repo, l))) { console.error(`skip ${l}: not in repo`); continue; }
    fs.symlinkSync(path.join(repo, l), path.join(wt, l));
    const ex = execFileSync('git', ['-C', wt, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim();
    const exPath = path.resolve(wt, ex); fs.mkdirSync(path.dirname(exPath), { recursive: true });
    fs.appendFileSync(exPath, `\n/${l}\n`);
  }
  const reg = path.join(dir, 'worktrees.json');
  const list = fs.existsSync(reg) ? JSON.parse(fs.readFileSync(reg, 'utf8')) : [];
  list.push({ name, repo, path: wt, branch });
  fs.writeFileSync(reg, JSON.stringify(list, null, 2));
  console.log(JSON.stringify({ path: wt, branch }));
}
else if (cmd === 'cleanup') {
  // cleanup [--force] [--keep-branches]: close agent tabs, remove worktrees, stop room.
  // Without --force, a dirty worktree is kept and reported.
  const dir = runDir(), kept = [];
  const rd = (f, d) => fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) : d;
  for (const [n, a] of Object.entries(rd('agents.json', {}))) {
    try { execFileSync('herdr', ['tab', 'close', a.tab], { stdio: 'ignore' }); console.log(`closed tab ${a.tab} (${n})`); } catch { console.log(`tab ${a.tab} (${n}) already gone`); }
  }
  for (const w of rd('worktrees.json', [])) {
    if (!fs.existsSync(w.path)) continue;
    const dirty = execFileSync('git', ['-C', w.path, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
    if (dirty && !flags.force) { kept.push(`${w.path} has uncommitted changes`); continue; }
    try { execFileSync('git', ['-C', w.repo, 'worktree', 'remove', ...(flags.force ? ['--force'] : []), w.path], { stdio: 'ignore' }); console.log(`removed ${w.path}`); } catch { kept.push(`${w.path} could not be removed`); continue; }
    if (!flags['keep-branches']) { try { execFileSync('git', ['-C', w.repo, 'branch', '-d', w.branch], { stdio: 'ignore' }); } catch { console.log(`branch ${w.branch} kept (not merged)`); } }
  }
  try { process.kill(+fs.readFileSync(path.join(dir, 'watch.pid'), 'utf8')); } catch {}
  try { process.kill(rd('room.json', {}).pid); console.log('room stopped'); } catch {}
  if (kept.length) console.log('KEPT:\n  ' + kept.join('\n  ') + '\nCommit or push the work, or run cleanup --force.');
}

// ---------- watch: wake the lead when agents wait for it ----------
else if (cmd === 'watch') {
  // watch --lead-pane <pane> [--since N]. Prompts the lead's pane when it is idle and messages wait.
  const pane = flags['lead-pane'] || process.env.HERDR_PANE_ID || die('--lead-pane required');
  const dir = runDir(), WAKE = new Set(['plan', 'blocker', 'question', 'done', 'conflict']);
  let cursor = +flags.since || (await api('/state')).msgs.length;
  let pending = [], lastPrompt = 0;
  const nagged = new Map(), STALL_MIN = +flags.stall || 4;
  const leadStatus = () => { try { return JSON.parse(execFileSync('herdr', ['agent', 'get', pane], { encoding: 'utf8' })).result.agent.agent_status; } catch { return 'gone'; } };
  while (true) {
    let msgs = [];
    try { msgs = await api(`/msgs?as=lead&since=${cursor}&wait=10&all=1`); } catch { await new Promise((r) => setTimeout(r, 5000)); continue; }
    for (const m of msgs) { cursor = Math.max(cursor, m.id); if (m.from !== 'lead' && m.from !== 'monitor' && WAKE.has(m.kind) && (m.to === 'all' || m.to === 'lead')) pending.push(m); }
    // stall check: an agent waited for the lead a long time and nothing woke the lead
    try {
      const st0 = await api('/state');
      for (const [n, r] of Object.entries(st0.roster)) {
        const since = r.waitingSince;
        if (!since) { nagged.delete(n); continue; }
        const mins = (Date.now() - since) / 60000, last = nagged.get(n);
        if (mins >= STALL_MIN && (!last || last.since !== since || Date.now() - last.at > 15 * 60000) && !pending.some((m) => m.stall === n)) {
          pending.push({ id: cursor, kind: 'stalled', from: n, to: 'lead', stall: n, text: `${n} has waited ${Math.round(mins)} min for you and posted nothing that needs an answer. Read its plan or output (herdr agent read ${n}) and reply.` });
          nagged.set(n, { since, at: Date.now() });
          if (flags.debug) console.error(`stall detected: ${n} ${mins.toFixed(1)} min`);
        }
      }
    } catch {}
    if (!pending.length) continue;
    await new Promise((r) => setTimeout(r, 5000));  // let more messages arrive
    const st = leadStatus();
    if (st === 'gone') process.exit(0);
    if ((st === 'idle' || st === 'done') && Date.now() - lastPrompt > 20000) {
      const first = Math.max(0, Math.min(...pending.map((m) => m.id)) - 1);
      const brief = pending.map((m) => `#${m.id} ${m.kind} from ${m.from}: ${m.text.slice(0, 120)}`).join(' | ');
      try {
        execFileSync('herdr', ['agent', 'prompt', pane, `Crew room: agents are waiting for you. ${brief}. Run: CREW_DIR=${dir} node ${SELF} read --all --since ${first}, then answer with say --to <name> (go, feedback, or a decision). Do not leave agents waiting.`], { stdio: 'ignore' });
        pending = []; lastPrompt = Date.now();
      } catch {}
    } else await new Promise((r) => setTimeout(r, 15000));  // lead is busy: it will see the room itself, retry later
  }
}

// ---------- agent / lead CLI ----------
else if (cmd === 'say') {
  // say --kind <kind> [--to name] [--files a,b] "text"   (--kind is required, so the watcher misses nothing)
  const KINDS = { plan: 'wakes lead', blocker: 'wakes lead', question: 'wakes lead', done: 'wakes lead', decision: 'wakes lead', info: 'note', learning: 'note' };
  const text = pos.join(' ') || die('text required');
  if (!flags.kind || flags.kind === true || !(flags.kind in KINDS)) die(`--kind is required. Use one of: ${Object.entries(KINDS).map(([k, v]) => `${k} (${v})`).join(', ')}.\nPick plan, blocker, question or done when you need the lead to act or answer. Pick info or learning when no answer is needed.`);
  if ((flags.kind === 'info' || flags.kind === 'learning') && /^\W*(\w+[:\s]+)?(done|finished|complete|completed|blocked|stuck)\b/i.test(text)) die(`This reads like a ${text.match(/done|finished|complete|blocked|stuck/i)[0].toLowerCase()} message. Use --kind done (or blocker). Only those wake the lead.`);
  // a message that needs the lead unless you name another agent
  const to = flags.to || (['plan', 'blocker', 'question', 'done'].includes(flags.kind) ? 'lead' : 'all');
  const m = await api('/say', { from: me(), to, kind: flags.kind, text, files: flags.files ? String(flags.files).split(',') : undefined });
  console.log(`posted #${m.id}`);
}
else if (cmd === 'read') {
  // read [--since N] [--all]   (all = also messages addressed to others)
  const out = await api(`/msgs?as=${me()}&since=${flags.since || 0}${flags.all ? '&all=1' : ''}`);
  out.length ? out.forEach((m) => console.log(fmt(m))) : console.log('(no messages)');
}
else if (cmd === 'wait') {
  // wait [--since N] [--timeout sec]  blocks until a message for me / broadcast arrives.
  // Polls in 60 s chunks (fetch dies after 300 s) and survives a short room outage.
  const end = Date.now() + (+flags.timeout || 600) * 1000;
  let out = [];
  while (!out.length && Date.now() < end) {
    try { out = await api(`/msgs?as=${me()}&since=${flags.since || 0}&wait=${Math.max(1, Math.min(60, Math.ceil((end - Date.now()) / 1000)))}`); }
    catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
  out.length ? out.forEach((m) => console.log(fmt(m))) : console.log('(timeout, no new messages. Run wait again.)');
}
else if (cmd === 'claim') {
  // claim file1 file2 ...  : announce files you will edit. Prints conflicts.
  const r = await api('/claim', { from: me(), files: pos });
  console.log(r.conflicts.length ? 'CONFLICT:\n' + r.conflicts.map((c) => `  ${c.file} also claimed by ${c.owner}`).join('\n') + '\nTalk to them in the room before you edit.' : 'claimed, no conflicts');
}
else if (cmd === 'release') { await api('/release', { from: me(), files: pos.length ? pos : undefined }); console.log('released'); }
else if (cmd === 'status') { await api('/status', { name: me(), status: pos.join(' ') }); console.log('ok'); }
else if (cmd === 'who') {
  const s = await api('/state');
  for (const [n, r] of Object.entries(s.roster)) console.log(`${n}: ${r.status} | ${r.task} | claims: ${(s.claims[n] || []).join(', ') || '-'}`);
}
else console.log(`crew.mjs <start|stop|watch|spawn|worktree|cleanup|say|read|wait|claim|release|status|who>`);

const UI = `<!doctype html><meta charset=utf-8><title>crew</title><style>
body{font:14px ui-monospace,monospace;margin:0;display:flex;height:100vh;background:#111;color:#ddd}
#side{width:300px;padding:12px;border-right:1px solid #333;overflow:auto}#main{flex:1;display:flex;flex-direction:column}
#log{flex:1;overflow:auto;padding:12px}.m{margin:0 0 8px}.k{color:#888}.conflict{color:#f66}.plan{color:#6cf}.blocker{color:#fa4}.learning{color:#7d7}.decision{color:#cf6}
form{display:flex;border-top:1px solid #333}input{background:#000;color:#ddd;border:0;padding:10px;font:inherit}#t{flex:1}#to{width:90px}</style>
<div id=side><b>agents</b><div id=who></div></div><div id=main><div id=log></div>
<form id=f><input id=to placeholder=to value=all><input id=t placeholder="message as lead"autofocus></form></div><script>
const log=document.getElementById('log');
const add=m=>{const d=document.createElement('div');d.className='m '+m.kind;d.innerHTML='<span class=k>#'+m.id+' '+new Date(m.ts).toLocaleTimeString()+' ['+m.kind+']</span> <b></b> <span></span>';
d.querySelector('b').textContent=m.from+(m.to&&m.to!='all'?' → '+m.to:'');d.querySelector('span:last-child').textContent=m.text+(m.files&&m.files.length?'  ('+m.files.join(', ')+')':'');log.appendChild(d);log.scrollTop=1e9};
const who=async()=>{const s=await (await fetch('/state')).json();document.getElementById('who').innerHTML=Object.entries(s.roster).map(([n,r])=>'<p><b>'+n+'</b> '+r.status+'<br><span class=k>'+r.task+'</span><br><span class=k>'+((s.claims[n]||[]).join(', '))+'</span></p>').join('')};
fetch('/state').then(r=>r.json()).then(s=>{s.msgs.forEach(add);who();new EventSource('/events').onmessage=e=>{add(JSON.parse(e.data));who()}});
f.onsubmit=e=>{e.preventDefault();fetch('/say',{method:'POST',body:JSON.stringify({from:'lead',to:to.value||'all',text:t.value,kind:'info'})});t.value=''};
</script>`;
