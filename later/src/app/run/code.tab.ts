import { ChangeDetectionStrategy, Component, computed, effect, inject, input, NgZone, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  Comment, DiffEditorCommentsDirective, DiffEditorComponent, FileTabComponent, IDEComponent,
  ReadonlyProjectExplorerCommentsDirective, ReadonlyProjectExplorerComponent,
} from '../../lib/ide';
import { CODE_ARTIFACT, CodeDiff, CodeNote, CodeRange } from '../data/model';
import { RunStore } from '../data/run-store';
import { NoteFormComponent } from './note-form.component';
import { Session } from '../data/session';
import { RunState } from './run-state';

type Side = 'original' | 'modified';
interface Place { path: string; side: Side; range: CodeRange }
interface MonacoRange { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }

const toMonaco = (r: CodeRange): MonacoRange => ({ startLineNumber: r.startLine, startColumn: r.startColumn, endLineNumber: r.endLine, endColumn: r.endColumn });
const sameRange = (a: MonacoRange, b: MonacoRange) => a.startLineNumber === b.startLineNumber && a.startColumn === b.startColumn && a.endLineNumber === b.endLineNumber && a.endColumn === b.endColumn;
// A note's text is shown by the library's comment widget, which takes HTML: the words are escaped, not rendered.
const html = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!).replace(/\r?\n/g, '<br>');
const lines = (r: CodeRange) => (r.startLine === r.endLine ? `L${r.startLine}` : `L${r.startLine}–${r.endLine}`);

/** The run's change to the code, in the lifted IDE: the tree of changed files, a side-by-side diff, notes on ranges. */
@Component({
  selector: 'rv-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IDEComponent, DiffEditorComponent, FileTabComponent, ReadonlyProjectExplorerComponent,
    DiffEditorCommentsDirective, ReadonlyProjectExplorerCommentsDirective, NoteFormComponent,
  ],
  template: `
    @if (!available()) {
      <div class="scroll pad"><div class="empty" data-k="no-code">
        @if (!info()?.checkout && info()?.patch; as p) {
          <h2>The diff needs the checkout.</h2>
          <p>This run has <span class="mono">code/change.patch</span> ({{ p.files }} {{ p.files === 1 ? 'file' : 'files' }}) but no <span class="mono">checkout/</span>. The Code view reads both sides of every changed file from the checkout — a git repository with the tag <span class="mono">start</span> where the change began — and does not read the patch.</p>
          <p class="soft">Put the checkout back at <span class="mono">{{ state.manifest()?.dir }}/checkout</span> to see the diff here; the patch itself opens in any diff tool.</p>
        } @else if (!info()?.checkout) {
          <h2>No code yet.</h2>
          <p>This run has no <span class="mono">checkout/</span>: the Code view reads the change from it (a git repository with the tag <span class="mono">start</span> where the change began).</p>
          <p class="soft">With a checkout there, <code class="cmd">{{ session.name() }} generate code {{ state.manifest()?.dir }}</code> also writes the change as <span class="mono">code/change.patch</span>.</p>
        } @else {
          <h2>The change cannot be shown.</h2>
          <p>{{ info()?.reason }}</p>
        }
      </div></div>
    } @else if (error()) {
      <div class="scroll pad"><p class="problem">The change could not be read: {{ error() }}</p></div>
    } @else if (!code()) {
      <div class="scroll pad"><p class="soft">Reading the change with git…</p></div>
    } @else {
      <div class="code">
        <p class="codebar">
          <span>The run's change: <b class="mono">start</b>&ngsp;<span class="mono soft">{{ code()!.start.slice(0, 8) }}</span> → the working tree</span>
          <span class="soft">{{ code()!.commits }} {{ code()!.commits === 1 ? 'commit' : 'commits' }} since start, plus what is not committed</span>
          <span><b>{{ code()!.files.length }}</b> files: {{ tally().modified }} modified, {{ tally().added }} added, {{ tally().deleted }} deleted</span>
          @if (info()?.patch; as p) { <span class="soft" title="Written by generate code">code/change.patch: {{ p.files }} files</span> }
          @else { <span class="soft" data-k="no-patch">no patch file yet — <code class="cmd">{{ session.name() }} generate code {{ state.manifest()?.dir }}</code></span> }
          @if (code()!.skipped.length) {
            <details class="skipped"><summary>{{ code()!.skipped.length }} not shown</summary>
              <ul>@for (f of code()!.skipped; track f.path) { <li><span class="mono">{{ f.path }}</span> — {{ f.status }}, {{ f.reason }}</li> }</ul>
            </details>
          }
        </p>
        <lg-ide (pathChanged)="pathChanged($event)">
          <ng-container #left left>
            <lg-project-explorer-readonly [originalFilesSystem]="code()!.original" [modifiedFilesSystem]="code()!.modified"
                                          [originalComments]="originalComments()" [modifiedComments]="modifiedComments()" />
          </ng-container>
          <ng-container #top top>
            <lg-file-tab />
            <div class="selbar">
              @if (path(); as p) { <span class="mono path" [title]="p">{{ p }}</span> }
              <span class="sp"></span>
              @if (!state.canEdit()) { <span class="soft">Read only</span> }
              @else if (selection()) {
                <span class="soft">{{ selection()!.side }} · {{ spot(selection()!.range) }}</span>
                <button type="button" class="btn primary small" data-a="add-code-note" (click)="startNote()">Add note</button>
              } @else if (path()) { <span class="soft">Select code on either side, or click a line, to add a note</span> }
            </div>
            <lg-diff-editor #editor theme="vs" buttonText="note" [renderMarkdown]="false"
                            [originalFilesSystem]="code()!.original" [modifiedFilesSystem]="code()!.modified"
                            [originalComments]="originalComments()" [modifiedComments]="modifiedComments()" />
          </ng-container>
          <ng-container #right right>
            <div class="notes codenotes">
              <h2>Notes on the code</h2>
              @if (draft(); as d) {
                <div class="n on">
                  <div class="who"><span class="dot">+</span><span class="mono" [title]="d.path">{{ name(d.path) }}:{{ spot(d.range) }}</span> · {{ d.side }}</div>
                  <rv-note-form (save)="saveNew($event)" (cancel)="draft.set(null)" />
                </div>
              }
              @for (n of notes(); track n.id) {
                <div class="n" [class.on]="n.id === note()" [class.gone]="!has(n.path)" [attr.data-n]="n.id" (click)="pick(n)">
                  <div class="who">
                    <span class="dot">●</span><span class="mono" [title]="n.path">{{ name(n.path) }}:{{ ln(n.range) }}</span> · {{ n.side }}
                    @if (!has(n.path)) { <span title="This file is not in the change as it is now">(not in the change)</span> }
                    <span class="sp"></span>
                    @if (!state.mine(n)) { <span class="by" title="Another reviewer's note: read only">{{ n.reviewer }}</span> }
                    @if (state.mine(n) && editing() !== n.id) {
                      <button type="button" class="link" data-a="edit" (click)="$event.stopPropagation(); editing.set(n.id)">Edit</button>
                      <button type="button" class="link del" data-a="del" (click)="remove($event, n)">Remove</button>
                    }
                  </div>
                  @if (editing() === n.id) { <rv-note-form [text]="n.note" (click)="$event.stopPropagation()" (save)="saveEdit(n, $event)" (cancel)="editing.set(null)" /> }
                  @else { <p>{{ n.note }}</p> }
                </div>
              } @empty {
                @if (!draft()) { <p class="soft">No notes on the code yet.</p> }
              }
            </div>
          </ng-container>
        </lg-ide>
      </div>
    }
  `,
})
export class CodeTab {
  protected readonly state = inject(RunState);
  protected readonly session = inject(Session);
  private readonly store = inject(RunStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly zone = inject(NgZone);

  /** ?file=<path> and ?note=<id> */
  readonly file = input<string | undefined>(undefined);
  readonly note = input<string | undefined>(undefined);

  private readonly explorer = viewChild(ReadonlyProjectExplorerComponent);
  private readonly diff = viewChild(DiffEditorComponent);

  protected readonly code = signal<CodeDiff | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly path = signal<string | undefined>(undefined);
  protected readonly selection = signal<Place | null>(null);
  protected readonly draft = signal<Place | null>(null);
  protected readonly editing = signal<string | null>(null);

  protected readonly info = computed(() => this.state.manifest()?.code);
  protected readonly available = computed(() => !!this.state.manifest()?.code.available);
  protected readonly tally = computed(() => {
    const t = { added: 0, modified: 0, deleted: 0 };
    for (const f of this.code()?.files ?? []) t[f.status]++;
    return t;
  });
  protected readonly notes = computed(() => [...this.state.codeNotes()].sort((a, b) =>
    a.path.localeCompare(b.path) || a.range.startLine - b.range.startLine || a.range.startColumn - b.range.startColumn));
  protected readonly originalComments = computed(() => this.comments('original'));
  protected readonly modifiedComments = computed(() => this.comments('modified'));

  constructor() {
    effect(() => {
      const run = this.state.run();
      if (!this.available()) return;
      untracked(() => {
        this.code.set(null); this.error.set(null);
        this.store.getCode(run).then(
          (c) => { if (this.state.run() === run) this.code.set(c); },
          (e) => { if (this.state.run() === run) this.error.set(e.message); },
        );
      });
    });
    // once Monaco is there: hear what is selected on either side
    effect(() => {
      const diff = this.diff();
      if (!diff?.ready()) return;
      untracked(() => diff.registerSelectionListener((sel, content, editor) => this.zone.run(() => this.selected(sel, content, editor))));
    });
    // and open a file: the one of the note asked for, the one asked for, or the first that changed
    effect(() => {
      const id = this.note(); const code = this.code();
      if (!code || !this.diff()?.ready() || !this.explorer()) return;
      untracked(() => {
        const n = this.state.codeNotes().find((x) => x.id === id);
        if (n) { this.show(n); return; }
        if (this.path()) return;
        const first = this.file() && this.has(this.file()!) ? this.file()! : code.files[0]?.path;
        if (first) this.explorer()!.activate(first);
      });
    });
  }

  private comments(side: Side): Record<string, Comment[]> {
    const out: Record<string, Comment[]> = {};
    for (const n of this.state.codeNotes()) {
      if (n.side !== side) continue;
      const range = toMonaco(n.range);
      const list = (out[n.path] ??= []);
      const same = list.find((c) => sameRange(c.range, range));
      // the words, and whose they are when they are another reviewer's
      const text = html(n.note) + (this.state.mine(n) ? '' : `<br><small>— ${html(n.reviewer ?? '')}</small>`);
      if (same) same.messages.push({ text, color: 'info' });   // two notes on one range: one widget
      else list.push({ range, messages: [{ text, color: 'info' }] });
    }
    return out;
  }

  protected has(path: string): boolean {
    const c = this.code();
    return !!c && (path in c.original || path in c.modified);
  }
  protected name = (path: string) => path.split('/').pop() ?? path;
  protected ln = lines;
  protected spot(r: CodeRange): string {
    return r.startLine === r.endLine && r.startColumn === 1 ? `line ${r.startLine}` : `${r.startLine}:${r.startColumn} – ${r.endLine}:${r.endColumn}`;
  }

  /** True while a note's file is being opened: the editor goes to the note, not to the first change. */
  private toNote = false;

  protected pathChanged(path: string | undefined) {
    this.path.set(path);
    this.selection.set(null);
    if (path && !this.toNote) this.diff()?.revealFirstDiff();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { file: path ?? null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  /** What Monaco says is selected after a mouse-up; a bare click means the whole of that line. */
  private selected(sel: MonacoRange | null, content: string, editor: string) {
    const path = this.path();
    if (!sel || !path || (editor !== 'original' && editor !== 'modified')) { this.selection.set(null); return; }
    let range: CodeRange = { startLine: sel.startLineNumber, startColumn: sel.startColumn, endLine: sel.endLineNumber, endColumn: sel.endColumn };
    if (range.startLine === range.endLine && range.startColumn === range.endColumn) {
      const line = (content.split('\n')[range.startLine - 1] ?? '').replace(/\r$/, '');
      range = { startLine: range.startLine, startColumn: 1, endLine: range.startLine, endColumn: line.length + 1 };
    }
    this.selection.set({ path, side: editor, range });
  }

  protected startNote() {
    const s = this.selection();
    if (!s) return;
    this.editing.set(null);
    this.draft.set(s);
  }

  protected async saveNew(text: string) {
    const d = this.draft();
    if (!d) return;
    this.draft.set(null); this.selection.set(null);
    try {
      const n = await this.state.add({ type: 'code', artifact: CODE_ARTIFACT, path: d.path, side: d.side, range: d.range }, text);
      this.goto(n.id);
    } catch { /* said in the page's strip */ }
  }

  protected async saveEdit(n: CodeNote, text: string) {
    this.editing.set(null);
    try { await this.state.update(n.id, { note: text }); } catch { /* said in the page's strip */ }
  }

  protected async remove(e: Event, n: CodeNote) {
    e.stopPropagation();
    if (!confirm('Remove this note?')) return;
    try { await this.state.remove(n.id); if (this.note() === n.id) this.goto(null); } catch { /* said in the page's strip */ }
  }

  private goto(note: string | null) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { note }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected pick(n: CodeNote) {
    if (this.editing() === n.id) return;
    this.show(n);
    this.goto(n.id);
  }

  /** Opens the note's file and puts its range in the middle, its highlight the strong one. */
  private show(n: CodeNote) {
    if (!this.has(n.path) || !this.diff()?.ready()) return;
    this.toNote = true;
    this.explorer()?.activate(n.path);
    this.toNote = false;
    // after the editor has the file and the comments are drawn on it
    setTimeout(() => this.diff()?.focusRange(n.side, toMonaco(n.range)), 80);
  }
}
