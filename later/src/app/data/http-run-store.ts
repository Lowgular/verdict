import { Injectable } from '@angular/core';
import { AppConfig, CodeDiff, NewNote, Note, RunManifest, RunSummary } from './model';
import { RunStore } from './run-store';

const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** RunStore over the local server of this repository (server/server.mjs). */
@Injectable()
export class HttpRunStore extends RunStore {
  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, { cache: 'no-store', ...init });
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      try { message = (await res.json()).error ?? message; } catch { /* not JSON */ }
      throw new Error(message);
    }
    return res.json() as Promise<T>;
  }

  getConfig(): Promise<AppConfig> {
    return this.json('/api/config');
  }
  async listRuns(): Promise<RunSummary[]> {
    return (await this.json<{ runs: RunSummary[] }>('/api/runs')).runs;
  }
  getRun(run: string): Promise<RunManifest> {
    return this.json(`/api/runs/${encodeURIComponent(run)}`);
  }
  async listNotes(run: string): Promise<Note[]> {
    return (await this.json<{ notes: Note[] }>(`/api/runs/${encodeURIComponent(run)}/notes`)).notes;
  }
  createNote(run: string, note: NewNote): Promise<Note> {
    return this.json(`/api/runs/${encodeURIComponent(run)}/notes`, this.body('POST', note));
  }
  updateNote(run: string, id: string, patch: Record<string, unknown>): Promise<Note> {
    return this.json(`/api/runs/${encodeURIComponent(run)}/notes/${encodeURIComponent(id)}`, this.body('PATCH', patch));
  }
  async deleteNote(run: string, id: string): Promise<void> {
    await this.json(`/api/runs/${encodeURIComponent(run)}/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  private body(method: string, value: unknown): RequestInit {
    return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
  }
  getCode(run: string): Promise<CodeDiff> {
    return this.json(`/api/runs/${encodeURIComponent(run)}/code`);
  }
  fileUrl(run: string, path: string): string {
    return `/files/${encodeURIComponent(run)}/${enc(path)}`;
  }
}
