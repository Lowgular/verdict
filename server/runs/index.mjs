// Where the runs are kept: what a tester left of one scenario (result.json, steps/, trace/, video/, agent.log),
// kept under the checksum of the scenario's steps as they were played. One interface, so another place (a
// bucket) can be added later; everything else knows only the interface.
//
// RunsStore, of a project:
//   kind                   'file' | 'supabase'
//   where                  a word for people: the folder, the bucket and the project in it
//   list()                 -> Run[]   every run there is: { key, checksum, id, dir, result, taken, legacy }
//                             key: its name in addresses ([a-z0-9-]); checksum: of the steps it played;
//                             id: the scenario's id then; dir: a local folder with its files (a remote store
//                             brings them there); result: its result.json; taken: when that file was written
//   begin(checksum, facts) -> dir     an empty folder for a tester to write into; facts are kept with it
//   commit(dir)            -> Run     the run is in the store, in place of an earlier one of the same checksum
//   remove(key)            -> void
//   files(run, sub, ext)   -> string[]   its files of a kind, by name (steps, trace, video)
//   fetch(run, rel)        -> path       a file of it, brought here first when the store is a shared one
//   refresh()              -> number     learns of the runs others left (a shared store); how many were new
//   push(run)              -> { sent }   a shared store only: sends a run of this machine
//
// Which adapter: RUNS_STORE in .env. file (the default): <project>/.verdict/runs, or RUNS_DIR. supabase: the
// same folder here, and a bucket of the Supabase project the notes adapter uses (SUPABASE_URL,
// SUPABASE_SERVICE_KEY; RUNS_BUCKET, default verdict-runs), in the folder RUNS_PROJECT names (default: the
// repository's name, sharedName below).
import fs from 'node:fs';
import path from 'node:path';
import { FileRunsStore } from './file-store.mjs';
import { RemoteRunsStore } from './remote-store.mjs';
import { SupabaseObjects } from './supabase-objects.mjs';
import { usageError } from '../config.mjs';

/**
 * @param {{ runsStore?: string, runsDir?: string, runsBucket?: string, runsProject?: string, supabaseUrl?: string, supabaseKey?: string }} config
 * @param {{ root: string, featuresDir: string }} project  root: where .verdict/ is; featuresDir: the feature files
 */
/**
 * The folder a project's runs go under in a shared store: the repository's name, and below it the project's
 * place in the repository when it is not the repository itself (a run of an experiment, an app of a monorepo),
 * so two projects of one repository do not share runs. Without a repository, the project folder's name.
 */
export function sharedName(root) {
  for (let d = root; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return [path.basename(d), ...path.relative(d, root).split(path.sep).filter(Boolean)].join('/');
    if (path.dirname(d) === d) return path.basename(root);
  }
}

export function createRunsStore(config, project) {
  const kind = (config.runsStore || 'file').toLowerCase();
  const local = { ...project, dir: config.runsDir, keep: config.runsKeep };
  if (kind === 'file') return new FileRunsStore(local);
  if (kind !== 'supabase') throw usageError(`RUNS_STORE is "${kind}": it is file or supabase`);
  if (!(config.supabaseUrl && config.supabaseKey)) throw usageError('RUNS_STORE is supabase, but SUPABASE_URL and SUPABASE_SERVICE_KEY are not both set');
  const name = (config.runsProject || sharedName(project.root)).replace(/^\/+|\/+$/g, '');
  if (!name.split('/').every((part) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part))) throw usageError(`the project's folder in the shared store is "${name}": letters, digits, dots and dashes, with / between folders (RUNS_PROJECT names another)`);
  return new RemoteRunsStore({ ...local, kind, project: name, objects: new SupabaseObjects({ url: config.supabaseUrl, key: config.supabaseKey, bucket: config.runsBucket || 'verdict-runs' }) });
}
