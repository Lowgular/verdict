// Moving a folder's notes between its file and the table.
//
//   notes push [--from <file>]   ./notes.json (or an older notes.json, given by path) -> ui_notes
//   notes pull                   ui_notes rows of this run -> ./notes.json
//
// push adds what is not there yet and changes nothing that is: a note is "there" when the table has a row of
// this run by the same reviewer, on the same point of the same picture, with the same words. A note without
// a reviewer goes up as the configured one. It never writes a file.
// pull makes the file a copy of the table's rows, and keeps after them the notes written here that were never
// pushed (the file store's own ids, with no such row).
import { fromOldNote } from '../old-layout.mjs';
import { notesFile, readNotesFile, writeNotesFile } from './file-store.mjs';
import { cleanNew, sameNote } from './model.mjs';

const isDate = (v) => typeof v === 'string' && !isNaN(Date.parse(v));
const local = (id) => typeof id === 'string' && /^n[0-9a-z]+$/.test(id);   // an id the file store gave

/**
 * @param {import('./supabase-store.mjs').SupabaseNotesStore} store
 * @param {string} dir the current folder
 * @param {{ from?: string, log?: (line: string) => void }} o  from: an older notes.json to read in place of ./notes.json
 */
export async function push(store, dir, { from, log = console.log } = {}) {
  const got = await readNotesFile(from ?? notesFile(dir));
  if (got.error) throw new Error(`${from ?? 'notes.json'} cannot be read (${got.error})`);
  if (got.missing && from) throw new Error(`there is no ${from}`);
  // an older file's notes name their picture by its path; today's carry screen, state and picture
  const found = got.doc.notes.map((n) => (typeof n.artifact === 'string' && n.screen === undefined ? fromOldNote(n) : n));
  const known = new Set((await store.list()).map(sameNote));
  const total = { added: 0, there: 0, skipped: 0 };
  const add = [];
  for (const n of found) {
    let row;
    try {
      row = { reviewer: typeof n?.reviewer === 'string' && n.reviewer ? n.reviewer : store.reviewer, run: store.run, ...store.facts, ...cleanNew(n ?? {}) };
    } catch { total.skipped++; continue; }
    if (known.has(sameNote(row))) { total.there++; continue; }
    known.add(sameNote(row));
    if (isDate(n.created_at)) { row.created_at = n.created_at; row.updated_at = isDate(n.updated_at) ? n.updated_at : n.created_at; }
    add.push(row);
  }
  // the rows of one request must have the same keys: those with their own dates apart from those without
  for (const group of [add.filter((r) => r.created_at), add.filter((r) => !r.created_at)]) {
    for (let i = 0; i < group.length; i += 200) await store.insert(group.slice(i, i + 200));
  }
  total.added = add.length;
  log(`${store.run}: ${total.added} added, ${total.there} already there${total.skipped ? `, ${total.skipped} skipped (not on a picture, or no point or words)` : ''}`);
  return total;
}

export async function pull(store, dir, { log = console.log } = {}) {
  const file = notesFile(dir);
  const got = await readNotesFile(file);
  if (got.error) throw new Error(`notes.json cannot be read (${got.error}); left alone`);
  const rows = await store.list();
  const there = new Set(rows.map(sameNote));
  const kept = got.doc.notes.filter((n) => local(n.id) && !there.has(sameNote({ ...n, reviewer: n.reviewer || store.reviewer })));
  const notes = [...rows, ...kept];
  const changed = JSON.stringify(notes) !== JSON.stringify(got.doc.notes);
  if (changed) await writeNotesFile(file, { ...got.doc, notes });
  log(`${store.run}: ${rows.length} from the table${kept.length ? `, ${kept.length} kept that were never pushed` : ''}; notes.json ${changed ? 'written' : 'is as it was'}`);
  return { rows: rows.length, kept: kept.length, written: changed };
}
