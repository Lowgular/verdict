import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { CodeEditorComponent } from './code-editor.component';
import { ActivityBarComponent } from '../shell/activity-bar.component';
import { Views } from '../data/views';
import { CodeFile, CodeNote, fileUrl, Status } from './code-model';
import { CodeState } from './code-state';
import { ExplorerComponent } from './explorer.component';
import { NotesPanelComponent } from './notes-panel.component';

const STATUS_WORD: Record<Status, string> = { A: 'added', M: 'modified', D: 'deleted' };
const WIDTHS = 'verdict.code.widths';
const NOTES_OPEN = 'verdict.code.notes';

/**
 * The code review of a run, laid out as an editor: the files on the left, the open file in the middle (a diff
 * when the agent changed it), every note on the right. The address is the open file, and the note when one is
 * open: /<path>?note=<id>. It is always a file of the run: anything else goes to the first changed file.
 */
@Component({
  selector: 'rv-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExplorerComponent, CodeEditorComponent, NotesPanelComponent, ActivityBarComponent],
  providers: [CodeState],
  template: `
    <div class="vsc" [class.light]="state.theme() === 'light'">
      <header class="vsc-title">
        <span class="vsc-brand">{{ state.info()?.name }}</span>
        <span class="sp"></span>
        <span class="vsc-caption" [title]="factsTitle()">
          @if (path()) { {{ name(path()!) }} — }{{ state.info()?.run }} @for (f of facts(); track f.k) {<span class="vsc-fact">{{ f.k }} {{ f.v }}</span>}
        </span>
        <span class="sp"></span>
      </header>
      @if (state.error(); as e) {
        <div class="vsc-message"><p class="problem">The run's code could not be read: {{ e }}</p></div>
      } @else if (!state.info()) {
        <div class="vsc-message"><p>Reading the run's code…</p></div>
      } @else {
        <div class="vsc-body" [style.--left.px]="explorerOpen() ? left() : 0" [style.--right.px]="notesOpen() ? right() : 0">
          <rv-activity current="code" [sideOpen]="explorerOpen()" [theme]="state.theme()" [reviewer]="state.config()?.reviewer ?? ''"
                       (toggleSide)="explorerOpen.set(!explorerOpen())" (switchTheme)="state.switchTheme()" />
          @if (explorerOpen()) {
            <rv-explorer class="vsc-side" [paths]="state.info()!.paths" [status]="state.status()" [notes]="state.noteCount()" [related]="state.related()"
                         [current]="path()" [root_name]="rootName()" (open)="go($event)" />
            <div class="vsc-sash" (pointerdown)="drag($event, 'left')"></div>
          } @else { <span></span><span></span> }
          <main class="vsc-editor">
            <div class="vsc-tabs">
              <nav class="vsc-tablist" aria-label="Open files">
                @for (t of tabs(); track t) {
                  <a [class]="'vsc-tab git-' + (state.status().get(t) ?? 'none') + (t === path() ? ' on' : '')"
                     [title]="t" (click)="go(t)" (auxclick)="close($event, t)">
                    <span class="ci ci-file-code"></span>
                    <span class="vsc-tab-name">{{ name(t) }}</span>
                    @if (state.status().get(t); as s) { <span class="vsc-tab-st">{{ s }}</span> }
                    <button type="button" class="vsc-x" title="Close" (click)="close($event, t)"><span class="ci ci-close"></span></button>
                  </a>
                }
              </nav>
              <div class="vsc-actions">
                <button type="button" class="ib" [class.on]="showAll()" data-a="show-all" [title]="showAll() ? 'Hide the notes in the code' : 'Show every note in the code'" (click)="showAll.set(!showAll())">
                  <span class="ci" [class.ci-eye]="showAll()" [class.ci-eye-closed]="!showAll()"></span>
                </button>
                @if (diffable()) {
                  <button type="button" class="ib" [class.on]="whole()" data-a="whole-file" [title]="whole() ? 'Only the changes' : 'The whole file'" (click)="whole.set(!whole())">
                    <span class="ci" [class.ci-unfold]="!whole()" [class.ci-fold]="whole()"></span>
                  </button>
                  <button type="button" class="ib" [class.on]="sideBySide()" data-a="side-by-side" [title]="sideBySide() ? 'One under the other' : 'Side by side'" (click)="sideBySide.set(!sideBySide())">
                    <span class="ci ci-split-horizontal"></span>
                  </button>
                }
                <button type="button" class="ib vsc-secondary" [class.waiting]="!notesOpen() && !!state.picked()" data-a="notes"
                        [title]="'Toggle Secondary Side Bar: the notes (⌥⌘B)' + (!notesOpen() && state.picked() ? ' — a node is picked: write its note' : '')"
                        (click)="toggleNotes()">
                  <span class="ci" [class.ci-layout-sidebar-right]="notesOpen()" [class.ci-layout-sidebar-right-off]="!notesOpen()"></span>
                </button>
              </div>
            </div>
            <div class="vsc-crumbs">
              @for (c of crumbs(); track $index; let last = $last) {
                <span [class.last]="last">{{ c }}</span>@if (!last) {<span class="ci ci-chevron-right"></span>}
              }
              @if (diffable()) { <span class="vsc-crumb-note">{{ state.info()!.base }} ↔ working tree</span> }
            </div>
            @if (state.notesError(); as e) { <p class="vsc-error">{{ e }}</p> }
            <rv-code-editor class="editor" [file]="file()" [notes]="fileNotes()" [active]="note()" [showAll]="showAll()" [whole]="whole()" [sideBySide]="sideBySide()"
                            (select)="openNote($event)" />
          </main>
          @if (notesOpen()) {
            <div class="vsc-sash" (pointerdown)="drag($event, 'right')"></div>
            <rv-code-notes class="vsc-side vsc-notes" [active]="note()" (open)="pick($event)" (added)="pick($event)" />
          } @else { <span></span><span></span> }
        </div>
        <footer class="vsc-status">
          <span class="vsc-si" [title]="state.info()!.checkout"><span class="ci ci-source-control"></span> {{ state.info()!.base }} {{ state.info()!.sha.slice(0, 8) }} → working tree</span>
          <span class="vsc-si"><span class="ci ci-git-compare"></span> {{ state.info()!.changed.length }} changed</span>
          <span class="vsc-si"><span class="ci ci-comment"></span> {{ state.notes().length }}</span>
          <span class="sp"></span>
          @if (state.pointer(); as ptr) {
            <span class="vsc-si vsc-si-click" data-k="picked" title="Write a note on it (↵)" (click)="openNotes()">{{ ptr.kind ?? 'lines' }} · Ln {{ ptr.from_line }}@if (ptr.to_line !== ptr.from_line) {–{{ ptr.to_line }}} · ⌥↑ ⌥↓</span>
          }
          @if (path() && !state.status().get(path()!)) { <span class="vsc-si">not changed</span> }
          @if (state.config(); as c) {
            <span class="vsc-si" title="NOTES_REVIEWER"><span class="ci ci-account"></span> <span data-k="reviewer">{{ c.reviewer }}</span></span>
            <span class="vsc-si" title="NOTES_STORE"><span class="ci ci-database"></span> <span data-k="store">{{ c.notes === 'supabase' ? 'Supabase' : 'code/notes.json' }}</span></span>
          }
        </footer>
      }
    </div>
  `,
})
export class CodePage {
  protected readonly state = inject(CodeState);
  private readonly router = inject(Router);
  private readonly views = inject(Views);
  private readonly title = inject(Title);

  /** The address, as it is now. */
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url), startWith(this.router.url)), { initialValue: this.router.url });
  private readonly where = computed(() => {
    const tree = this.router.parseUrl(this.url());
    const segments = this.views.own('code', tree.root.children['primary']?.segments.map((s) => s.path) ?? []);
    return { path: segments.length ? segments.join('/') : null, note: (tree.queryParams['note'] as string | undefined) ?? null };
  });
  protected readonly path = computed(() => {
    const p = this.where().path;
    return p && this.state.known().has(p) ? p : null;
  });
  protected readonly note = computed(() => this.where().note);

  protected readonly file = signal<CodeFile | null>(null);
  protected readonly fileNotes = computed(() => this.state.notes().filter((n) => n.path === this.path()));
  protected readonly tabs = signal<string[]>([]);
  protected readonly showAll = signal(false);
  protected readonly whole = signal(false);
  protected readonly sideBySide = signal(true);
  protected readonly explorerOpen = signal(true);
  /** The notes side bar: closed until asked for, as VS Code's chat; kept for next time. */
  protected readonly notesOpen = signal((() => { try { return localStorage.getItem(NOTES_OPEN) === 'yes'; } catch { return false; } })());
  protected readonly diffable = computed(() => { const p = this.path(); const s = p ? this.state.status().get(p) : undefined; return s === 'M' || s === 'D'; });
  protected readonly crumbs = computed(() => this.path()?.split('/') ?? []);
  protected readonly rootName = computed(() => (this.state.info()?.checkout.split('/').pop() ?? '').toUpperCase());
  private readonly saved = (() => { try { return JSON.parse(localStorage.getItem(WIDTHS) ?? '{}'); } catch { return {}; } })();
  protected readonly left = signal<number>(this.saved.left ?? 300);
  protected readonly right = signal<number>(this.saved.right ?? 360);

  protected readonly facts = computed(() => {
    const i = this.state.info();
    if (!i) return [];
    return (['env', 'task', 'agent', 'model'] as const).map((k) => ({ k, v: i.facts[k] }))
      .filter((x): x is { k: typeof x.k; v: string } => !!x.v && !((x.k === 'env' || x.k === 'task') && i.run.includes(x.v)));
  });
  protected readonly factsTitle = computed(() => {
    const i = this.state.info();
    return i ? [`run: ${i.run}`, ...Object.entries(i.facts).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].join('\n') : '';
  });

  constructor() {
    void this.state.load();
    // ↵ on a picked node, in the editor: the notes open, at its box
    effect(() => { if (this.state.focusNote() && !untracked(() => this.notesOpen())) untracked(() => this.toggleNotes()); });
    // ⌥⌘B opens and closes the notes, as it does VS Code's secondary side bar
    window.addEventListener('keydown', (e) => { if (e.altKey && e.metaKey && e.code === 'KeyB') { e.preventDefault(); this.toggleNotes(); } });
    effect(() => { const i = this.state.info(); if (i) this.title.setTitle(`${i.run} · code — ${i.name}`); });

    // always a file of the run: the note's, else the first changed one
    effect(() => {
      const info = this.state.info();
      if (!info) return;
      const { path, note } = this.where();
      const n = note ? this.state.notes().find((x) => x.id === note) : undefined;
      untracked(() => {
        if (n && n.path !== path && this.state.known().has(n.path)) { this.navigate(n.path, n.id, true); return; }
        if (path && this.state.known().has(path)) return;
        const first = info.changed[0]?.path ?? info.paths[0];
        if (first) this.navigate(first, null, true);
      });
    });

    // the open file: its texts, and a tab
    let seq = 0;
    effect(() => {
      const p = this.path();
      untracked(() => {
        const mine = ++seq;
        if (!p) { this.file.set(null); return; }
        this.tabs.update((t) => (t.includes(p) ? t : [...t, p].slice(-12)));
        this.state.file(p).then((f) => { if (mine === seq) this.file.set(f); }, (e) => {
          if (mine === seq) this.file.set({ path: p, status: null, original: null, modified: null, skip: `it could not be read (${(e as Error).message})` });
        });
      });
    });
  }

  protected toggleNotes() {
    const open = !this.notesOpen();
    this.notesOpen.set(open);
    try { localStorage.setItem(NOTES_OPEN, open ? 'yes' : 'no'); } catch { /* not kept */ }
    if (open && this.state.picked()) this.state.focusNote.update((n) => n + 1);
  }
  protected openNotes() {
    if (!this.notesOpen()) this.toggleNotes();
    else this.state.focusNote.update((n) => n + 1);
  }

  private navigate(path: string, note: string | null, replace = false) {
    void this.router.navigateByUrl(this.views.base('code') + fileUrl(path) + (note ? `?note=${encodeURIComponent(note)}` : ''), { replaceUrl: replace });
  }

  protected go(path: string) { if (path !== this.path()) this.navigate(path, null); }
  protected pick(n: CodeNote) { this.navigate(n.path, n.id); }
  protected openNote(id: string | null) {
    const p = this.path();
    if (p && id !== this.note()) this.navigate(p, id, true);
  }

  protected close(e: Event, t: string) {
    e.preventDefault(); e.stopPropagation();
    const tabs = this.tabs();
    const i = tabs.indexOf(t);
    const rest = tabs.filter((x) => x !== t);
    this.tabs.set(rest);
    if (t === this.path() && rest.length) this.navigate(rest[Math.min(i, rest.length - 1)], null);
  }

  protected name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  protected word = (s: Status) => STATUS_WORD[s];

  /** The gutters: drag to make the explorer or the notes wider; the widths are kept for next time. */
  protected drag(e: PointerEvent, side: 'left' | 'right') {
    e.preventDefault();
    const start = e.clientX, from = side === 'left' ? this.left() : this.right();
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start;
      const w = Math.min(Math.max(side === 'left' ? from + dx : from - dx, 180), Math.round(window.innerWidth * 0.45));
      (side === 'left' ? this.left : this.right).set(w);
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      try { localStorage.setItem(WIDTHS, JSON.stringify({ left: this.left(), right: this.right() })); } catch { /* not kept */ }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
}
