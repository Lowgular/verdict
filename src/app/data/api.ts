import { Injectable } from '@angular/core';
import { Config, Folder, NewNote, Note, NotePatch, Screen } from './model';
import { CodeFile, CodeInfo, CodeNote, NewCodeNote, Pointed, RelatedInfo, Side } from '../code/code-model';
import { CallsModel, FeatureNote, FeaturesInfo, NewFeatureNote, TraceModel } from '../features/features-model';

/** The one door to the local server (server/server.mjs). Where the notes themselves are kept is its business. */
@Injectable({ providedIn: 'root' })
export class Api {
  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, { cache: 'no-store', ...init });
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      try { message = (await res.json()).error ?? message; } catch { /* not JSON */ }
      throw new Error(message);
    }
    return res.json() as Promise<T>;
  }
  private body(method: string, value: unknown): RequestInit {
    return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
  }

  getConfig(): Promise<Config> {
    return this.json('/api/config');
  }
  getFolder(): Promise<Folder> {
    return this.json('/api/ui');
  }
  /** A screenshot folder's index.md, as written. */
  async getIndex(screen: string): Promise<string> {
    return (await this.json<{ text: string }>(`/api/ui/${encodeURIComponent(screen)}/index`)).text;
  }
  /** Make a state's actual picture its reference: the folder's screens as they are afterwards, and the file of
   *  the folder these prompts were copied from that got the reference too ('' when there is none). */
  makeBaseline(screen: string, state: string): Promise<{ screens: Screen[]; source: string }> {
    return this.json(`/api/ui/${encodeURIComponent(screen)}/${encodeURIComponent(state)}/baseline`, { method: 'POST' });
  }
  /** Put back the reference that was replaced. */
  async restoreBaseline(screen: string, state: string): Promise<Screen[]> {
    return (await this.json<{ screens: Screen[] }>(`/api/ui/${encodeURIComponent(screen)}/${encodeURIComponent(state)}/baseline`, { method: 'DELETE' })).screens;
  }
  /** Every reviewer's notes on this folder's pictures. */
  async listNotes(): Promise<Note[]> {
    return (await this.json<{ notes: Note[] }>('/api/notes/ui')).notes;
  }
  createNote(note: NewNote): Promise<Note> {
    return this.json('/api/notes/ui', this.body('POST', note));
  }
  /** Refused unless the note is the current reviewer's; so is deleteNote. */
  updateNote(id: string, patch: NotePatch): Promise<Note> {
    return this.json(`/api/notes/ui/${encodeURIComponent(id)}`, this.body('PATCH', patch));
  }
  /** Removes a note of a kind: a picture's (ui), the code's or a scenario's (features). */
  async deleteNote(id: string, kind: 'ui' | 'code' | 'features' = 'ui'): Promise<void> {
    await this.json(`/api/notes/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  // ---- the code view (view code) ----
  getCode(): Promise<CodeInfo> {
    return this.json('/api/code');
  }
  /** The files one import away from the changed ones; ready is false while the server is still working them out. */
  getRelated(): Promise<RelatedInfo> {
    return this.json('/api/code/related');
  }
  getCodeFile(path: string): Promise<CodeFile> {
    return this.json(`/api/code/file?path=${encodeURIComponent(path)}`);
  }
  /** The node a selection on one side of a file means. */
  point(path: string, side: Side, sel: { from_line: number; from_char: number; to_line: number; to_char: number }): Promise<Pointed> {
    return this.json('/api/code/point', this.body('POST', { path, side, ...sel }));
  }
  async listCodeNotes(): Promise<CodeNote[]> {
    return (await this.json<{ notes: CodeNote[] }>('/api/notes/code')).notes;
  }
  createCodeNote(note: NewCodeNote): Promise<CodeNote> {
    return this.json('/api/notes/code', this.body('POST', note));
  }
  updateCodeNote(id: string, note: string): Promise<CodeNote> {
    return this.json(`/api/notes/code/${encodeURIComponent(id)}`, this.body('PATCH', { note }));
  }

  // ---- the features view (view features) ----
  getFeatures(): Promise<FeaturesInfo> {
    return this.json('/api/features');
  }
  /** A feature file's lines. */
  getFeatureFile(file: string): Promise<{ file: string; lines: string[] }> {
    return this.json(`/api/features/file?file=${encodeURIComponent(file)}`);
  }
  /** The runner plays one scenario (id), or every scenario of a feature file or a folder (path; '' is all). */
  play(which: { id?: string; path?: string; tag?: string }, headed = false): Promise<{ playing: string; scenarios: string[] }> {
    return this.json('/api/features/play', this.body('POST', { ...which, headed }));
  }
  /** Stops the runner playing a scenario (and what it plays beside it), or every runner the viewer started. */
  stop(id?: string): Promise<{ stopped: string[] }> {
    return this.json('/api/features/stop', this.body('POST', id ? { id } : {}));
  }
  getTrace(run: string, person: string): Promise<TraceModel> {
    return this.json(`/api/features/trace?run=${encodeURIComponent(run)}&person=${encodeURIComponent(person)}`);
  }
  getCalls(run: string): Promise<CallsModel> {
    return this.json<CallsModel>(`/api/features/calls?run=${encodeURIComponent(run)}`);
  }
  traceFile(run: string, person: string, entry: string): string {
    return `/api/features/trace/file?run=${encodeURIComponent(run)}&person=${encodeURIComponent(person)}&entry=${encodeURIComponent(entry)}`;
  }
  /** The notes of a state (accepted, open, verify, all…) as a brief for whoever fixes them. */
  async exportFeatureNotes(state: string, tag = ''): Promise<string> {
    return (await this.json<{ text: string }>(`/api/features/notes/export?state=${encodeURIComponent(state)}${tag ? '&tag=' + encodeURIComponent(tag) : ''}`)).text;
  }
  async listFeatureNotes(): Promise<FeatureNote[]> {
    return (await this.json<{ notes: FeatureNote[] }>('/api/notes/features')).notes;
  }
  createFeatureNote(note: NewFeatureNote): Promise<FeatureNote> {
    return this.json('/api/notes/features', this.body('POST', note));
  }
  updateFeatureNote(id: string, patch: Partial<Pick<FeatureNote, 'note' | 'target' | 'state'>>): Promise<FeatureNote> {
    return this.json(`/api/notes/features/${encodeURIComponent(id)}`, this.body('PATCH', patch));
  }
}
