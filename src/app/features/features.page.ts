import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, OnDestroy, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DomSanitizer, SafeResourceUrl, Title } from '@angular/platform-browser';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { Api } from '../data/api';
import { Config } from '../data/model';
import { NoteFormComponent } from '../ui/note-form.component';
import { ActivityBarComponent } from '../shell/activity-bar.component';
import { Views } from '../data/views';
import { FeatureNote, FeaturesInfo, PlayedStep, Scenario } from './features-model';

type State = 'pass' | 'fail' | 'blocked' | 'playing' | 'none' | 'not-played';
interface TreeRow {
  kind: 'dir' | 'file' | 'scenario' | 'step';
  key: string; path: string; label: string; depth: number; open?: boolean; state: State;
  feature?: string; scenario?: Scenario; step?: Step; tally?: { pass: number; all: number; title: string };
}
interface Step { n: number; text: string; background: boolean; played: PlayedStep | null }

const THEME = 'verdict.code.theme';
const WIDTHS = 'verdict.features.widths';
const NOTES_OPEN = 'verdict.features.notes';
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };
const kept = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
const STEP_GROUP = /^(?:[✓✗○]\s*)?\d{2} ·/;
/** What an action of the trace viewer's list says, without its duration: "Click locator('#post_textbox')". */
const actionText = (el: Element | null | undefined) => {
  if (!el) return '';
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('.action-duration').forEach((d) => d.remove());
  const leaves: string[] = [];
  const walk = (n: Node) => { if (n.nodeType === 3) { const t = n.textContent?.trim(); if (t) leaves.push(t); } else n.childNodes.forEach(walk); };
  walk(copy);
  return clean(leaves.join(' '));
};
const url = (id: string, file: string) => `/files/${id.split('/').map(encodeURIComponent).join('/')}/${file}`;

/**
 * The report of a run's features, laid out as an editor: on the left, as VS Code's Testing view, the feature
 * files with their scenarios under them, each marked passed, failed or not played; the open scenario in the
 * middle — its steps, each with the tester's verdict, and under them Playwright's trace of each person, where
 * a step's actions sit in a group of their own (a step selects it); the notes on the right, to come. It shows what `artifacts features` left
 * and plays nothing itself. The address is the scenario.
 */
@Component({
  selector: 'rv-features',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NoteFormComponent, ActivityBarComponent],
  template: `
    <div class="vsc" [class.light]="theme() === 'light'">
      <header class="vsc-title">
        <span class="vsc-brand">{{ info()?.name }}</span>
        <span class="sp"></span>
        <span class="vsc-caption" [title]="info()?.dir ?? ''">
          @if (scenario()) { {{ scenario()!.name }} — }{{ info()?.run }}@if (info()?.within; as w) {<span class="vsc-fact">{{ w }}</span>}
          @for (f of facts(); track f.k) {<span class="vsc-fact">{{ f.k }} {{ f.v }}</span>}
        </span>
        <span class="sp"></span>
      </header>
      @if (error(); as e) {
        <div class="vsc-message"><p class="problem">The features could not be read: {{ e }}</p></div>
      } @else if (!info()) {
        <div class="vsc-message"><p>Reading the features…</p></div>
      } @else {
        <div class="vsc-body fv-body" [style.--left.px]="explorerOpen() ? left() : 0" [style.--right.px]="notesOpen() ? right() : 0">
          <rv-activity current="features" [sideOpen]="explorerOpen()" [theme]="theme()" [reviewer]="config()?.reviewer ?? ''"
                       (toggleSide)="explorerOpen.set(!explorerOpen())" (switchTheme)="switchTheme()" />

          @if (explorerOpen()) {
            <aside class="vsc-side">
              <div class="sb-title"><span>Testing</span><span class="sp"></span>
                <span class="fv-sum" [title]="totals().pass + ' passed, ' + totals().fail + ' failed, ' + totals().none + ' not played'">
                  <span class="ci ci-pass-filled fv-pass"></span>{{ totals().pass }}
                  <span class="ci ci-error fv-fail"></span>{{ totals().fail }}
                  <span class="ci ci-circle-large-outline fv-none"></span>{{ totals().none }}
                </span>
              </div>
              <div class="ex-list fv-tree">
                @for (r of tree(); track r.key) {
                  @if (r.kind === 'scenario') {
                    <div [class]="'ex-row fv-tc' + (r.scenario!.id === scenario()?.id ? ' on' : '')" [style.padding-left.px]="6 + r.depth * 8"
                         [attr.title]="r.scenario!.name + (r.scenario!.result ? '\n\n' + (r.scenario!.result!.verdict ?? '') + ' — ' + r.scenario!.result!.summary : '\n\nnot played yet')"
                         [attr.data-id]="r.scenario!.id" (click)="go(r.scenario!.id)">
                      <span class="ex-twist"></span>
                      <ng-container *ngTemplateOutlet="state; context: { $implicit: r.state }" />
                      <span class="ex-name">{{ r.label }}</span>
                      @if (r.scenario!.result; as res) { <span class="fv-tally" [title]="passed(r.scenario!) + ' of ' + res.steps.length + ' steps passed'">{{ passed(r.scenario!) }}/{{ res.steps.length }}</span> }
                      @if (scenarioCounts().get(r.scenario!.id); as k) { <span class="ex-notes" [title]="k + (k === 1 ? ' note' : ' notes')"><span class="ci ci-comment"></span>{{ k }}</span> }
                    </div>
                  } @else {
                    <div [class]="'ex-row ' + r.kind + (r.kind === 'file' && r.feature === feature() ? ' fv-here' : '')" [style.padding-left.px]="6 + r.depth * 8"
                         [attr.title]="r.path" [attr.data-path]="r.path" (click)="toggle(r.path)">
                      <span class="ci ex-twist" [class.ci-chevron-down]="r.open" [class.ci-chevron-right]="!r.open"></span>
                      <ng-container *ngTemplateOutlet="state; context: { $implicit: r.state }" />
                      <span class="ex-name">{{ r.label }}</span>
                      @if (r.tally; as t) { <span class="fv-tally" [title]="t.title">{{ t.pass }}/{{ t.all }}</span> }
                    </div>
                  }
                }
              </div>
            </aside>
            <div class="vsc-sash" (pointerdown)="drag($event, 'left')"></div>
          } @else { <span></span><span></span> }

          <ng-template #state let-st>
            <span class="fv-state" [title]="st">
              @switch (st) {
                @case ('playing') { <span class="ci ci-loading fv-spin"></span> }
                @case ('pass') { <span class="ci ci-pass-filled fv-pass"></span> }
                @case ('fail') { <span class="ci ci-error fv-fail"></span> }
                @case ('blocked') { <span class="ci ci-circle-slash fv-blocked"></span> }
                @case ('not-played') { <span class="ci ci-circle-slash fv-none"></span> }
                @default { <span class="ci ci-circle-large-outline fv-none"></span> }
              }
            </span>
          </ng-template>

          <main class="fv-main">
            <section class="fv-detail">
              @if (scenario(); as s) {
                <div class="vsc-tabs">
                  <nav class="vsc-tablist">
                    <a [class]="'vsc-tab' + (tab() === 'trace' ? ' on' : '')" data-a="tab-trace" (click)="tab.set('trace')"><span class="ci ci-list-ordered"></span><span class="vsc-tab-name">Trace</span></a>
                    @if (s.result?.videoFiles?.length) {
                      <a [class]="'vsc-tab' + (tab() === 'video' ? ' on' : '')" data-a="tab-video" (click)="tab.set('video')"><span class="ci ci-device-camera-video"></span><span class="vsc-tab-name">Video</span></a>
                    }
                  </nav>
                  <div class="vsc-actions">
                    @if (people().length > 1) {
                      <span class="fv-browser" title="Each person played in a browser of their own, and each browser has its own recording. This is whose you see; a step picks its person's by itself.">Browser</span>
                    }
                    @for (p of people(); track p) {
                      <button type="button" [class]="'fv-person' + (p === person() ? ' on' : '')" [attr.data-person]="p"
                              [title]="'The browser of ' + p + ': the steps marked ' + p + ' in the tree happened here'" (click)="person.set(p)">{{ p }}</button>
                    }
                    <button type="button" class="ib vsc-secondary" [class.waiting]="!notesOpen() && !!composing()" data-a="notes" title="Toggle Secondary Side Bar: the notes (⌥⌘B)" (click)="toggleNotes()">
                      <span class="ci" [class.ci-layout-sidebar-right]="notesOpen()" [class.ci-layout-sidebar-right-off]="!notesOpen()"></span>
                    </button>
                  </div>
                </div>
                @if (!s.result) {
                  <div class="fv-empty">
                    <p>Not played yet. The report shows what <code>{{ info()!.name }} artifacts features</code> leaves; to play this one:</p>
                    <p><code>{{ info()!.name }} artifacts features {{ s.id }}</code></p>
                  </div>
                } @else {
                  @if (tab() === 'trace') {
                    <div class="fv-stepbar" data-k="stepbar">
                      @if (current(); as st) {
                        <ng-container *ngTemplateOutlet="state; context: { $implicit: st.played?.status ?? 'none' }" />
                        <span class="mono">Step {{ pad(st.n) }}</span>
                        <span class="fv-sb-text" [title]="st.text">{{ st.text.split('\n')[0] }}</span>
                        @if (selection().ordinal; as o) { <span class="soft mono" [title]="selection().action ?? ''">· action {{ o }}</span> }
                        @if (st.played?.note; as tn) { <span class="soft fv-sb-note" [title]="tn">{{ tn }}</span> }
                        <span class="sp"></span>
                        @if (st.played?.frame) {
                          <button type="button" class="ib" title="The frame of this step" (click)="frame.set(frameSrc(s, st.played!.frame!))"><span class="ci ci-device-camera"></span></button>
                        }
                      } @else {
                        <span class="soft">Select a step or an action in the trace: its verdict and the tester's note show here.</span>
                        <span class="sp"></span>
                      }
                      <button type="button" class="ib" title="Copy a link to what is selected" data-a="copy-link" (click)="copyLink()"><span class="ci" [class.ci-link]="!copied()" [class.ci-check]="copied()"></span></button>
                      @if (canEdit()) {
                        <button type="button" class="fv-sb-add" title="A note on what is selected (or on the scenario, when nothing is)" data-a="note-here" (click)="compose()"><span class="ci ci-comment"></span> Note</button>
                      }
                    </div>
                  }
                  <div class="fv-only">
                    @if (tab() === 'video' && videoSrc(); as v) {
                      <div class="fv-video"><video [src]="v" controls preload="auto"></video></div>
                    } @else {
                    <div class="fv-trace">
                      @if (!traceReady()) { <div class="fv-novideo"><span class="ci ci-loading fv-spin"></span> Starting the trace viewer…</div> }
                      @else if (traceSrc()) { <iframe #trace [src]="traceSrc()" title="Playwright trace" (load)="traceLoaded()"></iframe> }
                      @else { <div class="fv-novideo">No trace of {{ person() || 'anyone' }}. A scenario played before traces were recorded has none: play it again with <code>{{ info()!.name }} artifacts features {{ s.id }}</code>.</div> }
                    </div>
                    }
                  </div>
                }
              } @else {
                <div class="fv-empty"><p>Choose a scenario.</p></div>
              }
            </section>
          </main>

          @if (notesOpen()) {
            <div class="vsc-sash" (pointerdown)="drag($event, 'right')"></div>
            <aside class="vsc-side vsc-notes">
              <div class="sb-title"><span>Notes</span><span class="sb-count">{{ scenarioNotes().length }}</span><span class="sp"></span>
                @if (scenario() && canEdit()) {
                  <button type="button" class="ib" title="A note on what is selected in the trace" data-a="note-scenario" (click)="compose()"><span class="ci ci-add"></span></button>
                }
              </div>
              @if (notesError(); as e) { <p class="vsc-error">{{ e }}</p> }
              <div class="cn-list">
                @if (composing(); as c) {
                  <div class="cn-new" data-k="new-note">
                    <div class="cn-new-head">
                      <span class="ci ci-comment-draft"></span><span class="cn-new-title">New note</span><span class="sp"></span>
                      <button type="button" class="ib" title="Cancel (Esc)" (click)="composing.set(null)"><span class="ci ci-close"></span></button>
                    </div>
                    <div class="cn-where">
                      @if (selection().step !== null) { <span class="mono">Step {{ pad(selection().step!) }}</span> <span class="soft fv-line">{{ stepText(selection().step!) }}</span> }
                      @else { <span>The scenario as a whole</span> }
                    </div>
                    @if (selection().action; as a) {
                      <div class="fv-action"><span class="ci ci-list-ordered"></span> {{ selection().ordinal }}. {{ a }} <span class="soft">({{ person() }})</span></div>
                    } @else {
                      <p class="soft fv-hint">The note goes on what is selected in the trace: select another step or action to move it.</p>
                    }
                    <rv-note-form (save)="add($event)" (cancel)="composing.set(null)" />
                  </div>
                }
                @for (n of scenarioNotes(); track n.id) {
                  <div class="n" [class.on]="n.id === activeNote()" [attr.data-n]="n.id" (click)="openNote(n)">
                    <div class="who">
                      <span class="mono">{{ n.step !== null ? 'Step ' + pad(n.step) : 'Scenario' }}</span>
                      @if (n.person) { <span class="fv-who">{{ n.person }}</span> }
                      <span class="sp"></span>
                      @if (!mine(n)) { <span class="by">{{ n.reviewer }}</span> }
                      @if (mine(n) && editing() !== n.id) {
                        <button type="button" class="ib" title="Edit" data-a="edit" (click)="$event.stopPropagation(); editing.set(n.id)"><span class="ci ci-edit"></span></button>
                        <button type="button" class="ib" title="Remove" data-a="del" (click)="remove($event, n)"><span class="ci ci-trash"></span></button>
                      }
                    </div>
                    @if (n.step_text) { <div class="cn-snip fv-line" [title]="n.step_text">{{ n.step_text }}</div> }
                    @if (n.action) { <div class="fv-action" [title]="n.action"><span class="ci ci-list-ordered"></span> @if (n.ordinal) {{{ n.ordinal }}. }{{ n.action }}</div> }
                    @if (noteFrame(n); as f) { <img class="fv-thumb" [src]="f" alt="" title="The frame of its step" (click)="$event.stopPropagation(); frame.set(f)" /> }
                    @if (editing() === n.id) {
                      <rv-note-form [text]="n.note" (click)="$event.stopPropagation()" (save)="saveEdit(n, $event)" (cancel)="editing.set(null)" />
                    } @else {
                      <p class="cn-text">{{ n.note }}</p>
                    }
                  </div>
                } @empty {
                  @if (!composing()) {
                    <p class="cn-empty">No notes on this scenario yet. Select a step or an action in the trace and press <b>Note</b>: the note remembers that spot, and clicking it takes you back there.</p>
                  }
                }
              </div>
            </aside>
          } @else { <span></span><span></span> }
        </div>
        <footer class="vsc-status">
          <span class="vsc-si" [title]="info()!.dir"><span class="ci ci-beaker"></span> {{ info()!.files.length }} feature files · {{ info()!.scenarios.length }} scenarios</span>
          <span class="vsc-si"><span class="ci ci-pass-filled"></span> {{ totals().pass }}</span>
          <span class="vsc-si"><span class="ci ci-error"></span> {{ totals().fail }}</span>
          <span class="vsc-si" title="not played yet"><span class="ci ci-circle-large-outline"></span> {{ totals().none }}</span>
          <span class="sp"></span>
          @if (info()!.url) { <span class="vsc-si" title="where the scenarios are played">{{ info()!.url }}</span> }
          <span class="vsc-si" title="notes on this run's scenarios"><span class="ci ci-comment"></span> {{ notes().length }}</span>
          @if (config(); as c) {
            <span class="vsc-si"><span class="ci ci-account"></span> {{ c.reviewer }}</span>
            <span class="vsc-si"><span class="ci ci-database"></span> {{ c.notes === 'supabase' ? 'Supabase' : 'notes.json' }}</span>
          }
        </footer>
      }
      @if (frame(); as f) {
        <div class="fv-lightbox" (click)="frame.set(null)" title="Close"><img [src]="f" alt="" /></div>
      }
    </div>
  `,
})
export class FeaturesPage implements OnDestroy {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly views = inject(Views);
  private readonly title = inject(Title);
  private readonly sanitizer = inject(DomSanitizer);

  protected readonly info = signal<FeaturesInfo | null>(null);
  protected readonly config = signal<Config | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly theme = signal<'dark' | 'light'>(kept(THEME) === 'light' ? 'light' : 'dark');
  protected readonly explorerOpen = signal(true);
  protected readonly notesOpen = signal(kept(NOTES_OPEN) === 'yes');
  private readonly widths = (() => { try { return JSON.parse(kept(WIDTHS) ?? '{}'); } catch { return {}; } })();
  protected readonly left = signal<number>(this.widths.left ?? 360);
  protected readonly right = signal<number>(this.widths.right ?? 320);
  protected readonly closed = signal<ReadonlySet<string>>(new Set());
  protected readonly person = signal<string>('');
  protected readonly frame = signal<string | null>(null);
  /** The step clicked: its group is selected in the trace. */
  protected readonly picked = signal<number | null>(null);
  // ---- notes ----
  protected readonly notes = signal<FeatureNote[]>([]);
  protected readonly notesError = signal<string | null>(null);
  private readonly notesReadable = signal(false);
  protected readonly canEdit = computed(() => this.notesReadable() && !!this.config());
  protected mine = (n: FeatureNote) => this.canEdit() && n.reviewer === this.config()?.reviewer;
  /** A note being written: on a step, or (null) on the scenario as a whole. */
  protected readonly composing = signal<true | null>(null);
  /** What is selected in the trace: a step's group, or an action inside one (its place in the group, its words). */
  protected readonly selection = signal<{ step: number | null; ordinal: number | null; action: string | null }>({ step: null, ordinal: null, action: null });
  protected readonly current = computed(() => { const n = this.selection().step; return n === null ? null : this.steps().find((st) => st.n === n) ?? null; });
  protected readonly copied = signal(false);
  private wantOrdinal: number | null = null;
  protected readonly editing = signal<string | null>(null);
  protected readonly activeNote = signal<string | null>(null);
  private wantAction: string | null = null;
  protected readonly scenarioNotes = computed(() => {
    const id = this.scenario()?.id;
    return this.notes().filter((n) => n.scenario === id)
      .sort((a, b) => (a.step ?? 0) - (b.step ?? 0) || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  });
  protected readonly scenarioCounts = computed(() => {
    const m = new Map<string, number>();
    for (const n of this.notes()) m.set(n.scenario, (m.get(n.scenario) ?? 0) + 1);
    return m;
  });
  protected readonly stepNotes = computed(() => {
    const m = new Map<number, number>();
    for (const n of this.scenarioNotes()) if (n.step !== null) m.set(n.step, (m.get(n.step) ?? 0) + 1);
    return m;
  });

  /** Trace is the view; Video is there when the scenario was played with --video. */
  protected readonly tab = signal<'trace' | 'video'>('trace');
  private readonly traceFrame = viewChild<ElementRef<HTMLIFrameElement>>('trace');
  /** A step whose group is to be selected once the trace viewer has the trace. */
  private wantStep: number | null = null;
  private selectTry: ReturnType<typeof setTimeout> | null = null;
  /** The trace viewer's service worker (it reads the trace's zip) controls /trace/ before the trace is opened. */
  protected readonly traceReady = signal(false);
  private readonly reread = () => void this.load();

  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url), startWith(this.router.url)), { initialValue: this.router.url });
  private readonly path = computed(() => {
    const tree = this.router.parseUrl(this.url());
    return this.views.own('features', tree.root.children['primary']?.segments.map((s) => s.path) ?? []).join('/');
  });
  protected readonly scenario = computed(() => this.info()?.scenarios.find((s) => s.id === this.path()) ?? null);
  protected readonly feature = computed(() => this.scenario()?.feature ?? (this.info()?.scenarios.some((s) => s.feature === this.path()) ? this.path() : null));

  /** Folders, feature files and, under each file, its scenarios: as VS Code's Testing view lists tests. */
  protected readonly tree = computed<TreeRow[]>(() => {
    const info = this.info();
    if (!info) return [];
    const rows: TreeRow[] = [];
    const seen = new Set<string>();
    const closed = this.closed();
    const of = (prefix: string) => info.scenarios.filter((s) => s.file === prefix || s.file.startsWith(prefix + '/'));
    for (const file of info.files) {
      const parts = file.split('/');
      let hidden = false;
      for (let i = 0; i < parts.length - 1; i++) {
        const dir = parts.slice(0, i + 1).join('/');
        if (!seen.has(dir)) {
          seen.add(dir);
          if (!hidden) rows.push({ kind: 'dir', key: 'd:' + dir, path: dir, label: parts[i], depth: i, open: !closed.has(dir), state: this.stateOfAll(of(dir)), tally: this.tallyOf(of(dir)) });
        }
        if (closed.has(dir)) hidden = true;
      }
      if (hidden) continue;
      const scenarios = info.scenarios.filter((s) => s.file === file);
      const open = !closed.has(file);
      rows.push({ kind: 'file', key: 'f:' + file, path: file, label: parts.at(-1)!, depth: parts.length - 1, open, feature: scenarios[0]?.feature ?? file.slice(0, -'.feature'.length), state: this.stateOfAll(scenarios), tally: this.tallyOf(scenarios) });
      if (open) for (const s of scenarios) {
        const here = s.id === this.scenario()?.id;
        rows.push({ kind: 'scenario', key: 's:' + s.id, path: s.id, label: s.name, depth: parts.length, state: this.stateOf(s), scenario: s, open: here });
      }
    }
    return rows;
  });

  protected readonly people = computed(() => {
    const r = this.scenario()?.result;
    if (!r) return [];
    const files = (this.tab() === 'video' ? r.videoFiles : r.traceFiles).map((f) => f.replace(/\.(zip|webm)$/, ''));
    // in the order the tester named them (who acts first comes first), then the rest
    const order = r.steps.map((x) => x.person ?? '');
    const rank = (p: string) => { const i = order.indexOf(p); return i < 0 ? 999 : i; };
    return files.sort((a, b) => rank(a) - rank(b));
  });
  protected readonly videoSrc = computed(() => {
    const s = this.scenario(), p = this.person();
    return s?.result && p && s.result.videoFiles.includes(`${p}.webm`) ? url(s.id, `video/${p}.webm`) + `?v=${encodeURIComponent(s.result.taken)}` : null;
  });
  protected readonly traceSrc = computed<SafeResourceUrl | null>(() => {
    const s = this.scenario(), p = this.person();
    if (!s?.result || !p || !s.result.traceFiles.includes(`${p}.zip`)) return null;
    const trace = location.origin + url(s.id, `trace/${p}.zip`) + `?v=${encodeURIComponent(s.result.taken)}`;
    return this.sanitizer.bypassSecurityTrustResourceUrl(`/trace/index.html?trace=${encodeURIComponent(trace)}`);
  });

  protected readonly steps = computed<Step[]>(() => {
    const s = this.scenario();
    if (!s) return [];
    const played = new Map((s.result?.steps ?? []).map((p) => [Number(p.n), p]));
    return s.steps.map((st) => ({ n: st.n, text: st.text, background: st.background, played: played.get(st.n) ?? null }));
  });
  protected readonly facts = computed(() => {
    const i = this.info();
    if (!i) return [];
    return (['env', 'task', 'agent', 'model'] as const).map((k) => ({ k, v: i.facts[k] }))
      .filter((x): x is { k: typeof x.k; v: string } => !!x.v && !((x.k === 'env' || x.k === 'task') && i.run.includes(x.v)));
  });
  protected readonly totals = computed(() => {
    const all = this.info()?.scenarios ?? [];
    return {
      pass: all.filter((s) => s.result?.verdict === 'pass').length,
      fail: all.filter((s) => s.result && s.result.verdict !== 'pass').length,
      none: all.filter((s) => !s.result).length,
      playing: all.filter((s) => s.playing).length,
    };
  });

  constructor() {
    void this.load();
    effect(() => { const i = this.info(); if (i) this.title.setTitle(`${i.run} · features — ${i.name}`); });
    // always a feature or a scenario: else the first scenario
    effect(() => {
      const i = this.info();
      if (!i) return;
      const p = this.path();
      untracked(() => {
        if (i.scenarios.some((s) => s.id === p)) return;
        if (p && i.scenarios.some((s) => s.feature === p)) return;
        const first = i.scenarios[0];
        if (first) this.go(first.id, true);
      });
    });
    // a scenario opened: the trace, its first person
    effect(() => {
      const s = this.scenario();
      this.tab();
      if (!s?.result?.videoFiles?.length) untracked(() => this.tab.set('trace'));
      untracked(() => {
        const people = this.people();
        if (!people.includes(this.person())) this.person.set(people[0] ?? '');
        this.picked.set(null);
        this.wantStep = null;
        this.composing.set(null);
        this.activeNote.set(null);
      });
      void s;
    });
    window.addEventListener('keydown', this.keys);
    // the report is read again when the page comes back into view: what was played meanwhile shows up
    window.addEventListener('focus', this.reread);
    void this.startTraceViewer();
    this.actionTimer = setInterval(() => this.readSelection(), 500);
    // a link: ?person=&step=&action= selects that spot once the trace is there
    effect(() => {
      const s = this.scenario();
      if (!s?.result) return;
      untracked(() => {
        const q = this.router.parseUrl(this.router.url).queryParams;
        const step = q['step'] ? Number(q['step']) : null, ord = q['action'] ? Number(q['action']) : null;
        if (step === null || !Number.isInteger(step)) return;
        this.wantStep = step; this.wantOrdinal = ord && Number.isInteger(ord) ? ord : null;
        if (q['person'] && this.people().includes(q['person']) && q['person'] !== this.person()) { this.person.set(q['person']); return; }
        this.selectInTrace();
      });
    });
  }
  private actionTimer: ReturnType<typeof setInterval> | null = null;

  /** Registers the trace viewer's service worker for /trace/ and waits until it is active, so the first trace
   *  opened already has it (otherwise its pictures are asked of the server, which has none). */
  private async startTraceViewer() {
    try {
      if (!('serviceWorker' in navigator)) { this.traceReady.set(true); return; }
      const reg = await navigator.serviceWorker.register('/trace/sw.bundle.js', { scope: '/trace/' });
      const worker = reg.active ?? reg.installing ?? reg.waiting;
      if (worker && worker.state !== 'activated') {
        await new Promise<void>((done) => worker.addEventListener('statechange', () => { if (worker.state === 'activated') done(); }));
      }
    } catch { /* the viewer registers it itself */ }
    this.traceReady.set(true);
  }

  ngOnDestroy() {
    window.removeEventListener('keydown', this.keys);
    window.removeEventListener('focus', this.reread);
    if (this.actionTimer) clearInterval(this.actionTimer);
  }

  private readonly keys = (e: KeyboardEvent) => {
    if (e.altKey && e.metaKey && e.code === 'KeyB') { e.preventDefault(); this.toggleNotes(); }
    if (e.key === 'Escape') this.frame.set(null);
  };

  private async load() {
    try {
      const [config, info] = await Promise.all([this.api.getConfig(), this.api.getFeatures()]);
      try { this.notes.set(await this.api.listFeatureNotes()); this.notesReadable.set(true); this.notesError.set(null); }
      catch (e) { this.notesError.set(`The notes cannot be read: ${(e as Error).message}`); }
      this.config.set(config);
      this.info.set(info);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected go(id: string, replace = false) {
    void this.router.navigateByUrl(this.views.base('features') + '/' + id.split('/').map(encodeURIComponent).join('/'), { replaceUrl: replace });
  }
  protected toggle(path: string) {
    const next = new Set(this.closed());
    if (next.has(path)) next.delete(path); else next.add(path);
    this.closed.set(next);
  }

  /** A scenario's state, or a feature's: failed when one failed, passed when all passed, playing while one plays. */
  private stateOf(s: Scenario): State {
    return s.playing ? 'playing' : (s.result?.verdict ?? 'none');
  }
  private stateOfAll(all: Scenario[]): State {
    const st = all.map((s) => this.stateOf(s));
    if (st.includes('playing')) return 'playing';
    if (st.includes('fail')) return 'fail';
    if (st.includes('blocked')) return 'blocked';
    return st.length && st.every((x) => x === 'pass') ? 'pass' : 'none';
  }
  private tallyOf(all: Scenario[]) {
    if (!all.length) return undefined;
    const pass = all.filter((s) => s.result?.verdict === 'pass').length;
    const fail = all.filter((s) => s.result && s.result.verdict !== 'pass').length;
    return { pass, all: all.length, title: `${pass} passed, ${fail} failed, ${all.length - pass - fail} not played, of ${all.length}` };
  }

  protected passed = (s: Scenario) => (s.result?.steps ?? []).filter((x) => x.status === 'pass').length;
  protected frameSrc = (s: Scenario, frame: string) => url(s.id, frame) + `?v=${encodeURIComponent(s.result?.taken ?? '')}`;

  protected ago(iso: string) {
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (!Number.isFinite(s)) return '';
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(iso).toLocaleString();
  }

  /** A step: its person's trace, and in it the step's group (the tester opened one per step, "08 · …"). */
  protected pickStep(st: Step, write = true) {
    this.picked.set(st.n);
    if (write && this.canEdit()) this.compose();
    this.wantStep = st.n;
    const who = st.played?.person;
    if (this.tab() !== 'trace') this.tab.set('trace');
    if (who && this.people().includes(who) && who !== this.person()) { this.person.set(who); return; }   // traceLoaded() selects it
    this.selectInTrace();
  }
  protected traceLoaded() {
    if (this.wantStep !== null) this.selectInTrace();
  }

  /** In the trace viewer (served here, so its page is ours to reach): the action-list entry of the wanted step's
   *  group, clicked. The viewer reads the trace after it loads: tried a few times until the entry is there. */
  private selectInTrace(tries = 30) {
    if (this.selectTry) clearTimeout(this.selectTry);
    const n = this.wantStep, action = this.wantAction;
    if (n === null && action === null) return;
    const doc = this.traceFrame()?.nativeElement.contentDocument;
    if (action !== null) {
      const hit = doc && [...doc.querySelectorAll<HTMLElement>('.action-title')].find((e) => actionText(e) === action);
      if (hit) {
        const row = (hit.closest('.tree-view-entry') as HTMLElement | null) ?? hit;
        const view = doc!.defaultView ?? window;
        for (const type of ['mousedown', 'mouseup', 'click']) row.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true, view, button: 0 }));
        row.scrollIntoView({ block: 'nearest' });
        this.wantAction = null; this.wantStep = null;
        return;
      }
      // the action sits inside its step's group, which is folded: open the group first
    }
    if (n === null) { if (tries > 0) this.selectTry = setTimeout(() => this.selectInTrace(tries - 1), 300); return; }
    const group = new RegExp(`^(?:[✓✗○]\\s*)?${String(n).padStart(2, '0')} ·`);
    const title = doc && [...doc.querySelectorAll<HTMLElement>('.action-title')].find((e) => group.test((e.textContent ?? '').trim()));
    if (title) {
      // as a person's click: the viewer's tree selects on the mouse going down and up
      const row = (title.closest('.tree-view-entry') as HTMLElement | null) ?? title;
      const view = doc!.defaultView ?? window;
      for (const type of ['mousedown', 'mouseup', 'click']) row.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true, view, button: 0 }));
      row.scrollIntoView({ block: 'nearest' });
      this.wantStep = null;
      if (this.wantOrdinal !== null) {
        const ord = this.wantOrdinal;
        this.wantOrdinal = null;
        const twisty = row.querySelector<HTMLElement>('.codicon-chevron-right');
        twisty?.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, view, button: 0 }));
        const pickChild = (left: number) => {
          const rows = [...doc!.querySelectorAll<HTMLElement>('.tree-view-entry')];
          const g = rows.indexOf(row);
          const target = g >= 0 ? rows[g + ord] : undefined;
          if (!target) { if (left > 0) this.selectTry = setTimeout(() => pickChild(left - 1), 200); return; }
          for (const type of ['mousedown', 'mouseup', 'click']) target.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true, view, button: 0 }));
          target.scrollIntoView({ block: 'nearest' });
        };
        this.selectTry = setTimeout(() => pickChild(15), 200);
        return;
      }
      if (this.wantAction !== null) {
        // a note's action: inside the group just opened
        const twisty = row.querySelector<HTMLElement>('.codicon-chevron-right');
        twisty?.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, view, button: 0 }));
        this.selectTry = setTimeout(() => this.selectInTrace(tries), 300);
      }
      return;
    }
    if (tries > 0) this.selectTry = setTimeout(() => this.selectInTrace(tries - 1), 300);
  }


  protected pad = (n: number) => String(n).padStart(2, '0');
  protected stepText = (n: number) => this.steps().find((st) => st.n === n)?.text.split('\n')[0] ?? '';

  /** Starts a note on what is selected in the trace (the scenario as a whole when nothing is). */
  protected compose() {
    this.editing.set(null);
    this.activeNote.set(null);
    if (!this.notesOpen()) this.toggleNotes();
    this.composing.set(true);
  }

  /** What is selected in the trace now: a step's group, or an action and its place inside its group. The address
   *  follows it (?person=&step=&action=), so a link to the page is a link to that spot. */
  private readSelection() {
    const doc = this.traceFrame()?.nativeElement.contentDocument;
    const rows = doc ? [...doc.querySelectorAll<HTMLElement>('.tree-view-entry')] : [];
    const at = rows.findIndex((r) => r.classList.contains('selected'));
    let next: { step: number | null; ordinal: number | null; action: string | null } = { step: null, ordinal: null, action: null };
    if (at >= 0) {
      const title = actionText(rows[at].querySelector('.action-title'));
      const groupNo = (t: string) => { const m = /^(?:[✓✗○]\s*)?(\d{2}) ·/.exec(t); return m ? Number(m[1]) : null; };
      const own = groupNo(title);
      if (own !== null) next = { step: own, ordinal: null, action: null };
      else {
        let g = at - 1;
        while (g >= 0 && groupNo(actionText(rows[g].querySelector('.action-title'))) === null) g--;
        if (g >= 0) next = { step: groupNo(actionText(rows[g].querySelector('.action-title'))), ordinal: at - g, action: title };
        else next = { step: null, ordinal: null, action: title || null };
      }
    }
    const was = this.selection();
    if (was.step === next.step && was.ordinal === next.ordinal && was.action === next.action) return;
    this.selection.set(next);
    const s = this.scenario();
    if (s && next.step !== null && this.wantStep === null) {
      const query: Record<string, string> = { person: this.person(), step: String(next.step) };
      if (next.ordinal) query['action'] = String(next.ordinal);
      const tree = this.router.createUrlTree(this.views.commands('features', ...s.id.split('/')), { queryParams: query });
      void this.router.navigateByUrl(tree, { replaceUrl: true });
    }
  }

  protected async copyLink() {
    try { await navigator.clipboard.writeText(location.href); this.copied.set(true); setTimeout(() => this.copied.set(false), 1500); } catch { /* no clipboard */ }
  }
  protected noteFrame = (n: FeatureNote) => {
    const s = this.scenario();
    const f = n.step === null ? null : s?.result?.steps.find((x) => Number(x.n) === n.step)?.frame;
    return s && f ? this.frameSrc(s, f) : null;
  };

  protected async add(text: string) {
    const s = this.scenario(), c = this.composing();
    if (!s || !c) return;
    const sel = this.selection();
    const step = sel.step === null ? null : this.steps().find((st) => st.n === sel.step) ?? null;
    try {
      const note = await this.api.createFeatureNote({
        scenario: s.id, feature: s.file, step: sel.step, step_text: step ? step.text : null,
        person: this.person() || step?.played?.person || null, action: sel.action, ordinal: sel.action ? sel.ordinal : null, note: text,
      });
      this.composing.set(null);
      this.activeNote.set(note.id);
      this.notesError.set(null);
    } catch (e) {
      this.notesError.set(`The note was not saved: ${(e as Error).message}`);
    }
    await this.rereadNotes();
  }
  protected async saveEdit(n: FeatureNote, text: string) {
    this.editing.set(null);
    try { await this.api.updateFeatureNote(n.id, text); this.notesError.set(null); }
    catch (e) { this.notesError.set(`The note was not saved: ${(e as Error).message}`); }
    await this.rereadNotes();
  }
  protected async remove(e: Event, n: FeatureNote) {
    e.stopPropagation();
    if (!confirm('Remove this note?')) return;
    try { await this.api.deleteNote(n.id, 'features'); this.notesError.set(null); }
    catch (err) { this.notesError.set(`The note was not removed: ${(err as Error).message}`); }
    await this.rereadNotes();
  }
  private async rereadNotes() {
    try { this.notes.set(await this.api.listFeatureNotes()); } catch { /* the list stays as it was */ }
  }

  /** A note: its step in the tree and in the trace, and its action when it has one. */
  protected openNote(n: FeatureNote) {
    if (this.editing() === n.id) return;
    this.activeNote.set(n.id);
    this.composing.set(null);
    this.wantAction = n.ordinal ? null : n.action;
    this.wantOrdinal = n.ordinal ?? null;
    this.wantStep = n.step;
    if (this.tab() !== 'trace') this.tab.set('trace');
    if (n.person && this.people().includes(n.person) && n.person !== this.person()) { this.person.set(n.person); return; }   // traceLoaded() selects it
    this.selectInTrace();
  }

  protected switchTheme() {
    const next = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next); keep(THEME, next);
  }
  protected toggleNotes() {
    const open = !this.notesOpen();
    this.notesOpen.set(open); keep(NOTES_OPEN, open ? 'yes' : 'no');
  }
  protected drag(e: PointerEvent, side: 'left' | 'right') {
    e.preventDefault();
    const start = e.clientX, from = side === 'left' ? this.left() : this.right();
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start;
      (side === 'left' ? this.left : this.right).set(Math.min(Math.max(side === 'left' ? from + dx : from - dx, 180), Math.round(window.innerWidth * 0.4)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      keep(WIDTHS, JSON.stringify({ left: this.left(), right: this.right() }));
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
}
