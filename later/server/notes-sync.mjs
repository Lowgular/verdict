#!/usr/bin/env node
// Moving the notes on pictures between a run's notes.json and Supabase's ui_notes.
//
//   node server/notes-sync.mjs push <runs-dir>   every run's ui notes in notes.json -> ui_notes
//   node server/notes-sync.mjs pull <runs-dir>   ui_notes -> runs/<run>/notes.json, as a copy anyone with the runs can read
//
// push adds what is not there yet and changes nothing that is: a note is "there" when the table has a row of
// the same run, reviewer, picture, point and words. A note without a reviewer goes up as the configured one.
// pull replaces the ui notes of each notes.json with the table's, and leaves every other note of the file
// where it is (a ui note that names no picture, which push skips, is left too). Neither ever deletes a notes.json.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { readNotesFile, writeNotesFile } from './notes/file-store.mjs';
import { fromRow, SupabaseNotesStore, where } from './notes/supabase-store.mjs';
import { isRunDir, isRunId, runFolders } from './runs.mjs';

const isDate = (v) => typeof v === 'string' && !isNaN(Date.parse(v));
const two = (v) => Math.round(Number(v) * 100) / 100;
const same = (r) => [r.reviewer, r.picture, r.screen, r.state, two(r.x), two(r.y), r.note].join('\u0000');

export async function push(store, runsDir, log = console.log) {
  const total = { added: 0, there: 0, skipped: 0 };
  for (const run of await runFolders(runsDir)) {
    const got = await readNotesFile(path.join(runsDir, run));
    if (got.missing) continue;
    if (got.error) { log(`${run}: notes.json cannot be read (${got.error}); left alone`); continue; }
    const known = new Set((await store.select(`run=eq.${encodeURIComponent(run)}`)).map(same));
    const facts = store.facts(run);
    const add = []; let there = 0, skipped = 0;
    for (const n of got.doc.notes) {
      if (n.type !== 'ui') continue;
      let row;
      try {
        if (typeof n.note !== 'string' || !n.note.trim() || !Number.isFinite(Number(n.x)) || !Number.isFinite(Number(n.y))) throw new Error('no words or no point');
        row = { reviewer: typeof n.reviewer === 'string' && n.reviewer ? n.reviewer : store.reviewer, run, ...facts, ...where(n.artifact), x: two(n.x), y: two(n.y), note: n.note };
      } catch { skipped++; continue; }
      if (known.has(same(row))) { there++; continue; }
      known.add(same(row));
      if (isDate(n.created)) row.created_at = new Date(n.created).toISOString();
      if (isDate(n.updated)) row.updated_at = new Date(n.updated).toISOString(); else if (row.created_at) row.updated_at = row.created_at;
      add.push(row);
    }
    // rows of one request must have the same keys: those with their own dates apart from those without
    for (const group of [add.filter((r) => r.created_at), add.filter((r) => !r.created_at)]) {
      for (let i = 0; i < group.length; i += 200) await store.insert(group.slice(i, i + 200));
    }
    if (add.length || there || skipped) log(`${run}: ${add.length} added, ${there} already there${skipped ? `, ${skipped} skipped (no picture, point or words)` : ''}`);
    total.added += add.length; total.there += there; total.skipped += skipped;
  }
  return total;
}

export async function pull(store, runsDir, log = console.log) {
  const byRun = new Map();
  for (const r of await store.select('')) { if (!byRun.has(r.run)) byRun.set(r.run, []); byRun.get(r.run).push(r); }
  const total = { written: 0, runs: 0, missing: 0 };
  for (const [run, rows] of [...byRun].sort((a, b) => a[0].localeCompare(b[0]))) {
    const dir = path.join(runsDir, run);
    if (!isRunId(run) || !isRunDir(dir)) { log(`${run}: no such run folder here; its ${rows.length} notes were not written`); total.missing += rows.length; continue; }
    const got = await readNotesFile(dir);
    if (got.error) { log(`${run}: notes.json cannot be read (${got.error}); left alone`); continue; }
    const ui = rows.map((r) => { const { project, code, polarity, source, judge, status, ...note } = fromRow(r); return note; });
    // kept from the file: every note that is not on a picture, and a ui note the table could not hold
    const kept = got.doc.notes.filter((n) => { if (n.type !== 'ui') return true; try { where(n.artifact); return false; } catch { return true; } });
    const notes = [...ui, ...kept];
    if (JSON.stringify(notes) !== JSON.stringify(got.doc.notes)) { await writeNotesFile(dir, { ...got.doc, notes }); total.written += ui.length; }
    log(`${run}: ${ui.length} ui notes, ${notes.length} notes in notes.json`);
    total.runs++;
  }
  return total;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, given = process.env.RUNS_DIR] = process.argv.slice(2);
  if (!['push', 'pull'].includes(cmd) || !given) {
    console.error('Usage: node server/notes-sync.mjs push|pull <runs-dir>');
    process.exit(2);
  }
  const runsDir = fs.realpathSync(path.resolve(given));
  const config = readConfig(runsDir);
  if (config.notesBackend !== 'supabase') {
    console.error('notes-sync: SUPABASE_URL and SUPABASE_SERVICE_KEY are not set (environment, or .env in this repository).');
    process.exit(2);
  }
  const store = new SupabaseNotesStore({ url: config.supabaseUrl, key: config.supabaseKey, project: config.project, reviewer: config.reviewer, runsDir });
  console.log(`${cmd}: reviewer ${config.reviewer}, runs in ${runsDir}`);
  (cmd === 'push' ? push : pull)(store, runsDir).then(
    (t) => console.log(JSON.stringify(t)),
    (e) => { console.error(`notes-sync: ${e.message}`); process.exit(1); },
  );
}
