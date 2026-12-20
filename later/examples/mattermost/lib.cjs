// A worked example, not something to run as it is: the scripts one agent wrote for one Mattermost build.
// Shared helpers: a browser page per person, the build's API with a person's session, small utilities.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.env.BASE || 'http://localhost:8065';
const PW = { 'user-1': 'SampleUs@r-001', 'keith.ryan': 'SampleUs@r-003', 'sysadmin': 'Sys@dmin-sample1' };
const CHANNEL_URL = 'reiciendis-0/channels/qa-features';
const launch = () => chromium.launch({ headless: true });
async function clearOverlays(page) {
  const stuck = await page.waitForSelector('#initialPageLoadingScreen', { state: 'hidden', timeout: 12000 }).then(() => false).catch(() => true);
  if (stuck) await page.evaluate(() => document.getElementById('initialPageLoadingScreen')?.remove());
  for (const sel of ['button:has-text("Not now")', 'button:has-text("Skip")', 'button:has-text("Got it")']) {
    const b = page.locator(sel).first(); if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
  }
}
async function open(browser, user, channel = CHANNEL_URL) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  // Mattermost's own onboarding checklist opens over the page and swallows clicks: hidden, not part of the feature
  await ctx.addInitScript(() => { const add = () => { const st = document.createElement('style'); st.textContent = '[data-cy="onboarding-task-list-overlay"],.onboardingTaskList,#onboarding-task-list{display:none !important}'; document.documentElement.appendChild(st); }; document.documentElement ? add() : document.addEventListener('DOMContentLoaded', add); });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log(`[${user}] pageerror: ${String(e).slice(0, 200)}`));
  await page.goto(BASE + '/login');
  const vb = page.locator('a:has-text("View in Browser")'); await vb.waitFor({ timeout: 6000 }).then(() => vb.click()).catch(() => {});
  await page.waitForSelector('#input_loginId', { timeout: 30000 });
  await page.fill('#input_loginId', user);
  await page.fill('#input_password-input', PW[user]);
  await page.click('#saveSetting');
  await page.waitForURL(/channels|select_team|landing/, { timeout: 30000 }).catch(() => {});
  await page.goto(`${BASE}/${channel}`);
  await page.waitForSelector('#post_textbox', { timeout: 60000 });
  await clearOverlays(page);
  return { ctx, page };
}
async function say(page, text) {
  await page.click('#post_textbox'); await page.fill('#post_textbox', text); await page.waitForTimeout(300);
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  // the slash-command suggestion may take the first Enter
  if ((await page.inputValue('#post_textbox').catch(() => '')).trim()) { await page.keyboard.press('Enter'); }
  await page.waitForTimeout(1500);
}
const tokens = {}, ids = {};
async function api(user, method, path, body) {
  if (!tokens[user]) {
    const r = await fetch(BASE + '/api/v4/users/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login_id: user, password: PW[user] }) });
    tokens[user] = r.headers.get('token'); ids[user] = (await r.json()).id;
  }
  const r = await fetch(BASE + '/api/v4' + path, { method, headers: { Authorization: 'Bearer ' + tokens[user], 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch (e) { /* no body */ }
  return { status: r.status, data, msg: `${r.status} ${(data && (data.message || data.text)) || ''}`.trim() };
}
const flat = s => String(s).replace(/\s*\n\s*/g, ' | ').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
module.exports = { launch, open, say, api, ids, flat, sleep, BASE, PW, clearOverlays, CHANNEL_URL };
