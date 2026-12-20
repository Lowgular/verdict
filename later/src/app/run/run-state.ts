import { computed, inject, Injectable, signal } from '@angular/core';
import { isCodeNote, isFeatureNote, isUiNote, NewNote, Note, RunManifest } from '../data/model';
import { RunStore } from '../data/run-store';
import { Session } from '../data/session';

/** The open run: what it has, and its notes. One per run page; the three tabs and "All notes" share it. */
@Injectable()
export class RunState {
  private readonly store = inject(RunStore);
  private readonly session = inject(Session);

  readonly run = signal('');
  readonly manifest = signal<RunManifest | null>(null);
  readonly error = signal<string | null>(null);
  /** Why the notes cannot be read or were not saved, when that is so. */
  readonly notesError = signal<string | null>(null);
  /** Every reviewer's notes on this run. */
  readonly notes = signal<Note[]>([]);
  private readonly notesReadable = signal(false);

  readonly uiNotes = computed(() => this.notes().filter(isUiNote));
  readonly featureNotes = computed(() => this.notes().filter(isFeatureNote));
  readonly codeNotes = computed(() => this.notes().filter(isCodeNote));
  /** Notes can be written (they could be read, and the reviewer is known). */
  readonly canEdit = computed(() => this.notesReadable() && !!this.session.config());
  readonly reviewer = computed(() => this.session.config()?.reviewer ?? '');

  /** A reviewer changes and removes only their own notes; the others' are shown, with whose they are. */
  mine(note: { reviewer?: string }): boolean {
    return this.canEdit() && note.reviewer === this.reviewer();
  }

  async load(run: string) {
    this.run.set(run);
    this.manifest.set(null);
    this.error.set(null);
    this.notesError.set(null);
    this.notesReadable.set(false);
    this.notes.set([]);
    let manifest: RunManifest;
    try {
      manifest = await this.store.getRun(run);
    } catch (e) {
      if (this.run() === run) this.error.set((e as Error).message);
      return;
    }
    // the notes first, the run after: a tab that opens at a note finds the note there
    try {
      const notes = await this.store.listNotes(run);
      if (this.run() !== run) return;
      this.notes.set(notes);
      this.notesReadable.set(true);
    } catch (e) {
      if (this.run() !== run) return;
      this.notesError.set((e as Error).message);
    }
    this.manifest.set(manifest);
  }

  url(path: string): string {
    return this.store.fileUrl(this.run(), path);
  }

  /**
   * Every change is one note's: created, patched or deleted by id on the server, never the whole list written
   * back. So two reviewers, two tabs or another tool cannot overwrite each other, and what this app does not
   * know of a note stays. After a change the list is read again, with whatever the others wrote meanwhile.
   */
  private async change<T>(run: string, what: () => Promise<T>): Promise<T> {
    try {
      const result = await what();
      if (this.run() === run) this.notesError.set(null);
      return result;
    } catch (e) {
      if (this.run() === run) this.notesError.set(`The note was not saved: ${(e as Error).message}`);
      throw e;
    } finally {
      try { const notes = await this.store.listNotes(run); if (this.run() === run) this.notes.set(notes); } catch { /* the list stays as it was */ }
    }
  }

  /** Adds a note. `place` is the type, the artifact and the fields that say where on it; `text` the words, as typed. */
  add(place: { type: string; artifact: string } & Record<string, unknown>, text: string): Promise<Note> {
    const run = this.run();
    const note: NewNote = { ...place, note: text };
    return this.change(run, () => this.store.createNote(run, note));
  }

  /** Changes fields of one note; everything else of it stays as it was. */
  async update(id: string, patch: Record<string, unknown>): Promise<void> {
    const run = this.run();
    await this.change(run, () => this.store.updateNote(run, id, patch));
  }

  async remove(id: string): Promise<void> {
    const run = this.run();
    await this.change(run, () => this.store.deleteNote(run, id));
  }
}
