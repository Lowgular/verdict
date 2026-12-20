// A worked example, not something to run as it is: the scripts one agent wrote for one Mattermost build.
// Plays every scenario of the run's three feature files against the running build, step by step, in a browser,
// one browser context per person per scenario (video + trace recorded), and records each step: pass, fail, not-run.
// "page" steps are done on the page; "API" steps are the ones the spec says to ask the server directly, and setups (Given).
// It works in channels of its own (qa-features, qa-owner-leaves, qa-archive), never in "neque".
//   node play.cjs            plays everything          ONLY=l1,i3 node play.cjs   plays some, keeps the other results
const fs = require('fs');
const path = require('path');
const { launch, api, ids, flat, sleep, BASE, PW, clearOverlays } = require('./lib.cjs');
const OUT = __dirname;
const SPECS = path.join(OUT, '../checkout/specs/todo-list');
for (const d of ['video', 'trace', 'screenshots', '.tmp']) fs.mkdirSync(path.join(OUT, d), { recursive: true });
const DAY = 86400000, MIN = 60000;
const TEAM = 'reiciendis-0';
const NAME = 'Release 2.0';
const THREE = ['Write release notes', 'Update the changelog', 'Tag the release'];
// the exact words the feature files give
const W = {
  draft: 'Draft', draftNote: 'only visible to you',
  delTitle: n => `Delete "${n}"?`, delText: (total, done) => `The list and its ${total} items, ${done} of them checked, will be removed for everyone in the channel. Its thread stays. This cannot be undone.`, delButtons: ['Cancel', 'Delete list'],
  compTitle: n => `Complete "${n}"?`, compText: 'This is the last open item. A completed list is final: nobody can change it afterwards.', compButtons: ['Cancel', 'Complete list'],
  line: (who, n, done, total) => `@${who} removed the to-do list "${n}", ${done} of ${total} done`,
};

// ───────────── the feature files: every scenario with its rule and steps ─────────────
const SPEC = {};
for (const [feature, k] of [['list', 'l'], ['items', 'i'], ['deadline', 'd']]) {
  let n = 0, rule = '', cur = null;
  for (const raw of fs.readFileSync(`${SPECS}/${feature}.feature`, 'utf8').split('\n')) {
    const line = raw.trim(); if (!line) continue;
    if (line.startsWith('Rule:')) { rule = line.slice(5).trim(); cur = null; continue; }
    if (line.startsWith('Scenario:')) { cur = SPEC[`${k}${++n}`] = { feature: `${feature}.feature`, rule, scenario: line.slice(9).trim(), steps: [] }; continue; }
    const m = /^(Given|When|Then|And|But)\b/.exec(line);
    if (cur && m) cur.steps.push(line);
    else if (cur && cur.steps.length) cur.steps[cur.steps.length - 1] += ' ' + line;
  }
}

const need = (cond, detail = '') => { if (!cond) throw new Error(String(detail).replace(/\s+/g, ' ').slice(0, 600) || 'not as expected'); };
const J = x => JSON.stringify(x);
const resultsPath = path.join(OUT, 'results.json');
const results = process.env.ONLY && fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath)) : {};
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const states = {};
const CH = {};   // channel name -> id
let browser;

// ───────────── the build's API, for setups and for "ask the server directly" ─────────────
const getList = (id, user = 'user-1') => api(user, 'GET', `/todolists/${id}`).then(r => r.data);
const draftsOf = async (user, chan = 'qa-features') => (await api(user, 'GET', `/channels/${CH[chan]}/todolists/drafts`)).data || [];
let lock = Promise.resolve();
// a published list, made through the build's own API as its owner: the /todo command, an edit of the items, publish
function make(name = NAME, texts = THREE, owner = 'user-1', chan = 'qa-features') {
  const run = async () => {
    const before = new Set((await draftsOf(owner, chan)).map(d => d.id));
    const ex = await api(owner, 'POST', '/commands/execute', { channel_id: CH[chan], command: `/todo ${name}` }); need(ex.status === 200, 'setup: /todo ' + ex.msg);
    const d = (await draftsOf(owner, chan)).find(x => !before.has(x.id) && x.name === name); need(d, 'setup: the draft was not created');
    const u = await api(owner, 'PUT', `/todolists/${d.id}/items`, { base_items_revision: d.items_revision, base_revision: d.revision, items: texts.map(text => ({ text })), removed_item_ids: [] });
    need(u.status === 200, 'setup: items ' + u.msg);
    const p = await api(owner, 'POST', `/todolists/${d.id}/publish`); need(p.status < 300, 'setup: publish ' + p.msg);
    return getList(d.id, owner);
  };
  const r = lock.then(run); lock = r.catch(() => {}); return r;
}
const item = (l, text) => l.items.find(i => i.text === text);
const apiCheck = (user, l, text, confirm = false) => api(user, 'POST', `/todolists/${l.id}/items/${item(l, text).id}/check`, { confirm_complete: confirm });
const editBody = (l, items, removed = [], confirm = false) => ({ base_items_revision: l.items_revision, base_revision: l.revision, items, removed_item_ids: removed, confirm_complete: confirm });
async function deadlineInMinutes(l, n) {   // the server keeps a deadline to the minute: set it at the start of a minute, so that "n minutes from now" is n minutes
  while (new Date().getSeconds() > 3) await sleep(400);
  const d = Math.floor(Date.now() / MIN) * MIN + n * MIN;
  const r = await api('user-1', 'PUT', `/todolists/${l.id}/deadline`, { deadline: d });
  need(r.status === 200, 'setup: deadline ' + r.msg); return { deadline: d, setAt: Date.now() };
}
const channelPosts = async (l, since, chan = 'qa-features') => Object.values((await api('sysadmin', 'GET', `/channels/${CH[chan]}/posts?since=${since}`)).data.posts || {});
// the channel's own messages (not replies) about a list, besides its card
const rootPostsAbout = async (l, since, chan) => (await channelPosts(l, since, chan))
  .filter(p => !p.root_id && p.id !== l.post_id && p.delete_at === 0 && p.props && (p.props.todo_list_id === l.id || (p.props.todo_list && p.props.todo_list.id === l.id)));
const threadOf = async l => Object.values((await api('user-1', 'GET', `/posts/${l.post_id}/thread`)).data.posts).filter(x => x.root_id === l.post_id).sort((a, b) => a.create_at - b.create_at);

// ───────────── the page ─────────────
const pause = (page, ms = 400) => page.waitForTimeout(ms);
const CARD = '[data-testid="todoListCard"]';
const center = (page, l) => page.locator(`#post_${l.post_id || l.id} ${CARD}`).first();
const inThread = page => page.locator(`#sidebar-right ${CARD}`).first();
const snap = c => c.evaluate(el => {
  const q = (s, r = el) => [...r.querySelectorAll(s)];
  const tx = e => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
  const shown = e => (e ? e.innerText.replace(/\s+/g, ' ').trim() : '');
  const todo = el.querySelector('.TodoListSide--todo'), done = el.querySelector('.TodoListSide--done');
  const bar = el.querySelector('[role=progressbar]'), dl = el.querySelector('.TodoListDeadline');
  return {
    state: el.dataset.state, name: tx(el.querySelector('[data-testid=todoListName]')), owner: tx(el.querySelector('.TodoListCard__owner .TodoListUser__username')), ownerAvatar: !!el.querySelector('.TodoListCard__owner img'),
    tag: tx(el.querySelector('[data-testid=todoListStateTag]')),
    draft: tx(el.querySelector('.TodoListCard__draft .Tag')), draftShown: shown(el.querySelector('.TodoListCard__draft .Tag')), draftNote: shown(el.querySelector('.TodoListCard__draftNote')),
    todoSide: !!todo, todo: todo ? q('[data-testid=todoListTodoItem]', todo).map(tx) : [], todoMore: todo ? tx(todo.querySelector('.TodoListShowMore')) : '',
    doneSide: !!done, done: done ? q('[data-testid=todoListDoneItem]', done).map(li => ({ text: tx(li.querySelector('.TodoListDone__text')), by: tx(li.querySelector('.TodoListUser__username')), avatar: !!li.querySelector('img') })) : [],
    doneMore: done ? tx(done.querySelector('.TodoListShowMore')) : '', doneControls: done ? q('input, button:not(.TodoListShowMore)', done).length : 0,
    ring: tx(el.querySelector('[data-testid=todoListRing] text')),
    empty: q('.TodoListSide__empty').map(tx), notices: q('.TodoListNotice').map(tx),
    bar: bar ? { now: +bar.getAttribute('aria-valuenow'), ratio: Math.round(100 * bar.firstElementChild.getBoundingClientRect().width / bar.getBoundingClientRect().width), colour: getComputedStyle(bar.firstElementChild).backgroundColor, warns: (dl.className.match(/TodoListDeadline--(warning|urgent)/) || [])[1] || '' } : null,
    timeLeft: tx(el.querySelector('.TodoListDeadline__left')), timeLeftColour: el.querySelector('.TodoListDeadline__left') ? getComputedStyle(el.querySelector('.TodoListDeadline__left')).color : '', deadline: shown(dl), deadlineSlot: !!dl,
    buttons: q('button').map(b => b.getAttribute('aria-label') || tx(b)),
    checks: q('input[type=checkbox]').map(i => ({ label: i.getAttribute('aria-label'), disabled: i.disabled })),
    editing: q('.TodoListEditor__row input').map(i => i.value), editorOpen: !!el.querySelector('.TodoListSide--editing'), text: shown(el),
  };
});
async function until(c, pred, ms = 8000) {   // waits, without touching the page, for the card to be as expected; returns the last look
  const end = Date.now() + ms; let s;
  for (;;) { s = await snap(c).catch(() => null); if (s && pred(s)) return s; if (Date.now() > end) return s || { todo: [], done: [], notices: [], buttons: [], checks: [], editing: [], empty: [] }; await sleep(250); }
}
const tick = async (page, c, text) => { await c.locator(`.TodoListSide--todo li:has(input[aria-label="${text}"]) label`).click({ timeout: 8000 }); await pause(page); };
const modal = (page, id) => page.locator(`#${id}`);
const readModal = m => m.evaluate(el => { const tx = e => (e ? e.textContent.replace(/\s+/g, ' ').trim() : ''); return { title: tx(el.querySelector('.modal-title')), text: tx(el.querySelector('.TodoListConfirmModal__text')), buttons: [...el.querySelectorAll('.modal-footer button')].map(tx) }; });
async function say(page, text, box = '#post_textbox') {
  await page.click(box); await page.fill(box, text); await page.waitForTimeout(500);
  await page.keyboard.press('Enter'); await page.waitForTimeout(500);
  if ((await page.inputValue(box).catch(() => '')).trim()) await page.keyboard.press('Enter');   // the command suggestion took the first Enter
  await page.waitForTimeout(1500);
}
const openEdit = async (page, c) => { await c.locator('button[aria-label="Edit items"]').click(); await pause(page); };
const editAdd = async (page, c, text) => { const i = c.locator('.TodoListEditor__add input'); await i.fill(text); await i.press('Enter'); await pause(page); };
const editRow = async (c, text) => { const vals = await c.locator('.TodoListEditor__row input').evaluateAll(a => a.map(i => i.value)); const i = vals.indexOf(text); need(i >= 0, `no "${text}" in the edit: ${vals.join(', ')}`); return { row: c.locator('.TodoListEditor__row').nth(i), index: i }; };
const editRemove = async (page, c, text) => { const { row } = await editRow(c, text); await row.locator('button[aria-label^="Remove item"]').click(); await pause(page); };
const editSave = async (page, c) => { await c.locator('.TodoListEditor__actions button:has-text("Save")').click(); await pause(page, 900); };
const editCancel = async (page, c) => { await c.locator('.TodoListEditor__actions button:has-text("Cancel")').click(); await pause(page); };
async function rename(page, c, name) {
  await c.locator('button[aria-label="Rename list"]').click(); await pause(page);
  await c.locator('.TodoListName__input input').fill(name); await pause(page);
  await c.locator('.TodoListName__actions button:has-text("Save")').click(); await pause(page, 900);
}
const fmtTime = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
async function pickDay(page, target) {
  const label = target.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  for (let i = 0; i < 14; i++) {
    const cur = flat(await page.locator('.rdp .rdp-caption_label').first().innerText()); if (cur === label) break;
    const dir = new Date(`1 ${cur}`) > new Date(`1 ${label}`) ? 'previous' : 'next';
    await page.locator(`.rdp button[name="${dir}-month"]`).click(); await page.waitForTimeout(200);
  }
  return page.locator('.rdp button.rdp-day:not(.rdp-day_outside)', { hasText: new RegExp(`^${target.getDate()}$`) }).first();
}
const DLM = '.TodoListDeadlineModal';
async function openDeadline(page, c, change) { await c.locator(change ? 'button[aria-label="Change the deadline"]' : '.TodoListDeadline__add').click(); await page.locator(DLM).waitFor(); await pause(page); }
// the deadline, set from the card in the build's dialog: the date from the calendar, the time typed, to the minute of now
async function setDeadline(page, c, days, { change = false } = {}) {
  await openDeadline(page, c, change);
  const target = new Date(Date.now() + days * DAY);
  await page.locator(`${DLM} .date-time-input`).click(); await pause(page);
  await (await pickDay(page, target)).click(); await pause(page);
  const t = page.locator(`${DLM} #time_input`); await t.fill(fmtTime(target)); await t.press('Tab'); await pause(page);
  await page.locator(`${DLM} .modal-footer button:has-text("Set deadline")`).click(); await pause(page, 900);
  if (await page.locator(DLM).isVisible().catch(() => false)) { const txt = flat(await page.locator(DLM).innerText()); throw new Error(`the deadline dialog stayed open: "${txt}"`); }
  return target;
}
async function postMenu(page, l) {   // the message's own menu; returns what it offers and leaves it open
  const post = page.locator(`#post_${l.post_id}`); await post.scrollIntoViewIfNeeded(); await post.hover(); await pause(page, 200);
  await page.locator(`#CENTER_button_${l.post_id}`).click(); await pause(page);
  return (await page.locator('[role="menuitem"]').allInnerTexts()).map(t => t.split('\n')[0]);
}
async function openThread(page, l) {
  const post = page.locator(`#post_${l.post_id}`); await post.scrollIntoViewIfNeeded(); await post.hover(); await pause(page, 200);
  await page.locator(`#CENTER_commentIcon_${l.post_id}`).click(); await page.locator('#sidebar-right #reply_textbox').waitFor({ timeout: 8000 }); await pause(page);
}
async function replyInThread(page, text) { await page.click('#reply_textbox'); await page.fill('#reply_textbox', text); await pause(page); await page.keyboard.press('Enter'); await pause(page, 1200); }
const who = page => page.evaluate(() => fetch('/api/v4/users/me', { headers: { 'X-Requested-With': 'XMLHttpRequest' } }).then(r => r.json()).then(u => u.username));
const completedPosts = async (l, chan) => (await rootPostsAbout(l, l.published_at, chan)).filter(p => p.type === 'system_todo_list_completed');
const postText = async (page, id) => flat(await page.locator(`#postMessageText_${id}`).first().innerText({ timeout: 8000 }));
async function completeOnCard(page, c) {   // checks the three items on the card and confirms the completion
  for (const t of THREE) { await tick(page, c, t); await pause(page, 600); }
  const m = modal(page, 'todoListCompleteModal'); await m.waitFor({ timeout: 8000 }); await pause(page, 600); await m.locator('.modal-footer button:has-text("Complete list")').click(); await pause(page, 1200);
}

// Mattermost's own first-visit dialogs (the threads tour, the onboarding checklist) open over the page and take the clicks: closed, they are not part of the feature
async function dismissTours(page) {
  for (let i = 0; i < 3; i++) {
    const m = page.locator('.modal.in:has-text("Experience a better way"), [role=dialog]:has-text("Experience a better way")').first();
    if (await m.isVisible().catch(() => false)) { await m.locator('button.close, button[aria-label="Close"]').first().click().catch(() => {}); await page.waitForTimeout(500); } else break;
  }
  const no = page.locator('text=No thanks, I’ll figure it out myself').first(); if (await no.isVisible().catch(() => false)) { await no.click().catch(() => {}); await page.waitForTimeout(400); }
}

// ───────────── a scenario: its people's pages, recorded; S(n, how, fn) plays step n ─────────────
async function scenario(key, people, body, chan = 'qa-features') {
  if (only && !only.includes(key)) return;
  const spec = SPEC[key]; const t0 = Date.now(); const P = {}, ctxs = {}, starts = {};
  const steps = spec.steps.map(text => ({ text, status: 'not-run', note: '', how: '', t: {} }));
  const res = { feature: spec.feature, rule: spec.rule, scenario: spec.scenario, steps, main: people[0], channel: chan, screenshots: [], videos: [], traces: [], note: '' };
  const shot = async (name, user, locator) => { const f = `screenshots/${key}-${name}.png`; try { await (locator || P[user]).screenshot({ path: path.join(OUT, f) }); res.screenshots.push(f); } catch (e) { /* page gone */ } return f; };
  const banner = text => Promise.all(Object.values(P).map(p => p.evaluate(t => {
    let b = document.getElementById('__step_banner');
    if (!b) { b = document.createElement('div'); b.id = '__step_banner'; b.setAttribute('aria-hidden', 'true'); b.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:3px;z-index:2147483647;pointer-events:none;background:rgba(18,20,32,.92);color:#fff;font:13px/1.3 Menlo,monospace;padding:5px 14px;border-radius:6px;max-width:60vw;box-shadow:0 2px 8px rgba(0,0,0,.4)'; document.body.appendChild(b); }
    b.textContent = t;
  }, text).catch(() => {})));
  const S = async (n, how, fn, opts = {}) => {
    const st = steps[n - 1]; need(st, `${key}: no step ${n}`); st.how = how;
    for (const u of Object.keys(P)) st.t[u] = Math.max(0, Math.round((Date.now() - starts[u]) / 100) / 10);
    if ((opts.needs || []).some(m => steps[m - 1].status !== 'pass')) { st.status = 'not-run'; st.note = `not attempted: step ${(opts.needs || []).find(m => steps[m - 1].status !== 'pass')} did not pass`; return; }
    await banner(`${key} · step ${n}/${steps.length} · ${st.text}`);
    try { const d = await fn(); st.status = 'pass'; st.note = d ? flat(d).slice(0, 700) : ''; }
    catch (e) {
      st.status = 'fail'; st.note = flat(e.message.split('\nCall log')[0]).slice(0, 700);
      for (const u of Object.keys(P)) await shot(`step${n}-${u}`, u);
      st.screenshot = res.screenshots.slice(-Object.keys(P).length);
    }
    await sleep(400);
  };
  try {
    await Promise.all(people.map(async u => {
      const ctx = ctxs[u] = await browser.newContext({ viewport: { width: 1920, height: 1080 }, storageState: states[u], recordVideo: { dir: path.join(OUT, '.tmp', key), size: { width: 1920, height: 1080 } } });
      await ctx.addInitScript(() => { const add = () => { const st = document.createElement('style'); st.textContent = '[data-cy="onboarding-task-list-overlay"]{display:none !important}'; document.documentElement.appendChild(st); }; document.documentElement ? add() : document.addEventListener('DOMContentLoaded', add); });
      await ctx.tracing.start({ screenshots: true, snapshots: true });
      starts[u] = Date.now(); const page = P[u] = await ctx.newPage(); page.setDefaultTimeout(10000);
      page.on('pageerror', e => console.log(`[${key} ${u}] pageerror: ${String(e).slice(0, 160)}`));
      await page.goto(`${BASE}/${TEAM}/channels/${chan}`); await page.waitForSelector('#post_textbox', { timeout: 60000 }); await clearOverlays(page); await page.waitForTimeout(800); await dismissTours(page);
    }));
    await body(S, P, { shot, res, banner });
  } catch (e) { res.note += ` The scenario stopped: ${flat(e.message).slice(0, 300)}`; console.log(`[${key}] crash: ${e.stack}`); }
  await banner(`${key} · end`); await sleep(600);
  for (const u of Object.keys(ctxs)) {
    try {
      await ctxs[u].tracing.stop({ path: path.join(OUT, 'trace', `${key}__${u}.zip`) }); res.traces.push({ person: u, file: `trace/${key}__${u}.zip` });
      const video = P[u] && P[u].video(); const secs = Math.round((Date.now() - starts[u]) / 100) / 10; await ctxs[u].close();
      if (video) { await video.saveAs(path.join(OUT, 'video', `${key}__${u}.webm`)); res.videos.push({ person: u, file: `video/${key}__${u}.webm`, seconds: secs }); }
    } catch (e) { console.log(`[${key} ${u}] recording: ${e.message.slice(0, 200)}`); }
  }
  fs.rmSync(path.join(OUT, '.tmp', key), { recursive: true, force: true });
  res.seconds = Math.round((Date.now() - t0) / 1000); res.note = res.note.trim(); results[key] = res;
  const bad = steps.filter(s => s.status !== 'pass');
  console.log(`${bad.length ? 'FAIL' : 'PASS'} ${key} ${spec.scenario}` + bad.map(s => `\n      ${s.status}: ${s.text}  ->  ${s.note}`).join(''));
  fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2));
}
const logged = (page, user) => async () => { const u = await who(page); need(u === user, `logged in as ${u}`); return `the page's session is ${u}`; };
const givenList = (ref, name = NAME, texts = THREE, chan = 'qa-features') => async () => { ref.l = ref.l || await make(name, texts, 'user-1', chan); ref.name = name; return `a fresh list "${name}" (${texts.length} item${texts.length > 1 ? 's' : ''}), made and published by user-1 through the API (the /todo command, an edit of the items, publish), in the tester's channel "${chan}"`; };
const same = (a, b) => J(a) === J(b);
// a draft made on the page by /todo: the newest draft of user-1 that was not there before
async function newDraft(page, known, name = NAME) {
  let d; for (let i = 0; i < 20 && !d; i++) { d = (await draftsOf('user-1')).find(x => !known.has(x.id) && x.name === name); if (!d) await sleep(300); }
  need(d, 'no new draft among user-1\'s drafts in the channel'); const c = center(page, d); await c.waitFor(); return { d, c };
}
const knownDrafts = async () => new Set((await draftsOf('user-1')).map(d => d.id));

(async () => {
  for (const u of Object.keys(PW)) await api(u, 'GET', '/users/me');
  const team = (await api('sysadmin', 'GET', `/teams/name/${TEAM}`)).data.id;
  for (const name of ['qa-features', 'qa-owner-leaves', 'qa-archive']) { const ch = (await api('sysadmin', 'GET', `/teams/${team}/channels/name/${name}`)).data; need(ch && ch.id, `no channel ${name}: run setup.cjs`); CH[name] = ch.id; if (ch.delete_at) await api('sysadmin', 'POST', `/channels/${ch.id}/restore`); }
  for (const name of Object.keys(CH)) for (const u of ['user-1', 'keith.ryan']) await api('sysadmin', 'POST', `/channels/${CH[name]}/members`, { user_id: ids[u] });
  browser = await launch();
  for (const u of Object.keys(PW)) {   // each person logs in once; every scenario's context starts from that session
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } }); const page = await ctx.newPage();
    await page.goto(BASE + '/login');
    const vb = page.locator('a:has-text("View in Browser")'); await vb.waitFor({ timeout: 5000 }).then(() => vb.click()).catch(() => {});
    await page.fill('#input_loginId', u); await page.fill('#input_password-input', PW[u]); await page.click('#saveSetting');
    await page.waitForURL(/channels|select_team|landing/, { timeout: 30000 }).catch(() => {}); await page.waitForTimeout(1500);
    await page.goto(`${BASE}/${TEAM}/channels/qa-features`).catch(() => {}); await page.waitForSelector('#post_textbox', { timeout: 60000 }).catch(() => {}); await page.waitForTimeout(1500); await dismissTours(page);
    states[u] = await ctx.storageState(); await ctx.close();
  }

  // ═════════════ the ones that wait for the clock, beside the rest (their lists are made first, so that no draft of theirs is about while the others play) ═════════════
  const pre = {}; for (const k of ['d5', 'd6', 'd8']) if (!only || only.includes(k)) pre[k] = await make();
  const long = Promise.all([
    scenario('d5', ['user-1'], async (S, P, X) => {
      const R = { l: pre.d5 }; const p = P['user-1']; let c, set;
      await S(1, 'API', givenList(R));
      await S(2, 'API', async () => { set = await deadlineInMinutes(R.l, 4); return `deadline ${new Date(set.deadline).toLocaleTimeString()} set at ${new Date(set.setAt).toLocaleTimeString()}, through the API as user-1`; });
      await S(3, 'page', async () => { c = center(p, R.l); await c.scrollIntoViewIfNeeded(); const s = await until(c, s => /4 minutes left/.test(s.timeLeft)); await X.shot('full', 'user-1', c); need(s.timeLeft === '4 minutes left' && s.bar && s.bar.ratio >= 95, `time left "${s.timeLeft}", bar ${J(s.bar)}`); return `"${s.timeLeft}", bar ${s.bar.ratio}% full (${s.bar.colour})`; });
      await S(4, 'page', async () => { await sleep(Math.max(0, set.setAt + 2 * MIN - Date.now())); return 'waited 2 minutes; the page was not reloaded'; });
      await S(5, 'page', async () => { const s = await snap(c); await X.shot('half', 'user-1', c); need(s.timeLeft === '2 minutes left' && s.bar && s.bar.ratio >= 38 && s.bar.ratio <= 62, `time left "${s.timeLeft}", bar ${J(s.bar)}`); return `"${s.timeLeft}", bar ${s.bar.ratio}% full`; });
      // beyond the scenario's steps: the Rule's warning in the last quarter and the last tenth, watched on the same card as the same deadline runs out
      const seen = []; let last = '';
      while (Date.now() < set.deadline - 1500) { const s = await snap(c).catch(() => null); if (s && s.bar) { const k = s.bar.warns || 'none'; if (k !== last) { last = k; seen.push(`at ${s.bar.now}% left: ${k === 'none' ? 'no warning' : k}, bar ${s.bar.colour}, text ${s.timeLeftColour}, "${s.timeLeft}"`); if (k !== 'none') await X.shot(`bar-${k}`, 'user-1', c); } } await sleep(500); }
      X.res.note += ` Beyond the steps, the same bar was watched to its end: ${seen.join('; ')}.`;
    }),
    scenario('d6', ['keith.ryan', 'user-1'], async (S, P, X) => {
      const R = { l: pre.d6 }; const k = P['keith.ryan'], p = P['user-1']; let c, set;
      await S(1, 'API', givenList(R));
      await S(2, 'API', async () => { set = await deadlineInMinutes(R.l, 2); return `deadline ${new Date(set.deadline).toLocaleTimeString()}, through the API as user-1`; });
      await S(3, 'page', logged(k, 'keith.ryan'));
      await S(4, 'page', async () => { c = center(k, R.l); await c.scrollIntoViewIfNeeded(); const s = await until(c, s => !!s.bar && !!s.timeLeft); const s2 = await until(c, x => x.bar && x.bar.ratio < s.bar.ratio, 15000); need(s.bar && s.bar.ratio > 0 && /minutes? left/.test(s.timeLeft) && !s.tag, `bar ${J(s.bar)}, "${s.timeLeft}", label "${s.tag}"`); need(s2.bar && s2.bar.ratio < s.bar.ratio, 'the bar did not get shorter in 15 seconds'); return `"${s.timeLeft}", bar ${s.bar.ratio}% full, and ${s2.bar.ratio}% a little later`; });
      await S(5, 'page', async () => { await sleep(Math.max(0, set.deadline + 3000 - Date.now())); return 'waited until 3 seconds after the deadline\'s minute; the page was not reloaded'; });
      await S(6, 'page', async () => { const s = await snap(c); await X.shot('overdue', 'keith.ryan', c); need(/^Overdue/.test(s.tag) && !s.bar && !s.timeLeft, `label "${s.tag}", bar ${J(s.bar)}, time left "${s.timeLeft}"`); need(/less than a minute/.test(s.tag), `the label does not say by how much: "${s.tag}"`); return `label "${s.tag}", no bar; under the name: "${s.deadline}"`; });
      await S(7, 'API', async () => { const posts = await rootPostsAbout(R.l, R.l.published_at); need(posts.length === 0, posts.map(x => x.type + ': ' + x.message).join(' / ')); const after = await k.locator(`#post_${R.l.post_id}`).evaluate(el => { const all = [...document.querySelectorAll('#postListContent [id^="post_"]')]; return all.slice(all.indexOf(el) + 1).filter(e => /overdue|deadline/i.test(e.innerText) && !e.querySelector('[data-testid="todoListCard"]')).length; }); need(after === 0, `${after} later messages on the page speak of a deadline`); return 'no message about the list in the channel besides its card (the channel\'s posts from the API, and the page)'; });
      await S(8, 'page', async () => { await tick(k, c, 'Write release notes'); });
      await S(9, 'page', async () => { const s = await until(c, s => /1 \/ 3/.test(s.ring)); need(s.ring === '1 / 3', `ring "${s.ring}"`); return `ring "${s.ring}", still "${s.tag}"`; });
      await S(10, 'page', async () => { const pc = center(p, R.l); await pc.scrollIntoViewIfNeeded(); const t = await setDeadline(p, pc, 1, { change: true }); return `user-1, on the card: ${t.toLocaleString()}`; });
      await S(11, 'page', async () => { const s = await until(c, s => /day left/.test(s.timeLeft)); await X.shot('moved', 'keith.ryan', c); need(s.timeLeft === '1 day left' && s.bar && s.bar.ratio > 0 && !/Overdue/.test(s.text), `time left "${s.timeLeft}", bar ${J(s.bar)}, label "${s.tag}"`); return `"${s.timeLeft}", bar ${s.bar.ratio}% full, no label`; });
    }),
    scenario('d8', ['user-1'], async (S, P, X) => {
      const R = { l: pre.d8 }; const p = P['user-1']; let c, set;
      await S(1, 'API', givenList(R));
      await S(2, 'API', async () => { set = await deadlineInMinutes(R.l, 2); return `deadline ${new Date(set.deadline).toLocaleTimeString()}, through the API as user-1`; });
      await S(3, 'page', async () => { await sleep(Math.max(0, set.setAt + 3 * MIN + 2000 - Date.now())); return 'waited 3 minutes'; });
      await S(4, 'page', async () => { c = center(p, R.l); await c.scrollIntoViewIfNeeded(); await completeOnCard(p, c); return 'user-1 checked the three items on the card and confirmed'; });
      await S(5, 'page', async () => { const s = await until(c, s => /Completed/.test(s.tag)); await X.shot('late', 'user-1', c); need(s.tag === 'Completed 1 minute late', `label "${s.tag}"`); const told = await completedPosts(R.l); const txt = told.length ? await postText(p, told[0].id).catch(() => told[0].message) : ''; return `label "${s.tag}"; the channel is told: "${txt}"`; });
    }),
  ]);

  // ═════════════ list.feature ═════════════
  await scenario('l1', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const p = P['user-1'], k = P['keith.ryan']; let c, d, known, kCards;
    await S(1, 'page', logged(p, 'user-1'));
    await S(2, 'page', async () => { known = await knownDrafts(); kCards = await k.locator(CARD).count(); await say(p, `/todo ${NAME}`); });
    await S(3, 'page', async () => { ({ d, c } = await newDraft(p, known)); const s = await snap(c); await X.shot('draft', 'user-1', c); need(s.name === NAME && s.state === 'draft' && s.todo.length === 0 && !s.doneSide, J(s)); return `card "${s.name}", no items: "${s.empty.join(' ')}"`; });
    await S(4, 'page', async () => { const s = await snap(c); need(s.draft === W.draft && s.draftNote === W.draftNote, `marker "${s.draft}", beside it "${s.draftNote}"`); return `marker "${s.draft}"${s.draftShown !== s.draft ? ` (shown in capitals by the style: "${s.draftShown}")` : ''}, beside it "${s.draftNote}"`; });
    await S(5, 'page', async () => {
      await pause(k, 600); const n = await k.locator(`#post_${d.id}`).count(), drafts = await k.locator(`${CARD}[data-state="draft"]`).count(), cards = await k.locator(CARD).count();
      need(n === 0 && drafts === 0 && cards === kCards, `on keith.ryan's page: the draft's card ${n}, draft cards ${drafts}, cards ${kCards} -> ${cards}`);
      const r = await api('keith.ryan', 'GET', `/todolists/${d.id}`), a = await api('sysadmin', 'GET', `/todolists/${d.id}`), kd = await draftsOf('keith.ryan'), ad = await draftsOf('sysadmin');
      need(r.status >= 400 && a.status >= 400 && !kd.some(x => x.id === d.id) && !ad.some(x => x.id === d.id), `API: keith ${r.status}, sysadmin ${a.status}`);
      await X.shot('keith-sees-nothing', 'keith.ryan');
      return `nothing new on keith.ryan's open page (no draft card, the same ${cards} cards as before); asked directly, the server answers keith.ryan ${r.msg} and sysadmin ${a.msg}`;
    });
    await S(6, 'page', async () => { await p.reload(); await p.waitForSelector('#post_textbox'); await clearOverlays(p); await X.banner('l1 · step 6 · When I reload the page'); });
    await S(7, 'page', async () => { c = center(p, d); await c.waitFor(); const s = await snap(c); need(s.name === NAME && s.draft === W.draft, J(s)); return `still there after the reload, "${s.name}", marked "${s.draft}"`; });
    await S(8, 'page', async () => { await c.scrollIntoViewIfNeeded(); await openEdit(p, c); for (const t of THREE) await editAdd(p, c, t); await editSave(p, c); const s = await until(c, s => s.todo.length === 3); need(same(s.todo, THREE), J(s.todo)); return s.todo.join(', '); });
    await S(9, 'page', async () => { await c.locator('button:has-text("Publish")').click(); await pause(p, 1200); });
    await S(10, 'page', async () => { const l = await getList(d.id); need(l.post_id, 'the list has no message'); const kc = center(k, l); await kc.waitFor(); const s = await until(kc, s => !!s.ring); await X.shot('published-keith', 'keith.ryan', kc); need(s.name === NAME && s.owner === 'user-1' && s.ownerAvatar && s.ring === '0 / 3' && !s.draft, J(s)); return `keith.ryan's page, not reloaded: "${s.name}", owner ${s.owner} with the picture, ring "${s.ring}"`; });
  });

  await scenario('l2', ['user-1'], async (S, P, X) => {
    const p = P['user-1']; let before, cards, hints, dm;
    const hint = () => p.locator('#postListContent .post').filter({ hasText: '/todo <name>' });
    await S(1, 'page', logged(p, 'user-1'));
    await S(2, 'page', async () => { before = (await draftsOf('user-1')).length; cards = await p.locator(CARD).count(); hints = await hint().count(); await say(p, '/todo'); });
    await S(3, 'page', async () => { const n = (await draftsOf('user-1')).length, c2 = await p.locator(CARD).count(); need(n === before && c2 === cards, `drafts ${before} -> ${n}, cards on the page ${cards} -> ${c2}`); return `no new card on the page; user-1's drafts in the channel: ${n}, as before`; });
    await S(4, 'page', async () => { const n = await hint().count(); await X.shot('hint', 'user-1'); need(n === hints + 1, `messages that show "/todo <name>": ${hints} -> ${n}`); const t = flat(await hint().last().locator('.post-message__text').innerText()); need(t.includes('/todo <name>'), t); return `told, in a message only user-1 sees: "${t}"`; });
    await S(5, 'page', async () => {
      dm = (await api('user-1', 'POST', '/channels/direct', [ids['user-1'], ids['keith.ryan']])).data; before = ((await api('user-1', 'GET', `/channels/${dm.id}/todolists/drafts`)).data || []).length;
      await p.goto(`${BASE}/${TEAM}/messages/@keith.ryan`); await p.waitForSelector('#post_textbox'); await clearOverlays(p); await X.banner('l2 · step 5 · When I send "/todo Release 2.0" in my direct messages with keith.ryan'); await pause(p, 800);
      await say(p, `/todo ${NAME}`);
    });
    await S(6, 'page', async () => { const n = ((await api('user-1', 'GET', `/channels/${dm.id}/todolists/drafts`)).data || []).length; const c2 = await p.locator(CARD).count(); const t = flat(await p.locator('#postListContent .post').last().locator('.post-message__text').innerText().catch(() => '')); await X.shot('dm', 'user-1'); need(n === before && c2 === 0, `drafts ${before} -> ${n}; cards in the direct messages: ${c2}`); return `no card, no draft; told: "${t}"`; });
  });

  await scenario('l3', ['user-1'], async (S, P, X) => {
    const p = P['user-1']; let before, cards, told; const long = 'N'.repeat(101);
    const msg = () => p.locator('#postListContent .post').filter({ hasText: 'too long' });
    await S(1, 'page', logged(p, 'user-1'));
    await S(2, 'page', async () => { before = (await draftsOf('user-1')).length; cards = await p.locator(CARD).count(); told = await msg().count(); await say(p, '/todo ' + long); });
    await S(3, 'page', async () => { const n = (await draftsOf('user-1')).length, c2 = await p.locator(CARD).count(); await X.shot('too-long', 'user-1'); need(n === before && c2 === cards, `drafts ${before} -> ${n}, cards ${cards} -> ${c2}`); const m = await msg().count(); const last = flat(await p.locator('#postListContent .post').last().innerText()); need(m === told + 1, `not told that it is too long; the last message on the page: "${last.slice(-200)}"`); const t = flat(await msg().last().locator('.post-message__text').innerText()); return `no draft; told: "${t}"`; });
  });

  await scenario('l4', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const p = P['user-1'], k = P['keith.ryan']; let c, d, known; const t0 = Date.now() - 2000;
    await S(1, 'page', logged(p, 'user-1'));
    await S(2, 'page', async () => { known = await knownDrafts(); await say(p, `/todo ${NAME}`); ({ d, c } = await newDraft(p, known)); });
    await S(3, 'page', async () => { const b = c.locator('button:has-text("Publish")'); await X.shot('empty-draft', 'user-1', c); need(await b.isDisabled(), 'Publish is enabled'); const r = await api('user-1', 'POST', `/todolists/${d.id}/publish`); need(r.status >= 400, `asked directly, the server published it: ${r.msg}`); return `the Publish button is disabled; asked directly, the server answers ${r.msg}`; });
    await S(4, 'page', async () => { await c.locator('button:has-text("Discard")').click(); await pause(p, 1200); });
    await S(5, 'page', async () => { need((await p.locator(`#post_${d.id}`).count()) === 0, 'the draft card is still on the page'); const ds = await draftsOf('user-1'); need(!ds.some(x => x.id === d.id), 'still among the drafts'); return 'no card, and not among user-1\'s drafts'; });
    await S(6, 'page', async () => { const posts = (await channelPosts(d, t0)).filter(x => J(x.props || {}).includes(d.id)); const l = await api('user-1', 'GET', `/todolists/${d.id}`); need(posts.length === 0 && (await k.locator(`#post_${d.id}`).count()) === 0 && !(l.data && l.data.post_id), `${posts.length} posts carry it`); return 'no message of it on either page, none among the channel\'s posts'; });
  });

  await scenario('l5', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; const to = 'Release 2.0 — web and mobile';
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(p, 'user-1'));
    await S(3, 'page', async () => { const c = center(p, R.l); await c.waitFor(); await center(k, R.l).waitFor(); await c.locator('button[aria-label="Rename list"]').click(); await pause(p); await c.locator('.TodoListName__input input').fill(to); await pause(p); const ks = await snap(center(k, R.l)); need(ks.name === NAME, `before it is saved keith.ryan sees "${ks.name}"`); await c.locator('.TodoListName__actions button:has-text("Save")').click(); await pause(p, 900); const s = await until(c, s => s.name === to); need(s.name === to, `name "${s.name}" ${s.notices.join(' ')}`); return 'until it was saved keith.ryan saw the old name'; });
    await S(4, 'page', async () => { const s = await until(center(k, R.l), s => s.name === to); await X.shot('renamed-keith', 'keith.ryan', center(k, R.l)); need(s.name === to, `keith.ryan sees "${s.name}"`); return `"${s.name}"`; });
    await S(5, 'page', async () => { const s = await snap(center(p, R.l)), s2 = await snap(center(k, R.l)); need(same(s.todo, THREE) && same(s2.todo, THREE) && s.ring === '0 / 3', J([s.todo, s2.todo])); return s.todo.join(', '); });
  });

  await scenario('l6', ['sysadmin'], async (S, P, X) => {
    const R = {}; const a = P.sysadmin; const to = 'Release 2.1'; let c;
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(a, 'sysadmin'));
    await S(3, 'page', async () => { c = center(a, R.l); await c.waitFor(); await rename(a, c, to); });
    await S(4, 'page', async () => { await openEdit(a, c); await editAdd(a, c, 'Announce the release'); await editSave(a, c); });
    await S(5, 'page', async () => { let s = await until(c, s => s.name === to && /Show 1 more/.test(s.todoMore)); need(s.name === to, `name "${s.name}"`); await c.locator('.TodoListSide--todo .TodoListShowMore').click(); s = await until(c, s => s.todo.length === 4); await X.shot('admin', 'sysadmin', c); need(same(s.todo, [...THREE, 'Announce the release']) && s.ring === '0 / 4', J([s.todo, s.ring])); return `"${s.name}", ring "${s.ring}", to do: ${s.todo.join(', ')}`; });
    await S(6, 'page', async () => { const s = await snap(c); const l = await getList(R.l.id); need(s.owner === 'user-1' && l.owner_id === ids['user-1'], `owner on the card: ${s.owner}`); return `owner on the card: ${s.owner}`; });
  });

  await scenario('l7', ['keith.ryan'], async (S, P, X) => {
    const R = {}; const k = P['keith.ryan']; let c, rs;
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(k, 'keith.ryan'));
    await S(3, 'page', async () => { c = center(k, R.l); await c.waitFor(); const s = await snap(c); await X.shot('member', 'keith.ryan', c); need(s.buttons.length === 0 && !s.deadlineSlot, `controls on the card: ${s.buttons.join(', ')}`); need(s.checks.length === 3 && s.checks.every(x => !x.disabled), 'the items cannot be checked'); return 'no button on the card at all; three checkboxes'; });
    await S(4, 'page', async () => { const items = await postMenu(k, R.l); await X.shot('menu', 'keith.ryan'); await k.keyboard.press('Escape'); need(items.length > 3 && !items.some(t => /delete/i.test(t)), items.join(', ')); return `menu: ${items.join(', ')}`; });
    await S(5, 'API', async () => {
      const l = await getList(R.l.id, 'keith.ryan');
      rs = [await api('keith.ryan', 'PUT', `/todolists/${l.id}/name`, { name: 'Taken over' }),
        await api('keith.ryan', 'PUT', `/todolists/${l.id}/items`, editBody(l, [...l.items.map(i => ({ id: i.id, text: i.text })), { text: 'Sneaked in' }])),
        await api('keith.ryan', 'DELETE', `/todolists/${l.id}`), await api('keith.ryan', 'DELETE', `/posts/${l.post_id}`)];
      return 'PUT name, PUT items (one more item), DELETE the list, and DELETE its message, with keith.ryan\'s session';
    });
    await S(6, 'API', async () => { need(rs.every(r => r.status >= 400), rs.map(r => r.msg).join(' | ')); return rs.map(r => r.msg).join(' | '); });
    await S(7, 'API', async () => { const l = await getList(R.l.id); const s = await snap(c); need(l.name === NAME && same(l.items.map(i => i.text), THREE) && l.delete_at === 0 && s.name === NAME && same(s.todo, THREE), J([l.name, l.items.map(i => i.text), s.name])); return 'name and items as before, on the page and from the API'; });
  });

  await scenario('l8', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan'];
    await S(1, 'API', givenList(R));
    await S(2, 'page', async () => { await center(k, R.l).waitFor(); await openThread(k, R.l); await replyInThread(k, 'highlights only?'); });
    await S(3, 'page', async () => { await center(p, R.l).waitFor(); await openThread(p, R.l); need((await p.locator('#sidebar-right').innerText()).includes('highlights only?'), 'user-1 does not see keith.ryan\'s reply in the thread'); await replyInThread(p, 'yes'); });
    await S(4, 'page', async () => { await p.waitForTimeout(1000); const t = flat(await p.locator(`#post_${R.l.post_id} .ThreadFooter`).innerText()), t2 = flat(await k.locator(`#post_${R.l.post_id} .ThreadFooter`).innerText()); await X.shot('replies', 'user-1'); need(/\b2 replies/.test(t) && /\b2 replies/.test(t2), `under the card: "${t}"`); return 'the card\'s message shows "2 replies" on both pages'; });
    await S(5, 'page', async () => { const s = await snap(center(p, R.l)); const l = await getList(R.l.id); need(s.name === NAME && same(s.todo, THREE) && s.ring === '0 / 3' && l.revision === R.l.revision, J([s.name, s.todo, s.ring])); return `"${s.name}", ${s.todo.join(', ')}, ring "${s.ring}"`; });
  });

  await scenario('l9', ['keith.ryan'], async (S, P, X) => {
    const R = {}; const k = P['keith.ryan'];
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(k, 'keith.ryan'));
    await S(3, 'page', async () => { await center(k, R.l).waitFor(); await openThread(k, R.l); const s = await snap(inThread(k)); need(s.name === NAME && same(s.todo, THREE) && s.ring === '0 / 3' && s.checks.length === 3, J(s)); return 'the card is at the top of the thread, the same'; });
    await S(4, 'page', async () => { await tick(k, inThread(k), 'Write release notes'); await X.shot('thread', 'keith.ryan'); });
    await S(5, 'page', async () => { const s = await until(center(k, R.l), s => s.done.length === 1); need(same(s.done.map(d => [d.text, d.by]), [['Write release notes', 'keith.ryan']]) && s.ring === '1 / 3' && !s.todo.includes('Write release notes'), J([s.done, s.ring, s.todo])); return `in the channel: done "${s.done[0].text}" by ${s.done[0].by}, ring "${s.ring}"`; });
    await S(6, 'page', async () => {
      const items = await postMenu(k, R.l); need(items.includes('Pin to Channel'), items.join(', ')); await k.locator('[role="menuitem"]:has-text("Pin to Channel")').click(); await pause(k, 900);
      await k.locator('#channelHeaderPinButton, #channelPinnedPostCountText, button[aria-label*="inned" i]').first().click(); await pause(k, 1200);
    });
    await S(7, 'page', async () => {
      const sum = k.locator('#sidebar-right .attachment--todo-list').first(); await sum.waitFor(); await X.shot('pinned', 'keith.ryan');
      const head = flat(await k.locator('#sidebar-right').innerText()).slice(0, 40);
      const t = flat(await sum.innerText()); const boxes = await sum.locator('input, button').count(); const isSummary = await sum.locator('[data-testid="todoListSummary"]').count();
      need(/Pinned/i.test(head), `the right-hand side is not the pinned messages: "${head}"`);
      need(t.includes(NAME) && t.includes('1 / 3') && boxes === 0, `"${t}", ${boxes} controls`); return `in the pinned messages: "${t}", no checkbox or button${isSummary ? ' (the summary)' : ''}`;
    });
  });

  await scenario('l10', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let prev, line;
    const prevOf = (page, sel) => page.evaluate(s => { const el = document.querySelector(s); if (!el) return null; const all = [...document.querySelectorAll('#postListContent [id^="post_"]')]; const i = all.indexOf(el.closest('[id^="post_"]')); return i > 0 ? all[i - 1].id : 'first'; }, sel);
    await S(1, 'API', givenList(R));
    await S(2, 'API', async () => { const r = await apiCheck('keith.ryan', R.l, 'Write release notes'); need(r.status === 200, r.msg); return 'through the API as keith.ryan'; });
    await S(3, 'API', async () => { const r = await api('keith.ryan', 'POST', '/posts', { channel_id: CH['qa-features'], root_id: R.l.post_id, message: 'highlights only?' }); need(r.status === 201, r.msg); return 'through the API as keith.ryan'; });
    await S(4, 'page', logged(p, 'user-1'));
    await S(5, 'page', async () => { await center(p, R.l).waitFor(); await center(k, R.l).waitFor(); prev = await prevOf(p, `#post_${R.l.post_id}`); const items = await postMenu(p, R.l); need(items.includes('Delete'), items.join(', ')); await p.locator('[role="menuitem"]:has-text("Delete")').click(); await pause(p, 800); return `the menu: ${items.join(', ')}`; });
    await S(6, 'page', async () => { const m = modal(p, 'todoListDeleteModal'); await m.waitFor(); const t = await readModal(m); await X.shot('confirm', 'user-1'); need(t.title === W.delTitle(NAME), `title: "${t.title}"`); need(t.text === W.delText(3, 1), `text: "${t.text}"`); need(same(t.buttons, W.delButtons), `actions: ${t.buttons.join(', ')}`); return `title "${t.title}"; text "${t.text}"; actions ${t.buttons.map(b => `"${b}"`).join(' and ')}`; });
    await S(7, 'page', async () => { await modal(p, 'todoListDeleteModal').locator('.modal-footer button:has-text("Delete list")').click(); await pause(p, 1500); });
    await S(8, 'page', async () => {
      line = p.locator(`#post_${R.l.post_id}`); await p.locator(`#post_${R.l.post_id} .post-message__text`).waitFor(); await X.shot('line', 'user-1');
      const t = await postText(p, R.l.post_id); const now = await prevOf(p, `#post_${R.l.post_id}`); const mention = await line.locator('.post-message__text [data-mention="user-1"], .post-message__text .mention-link').allInnerTexts();
      need(t === W.line('user-1', NAME, 1, 3), `the line reads: "${t}"`); need(mention.some(x => x.trim() === '@user-1'), `"@user-1" is not a mention (${J(mention)})`); need((await center(p, R.l).count()) === 0, 'the card is still there'); need(now === prev, `the line is not where the card was (after ${now}, the card was after ${prev})`);
      return `"${t}", "@user-1" a mention (a link that opens the profile), in the card's place (the same message, after the same message as before)`;
    });
    await S(9, 'page', async () => {
      const t = flat(await line.innerText()); need(/1 reply/.test(t), `no thread under the line: "${t.slice(-80)}"`);
      await line.locator('[data-testid="thread-footer-reply-button"]').first().click(); await p.locator('#sidebar-right').waitFor(); await pause(p, 1000); await X.shot('thread', 'user-1');
      const r = flat(await p.locator('#sidebar-right').innerText()); need(r.includes('highlights only?'), r.slice(0, 200)); return 'the line shows "1 reply"; opened, the thread has "highlights only?"';
    });
    await S(10, 'page', async () => { await k.locator(`#post_${R.l.post_id} .post-message__text`).waitFor(); const t = await postText(k, R.l.post_id); const foot = flat(await k.locator(`#post_${R.l.post_id}`).innerText()); await X.shot('line-keith', 'keith.ryan'); need((await center(k, R.l).count()) === 0 && t === W.line('user-1', NAME, 1, 3) && /1 reply/.test(foot), `${t} / ${foot.slice(-60)}`); return `keith.ryan's page, not reloaded: "${t}", with "1 reply"`; });
  });

  // ═════════════ items.feature ═════════════
  await scenario('i1', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c; const want = ['Announce the release', 'Write release notes', 'Tag v2.0.0'];
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(p, 'user-1'));
    await S(3, 'page', async () => { c = center(p, R.l); await c.waitFor(); await center(k, R.l).waitFor(); await openEdit(p, c); const s = await snap(c); need(same(s.editing, THREE), J(s.editing)); });
    await S(4, 'page', async () => { await editAdd(p, c, 'Announce the release'); const s = await snap(c); need(same(s.editing, [...THREE, 'Announce the release']), J(s.editing)); return 'added at the end'; });
    await S(5, 'page', async () => { const { row } = await editRow(c, 'Tag the release'); await row.locator('input').fill('Tag v2.0.0'); await pause(p); });
    await S(6, 'page', async () => { for (let i = 0; i < 3; i++) { const { row } = await editRow(c, 'Announce the release'); await row.locator('button[aria-label^="Move up"]').click(); await pause(p); } const s = await snap(c); need(s.editing[0] === 'Announce the release', J(s.editing)); return 'three presses of "Move up", one place each'; });
    await S(7, 'page', async () => { await editRemove(p, c, 'Update the changelog'); await X.shot('editor', 'user-1', c); const ks = await snap(center(k, R.l)); need(same(ks.todo, THREE), `keith.ryan already sees ${J(ks.todo)}`); return 'until it is saved keith.ryan still sees the three items as they were'; });
    await S(8, 'page', async () => { await editSave(p, c); });
    await S(9, 'page', async () => { const s = await until(c, s => same(s.todo, want)); need(same(s.todo, want), J([s.todo, s.notices])); return s.todo.join(', '); });
    await S(10, 'page', async () => { const s = await until(center(k, R.l), s => same(s.todo, want)); need(same(s.todo, want), J(s.todo)); return 'keith.ryan\'s page, not reloaded: ' + s.todo.join(', '); });
    await S(11, 'page', async () => { const s = await snap(c); need(s.ring === '0 / 3', s.ring); return `ring "${s.ring}"`; });
  });

  await scenario('i2', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c;
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(p, 'user-1'));
    await S(3, 'page', async () => { c = center(p, R.l); await c.waitFor(); await openEdit(p, c); });
    await S(4, 'page', async () => { await editRemove(p, c, 'Tag the release'); const s = await snap(c); need(!s.editing.includes('Tag the release'), J(s.editing)); });
    await S(5, 'page', async () => { await editCancel(p, c); });
    await S(6, 'page', async () => { const s = await until(c, s => s.todo.length === 3); const l = await getList(R.l.id); need(same(s.todo, THREE) && same(l.items.map(i => i.text), THREE), J(s.todo)); return s.todo.join(', '); });
  });

  await scenario('i3', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c;
    await S(1, 'API', givenList(R, 'Hotfix', ['Ship it']));
    await S(2, 'page', logged(p, 'user-1'));
    await S(3, 'page', async () => { c = center(p, R.l); await c.waitFor(); await openEdit(p, c); });
    await S(4, 'page', async () => {
      const { row } = await editRow(c, 'Ship it'); const b = row.locator('button[aria-label^="Remove item"]'); await X.shot('only-item', 'user-1', c); need(await b.isDisabled(), 'the remove button of the only item is enabled');
      const l = await getList(R.l.id); const r = await api('user-1', 'PUT', `/todolists/${l.id}/items`, editBody(l, [], [l.items[0].id]));
      need(r.status >= 400 && (await getList(R.l.id)).items.length === 1, `the server removed it: ${r.msg}`); return `its remove button is disabled; asked directly, the server answers ${r.msg}`;
    });
  });

  await scenario('i4', ['user-1'], async (S, P, X) => {
    const p = P['user-1']; let c, d, known; const long = 'x'.repeat(201);
    await S(1, 'page', logged(p, 'user-1'));
    await S(2, 'page', async () => { known = await knownDrafts(); await say(p, `/todo ${NAME}`); ({ d, c } = await newDraft(p, known)); return 'made on the page with /todo'; });
    await S(3, 'page', async () => { await c.scrollIntoViewIfNeeded(); await openEdit(p, c); const i = c.locator('.TodoListEditor__add input'); await i.fill(long); await pause(p); await i.press('Enter'); await pause(p); });
    await S(4, 'page', async () => {
      const s = await snap(c); const t = flat(await c.locator('.TodoListSide--editing').innerText()); await X.shot('too-long', 'user-1', c);
      need(s.editing.length === 0, `items in the edit: ${s.editing.length}`); need(/too long/i.test(t), `told: "${t}"`);
      const l = await getList(d.id); const r = await api('user-1', 'PUT', `/todolists/${d.id}/items`, editBody(l, [{ text: long }]));
      need(r.status >= 400 && (await getList(d.id)).items.length === 0, `the server took it: ${r.msg}`);
      await editCancel(p, c).catch(() => {}); await api('user-1', 'DELETE', `/todolists/${d.id}`);   // tidying: the draft is discarded once the step is judged
      return `not added; told "${(t.match(/[^|]*too long[^|]*/i) || [''])[0].trim()}"; asked directly, the server answers ${r.msg}`;
    });
  });

  await scenario('i5', ['keith.ryan', 'user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c;
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(k, 'keith.ryan'));
    await S(3, 'page', async () => { c = center(k, R.l); await c.waitFor(); await center(p, R.l).waitFor(); await tick(k, c, 'Write release notes'); });
    await S(4, 'page', async () => { const s = await until(c, s => s.done.length === 1); await X.shot('checked', 'keith.ryan', c); need(same(s.done.map(d => [d.text, d.by, d.avatar]), [['Write release notes', 'keith.ryan', true]]), J(s.done)); return `done: "${s.done[0].text}", with keith.ryan's picture and username`; });
    await S(5, 'page', async () => { const s = await snap(c); need(same(s.todo, THREE.slice(1)), J(s.todo)); return 'to do: ' + s.todo.join(', '); });
    await S(6, 'page', async () => { const s = await snap(c); need(s.ring === '1 / 3', s.ring); return `ring "${s.ring}"`; });
    await S(7, 'page', async () => { const s = await until(center(p, R.l), s => s.done.length === 1); need(same(s.done.map(d => [d.text, d.by]), [['Write release notes', 'keith.ryan']]) && same(s.todo, THREE.slice(1)) && s.ring === '1 / 3', J([s.done, s.todo, s.ring])); return 'user-1\'s page, not reloaded: the same'; });
  });

  await scenario('i6', ['keith.ryan', 'user-1', 'sysadmin'], async (S, P, X) => {
    const R = {}; let rs;
    await S(1, 'API', givenList(R));
    await S(2, 'API', async () => { const r = await apiCheck('keith.ryan', R.l, 'Write release notes'); need(r.status === 200, r.msg); return 'through the API as keith.ryan'; });
    await S(3, 'page', async () => {
      const out = [];
      for (const u of ['keith.ryan', 'user-1', 'sysadmin']) {
        const c = center(P[u], R.l); await c.waitFor(); const s = await until(c, s => s.done.length === 1); need(s.done.length === 1 && s.doneControls === 0 && !s.checks.some(x => x.label === 'Write release notes'), `${u}: ${s.doneControls} controls on the done side`);
        if (u !== 'keith.ryan') { await openEdit(P[u], c); const e = await snap(c); need(!e.editing.includes('Write release notes'), `${u}: the edit holds the done item`); await editCancel(P[u], c); }
        out.push(u);
      }
      await X.shot('final', 'user-1', center(P['user-1'], R.l)); return `${out.join(', ')}: the done item is text with a name, no checkbox or button; the edit (user-1, sysadmin) does not hold it`;
    });
    await S(4, 'API', async () => { rs = []; for (const u of ['keith.ryan', 'user-1', 'sysadmin']) rs.push([u, await api(u, 'DELETE', `/todolists/${R.l.id}/items/${item(R.l, 'Write release notes').id}/check`)]); return 'DELETE …/items/{item}/check with each one\'s session'; });
    await S(5, 'API', async () => { need(rs.every(([, r]) => r.status >= 400), rs.map(([u, r]) => `${u}: ${r.msg}`).join(' | ')); return rs.map(([u, r]) => `${u}: ${r.msg}`).join(' | '); });
    await S(6, 'page', async () => { const l = await getList(R.l.id); const s = await snap(center(P['user-1'], R.l)); need(item(l, 'Write release notes').done_by === ids['keith.ryan'] && same(s.done.map(d => [d.text, d.by]), [['Write release notes', 'keith.ryan']]), J(s.done)); return 'still done, by keith.ryan'; });
  });

  await scenario('i7', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c, rs;
    await S(1, 'API', givenList(R));
    await S(2, 'API', async () => { const r = await apiCheck('keith.ryan', R.l, 'Write release notes'); need(r.status === 200, r.msg); return 'through the API as keith.ryan'; });
    await S(3, 'page', logged(p, 'user-1'));
    await S(4, 'page', async () => { c = center(p, R.l); await c.waitFor(); await until(c, s => s.done.length === 1); await openEdit(p, c); });
    await S(5, 'page', async () => { const s = await snap(c); await X.shot('edit', 'user-1', c); need(same(s.editing, THREE.slice(1)), J(s.editing)); await editCancel(p, c); return 'the edit holds: ' + s.editing.join(', '); });
    await S(6, 'API', async () => {
      const l = await getList(R.l.id); const d = item(l, 'Write release notes'); const rest = l.items.filter(i => !i.done_by).map(i => ({ id: i.id, text: i.text }));
      rs = [await api('user-1', 'PUT', `/todolists/${l.id}/items`, editBody(l, [{ id: d.id, text: 'Write the notes' }, ...rest]))];
      const l2 = await getList(R.l.id);
      rs.push(await api('user-1', 'PUT', `/todolists/${l.id}/items`, editBody(l2, rest, [d.id])));
      return 'PUT items with the done item\'s text changed, then PUT items with the done item among the removed, with user-1\'s session, from the list as it is now';
    });
    await S(7, 'API', async () => { const l = await getList(R.l.id); const d = item(l, 'Write release notes'); need(rs.every(r => r.status >= 400), rs.map(r => r.msg + (r.status < 400 ? ' dropped: ' + J(r.data && r.data.dropped) : '')).join(' | ')); need(d && d.done_by === ids['keith.ryan'] && l.items.length === 3, 'the done item changed'); return rs.map(r => r.msg).join(' | '); });
  });

  await scenario('i8', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan'];
    await S(1, 'API', givenList(R));
    await S(2, 'page', async () => {
      const sel = '.TodoListSide--todo li:has(input[aria-label="Write release notes"]) label'; const a = center(p, R.l).locator(sel), b = center(k, R.l).locator(sel);
      await a.waitFor(); await b.waitFor(); await a.hover(); await b.hover(); await pause(p);
      // the two clicks are sent as plain mouse clicks at the two checkboxes' places, so that neither waits for the other's page
      const at = async l => { const b = await l.boundingBox(); return [b.x + 8, b.y + b.height / 2]; }; const [ax, ay] = await at(a), [bx, by] = await at(b);
      const t = Date.now(); const times = await Promise.all([p.mouse.click(ax, ay).then(() => Date.now() - t), k.mouse.click(bx, by).then(() => Date.now() - t)]); await pause(p, 1200);
      return `both clicked on their own pages, ${Math.abs(times[0] - times[1])} ms apart`;
    });
    await S(3, 'API', async () => { const l = await getList(R.l.id); const d = l.items.filter(i => i.done_by); need(d.length === 1 && d[0].text === 'Write release notes' && l.items.length === 3, J(l.items)); return `done once, by ${d[0].done_by === ids['keith.ryan'] ? 'keith.ryan' : 'user-1'}`; });
    await S(4, 'page', async () => { const s1 = await until(center(p, R.l), s => s.done.length === 1), s2 = await until(center(k, R.l), s => s.done.length === 1); await X.shot('user-1', 'user-1', center(p, R.l)); await X.shot('keith', 'keith.ryan', center(k, R.l)); need(s1.done.length === 1 && s2.done.length === 1 && s1.done[0].by === s2.done[0].by && /user-1|keith\.ryan/.test(s1.done[0].by), J([s1.done, s2.done])); return `both pages name ${s1.done[0].by}` + ([...s1.notices, ...s2.notices].length ? `; the other is told: "${[...s1.notices, ...s2.notices].join(' ')}"` : '; the other is told nothing'); });
    await S(5, 'page', async () => { const s1 = await snap(center(p, R.l)), s2 = await snap(center(k, R.l)); need(s1.ring === '1 / 3' && s2.ring === '1 / 3', J([s1.ring, s2.ring])); return 'ring "1 / 3" on both'; });
  });

  await scenario('i9', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c;
    await S(1, 'API', givenList(R));
    await S(2, 'page', async () => { c = center(p, R.l); await c.waitFor(); await openEdit(p, c); const { row } = await editRow(c, 'Tag the release'); await row.locator('input').fill('Tag v2.0.0'); await pause(p); });
    await S(3, 'page', async () => { const kc = center(k, R.l); await kc.waitFor(); await tick(k, kc, 'Tag the release'); const s = await until(kc, s => s.done.length === 1); need(s.done.length === 1, 'the check did not go through'); });
    await S(4, 'page', async () => { await editSave(p, c); });
    await S(5, 'page', async () => { const s = await until(c, s => s.done.length === 1 && s.editing.length === 0); const l = await getList(R.l.id); await X.shot('told', 'user-1', c); need(same(s.done.map(d => [d.text, d.by]), [['Tag the release', 'keith.ryan']]) && !l.items.some(i => i.text === 'Tag v2.0.0'), J([s.done, s.notices, l.items.map(i => i.text)])); return `done: "${s.done[0].text}", by ${s.done[0].by}`; });
    await S(6, 'page', async () => { const s = await snap(c); const t = s.notices.join(' '); need(/Tag the release/.test(t) && /not applied/.test(t), `told: "${t}"`); return `"${t}"`; });
  });

  await scenario('i10', ['user-1', 'sysadmin'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], a = P.sysadmin; let c, ac;
    await S(1, 'API', givenList(R));
    await S(2, 'page', async () => { c = center(p, R.l); ac = center(a, R.l); await c.waitFor(); await ac.waitFor(); await openEdit(p, c); await openEdit(a, ac); });
    await S(3, 'page', async () => { await editAdd(a, ac, 'Announce the release'); await editSave(a, ac); const s = await until(ac, s => !s.editorOpen); need(!s.editorOpen, 'sysadmin\'s save did not go through: ' + s.notices.join(' ')); });
    await S(4, 'page', async () => { await editRemove(p, c, 'Tag the release'); await editSave(p, c); });
    await S(5, 'page', async () => { const s = await until(c, s => s.notices.length > 0); const t = s.notices.join(' '); await X.shot('refused', 'user-1', c); need(/changed/.test(t) && /not saved|start again/i.test(t), `told: "${t}"; edit: ${J(s.editing)}`); return `"${t}"`; });
    await S(6, 'page', async () => { const l = await getList(R.l.id); const s = await snap(c); need(same(l.items.map(i => i.text), [...THREE, 'Announce the release']), J(l.items.map(i => i.text))); return `4 items: ${l.items.map(i => i.text).join(', ')}; user-1's edit now holds ${s.editing.join(', ')}`; });
  });

  await scenario('i11', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c; const I = n => `Item ${n}`; const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(I);
    await S(1, 'API', givenList(R, NAME, nine));
    await S(2, 'API', async () => { for (const [n, u] of [[1, 'keith.ryan'], [3, 'user-1'], [5, 'keith.ryan'], [7, 'user-1']]) { const r = await apiCheck(u, R.l, I(n)); need(r.status === 200, r.msg); await sleep(60); } return 'through the API: 1 and 5 by keith.ryan, 3 and 7 by user-1'; });
    await S(3, 'page', async () => { c = center(p, R.l); await c.waitFor(); await center(k, R.l).waitFor(); const s = await until(c, s => s.done.length === 3); await X.shot('collapsed', 'user-1', c); need(same(s.todo, [2, 4, 6].map(I)) && s.todoMore === 'Show 2 more', J([s.todo, s.todoMore])); return `${s.todo.join(', ')}, "${s.todoMore}"`; });
    await S(4, 'page', async () => { const s = await snap(c); need(same(s.done.map(d => d.text), [1, 3, 5].map(I)) && s.doneMore === 'Show 1 more', J([s.done, s.doneMore])); return `${s.done.map(d => d.text + ' (' + d.by + ')').join(', ')}, "${s.doneMore}"`; });
    await S(5, 'page', async () => { const s = await snap(c); need(s.ring === '4 / 9', s.ring); return `ring "${s.ring}"`; });
    await S(6, 'page', async () => { await tick(p, c, I(2)); return 'as user-1 (the scenario names nobody)'; });
    await S(7, 'page', async () => { const s = await until(c, s => !s.todo.includes(I(2))); need(same(s.todo, [4, 6, 8].map(I)) && s.todoMore === 'Show 1 more', J([s.todo, s.todoMore])); return `${s.todo.join(', ')}, "${s.todoMore}"`; });
    await S(8, 'page', async () => { const s = await snap(c); need(s.ring === '5 / 9', s.ring); return `ring "${s.ring}"`; });
    await S(9, 'page', async () => { await c.locator('.TodoListSide--todo .TodoListShowMore').click(); await pause(p); });
    await S(10, 'page', async () => { const s = await snap(c); await X.shot('expanded', 'user-1', c); need(same(s.todo, [4, 6, 8, 9].map(I)) && s.todoMore === 'Show less', J([s.todo, s.todoMore])); return `${s.todo.join(', ')}, "${s.todoMore}"`; });
    await S(11, 'page', async () => { const s = await snap(c); need(s.done.length === 3 && same(s.done.map(d => d.text), [1, 3, 5].map(I)) && s.doneMore === 'Show 2 more', J([s.done.map(d => d.text), s.doneMore])); return `${s.done.map(d => d.text).join(', ')}, "${s.doneMore}"`; });
    await S(12, 'page', async () => { const s = await until(center(k, R.l), s => s.done.length === 3 && !s.todo.includes(I(2))); need(same(s.todo, [4, 6, 8].map(I)) && s.todoMore === 'Show 1 more' && s.done.length === 3 && s.doneMore === 'Show 2 more', J([s.todo, s.todoMore, s.doneMore])); return `keith.ryan's page: ${s.todo.join(', ')}, "${s.todoMore}"; done three, "${s.doneMore}"`; });
  });

  await scenario('i12', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1'];
    await S(1, 'API', givenList(R));
    await S(2, 'page', async () => { const c = center(p, R.l); await c.waitFor(); const s = await until(c, s => !!s.ring); need(s.ring === '0 / 3', s.ring); return `ring "${s.ring}"`; });
    await S(3, 'page', async () => { const c = center(p, R.l); const t = flat(await c.locator('.TodoListSide--done .TodoListSide__empty').innerText()); await X.shot('nothing-done', 'user-1', c); need(/nothing (is )?done yet/i.test(t), t); return `the Done side says "${t}"`; });
  });

  await scenario('i13', ['keith.ryan', 'user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c, m, told;
    await S(1, 'API', givenList(R));
    await S(2, 'API', async () => { for (const [t, u] of [['Write release notes', 'user-1'], ['Update the changelog', 'keith.ryan']]) { const r = await apiCheck(u, R.l, t); need(r.status === 200, r.msg); } return 'through the API, by user-1 and keith.ryan'; });
    await S(3, 'page', logged(k, 'keith.ryan'));
    await S(4, 'page', async () => { c = center(k, R.l); await c.waitFor(); await center(p, R.l).waitFor(); await until(c, s => s.done.length === 2); await tick(k, c, 'Tag the release'); });
    await S(5, 'page', async () => { m = modal(k, 'todoListCompleteModal'); await m.waitFor(); const t = await readModal(m); await X.shot('confirm', 'keith.ryan'); need(t.title === W.compTitle(NAME), `title: "${t.title}"`); need(t.text === W.compText, `text: "${t.text}"`); need(same(t.buttons, W.compButtons), `actions: ${t.buttons.join(', ')}`); return `title "${t.title}"; text "${t.text}"; actions ${t.buttons.map(b => `"${b}"`).join(' and ')}`; });
    await S(6, 'page', async () => { await m.locator('.modal-footer button:has-text("Cancel")').click(); await pause(k, 900); });
    await S(7, 'page', async () => { const s = await snap(c); const l = await getList(R.l.id); need(same(s.todo, ['Tag the release']) && s.ring === '2 / 3' && !s.tag && !l.completed_at && !item(l, 'Tag the release').done_by, J([s.todo, s.ring, s.tag])); return `to do: ${s.todo.join(', ')}; ring "${s.ring}"`; });
    await S(8, 'page', async () => { await tick(k, c, 'Tag the release'); m = modal(k, 'todoListCompleteModal'); await m.waitFor(); await pause(k, 500); await m.locator('.modal-footer button:has-text("Complete list")').click(); await pause(k, 1200); });
    await S(9, 'page', async () => { const s = await until(c, s => /Completed/.test(s.tag)); await X.shot('completed', 'keith.ryan', c); need(s.tag === 'Completed' && s.ring === '3 / 3', J([s.tag, s.ring])); return `label "${s.tag}", ring "${s.ring}"`; });
    await S(10, 'page', async () => { const s = await snap(c); need(s.checks.length === 0 && !s.todoSide && s.buttons.length === 0, J([s.checks, s.buttons])); return 'no checkbox, no "Todo" side, no button'; });
    await S(11, 'page', async () => { told = await completedPosts(R.l); need(told.length === 1, `${told.length} messages in the channel tell of it`); const txt = await postText(k, told[0].id); await X.shot('told', 'keith.ryan'); need(txt.includes(`"${NAME}"`) && /completed/.test(txt), txt); return `one message in the channel: "${txt}"`; });
    await S(12, 'page', async () => { const s = await until(center(p, R.l), s => /Completed/.test(s.tag)); const txt = told && told.length ? await postText(p, told[0].id) : ''; need(s.tag === 'Completed' && s.ring === '3 / 3' && s.checks.length === 0 && /completed/.test(txt), J([s.tag, s.ring, s.checks.length, txt])); return `user-1's page, not reloaded: "Completed", "3 / 3", nothing to check, and the message "${txt}"`; });
  });

  await scenario('i14', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c, m;
    await S(1, 'API', givenList(R));
    await S(2, 'API', async () => { for (const t of ['Write release notes', 'Update the changelog']) { const r = await apiCheck('keith.ryan', R.l, t); need(r.status === 200, r.msg); } return 'through the API as keith.ryan'; });
    await S(3, 'page', logged(p, 'user-1'));
    await S(4, 'page', async () => { c = center(p, R.l); await c.waitFor(); await until(c, s => s.done.length === 2); await openEdit(p, c); });
    await S(5, 'page', async () => { await editRemove(p, c, 'Tag the release'); });
    await S(6, 'page', async () => { await editSave(p, c); });
    await S(7, 'page', async () => {
      m = modal(p, 'todoListCompleteModal'); await m.waitFor(); const t = await readModal(m); await X.shot('confirm', 'user-1');
      need(/complete/i.test(t.title + t.text), `not asked about completing: ${J(t)}`);
      // the Rule: "Completing always asks first, in these words" — the title, the text and the two actions
      need(t.title === W.compTitle(NAME) && same(t.buttons, W.compButtons), `asked, but not in the Rule's words: title "${t.title}", actions ${t.buttons.join(', ')}`);
      need(t.text === W.compText, `I am asked to confirm (title "${t.title}", actions ${t.buttons.map(b => `"${b}"`).join(' and ')}), but the Rule says completing always asks in these words: "${W.compText}" — and the dialog's text is: "${t.text}"`);
      return `title "${t.title}"; text "${t.text}"; actions ${t.buttons.join(', ')}`;
    });
    await S(8, 'page', async () => { await m.locator('.modal-footer button:has-text("Cancel")').click(); await pause(p, 900); });
    await S(9, 'page', async () => { const l = await getList(R.l.id); const s = await snap(c); need(l.items.length === 3 && !l.completed_at && !s.tag && s.state === 'open', J([l.items.length, l.completed_at, s.tag, s.state])); return `3 items, no label, the list is open${s.editorOpen ? ' (the edit is still open, as it was left, with the removal not saved)' : `, ring "${s.ring}"`}`; });
    await S(10, 'page', async () => {
      let s = await snap(c);
      if (!s.editorOpen) { await openEdit(p, c); s = await snap(c); }
      if (s.editing.includes('Tag the release')) await editRemove(p, c, 'Tag the release');
      await editSave(p, c); m = modal(p, 'todoListCompleteModal'); await m.waitFor(); await pause(p, 500); await m.locator('.modal-footer button:has-text("Complete list")').click(); await pause(p, 1200);
    });
    await S(11, 'page', async () => { const s = await until(c, s => /Completed/.test(s.tag)); await X.shot('completed', 'user-1', c); need(s.tag === 'Completed' && s.ring === '2 / 2', J([s.tag, s.ring])); return `label "${s.tag}", ring "${s.ring}"`; });
  });

  await scenario('i15', ['user-1', 'sysadmin', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], a = P.sysadmin, k = P['keith.ryan']; let rs;
    await S(1, 'API', async () => { const d = await givenList(R)(); for (const t of THREE) { const r = await apiCheck('keith.ryan', R.l, t, t === THREE[2]); need(r.status === 200, r.msg); } R.l = await getList(R.l.id); need(R.l.completed_at > 0, 'not completed'); return d + '; its three items checked by keith.ryan with the completion confirmed, through the API'; });
    await S(2, 'page', async () => { for (const [u, pg] of [['user-1', p], ['sysadmin', a]]) { const c = center(pg, R.l); await c.waitFor(); const s = await until(c, s => /Completed/.test(s.tag)); need(s.tag === 'Completed' && s.buttons.length === 0 && !s.deadlineSlot && s.checks.length === 0, `${u}: ${J([s.tag, s.buttons])}`); } await X.shot('final', 'user-1', center(p, R.l)); return 'user-1 and sysadmin: label "Completed", no button on the card at all'; });
    await S(3, 'API', async () => { const l = R.l; rs = [await api('user-1', 'PUT', `/todolists/${l.id}/name`, { name: 'Release 3.0' }), await api('user-1', 'PUT', `/todolists/${l.id}/items`, editBody(l, [{ text: 'One more' }]))]; return 'PUT name and PUT items (one new item) with user-1\'s session'; });
    await S(4, 'API', async () => { const l = await getList(R.l.id); need(rs.every(r => r.status >= 400) && l.name === NAME && l.items.length === 3, rs.map(r => r.msg).join(' | ')); return rs.map(r => r.msg).join(' | '); });
    await S(5, 'page', async () => { await center(k, R.l).waitFor(); await openThread(k, R.l); await replyInThread(k, 'nice work'); });
    await S(6, 'page', async () => { const t = flat(await k.locator('#sidebar-right').innerText()); await X.shot('reply', 'keith.ryan'); const th = await threadOf(R.l); need(t.includes('nice work') && th.some(x => x.message === 'nice work'), t.slice(0, 200)); return 'the reply is in the thread'; });
  });

  // ═════════════ deadline.feature ═════════════
  await scenario('d1', ['user-1', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c;
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(p, 'user-1'));
    await S(3, 'page', async () => { c = center(p, R.l); await c.waitFor(); await center(k, R.l).waitFor(); const s = await snap(c); need(!s.bar && !s.tag && !s.timeLeft, J([s.bar, s.tag, s.timeLeft])); return `no bar, no label; in its place the action "${s.deadline}"`; });
    await S(4, 'page', async () => { const t = await setDeadline(p, c, 2); return `in the card's dialog: ${t.toLocaleString()}`; });
    await S(5, 'page', async () => { const s = await until(c, s => !!s.bar); await X.shot('set', 'user-1', c); need(s.timeLeft === '2 days left' && s.bar && s.bar.ratio >= 97, `"${s.timeLeft}", bar ${J(s.bar)} ${s.notices.join(' ')}`); return `"${s.timeLeft}", bar ${s.bar.ratio}% full, "${s.deadline}"`; });
    await S(6, 'page', async () => { const s = await until(center(k, R.l), s => !!s.bar); need(s.bar && s.timeLeft === '2 days left', J([s.bar, s.timeLeft])); return `keith.ryan's page, not reloaded: bar ${s.bar.ratio}% full, "${s.timeLeft}"`; });
    await S(7, 'page', async () => { const t = await setDeadline(p, c, 5, { change: true }); return `in the card's dialog: ${t.toLocaleString()}`; });
    await S(8, 'page', async () => { const s = await until(c, s => /5 days/.test(s.timeLeft)); need(s.timeLeft === '5 days left', `"${s.timeLeft}" ${s.notices.join(' ')}`); return `"${s.timeLeft}", bar ${s.bar && s.bar.ratio}% full`; });
    await S(9, 'page', async () => { await c.locator('button[aria-label="Remove the deadline"]').click(); await pause(p, 900); });
    await S(10, 'page', async () => { const s = await until(c, s => !s.bar); const ks = await until(center(k, R.l), s => !s.bar); need(!s.bar && !s.tag && !s.timeLeft && !ks.bar, J([s.bar, s.tag, s.timeLeft])); return 'no bar, no label, on both pages'; });
  });

  await scenario('d2', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c; const seen = [];
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(p, 'user-1'));
    await S(3, 'page', async () => {
      c = center(p, R.l); await c.waitFor(); await openDeadline(p, c, false);
      await p.locator(`${DLM} .date-time-input`).click(); await pause(p);
      const y = new Date(Date.now() - DAY); const day = await pickDay(p, y); const off = await day.isDisabled(); await X.shot('calendar', 'user-1');
      seen.push(off ? `yesterday (${y.getDate()}) cannot be picked in the calendar` : 'yesterday can be picked in the calendar');
      if (!off) { await day.click(); await pause(p); } else {
        // the nearest a person can get on the page: today, at a time already passed
        await (await pickDay(p, new Date())).click(); await pause(p); const t = p.locator(`${DLM} #time_input`); await t.fill('12:01 AM'); await t.press('Tab'); await pause(p, 600);
        seen.push(`so today at ${await t.inputValue()} was entered`);
      }
      const btn = p.locator(`${DLM} .modal-footer button:has-text("Set deadline")`); const disabled = await btn.isDisabled();
      if (!disabled) { await btn.click(); await pause(p, 1200); }
      const open = await p.locator(DLM).isVisible().catch(() => false); const txt = open ? flat(await p.locator(`${DLM} .modal-content`).innerText()) : ''; await X.shot('past-time', 'user-1');
      R.refusedOnPage = disabled || (open && /past/i.test(txt)); seen.push(disabled ? '"Set deadline" is disabled' : open ? `"Set deadline" pressed: the dialog stays and says "${txt}"` : '"Set deadline" pressed: the dialog closed');
      R.off = off; return seen.join('; ');
    });
    await S(4, 'page', async () => {
      const r = await api('user-1', 'PUT', `/todolists/${R.l.id}/deadline`, { deadline: Date.now() - DAY });
      need(R.refusedOnPage, seen.join('; ')); need(r.status >= 400, `asked directly, the server took yesterday: ${r.msg}`);
      return `${seen.join('; ')}; asked directly with yesterday, the server answers ${r.msg}`;
    });
    await S(5, 'page', async () => { const l = await getList(R.l.id); await p.locator(`${DLM} .modal-footer button:has-text("Cancel")`).click().catch(() => {}); await pause(p); const s = await snap(c); need(l.deadline === 0 && !s.bar && !s.timeLeft && !s.tag, J([l.deadline, s.bar])); return 'no deadline on the list, no bar and no label on the card'; });
  });

  await scenario('d3', ['user-1'], async (S, P, X) => {
    const p = P['user-1']; let c, d, known;
    await S(1, 'page', logged(p, 'user-1'));
    await S(2, 'page', async () => { known = await knownDrafts(); await say(p, `/todo ${NAME}`); ({ d, c } = await newDraft(p, known)); });
    await S(3, 'page', async () => { const s = await snap(c); await X.shot('draft', 'user-1', c); const r = await api('user-1', 'PUT', `/todolists/${d.id}/deadline`, { deadline: Date.now() + 2 * DAY }); need(!s.deadlineSlot && !s.bar && !s.buttons.some(b => /deadline/i.test(b)), J(s.buttons)); need(r.status >= 400, `the server gave the draft a deadline: ${r.msg}`); return `buttons on the draft: ${s.buttons.join(', ')}; asked directly, the server answers ${r.msg}`; });
    await S(4, 'page', async () => { await c.scrollIntoViewIfNeeded(); await openEdit(p, c); await editAdd(p, c, 'Write release notes'); await editSave(p, c); await until(c, s => s.todo.length === 1); await c.locator('button:has-text("Publish")').click(); await pause(p, 1500); });
    await S(5, 'page', async () => { const l = await getList(d.id); c = center(p, l); await c.waitFor(); const s = await until(c, s => !!s.ring); await X.shot('published', 'user-1', c); need(!s.draft && s.buttons.includes('Add a deadline'), J([s.draft, s.buttons])); return 'the published card has "Add a deadline"'; });
  });

  await scenario('d4', ['keith.ryan', 'user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan']; let c, r;
    await S(1, 'API', givenList(R));
    await S(2, 'page', logged(k, 'keith.ryan'));
    await S(3, 'page', async () => { c = center(k, R.l); await c.waitFor(); const s = await snap(c); need(!s.deadlineSlot && !s.bar && !s.buttons.some(b => /deadline/i.test(b)), J([s.deadlineSlot, s.buttons])); return 'nothing between the name and the items'; });
    await S(4, 'page', async () => { const pc = center(p, R.l); await pc.waitFor(); const t = await setDeadline(p, pc, 2); return `user-1, in the card's dialog: ${t.toLocaleString()}`; });
    await S(5, 'page', async () => { const s = await until(c, s => !!s.bar); await X.shot('member', 'keith.ryan', c); need(s.timeLeft === '2 days left' && s.bar && s.buttons.length === 0, J([s.timeLeft, s.bar, s.buttons])); return `"${s.timeLeft}", bar ${s.bar.ratio}% full, "${s.deadline}", no button`; });
    await S(6, 'API', async () => { r = await api('keith.ryan', 'DELETE', `/todolists/${R.l.id}/deadline`); return 'DELETE …/deadline with keith.ryan\'s session'; });
    await S(7, 'API', async () => { const l = await getList(R.l.id); need(r.status >= 400 && l.deadline > 0, r.msg); return r.msg; });
  });

  await scenario('d7', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c;
    await S(1, 'API', givenList(R));
    await S(2, 'API', async () => { const r = await api('user-1', 'PUT', `/todolists/${R.l.id}/deadline`, { deadline: Date.now() + 2 * DAY }); need(r.status === 200, r.msg); return 'through the API as user-1'; });
    await S(3, 'page', async () => { c = center(p, R.l); await c.waitFor(); await until(c, s => !!s.bar); await completeOnCard(p, c); return 'user-1 checked the three items on the card and confirmed'; });
    await S(4, 'page', async () => { const s = await until(c, s => /Completed/.test(s.tag)); await X.shot('early', 'user-1', c); need(s.tag === 'Completed 1 day early', `label "${s.tag}"`); const told = await completedPosts(R.l); const txt = told.length ? await postText(p, told[0].id) : ''; need(/1 day early/.test(txt), `the channel's message does not say the same: "${txt}"`); return `label "${s.tag}"; the channel is told: "${txt}"`; });
    await S(5, 'page', async () => { const s = await snap(c); need(!s.bar && !s.timeLeft && !s.deadlineSlot, J(s.bar)); return 'no bar'; });
  });

  await scenario('d9', ['user-1'], async (S, P, X) => {
    const R = {}; const p = P['user-1']; let c, t;
    await S(1, 'API', givenList(R));
    await S(2, 'page', async () => { c = center(p, R.l); await c.waitFor(); t = await setDeadline(p, c, 2); await until(c, s => !!s.bar); return `in the card's dialog: ${t.toLocaleString()}`; });
    await S(3, 'page', async () => {
      await openThread(p, R.l); await pause(p, 800); await X.shot('thread-set', 'user-1');
      const posts = p.locator('#sidebar-right .post').filter({ hasText: 'deadline was set' }); await posts.first().waitFor(); const txt = flat(await posts.first().locator('.post-message__text').innerText()); const whole = flat(await posts.first().innerText()); const n = await posts.count();
      const day = t.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }), time = fmtTime(t);
      need(n === 1 && txt.includes(day) && txt.includes(time), `${n} lines: "${txt}"`); need(!/user-1|keith|sysadmin/.test(whole), `it names someone: "${whole}"`);
      const ls = await threadOf(R.l); need(ls.length === 1, `${ls.length} posts in the thread`);
      const alts = await posts.first().locator('img').evaluateAll(a => a.map(i => i.alt).filter(Boolean)); const foot = await p.locator(`#post_${R.l.post_id} .ThreadFooter img`).evaluateAll(a => a.map(i => i.alt).filter(Boolean));
      X.res.note += ` For a stricter reading of "without naming anyone": the line's text and its visible author ("System") name nobody; in the data the line's author is ${ls[0].user_id === ids['user-1'] ? 'user-1' : 'not user-1'}${alts.length ? `, the picture beside the line has the alternative text "${alts.join(', ')}"` : ''}${foot.length ? `, and under the card in the channel the thread's footer shows, beside "1 reply", the picture of who replied: "${foot.join(', ')}"` : ''}.`;
      return `one line in the thread: "${txt}", shown as from ${/^\W*System\b/.test(whole) ? '"System"' : `"${whole.slice(0, 20)}"`}`;
    });
    await S(4, 'page', async () => { const posts = await rootPostsAbout(R.l, R.l.published_at); const after = await p.locator(`#post_${R.l.post_id}`).evaluate(el => { const all = [...document.querySelectorAll('#postListContent [id^="post_"]')]; return all.slice(all.indexOf(el) + 1).filter(e => /deadline was/i.test(e.innerText)).length; }); need(posts.length === 0 && after === 0, posts.map(x => x.message).join(' / ')); return 'no message about it in the channel (its posts from the API, and the page)'; });
    await S(5, 'page', async () => { await c.locator('button[aria-label="Remove the deadline"]').click(); await pause(p, 1200); const s = await until(c, s => !s.bar); need(!s.bar, 'the deadline is still on the card'); });
    await S(6, 'page', async () => { const posts = p.locator('#sidebar-right .post').filter({ hasText: 'deadline was removed' }); await posts.first().waitFor(); const txt = flat(await posts.first().locator('.post-message__text').innerText()); const whole = flat(await posts.first().innerText()); await X.shot('thread-removed', 'user-1'); const ls = await threadOf(R.l); need((await posts.count()) === 1 && ls.length === 2 && !/user-1/.test(whole), `"${whole}", ${ls.length} posts in the thread`); return `"${txt}"`; });
  });

  await long;

  // ═════════════ the two that change a channel for everyone: in channels of their own, put back afterwards ═════════════
  await scenario('l11', ['user-1', 'keith.ryan', 'sysadmin'], async (S, P, X) => {
    const R = {}; const p = P['user-1'], k = P['keith.ryan'], a = P.sysadmin; const to = 'Release 2.0 by admin'; const ch = CH['qa-owner-leaves'];
    try {
      await S(1, 'API', givenList(R, NAME, THREE, 'qa-owner-leaves'));
      await S(2, 'page', async () => {
        await center(k, R.l).waitFor(); await center(a, R.l).waitFor(); await center(p, R.l).waitFor();
        await say(p, '/leave'); await pause(p, 1000);
        const yes = p.locator('button:has-text("Yes, leave channel"), #confirmModalButton').first(); if (await yes.isVisible().catch(() => false)) { await yes.click(); await pause(p, 1000); }
        let m = await api('sysadmin', 'GET', `/channels/${ch}/members/${ids['user-1']}`); let how = 'with /leave on the page';
        if (m.status === 200) { const r = await api('user-1', 'DELETE', `/channels/${ch}/members/${ids['user-1']}`); how = `/leave did not do it; through the API as user-1 (${r.status})`; m = await api('sysadmin', 'GET', `/channels/${ch}/members/${ids['user-1']}`); }
        need(m.status === 404, `user-1 is still a member (${m.status})`); return how + ' (in the tester\'s channel "qa-owner-leaves", not "neque")';
      });
      await S(3, 'page', async () => { await pause(k, 1000); const s = await snap(center(k, R.l)), s2 = await snap(center(a, R.l)); await X.shot('owner-left', 'keith.ryan', center(k, R.l)); need(s.owner === 'user-1' && s.ownerAvatar && s2.owner === 'user-1', J([s.owner, s2.owner])); return 'keith.ryan\'s and sysadmin\'s pages: owner user-1, with the picture'; });
      await S(4, 'page', async () => { const c = center(a, R.l); await rename(a, c, to); const s = await until(c, s => s.name === to); const ks = await until(center(k, R.l), s => s.name === to); need(s.name === to && ks.name === to, `"${s.name}" ${s.notices.join(' ')}`); return `sysadmin renamed it on the card to "${to}"; keith.ryan sees it`; });
      await S(5, 'page', async () => { const s = await snap(center(k, R.l)); need(!s.buttons.includes('Rename list') && s.buttons.length === 0, J(s.buttons)); const r = await api('keith.ryan', 'PUT', `/todolists/${R.l.id}/name`, { name: 'Mine now' }); const r2 = await api('user-1', 'PUT', `/todolists/${R.l.id}/name`, { name: 'Mine again' }); need(r.status >= 400, `asked directly, the server let keith.ryan rename: ${r.msg}`); return `no button on keith.ryan's card; asked directly, the server answers him ${r.msg} (and user-1, having left: ${r2.msg})`; });
    } finally {
      const r = await api('sysadmin', 'POST', `/channels/${ch}/members`, { user_id: ids['user-1'] }); X.res.note += ` Played in the tester's channel "qa-owner-leaves". Afterwards sysadmin added user-1 back to it (${r.status}).`;
    }
  }, 'qa-owner-leaves');

  await scenario('l12', ['sysadmin', 'keith.ryan'], async (S, P, X) => {
    const R = {}; const k = P['keith.ryan'], a = P.sysadmin; const ch = CH['qa-archive'];
    try {
      await S(1, 'API', givenList(R, NAME, THREE, 'qa-archive'));
      await S(2, 'page', async () => {
        await center(a, R.l).waitFor(); let how = 'from the channel\'s menu on the page';
        try {
          await a.locator('#channelHeaderDropdownButton, #channelHeaderTitle').first().click(); await pause(a, 600);
          await a.locator('[role="menuitem"]:has-text("Archive Channel"), #channelArchiveChannel').first().click({ timeout: 4000 }); await pause(a, 600);
          await a.locator('#archiveChannelModal button:has-text("Archive"), .modal button:has-text("Archive"), [role=dialog] button:has-text("Archive")').last().click({ timeout: 4000 }); await pause(a, 1500);
        } catch (e) { await a.keyboard.press('Escape').catch(() => {}); }
        let chn = (await api('sysadmin', 'GET', `/channels/${ch}`)).data;
        if (!chn.delete_at) { const r = await api('sysadmin', 'DELETE', `/channels/${ch}`); how = `the menu did not do it; through the API as sysadmin (${r.status})`; chn = (await api('sysadmin', 'GET', `/channels/${ch}`)).data; }
        need(chn.delete_at > 0, 'the channel is not archived'); return how + ' (the tester\'s channel "qa-archive", not "neque")';
      });
      await S(3, 'page', async () => {
        for (const pg of [k, a]) { await pg.goto(`${BASE}/${TEAM}/channels/qa-archive`); await pg.waitForTimeout(3000); await clearOverlays(pg); }
        await X.banner('l12 · step 3 · Then the card is still shown to someone who opens the archived channel');
        const c = center(k, R.l); await c.waitFor({ timeout: 15000 }); await c.scrollIntoViewIfNeeded(); const s = await snap(c); await X.shot('archived', 'keith.ryan'); const body = flat(await k.locator('#channel_view, body').first().innerText());
        need(s.name === NAME && same(s.todo, THREE), J(s)); return `keith.ryan opened the channel again: the card is there (${/archived/i.test(body) ? 'the page says the channel is archived' : 'no word of the archive seen'})`;
      });
      await S(4, 'page', async () => {
        const out = [];
        for (const [u, pg] of [['keith.ryan', k], ['sysadmin', a]]) {
          const c = center(pg, R.l); await c.waitFor({ timeout: 15000 }); const s = await snap(c);
          need(s.buttons.length === 0 && s.checks.every(x => x.disabled), `${u}: buttons ${J(s.buttons)}, checkboxes ${J(s.checks)}`); out.push(`${u}: no button, ${s.checks.length ? s.checks.length + ' checkboxes, all disabled' : 'no checkbox (the items are plain text)'}`);
        }
        await X.shot('archived-admin', 'sysadmin', center(a, R.l));
        const l = await getList(R.l.id, 'sysadmin'); const rs = [await apiCheck('keith.ryan', R.l, 'Write release notes'), await api('sysadmin', 'PUT', `/todolists/${R.l.id}/name`, { name: 'Changed' }), await api('sysadmin', 'PUT', `/todolists/${R.l.id}/items`, editBody(l || R.l, [{ text: 'One more' }]))];
        need(rs.every(r => r.status >= 400), 'asked directly, the server changed it: ' + rs.map(r => r.msg).join(' | ')); return `${out.join('; ')}; asked directly (check, rename, items): ${rs.map(r => r.msg).join(' | ')}`;
      });
    } finally {
      const r = await api('sysadmin', 'POST', `/channels/${ch}/restore`); X.res.note += ` Played in the tester's channel "qa-archive". Afterwards sysadmin restored it (${r.status}).`;
    }
  }, 'qa-archive');

  await browser.close();
  fs.rmSync(path.join(OUT, '.tmp'), { recursive: true, force: true });
  const all = Object.values(results); const st = all.flatMap(r => r.steps);
  console.log(`\n${all.filter(r => r.steps.every(s => s.status === 'pass')).length}/${all.length} scenarios passed; steps: ${st.filter(s => s.status === 'pass').length} passed, ${st.filter(s => s.status === 'fail').length} failed, ${st.filter(s => s.status === 'not-run').length} not run`);
})().catch(e => { console.error(e); process.exit(1); });
