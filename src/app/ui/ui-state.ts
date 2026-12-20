import { computed, inject, Injectable, signal } from '@angular/core';
import { Api } from '../data/api';
import { Config, Folder, NewNote, Note, NotePatch } from '../data/model';

/** The open folder: its screens, who reviews, and the notes. One for the page; both views share it. */
@Injectable()
export class UiState {
  private readonly api = inject(Api);

  readonly folder = signal<Folder | null>(null);
  readonly config = signal<Config | null>(null);
  readonly error = signal<string | null>(null);
  /** Why the notes cannot be read or were not saved, when that is so. */
  readonly notesError = signal<string | null>(null);
  /** Every reviewer's notes on this folder's pictures. */
  readonly notes = signal<Note[]>([]);
  private readonly notesReadable = signal(false);

  /** Notes can be written (they could be read, and the reviewer is known). */
  readonly canEdit = computed(() => this.notesReadable() && !!this.config());
  readonly reviewer = computed(() => this.config()?.reviewer ?? '');

  /** Dark (VS Code's Dark+) unless switched to light: the same switch as the code's and the features'. */
  readonly theme = signal<'dark' | 'light'>((() => { try { return localStorage.getItem('verdict.code.theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } })());
  switchTheme() {
    const next = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    try { localStorage.setItem('verdict.code.theme', next); } catch { /* not kept */ }
  }
  /** The screenshots' side bar is open; the notes' too. */
  readonly sideOpen = signal(true);
  readonly notesOpen = signal((() => { try { return localStorage.getItem('verdict.ui.notes') !== 'no'; } catch { return true; } })());
  toggleNotes() {
    const open = !this.notesOpen();
    this.notesOpen.set(open);
    try { localStorage.setItem('verdict.ui.notes', open ? 'yes' : 'no'); } catch { /* not kept */ }
  }
  /** What is shown, for the title bar: "list-owner / card". */
  readonly here = signal('');

  /** A reviewer changes and removes only their own notes; the others' are shown, with whose they are. */
  mine(note: { reviewer?: string }): boolean {
    return this.canEdit() && note.reviewer === this.reviewer();
  }

  async load() {
    try {
      const [config, folder] = await Promise.all([this.api.getConfig(), this.api.getFolder()]);
      // the notes first, the folder after: a view that opens at a note finds the note there
      try { this.notes.set(await this.api.listNotes()); this.notesReadable.set(true); }
      catch (e) { this.notesError.set(`The notes cannot be read: ${(e as Error).message}`); }
      this.config.set(config);
      this.folder.set(folder);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  /**
   * Every change is one note's: created, patched or deleted by id on the server, never the whole list written
   * back. So two reviewers or two tabs cannot overwrite each other. After a change the list is read again, with
   * whatever the others wrote meanwhile.
   */
  private async change<T>(what: () => Promise<T>): Promise<T> {
    try {
      const result = await what();
      this.notesError.set(null);
      return result;
    } catch (e) {
      this.notesError.set(`The note was not saved: ${(e as Error).message}`);
      throw e;
    } finally {
      try { this.notes.set(await this.api.listNotes()); } catch { /* the list stays as it was */ }
    }
  }

  add(note: NewNote): Promise<Note> {
    return this.change(() => this.api.createNote(note));
  }
  async update(id: string, patch: NotePatch): Promise<void> {
    await this.change(() => this.api.updateNote(id, patch));
  }
  async remove(id: string): Promise<void> {
    await this.change(() => this.api.deleteNote(id));
  }
}
