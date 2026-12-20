import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { NoteFormComponent } from '../ui/note-form.component';
import { CodeNote } from './code-model';
import { CodeState } from './code-state';

/**
 * The notes side bar. On top, when a node is pointed at in the editor, the box for a note on it — as a pin on a
 * picture opens one — with what the node is, a glimpse of it, and ⌥↑ ⌥↓ to take a larger or smaller one.
 * Under it, every note on the run's code, by file, in the order of the code; a click opens it on its node.
 */
@Component({
  selector: 'rv-code-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NoteFormComponent],
  template: `
    <div class="sb-title"><span>Notes</span><span class="sb-count">{{ state.notes().length }}</span></div>
    <div class="cn-list" #list>
      @if (state.picked(); as p) {
        <div class="cn-new" data-k="new-note">
          <div class="cn-new-head">
            <span class="ci ci-comment-draft"></span>
            <span class="cn-new-title">New note</span>
            <span class="sp"></span>
            <button type="button" class="ib" title="The node around it (⌥↑)" data-a="wider" [disabled]="p.at >= p.list.length - 1" (click)="state.widen(1)"><span class="ci ci-arrow-up"></span></button>
            <button type="button" class="ib" title="Back to the smaller node (⌥↓)" data-a="narrower" [disabled]="p.at === 0" (click)="state.widen(-1)"><span class="ci ci-arrow-down"></span></button>
            <button type="button" class="ib" title="Let go of this node (Esc)" data-a="let-go" (click)="state.picked.set(null)"><span class="ci ci-close"></span></button>
          </div>
          @if (state.pointer(); as ptr) {
            <div class="cn-where"><span class="mono">{{ name(p.path) }}</span> <span class="cn-kind">{{ ptr.kind ?? 'lines' }}</span> <span class="soft">{{ spot(ptr) }}</span></div>
            <pre class="cn-glimpse">{{ glimpse(ptr.snippet) }}</pre>
          }
          @if (state.canEdit()) {
            <textarea #box class="note-text" placeholder="Your note, in your own words  (⌘↵ saves · Esc lets go)" data-k="new-note-text"
                      (keydown)="key($event)"></textarea>
            <div class="row">
              <button type="button" class="btn" data-a="cancel" (click)="state.picked.set(null)">Cancel</button>
              <button type="button" class="btn primary" data-a="save" (click)="add()">Save</button>
            </div>
          } @else {
            <p class="soft">The notes cannot be written here.</p>
          }
        </div>
      }
      @for (f of files(); track f.path) {
        <div class="cn-file" [class.gone]="!state.known().has(f.path)">
          <div class="cn-path" [title]="f.path"><span class="ci ci-file-code"></span><b>{{ name(f.path) }}</b>&ngsp;<span class="soft">{{ dir(f.path) }}</span></div>
          @for (n of f.notes; track n.id) {
            <div class="n" [class.on]="n.id === active()" [attr.data-n]="n.id" (click)="pick(n)">
              <div class="who">
                <span class="mono">{{ spot(n) }}</span>
                <span class="cn-kind">{{ n.kind ?? 'lines' }}</span>
                <span class="sp"></span>
                @if (!state.mine(n)) { <span class="by">{{ n.reviewer }}</span> }
                @if (state.mine(n) && editing() !== n.id) {
                  <button type="button" class="ib" title="Edit" data-a="edit" (click)="$event.stopPropagation(); editing.set(n.id)"><span class="ci ci-edit"></span></button>
                  <button type="button" class="ib" title="Remove" data-a="del" (click)="remove($event, n)"><span class="ci ci-trash"></span></button>
                }
              </div>
              @if (editing() === n.id) {
                <rv-note-form [text]="n.note" (click)="$event.stopPropagation()" (save)="save(n, $event)" (cancel)="editing.set(null)" />
              } @else {
                <p class="cn-text">{{ n.note }}</p>
                <pre class="cn-snip" [title]="n.snippet">{{ first(n.snippet) }}</pre>
              }
            </div>
          }
        </div>
      } @empty {
        @if (!state.picked()) {
          <p class="cn-empty">No notes on the code yet. Click in the code, or select some: it snaps to a node, and its note is written here.</p>
        }
      }
    </div>
  `,
})
export class NotesPanelComponent {
  protected readonly state = inject(CodeState);
  readonly active = input<string | null>(null);
  readonly open = output<CodeNote>();
  /** A note was added: the page opens it. */
  readonly added = output<CodeNote>();
  protected readonly editing = signal<string | null>(null);
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

  protected readonly files = computed(() => {
    const by = new Map<string, CodeNote[]>();
    for (const n of this.state.notes()) (by.get(n.path) ?? by.set(n.path, []).get(n.path)!).push(n);
    return [...by.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, notes]) => ({ path, notes: notes.sort((a, b) => a.from_line - b.from_line || a.from_char - b.from_char) }));
  });

  constructor() {
    // a node pointed at (or ↵ in the editor): the cursor goes in the box; what was typed stays when the node changes
    effect(() => {
      const picked = !!this.state.picked();
      this.state.focusNote();
      const box = this.box();
      if (picked && box) untracked(() => setTimeout(() => { box.nativeElement.focus(); this.list().nativeElement.scrollTop = 0; }));
    });
    // the note in the address: in view in the list
    effect(() => {
      const id = this.active();
      this.files();
      if (id) untracked(() => setTimeout(() => this.list().nativeElement.querySelector(`[data-n="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })));
    });
  }

  protected name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  protected dir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
  protected spot = (n: { from_line: number; to_line: number }) => (n.from_line === n.to_line ? `L${n.from_line}` : `L${n.from_line}–${n.to_line}`);
  protected first = (s: string) => {
    const lines = s.split('\n');
    return lines[0].trim() + (lines.length > 1 ? ' …' : '');
  };
  protected glimpse = (s: string) => {
    const lines = s.split('\n');
    const indent = Math.min(...lines.slice(1).filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length), Infinity);
    const shown = lines.slice(0, 8).map((l, i) => (i && Number.isFinite(indent) ? l.slice(indent) : l));
    return shown.join('\n') + (lines.length > 8 ? `\n… ${lines.length - 8} more lines` : '');
  };

  protected key(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); this.state.widen(e.key === 'ArrowUp' ? 1 : -1); }
    else if (e.key === 'Escape') this.state.picked.set(null);
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void this.add(); }
  }

  protected async add() {
    const p = this.state.picked(), ptr = this.state.pointer(), box = this.box()?.nativeElement;
    if (!p || !ptr || !box || !box.value.trim()) return;
    box.disabled = true;
    try {
      const note = await this.state.add({ ...ptr, path: p.path, side: 'modified', note: box.value });
      this.state.picked.set(null);
      this.added.emit(note);
    } catch {
      box.disabled = false;
    }
  }

  protected pick(n: CodeNote) {
    if (this.editing() !== n.id) this.open.emit(n);
  }
  protected async save(n: CodeNote, text: string) {
    this.editing.set(null);
    try { await this.state.update(n.id, text); } catch { /* said in the page's strip */ }
  }
  protected async remove(e: Event, n: CodeNote) {
    e.stopPropagation();
    if (!confirm('Remove this note?')) return;
    try { await this.state.remove(n.id); } catch { /* said in the page's strip */ }
  }
}
