import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ScreenState, UiNote } from '../data/model';
import { NoteFormComponent } from './note-form.component';
import { Session } from '../data/session';
import { RunState } from './run-state';

type Side = 'reference' | 'built' | 'window';
interface Point { side: Side; x: number; y: number }
/** A ui note as this tab sees it: which state's picture it is on, which of the three pictures, and where. */
interface Pin extends Point { id: string; state: string; note: string; reviewer?: string }

const FOLDER: Record<string, Side> = { baseline: 'reference', built: 'built', 'built-window': 'window' };
const SIDE: Record<Side, string> = { reference: 'reference', built: 'built', window: 'whole window' };
const ON = /^ui-review\/(baseline|built|built-window)\/(.+)\.png$/;

/**
 * A run's screens, a state at a time, with the reviewer's pins: one pin per note; a note's pin is moved by
 * editing the note and clicking again.
 */
@Component({
  selector: 'rv-screens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NoteFormComponent],
  host: { '(document:keydown)': 'key($event)' },
  template: `
    @if (!screens().length) {
      <div class="scroll pad"><div class="empty">
        <h2>No pictures yet.</h2>
        <p>Run: <code class="cmd">{{ session.name() }} generate ui {{ state.manifest()?.dir }}</code></p>
        <p class="soft">It photographs every state of the UI this run built, into <span class="mono">ui-review/built/&lt;screen&gt;__&lt;state&gt;.png</span>. It needs the run's <span class="mono">checkout/</span> and <span class="mono">TASK.md</span>, and takes from a quarter of an hour to an hour.</p>
      </div></div>
    } @else {
    <div class="screens" [class.no-markers]="!markers()" [class.can-edit]="state.canEdit()">
      <nav class="side" aria-label="Screens">
        @for (s of nav(); track s.id) {
          <button type="button" [attr.aria-current]="s.id === screen()?.id" (click)="go(s.first)">
            <span>{{ s.id }}</span>
            <small>@if (s.notes) { {{ s.notes }} {{ s.notes === 1 ? 'note' : 'notes' }} }@if (s.missing) { <span class="miss">{{ s.missing }} missing</span> }</small>
          </button>
        }
      </nav>

      <main class="scroll pad">
        <div class="toolbar">
          <div class="pills" role="group" aria-label="States of this screen">
            @for (t of screen()?.states ?? []; track t.id) {
              <button type="button" class="pill" [class.miss]="!t.built" [attr.aria-pressed]="t.id === cur()?.id" (click)="go(t.id)">
                {{ t.state }}@if (count(t.id); as c) { <small>{{ c }}</small> }
              </button>
            }
          </div>
          <span class="sp"></span>
          <label class="check" title="Press M"><input type="checkbox" id="markers" [checked]="markers()" (change)="markers.set($any($event.target).checked)"> Show markers</label>
          <label class="check"><input type="checkbox" id="window" [checked]="whole()" (change)="setWhole($any($event.target).checked)"> Whole window</label>
        </div>

        @if (cur(); as t) {
          @if (t.recipe; as r) {
            <dl class="recipe" data-k="recipe">
              @if (r.what) { <dt>What</dt><dd class="what">{{ r.what }}</dd> }
              @if (r.as) { <dt>As</dt><dd><span class="mono">{{ r.as }}</span></dd> }
              @if (r.given.length) { <dt>Given</dt><dd>@for (g of r.given; track $index) { <div>{{ g }}</div> }</dd> }
              @if (r.do.length) { <dt>Do</dt><dd>@for (d of r.do; track $index) { <div>{{ d }}</div> }</dd> }
              @if (r.capture) { <dt>Capture</dt><dd>{{ r.capture }}</dd> }
            </dl>
          }
          @if (t.note) { <p class="said"><b>From the photographer:</b> {{ t.note }}</p> }
          <div class="pair" [class.alone]="!t.baseline">
            @if (t.baseline) {
              <div class="pane"><h2>Reference</h2>
                <div class="frame"><ng-container *ngTemplateOutlet="shot; context: { side: 'reference', src: t.baseline }" /></div>
              </div>
            }
            <div class="pane"><h2>{{ whole() ? 'Built — the whole window' : 'Built' }}</h2>
              <div class="frame">
                @if (whole() ? t.window : t.built; as src) {
                  <ng-container *ngTemplateOutlet="shot; context: { side: whole() ? 'window' : 'built', src: src }" />
                } @else {
                  <div class="none">{{ t.tried ? 'The run could not be photographed in this state.' : 'Not photographed yet.' }}
                    @if (!whole() && t.window) { The whole window is there: tick the box above. }
                    @if (whole() && t.built) { There is no whole-window picture of this state. }</div>
                }
              </div>
            </div>
          </div>
          <p class="hint">Click a picture to leave a note at that point; to move a note's dot, edit the note and click again.
            ← → change the screen, ↑ ↓ the state, M hides and shows the markers.</p>
        }
      </main>

      <aside class="notes scroll">
        <h2>Notes on {{ screen()?.id }} / {{ cur()?.state }}</h2>
        @if (!state.canEdit()) { <p class="soft">Read only: the notes of this run cannot be read.</p> }
        @if (draft(); as d) {
          <div class="n on">
            <div class="who"><span class="dot">+</span>at the point on the {{ sideName(d.side) }}</div>
            <rv-note-form (save)="saveNew($event)" (cancel)="leave()" />
          </div>
        }
        @for (n of pins(); track n.id; let i = $index) {
          <div class="n" [class.on]="n.id === note()" [attr.data-n]="n.id" (click)="pick(n)">
            <div class="who">
              <span class="dot">{{ i + 1 }}</span>
              @if (editing() === n.id) { click a picture to move its dot }
              @else { {{ sideName(n.side) }}@if ((n.side === 'window') !== whole() && n.side !== 'reference') { (not shown now) } }
              <span class="sp"></span>
              @if (!state.mine(n)) { <span class="by" title="Another reviewer's note: read only">{{ n.reviewer }}</span> }
              @if (state.mine(n) && editing() !== n.id) {
                <button type="button" class="link" data-a="edit" (click)="edit($event, n)">Edit</button>
                <button type="button" class="link del" data-a="del" (click)="remove($event, n)">Remove</button>
              }
            </div>
            @if (editing() === n.id) { <rv-note-form [text]="n.note" (save)="saveEdit(n, $event)" (cancel)="leave()" /> }
            @else { <p>{{ n.note }}</p> }
          </div>
        } @empty {
          @if (!draft()) { <p class="soft">No notes on this state.@if (state.canEdit()) { Click a picture to leave one at that point. }</p> }
        }
      </aside>
    </div>
    }

    <ng-template #shot let-side="side" let-src="src">
      <div class="shot" [attr.data-side]="side" (click)="clickShot($event, side)">
        <img [src]="state.url(src)" [alt]="sideName(side) + ': ' + cur()?.id" draggable="false">
        @for (p of pins(); track p.id; let i = $index) {
          @if (shown(p).side === side) {
            <button type="button" class="pin" [class.on]="p.id === note()" [class.new]="p.id === editing()" [class.other]="!state.mine(p)" [attr.data-n]="p.id"
                    [style.left.%]="shown(p).x" [style.top.%]="shown(p).y" [title]="p.note" (click)="clickPin($event, p)">{{ i + 1 }}</button>
          }
        }
        @if (draft(); as d) { @if (d.side === side) { <span class="pin new on" [style.left.%]="d.x" [style.top.%]="d.y"></span> } }
      </div>
    </ng-template>
  `,
})
export class ScreensTab {
  protected readonly state = inject(RunState);
  protected readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** ?state=<screen>__<state> and ?note=<id>: where the page is, so a note can be linked to. */
  readonly stateId = input<string | undefined>(undefined, { alias: 'state' });
  readonly note = input<string | undefined>(undefined);

  protected readonly markers = signal(true);
  protected readonly whole = signal(false);
  protected readonly draft = signal<Point | null>(null);
  protected readonly editing = signal<string | null>(null);
  protected readonly moved = signal<Point | null>(null);

  protected readonly screens = computed(() => this.state.manifest()?.screens ?? []);
  private readonly states = computed(() => this.screens().flatMap((s) => s.states));

  /** Every ui note that is on one of the pictures of ui-review, as a pin. */
  private readonly all = computed<Pin[]>(() => this.state.uiNotes().flatMap((n: UiNote) => {
    const m = ON.exec(n.artifact);
    if (!m) return [];
    return [{ id: n.id, state: m[2], side: FOLDER[m[1]], x: typeof n.x === 'number' ? n.x : 6, y: typeof n.y === 'number' ? n.y : 10, note: n.note, reviewer: n.reviewer }];
  }));

  protected readonly cur = computed<ScreenState | undefined>(() => {
    const states = this.states();
    return states.find((t) => t.id === this.stateId()) ?? states[0];
  });
  protected readonly screen = computed(() => this.screens().find((s) => s.states.some((t) => t.id === this.cur()?.id)));
  protected readonly pins = computed(() => this.all().filter((n) => n.state === this.cur()?.id));
  protected readonly nav = computed(() => this.screens().map((s) => ({
    id: s.id, first: s.states[0].id,
    missing: s.states.filter((t) => !t.built).length,
    notes: s.states.reduce((a, t) => a + this.count(t.id), 0),
  })));

  constructor() {
    // arriving at a note (from "All notes", or a link): show the picture it is on
    effect(() => {
      const id = this.note();
      const n = untracked(() => this.all().find((x) => x.id === id));
      if (n && n.side !== 'reference') this.whole.set(n.side === 'window');
      if (n) setTimeout(() => document.querySelector('.pin.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    });
  }

  protected count(stateId: string): number {
    return this.all().filter((n) => n.state === stateId).length;
  }
  protected sideName(side: Side): string {
    return SIDE[side];
  }
  /** Where a pin is drawn: where the note is, or, while it is being moved, where it was last put. */
  protected shown(p: Pin): Point {
    return p.id === this.editing() && this.moved() ? this.moved()! : p;
  }

  protected go(stateId: string, note: string | null = null) {
    this.draft.set(null); this.editing.set(null); this.moved.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { state: stateId, note }, replaceUrl: true });
  }
  protected leave() {
    this.draft.set(null); this.editing.set(null); this.moved.set(null);
  }
  private select(note: string | null) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { state: this.cur()?.id, note }, replaceUrl: true });
  }

  protected setWhole(on: boolean) {
    this.whole.set(on);
    this.draft.set(null);
  }

  protected clickPin(e: MouseEvent, p: Pin) {
    if (this.editing()) return;     // while a note is edited a click anywhere on the picture moves its dot
    e.stopPropagation();
    this.draft.set(null);
    this.select(p.id);
    setTimeout(() => document.querySelector('.n.on')?.scrollIntoView({ block: 'nearest' }));
  }

  protected clickShot(e: MouseEvent, side: Side) {
    if (!this.state.canEdit()) return;
    const img = (e.currentTarget as HTMLElement).querySelector('img')!;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const clamp = (v: number) => Math.min(100, Math.max(0, +v.toFixed(2)));
    const point: Point = { side, x: clamp(((e.clientX - r.left) / r.width) * 100), y: clamp(((e.clientY - r.top) / r.height) * 100) };
    if (this.editing()) { this.moved.set(point); return; }
    this.markers.set(true);
    this.draft.set(point);
    if (this.note()) this.select(null);
  }

  private artifact(side: Side): string {
    const t = this.cur()!;
    return side === 'reference' ? t.baseline ?? `ui-review/baseline/${t.id}.png`
      : side === 'window' ? `ui-review/built-window/${t.id}.png` : `ui-review/built/${t.id}.png`;
  }

  protected async saveNew(text: string) {
    const d = this.draft();
    if (!d) return;
    this.draft.set(null);
    try {
      const n = await this.state.add({ type: 'ui', artifact: this.artifact(d.side), x: d.x, y: d.y }, text);
      this.select(n.id);
    } catch { /* said in the page's strip */ }
  }

  protected edit(e: Event, n: Pin) {
    e.stopPropagation();
    this.draft.set(null); this.moved.set(null);
    this.editing.set(n.id);
    this.markers.set(true);
    if (n.side !== 'reference') this.whole.set(n.side === 'window');
    this.select(n.id);
  }

  protected async saveEdit(n: Pin, text: string) {
    const m = this.moved();
    this.leave();
    try {
      await this.state.update(n.id, m ? { note: text, artifact: this.artifact(m.side), x: m.x, y: m.y } : { note: text });
    } catch { /* said in the page's strip */ }
  }

  protected async remove(e: Event, n: Pin) {
    e.stopPropagation();
    if (!confirm('Remove this note?')) return;
    this.leave();
    try { await this.state.remove(n.id); this.select(null); } catch { /* said in the page's strip */ }
  }

  protected pick(n: Pin) {
    if (this.editing()) return;
    this.draft.set(null);
    if (n.side !== 'reference') this.whole.set(n.side === 'window');
    this.select(n.id);
    setTimeout(() => document.querySelector('.pin.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }

  protected key(e: KeyboardEvent) {
    const el = e.target as HTMLElement | null;
    if (el?.matches?.('textarea, input, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    const screens = this.screens(); const s = this.screen(); const t = this.cur();
    if (!s || !t) return;
    const si = screens.indexOf(s), ti = s.states.indexOf(t);
    if (e.key === 'm' || e.key === 'M') this.markers.update((v) => !v);
    else if (e.key === 'Escape') this.leave();
    else if (e.key === 'ArrowRight' && si < screens.length - 1) this.go(screens[si + 1].states[0].id);
    else if (e.key === 'ArrowLeft' && si > 0) this.go(screens[si - 1].states[0].id);
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (ti < s.states.length - 1) this.go(s.states[ti + 1].id); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (ti > 0) this.go(s.states[ti - 1].id); }
  }
}
