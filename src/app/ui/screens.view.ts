import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { marked } from 'marked';
import { Api } from '../data/api';
import { Views } from '../data/views';
import { Note, Picture, Screen, ScreenState } from '../data/model';
import { NoteFormComponent } from './note-form.component';
import { UiState } from './ui-state';

interface Point { picture: Picture; x: number; y: number }
const NAME: Record<Picture, string> = { reference: 'reference', built: 'actual', window: 'whole window' };

/**
 * The folder's screenshots, a state at a time, with the reviewer's pins: one pin per note; a note's pin is
 * moved by editing the note and clicking again.
 */
@Component({
  selector: 'rv-screens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NoteFormComponent],
  host: { '(document:keydown)': 'key($event)' },
  template: `
    @if (!screens().length) {
      <div class="vsc-message"><div class="empty">
        <h2>No screenshot folders here.</h2>
        <p>This folder, <span class="mono">{{ state.folder()?.dir }}</span>, has no sub-folder with an <span class="mono">index.md</span>.</p>
        <p class="soft">A screenshot is a folder named after it, with an <span class="mono">index.md</span> that gives the steps and, under
          <span class="mono">## States</span>, the pictures to take. Write one, then run <code class="cmd">{{ name() }} artifacts ui --url &lt;the app's address&gt;</code> here.</p>
      </div></div>
    } @else {
    <div class="uv-main" [style.--left.px]="state.sideOpen() ? 300 : 0" [style.--right.px]="state.notesOpen() ? 340 : 0"
         [class.no-markers]="!markers()" [class.can-edit]="state.canEdit()">
      @if (state.sideOpen()) {
        <aside class="vsc-side" aria-label="Screenshots">
          <div class="sb-title"><span>Screenshots</span><span class="sp"></span>
            <span class="fv-sum" [title]="taken() + ' of ' + allStates() + ' states photographed'">
              <span class="ci ci-pass-filled fv-pass"></span>{{ taken() }}<span class="ci ci-circle-large-outline fv-none"></span>{{ allStates() - taken() }}
            </span>
          </div>
          <div class="ex-list fv-tree">
            @for (r of nav(); track r.id) {
              <div [class]="'ex-row file' + (r.id === screen()?.id ? ' fv-here' : '')" [attr.data-screen]="r.id" [title]="r.id" (click)="toggleScreen(r.id)">
                <span class="ci ex-twist" [class.ci-chevron-down]="!closed().has(r.id)" [class.ci-chevron-right]="closed().has(r.id)"></span>
                <span class="fv-state">
                  @if (!r.pictures) { <span class="ci ci-circle-large-outline fv-none"></span> }
                  @else if (r.missing) { <span class="ci ci-error fv-fail"></span> }
                  @else { <span class="ci ci-pass-filled fv-pass"></span> }
                </span>
                <span class="ex-name">{{ r.id }}</span>
                @if (r.notes) { <span class="ex-notes" [title]="r.notes + (r.notes === 1 ? ' note' : ' notes')"><span class="ci ci-comment"></span>{{ r.notes }}</span> }
                <span class="fv-tally">{{ r.taken }}/{{ r.states.length }}</span>
              </div>
              @if (!closed().has(r.id)) {
                @for (t of r.states; track t.state) {
                  <div [class]="'ex-row fv-tc uv-state' + (r.id === screen()?.id && t.state === cur()?.state ? ' on' : '')" [style.padding-left.px]="14"
                       [attr.data-state]="r.id + '/' + t.state" [title]="t.state + (t.line ? ' — ' + t.line : '')" (click)="go(r.id, t.state)">
                    <span class="ex-twist"></span>
                    <span class="fv-state">
                      @if (t.actual) { <span class="ci ci-pass-filled fv-pass" title="photographed"></span> }
                      @else if (r.pictures) { <span class="ci ci-error fv-fail" title="not photographed"></span> }
                      @else { <span class="ci ci-circle-large-outline fv-none" title="not made yet"></span> }
                    </span>
                    <span class="ex-name">{{ t.state }}</span>
                    @if (count(r.id, t.state); as c) { <span class="ex-notes"><span class="ci ci-comment"></span>{{ c }}</span> }
                    @if (t.reference) { <span class="uv-ref" title="it has a reference">ref</span> }
                  </div>
                }
              }
            }
          </div>
        </aside>
        <div class="vsc-sash"></div>
      } @else { <span></span><span></span> }

      <main class="uv-editor">
        @if (screen(); as s) {
          <div class="vsc-tabs">
            <nav class="vsc-tablist">
              <a class="vsc-tab on"><span class="ci ci-device-desktop"></span><span class="vsc-tab-name">{{ s.id }} / {{ cur()?.state }}</span></a>
            </nav>
            <div class="vsc-actions">
              <button type="button" class="ib" [class.on]="markers()" data-a="markers" [title]="(markers() ? 'Hide' : 'Show') + ' the pins (M)'" (click)="markers.set(!markers())">
                <span class="ci" [class.ci-eye]="markers()" [class.ci-eye-closed]="!markers()"></span>
              </button>
              <button type="button" class="ib" [class.on]="whole()" data-a="whole-window" [title]="whole() ? 'The part the state photographs' : 'The whole window'" (click)="setWhole(!whole())">
                <span class="ci ci-screen-full"></span>
              </button>
              <button type="button" class="ib" [class.on]="open()" data-a="index" [title]="(open() ? 'Hide ' : 'Read ') + s.id + '/index.md'" (click)="toggleIndex()">
                <span class="ci ci-markdown"></span>
              </button>
              <button type="button" class="ib vsc-secondary" [class.waiting]="!state.notesOpen() && !!draft()" data-a="notes" title="Toggle Secondary Side Bar: the notes" (click)="state.toggleNotes()">
                <span class="ci" [class.ci-layout-sidebar-right]="state.notesOpen()" [class.ci-layout-sidebar-right-off]="!state.notesOpen()"></span>
              </button>
            </div>
          </div>
          @if (s.problem) { <p class="vsc-error">This folder's index.md is refused: {{ s.problem }}</p> }
          @if (cur(); as t) {
            <div class="uv-about" data-k="about">
              <span class="uv-line" data-k="line"><b class="mono">{{ t.state }}</b>@if (t.line) { — {{ t.line }} }</span>
              @if (t.note) { <span class="uv-said" data-k="said" [title]="t.note"><span class="ci ci-device-camera"></span> {{ t.note }}</span> }
            </div>
            @if (open()) { <div class="md uv-md" data-k="index" [innerHTML]="index()"></div> }
            @if (told()) { <p class="told uv-told" data-k="told">{{ told() }}</p> }
            <div class="uv-pair" [class.alone]="!t.reference" [class.stacked]="whole()">
              @if (t.reference) {
                <section class="uv-browser">
                  <div class="uv-chrome">
                    <span class="uv-dots"><i></i><i></i><i></i></span>
                    <span class="uv-label">Reference</span>
                    <span class="uv-url mono">{{ s.id }}/baseline/{{ t.state }}.png</span>
                    @if (t.previous) { <button type="button" class="uv-act" data-a="restore-baseline" [disabled]="busy()" (click)="restore(s.id, t.state)" title="Put back the reference this one replaced"><span class="ci ci-discard"></span> Undo</button> }
                  </div>
                  <div class="uv-viewport"><ng-container *ngTemplateOutlet="shot; context: { picture: 'reference', src: t.reference }" /></div>
                </section>
              }
              <section class="uv-browser actual">
                <div class="uv-chrome">
                  <span class="uv-dots"><i></i><i></i><i></i></span>
                  <span class="uv-label">{{ whole() ? 'Actual — the whole window' : 'Actual' }}</span>
                  <span class="uv-url mono">{{ state.folder()?.url || (s.id + '/actual/' + t.state + '.png') }}</span>
                  @if (t.actual && !whole()) { <button type="button" class="uv-act" data-a="make-baseline" [disabled]="busy()" (click)="promote(s.id, t.state, !!t.reference)" title="Use this picture as the reference for this state"><span class="ci ci-pass-filled"></span> Make it the baseline</button> }
                  @if (!t.reference && t.previous) { <button type="button" class="uv-act" data-a="restore-baseline" [disabled]="busy()" (click)="restore(s.id, t.state)" title="Remove the reference again"><span class="ci ci-discard"></span> Undo</button> }
                </div>
                <div class="uv-viewport">
                  @if (whole() ? t.window : t.actual; as src) {
                    <ng-container *ngTemplateOutlet="shot; context: { picture: whole() ? 'window' : 'built', src: src }" />
                  } @else {
                    <div class="none" data-k="none">
                      @if (!s.pictures) { <p>Not photographed yet. In this folder, run</p><p><code class="cmd">{{ name() }} artifacts ui {{ s.id }}</code></p> }
                      @else if (whole() && t.actual) { <p>There is no whole-window picture of this state.</p> }
                      @else {
                        <p>{{ t.tried ? 'This state could not be photographed.' : 'This state was not photographed.' }}
                          @if (!whole() && t.window) { The whole window is there: the screen button above shows it. }</p>
                        <p>To take the folder's pictures again: <code class="cmd">{{ name() }} artifacts ui {{ s.id }}</code></p>
                      }
                    </div>
                  }
                </div>
              </section>
            </div>
          }
        }
      </main>

      @if (state.notesOpen()) {
        <div class="vsc-sash"></div>
        <aside class="vsc-side vsc-notes" aria-label="Notes">
          <div class="sb-title"><span>Notes</span><span class="sb-count">{{ pins().length }}</span><span class="sp"></span>
            <span class="soft uv-where">{{ screen()?.id }} / {{ cur()?.state }}</span></div>
          <div class="cn-list">
            @if (!state.canEdit()) { <p class="soft">Read only: the notes cannot be read.</p> }
            @if (draft(); as d) {
              <div class="cn-new" data-k="new-note">
                <div class="cn-new-head"><span class="ci ci-comment-draft"></span><span class="cn-new-title">New note</span><span class="sp"></span>
                  <span class="soft">on the {{ pictureName(d.picture) }}</span></div>
                <rv-note-form (save)="saveNew($event)" (cancel)="leave()" />
              </div>
            }
            @for (n of pins(); track n.id; let i = $index) {
              <div class="n" [class.on]="n.id === note()" [attr.data-n]="n.id" (click)="pick(n)">
                <div class="who">
                  <span class="uv-num" [class.other]="!state.mine(n)">{{ i + 1 }}</span>
                  @if (editing() === n.id) { <span>click a picture to move its pin</span> }
                  @else { <span class="by">{{ n.reviewer }}</span><span class="when">{{ when(n) }}</span> }
                  <span class="sp"></span>
                  @if (state.mine(n) && editing() !== n.id) {
                    <button type="button" class="ib" title="Edit" data-a="edit" (click)="edit($event, n)"><span class="ci ci-edit"></span></button>
                    <button type="button" class="ib" title="Remove" data-a="del" (click)="remove($event, n)"><span class="ci ci-trash"></span></button>
                  }
                </div>
                @if (editing() === n.id) { <rv-note-form [text]="n.note" (save)="saveEdit(n, $event)" (cancel)="leave()" /> }
                @else {
                  @if (n.picture !== 'built' || hidden(n)) { <div class="where soft">on the {{ pictureName(n.picture) }}@if (hidden(n)) { — not shown now } </div> }
                  <p class="cn-text">{{ n.note }}</p>
                }
              </div>
            } @empty {
              @if (!draft()) { <p class="cn-empty">No notes on this state.@if (state.canEdit() && (cur()?.actual || cur()?.reference || cur()?.window)) { Click a picture to pin one at that point. }</p> }
            }
            <p class="soft uv-keys">← → the screenshot · ↑ ↓ the state · M the pins</p>
          </div>
        </aside>
      } @else { <span></span><span></span> }
    </div>
    }

    <ng-template #shot let-picture="picture" let-src="src">
      <div class="shot" [attr.data-picture]="picture" (click)="clickShot($event, picture)">
        <img [src]="src" [alt]="pictureName(picture) + ': ' + screen()?.id + ' / ' + cur()?.state" draggable="false">
        @for (p of pins(); track p.id; let i = $index) {
          @if (shown(p).picture === picture) {
            <button type="button" class="pin" [class.on]="p.id === note()" [class.new]="p.id === editing()" [class.other]="!state.mine(p)" [attr.data-n]="p.id"
                    [style.left.%]="shown(p).x" [style.top.%]="shown(p).y" [title]="p.note" (click)="clickPin($event, p)">{{ i + 1 }}</button>
          }
        }
        @if (draft(); as d) { @if (d.picture === picture) { <span class="pin new on" [style.left.%]="d.x" [style.top.%]="d.y"></span> } }
      </div>
    </ng-template>
  `,
})
export class ScreensView {
  protected readonly state = inject(UiState);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly views = inject(Views);
  /** Screenshots whose states are folded away in the tree. */
  protected readonly closed = signal<ReadonlySet<string>>(new Set());

  /** /<screenshot id>/<state>?note=<id>: where the page is, so a state or a note can be linked to and a reload stays put. */
  readonly screenId = input<string | undefined>(undefined, { alias: 'screen' });
  readonly stateName = input<string | undefined>(undefined, { alias: 'state' });
  readonly note = input<string | undefined>(undefined);

  protected readonly markers = signal(true);
  protected readonly whole = signal(false);
  protected readonly draft = signal<Point | null>(null);
  protected readonly editing = signal<string | null>(null);
  protected readonly moved = signal<Point | null>(null);
  /** index.md is shown, and its text as HTML (read when first asked for, per screenshot). */
  /** What was just done to a reference, said under the pictures until the page moves on. */
  protected readonly told = signal('');
  /** A reference is being replaced or put back. */
  protected readonly busy = signal(false);
  protected readonly open = signal(false);
  protected readonly index = signal('');

  protected readonly name = computed(() => this.state.folder()?.name ?? '');
  protected readonly screens = computed(() => this.state.folder()?.screens ?? []);
  /** The screenshot shown: the one the address names, else the first that has pictures, else the first. */
  protected readonly screen = computed<Screen | undefined>(() => {
    const all = this.screens();
    return all.find((s) => s.id === this.screenId()) ?? all.find((s) => s.pictures) ?? all[0];
  });
  protected readonly cur = computed<ScreenState | undefined>(() => {
    const states = this.screen()?.states ?? [];
    return states.find((t) => t.state === this.stateName()) ?? states[0];
  });
  /** The notes of the state shown, oldest first: their place in this list is the number on their pin. */
  protected readonly pins = computed<Note[]>(() => this.state.notes().filter((n) => n.screen === this.screen()?.id && n.state === this.cur()?.state));
  protected readonly nav = computed(() => this.screens().map((s) => ({
    id: s.id, pictures: s.pictures, states: s.states,
    taken: s.states.filter((t) => t.actual).length,
    missing: s.states.filter((t) => !t.actual).length,
    notes: this.state.notes().filter((n) => n.screen === s.id).length,
  })));
  protected readonly allStates = computed(() => this.screens().reduce((n, s) => n + s.states.length, 0));
  protected readonly taken = computed(() => this.screens().reduce((n, s) => n + s.states.filter((t) => t.actual).length, 0));

  constructor() {
    // arriving at a note (from "All notes", or a link): show the picture it is on
    effect(() => {
      const id = this.note();
      const n = untracked(() => this.pins().find((x) => x.id === id));
      if (n && n.picture !== 'reference') this.whole.set(n.picture === 'window');
      if (n) setTimeout(() => document.querySelector('.pin.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    });
    // the address always names a screenshot and a state that exist: without a state, or with one that is not
    // there, it becomes the first; without a screenshot, the first that has pictures
    effect(() => {
      const s = this.screen(), t = this.cur();
      if (!s || !t) return;
      if (this.screenId() !== s.id || this.stateName() !== t.state) {
        void this.router.navigate(this.views.commands('ui', s.id, t.state), { queryParams: { note: untracked(() => this.note()) || null }, replaceUrl: true });
      }
    });
    // the title bar says what is shown
    effect(() => { const s = this.screen(), t = this.cur(); this.state.here.set(s && t ? `${s.id} / ${t.state}` : ''); });
    // index.md is the screenshot's: another screenshot, another text
    effect(() => {
      const id = this.screen()?.id;
      if (!id || !this.open()) { this.index.set(''); return; }
      this.api.getIndex(id).then(
        (text) => { if (this.screen()?.id === id) this.index.set(marked.parse(text, { async: false })); },
        () => this.index.set('<p>index.md could not be read.</p>'),
      );
    });
  }

  /** This state's actual picture becomes its reference. The one it replaces is kept, so it can be undone once. */
  protected async promote(screen: string, state: string, replaces: boolean) {
    if (replaces && !confirm(`Replace the reference of ${screen} / ${state} with this picture?\n\nThe current reference is kept and can be put back with Undo.`)) return;
    await this.baseline(async () => {
      const r = await this.api.makeBaseline(screen, state);
      this.told.set(r.source ? `The baseline of ${screen} / ${state} is this picture now, here and in ${r.source}.` : `The baseline of ${screen} / ${state} is this picture now. This folder has no source, so only here.`);
      return r.screens;
    });
  }
  protected restore(screen: string, state: string) {
    this.told.set('');
    return this.baseline(() => this.api.restoreBaseline(screen, state));
  }
  private async baseline(change: () => Promise<Screen[]>) {
    this.busy.set(true);
    try { const screens = await change(); this.state.folder.update((f) => (f ? { ...f, screens } : f)); this.state.notesError.set(null); }
    catch (e) { this.state.notesError.set(`The reference was not changed: ${(e as Error).message}`); }
    finally { this.busy.set(false); }
  }

  protected toggleScreen(id: string) {
    const next = new Set(this.closed());
    if (next.has(id)) next.delete(id); else next.add(id);
    this.closed.set(next);
  }

  protected toggleIndex() {
    this.open.update((v) => !v);
  }
  protected count(screen: string, state: string): number {
    return this.state.notes().filter((n) => n.screen === screen && n.state === state).length;
  }
  protected pictureName(picture: Picture): string {
    return NAME[picture];
  }
  protected when(n: Note): string {
    return typeof n.created_at === 'string' ? n.created_at.slice(0, 16).replace('T', ' ') : '';
  }
  /** The note's pin is on the actual picture that the "Whole window" box has swapped out. */
  protected hidden(n: Note): boolean {
    return n.picture !== 'reference' && (n.picture === 'window') !== this.whole();
  }
  /** Where a pin is drawn: where the note is, or, while it is being moved, where it was last put. */
  protected shown(p: Note): Point {
    return p.id === this.editing() && this.moved() ? this.moved()! : p;
  }

  protected go(screen: string, state: string | null = null, note: string | null = null) {
    this.leave(); this.told.set('');
    void this.router.navigate(state ? this.views.commands('ui', screen, state) : this.views.commands('ui', screen), { queryParams: { note } });
  }
  protected leave() {
    this.draft.set(null); this.editing.set(null); this.moved.set(null);
  }
  private select(note: string | null) {
    const s = this.screen()?.id, t = this.cur()?.state;
    if (s && t) void this.router.navigate(this.views.commands('ui', s, t), { queryParams: { note }, replaceUrl: true });
  }

  protected setWhole(on: boolean) {
    this.whole.set(on);
    this.draft.set(null);
  }

  protected clickPin(e: MouseEvent, p: Note) {
    if (this.editing()) return;     // while a note is edited a click anywhere on the picture moves its pin
    e.stopPropagation();
    this.draft.set(null);
    this.select(p.id);
    setTimeout(() => document.querySelector('.n.on')?.scrollIntoView({ block: 'nearest' }));
  }

  protected clickShot(e: MouseEvent, picture: Picture) {
    if (!this.state.canEdit()) return;
    const img = (e.currentTarget as HTMLElement).querySelector('img')!;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const clamp = (v: number) => Math.min(100, Math.max(0, +v.toFixed(2)));
    const point: Point = { picture, x: clamp(((e.clientX - r.left) / r.width) * 100), y: clamp(((e.clientY - r.top) / r.height) * 100) };
    if (this.editing()) { this.moved.set(point); return; }
    this.markers.set(true);
    this.draft.set(point);
    if (this.note()) this.select(null);
  }

  protected async saveNew(text: string) {
    const d = this.draft(), s = this.screen(), t = this.cur();
    if (!d || !s || !t) return;
    this.draft.set(null);
    try {
      const n = await this.state.add({ screen: s.id, state: t.state, picture: d.picture, x: d.x, y: d.y, note: text });
      this.select(n.id);
    } catch { /* said in the page's strip */ }
  }

  protected edit(e: Event, n: Note) {
    e.stopPropagation();
    this.draft.set(null); this.moved.set(null);
    this.editing.set(n.id);
    this.markers.set(true);
    if (n.picture !== 'reference') this.whole.set(n.picture === 'window');
    this.select(n.id);
  }

  protected async saveEdit(n: Note, text: string) {
    const m = this.moved();
    this.leave();
    try {
      await this.state.update(n.id, m ? { note: text, picture: m.picture, x: m.x, y: m.y } : { note: text });
    } catch { /* said in the page's strip */ }
  }

  protected async remove(e: Event, n: Note) {
    e.stopPropagation();
    if (!confirm('Remove this note?')) return;
    this.leave();
    try { await this.state.remove(n.id); this.select(null); } catch { /* said in the page's strip */ }
  }

  protected pick(n: Note) {
    if (this.editing()) return;
    this.draft.set(null);
    if (n.picture !== 'reference') this.whole.set(n.picture === 'window');
    this.select(n.id);
    setTimeout(() => document.querySelector('.pin.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }

  protected key(e: KeyboardEvent) {
    const el = e.target as HTMLElement | null;
    if (el?.matches?.('textarea, input:not([type=checkbox]), select') || e.metaKey || e.ctrlKey || e.altKey) return;
    const screens = this.screens(); const s = this.screen(); const t = this.cur();
    if (!s) return;
    const si = screens.indexOf(s), ti = t ? s.states.indexOf(t) : -1;
    if (e.key === 'm' || e.key === 'M') this.markers.update((v) => !v);
    else if (e.key === 'Escape') this.leave();
    else if (e.key === 'ArrowRight' && si < screens.length - 1) this.go(screens[si + 1].id);
    else if (e.key === 'ArrowLeft' && si > 0) this.go(screens[si - 1].id);
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (ti < s.states.length - 1) this.go(s.id, s.states[ti + 1].state); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (ti > 0) this.go(s.id, s.states[ti - 1].state); }
  }
}
