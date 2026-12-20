import { computed, inject, Injectable, signal } from '@angular/core';
import { Api } from '../data/api';
import { Config } from '../data/model';
import { CodeFile, CodeInfo, CodeNote, NewCodeNote, Pointer, Related, Status } from './code-model';

/** What the reviewer has pointed at and not noted yet: in which file, the node, and the larger ones around it. */
export interface Picked { path: string; list: Pointer[]; at: number }

/** The run's code, who reviews it, the notes on it, and the files opened so far. One for the page. */
@Injectable()
export class CodeState {
  private readonly api = inject(Api);

  readonly info = signal<CodeInfo | null>(null);
  readonly config = signal<Config | null>(null);
  readonly error = signal<string | null>(null);
  readonly notesError = signal<string | null>(null);
  readonly notes = signal<CodeNote[]>([]);
  private readonly notesReadable = signal(false);

  readonly canEdit = computed(() => this.notesReadable() && !!this.config());
  readonly reviewer = computed(() => this.config()?.reviewer ?? '');
  mine(note: { reviewer?: string }): boolean {
    return this.canEdit() && note.reviewer === this.reviewer();
  }

  /** path -> A | M | D, for the changed paths. */
  readonly status = computed(() => new Map<string, Status>((this.info()?.changed ?? []).map((c) => [c.path, c.status])));
  readonly known = computed(() => new Set(this.info()?.paths ?? []));
  /** path -> how many notes it has. */
  readonly noteCount = computed(() => {
    const m = new Map<string, number>();
    for (const n of this.notes()) m.set(n.path, (m.get(n.path) ?? 0) + 1);
    return m;
  });

  /** Dark (VS Code's Dark+) unless the reviewer switched to light; kept for next time. */
  readonly theme = signal<'dark' | 'light'>((() => { try { return localStorage.getItem('verdict.code.theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } })());
  switchTheme() {
    const next = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    try { localStorage.setItem('verdict.code.theme', next); } catch { /* not kept */ }
  }

  /** The node pointed at in the editor: the notes panel writes the note on it, as the pictures' pin. */
  readonly picked = signal<Picked | null>(null);
  readonly pointer = computed(() => { const p = this.picked(); return p ? p.list[p.at] : null; });
  /** Bumped to put the cursor in the new note's box (↵ in the editor). */
  readonly focusNote = signal(0);
  /** The node around the picked one (+1), or back towards the first (-1). */
  widen(by: 1 | -1) {
    const p = this.picked();
    if (p) this.picked.set({ ...p, at: Math.min(Math.max(p.at + by, 0), p.list.length - 1) });
  }

  /** "Changed + 1": path -> what links it to the change; null while the server works it out. */
  readonly related = signal<Map<string, Related> | null>(null);
  private async loadRelated() {
    for (let i = 0; i < 120; i++) {
      try {
        const r = await this.api.getRelated();
        if (r.ready) { this.related.set(new Map((r.related ?? []).map((x) => [x.path, x]))); return; }
      } catch { /* asked again */ }
      await new Promise((done) => setTimeout(done, 2000));
    }
  }

  async load() {
    void this.loadRelated();
    try {
      const [config, info] = await Promise.all([this.api.getConfig(), this.api.getCode()]);
      try { this.notes.set(await this.api.listCodeNotes()); this.notesReadable.set(true); }
      catch (e) { this.notesError.set(`The notes cannot be read: ${(e as Error).message}`); }
      this.config.set(config);
      this.info.set(info);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  private readonly files = new Map<string, Promise<CodeFile>>();
  /** Both texts of a file, read once. */
  file(path: string): Promise<CodeFile> {
    if (!this.files.has(path)) {
      const p = this.api.getCodeFile(path);
      p.catch(() => this.files.delete(path));
      this.files.set(path, p);
    }
    return this.files.get(path)!;
  }

  /** One note at a time, by id; the list is read again after, with what others wrote meanwhile. */
  private async change<T>(what: () => Promise<T>): Promise<T> {
    try {
      const result = await what();
      this.notesError.set(null);
      return result;
    } catch (e) {
      this.notesError.set(`The note was not saved: ${(e as Error).message}`);
      throw e;
    } finally {
      try { this.notes.set(await this.api.listCodeNotes()); } catch { /* the list stays as it was */ }
    }
  }
  add(note: NewCodeNote): Promise<CodeNote> {
    return this.change(() => this.api.createCodeNote(note));
  }
  async update(id: string, text: string): Promise<void> {
    await this.change(() => this.api.updateCodeNote(id, text));
  }
  async remove(id: string): Promise<void> {
    await this.change(() => this.api.deleteNote(id, 'code'));
  }
}
