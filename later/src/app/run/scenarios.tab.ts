import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { FEATURE_ARTIFACT, FeatureNote, Scenario, Step } from '../data/model';
import { NoteFormComponent } from './note-form.component';
import { Session } from '../data/session';
import { RunState } from './run-state';

const KEYWORD = /^(Given|When|Then|And|But)\b\s*/;
const MARK = { pass: '✓', fail: '✗', 'not-run': '–' } as const;
const WORD = { pass: 'passed', fail: 'failed', 'not-run': 'not run' } as const;
type Verdict = 'pass' | 'fail' | 'none';
interface Draft { scenario: string; step?: number; person?: string; time?: number }

const verdict = (s: Scenario): Verdict => (!s.steps.length ? 'none' : s.steps.every((x) => x.status === 'pass') ? 'pass' : 'fail');
const round = (t: number) => Math.round(t * 10) / 10;

/**
 * The played scenarios as Gherkin, beside the recording of the selected one, with notes on a step or on a
 * moment of a video.
 */
@Component({
  selector: 'rv-scenarios',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NoteFormComponent],
  template: `
    @if (!scenarios().length) {
      <div class="scroll pad"><div class="empty">
        <h2>No played scenarios yet.</h2>
        <p>Run: <code class="cmd">{{ session.name() }} generate features {{ state.manifest()?.dir }}</code></p>
        <p class="soft">It plays every Gherkin scenario of the run's spec in a browser, on video, with a verdict per step, into <span class="mono">features-report/results.json</span>. It needs the run's <span class="mono">checkout/</span> (with its <span class="mono">.feature</span> files) and <span class="mono">TASK.md</span>, and takes from a quarter of an hour to an hour.</p>
      </div></div>
    } @else {
    <div class="scenarios">
      <div class="left scroll">
        <header class="summary">
          <p><b>{{ totals().pass }} of {{ scenarios().length }} scenarios passed</b>, {{ totals().fail }} failed@if (totals().none) {, {{ totals().none }} without steps}.
            Steps: <b class="g">{{ totals().steps.pass }} passed</b>, <b class="r">{{ totals().steps.fail }} failed</b>, <b>{{ totals().steps['not-run'] }} not run</b>.
            <span class="soft">Click a scenario to load its recording; click a step to play from it.</span></p>
          <table class="mini">
            <tr><th>Feature</th><th>Passed</th><th>Failed</th></tr>
            @for (f of tree(); track f.name) { <tr><td>{{ f.name || '(no feature named)' }}</td><td class="g">{{ f.pass }}</td><td class="r">{{ f.fail }}</td></tr> }
          </table>
          @if (failures().length) {
            <ul class="fails">
              @for (f of failures(); track f.key) {
                <li><a href="" (click)="$event.preventDefault(); clickStep(f.scenario, f.step)">{{ f.scenario.scenario }}</a> — step {{ f.step + 1 }} {{ word(f.s.status) }}@if (f.s.note) {: {{ f.s.note }}}</li>
              }
            </ul>
          }
        </header>

        @for (f of tree(); track f.name) {
          <section>
            <h2>Feature: {{ f.name || '(no feature named)' }}</h2>
            @for (r of f.rules; track r.name) {
              @if (r.name) { <h3>Rule: {{ r.name }}</h3> }
              @for (sc of r.scenarios; track sc.id) {
                <div class="scenario" [class]="'scenario ' + v(sc)" [class.selected]="sc.id === cur()?.id" [id]="'sc-' + sc.id" (click)="select(sc)">
                  <h4><span class="verdict" [class]="'verdict ' + v(sc)">{{ v(sc) === 'none' ? 'NO STEPS' : word(v(sc) === 'pass' ? 'pass' : 'fail').toUpperCase() }}</span>
                    <span class="soft mono">{{ sc.id }}</span> Scenario: {{ sc.scenario }}
                    <span class="rec">{{ sc.videos.length ? '▶ ' + people(sc) : 'no video' }}</span>
                    @if (scenarioNotes(sc.id); as c) { <span class="nmark" title="Notes on this scenario">{{ c }}</span> }
                  </h4>
                  <ol>
                    @for (st of sc.steps; track $index; let i = $index) {
                      <li [class]="st.status" [class.current]="sc.id === cur()?.id && i === curStep()" [attr.data-i]="i" (click)="$event.stopPropagation(); clickStep(sc, i)">
                        <span class="mark" [title]="word(st.status)">{{ mark(st.status) }}</span>
                        @if (kw(st.text); as k) { <span class="kw">{{ k }}</span> } {{ rest(st.text) }}
                        @if (st.how) { <span class="how">{{ st.how }}</span> }
                        @if (stepNotes(sc.id, i); as c) { <span class="nmark" title="Notes on this step">{{ c }}</span> }
                        @if (state.canEdit()) { <button type="button" class="addnote" data-a="step-note" title="Leave a note on this step" (click)="noteOnStep($event, sc, i)">+ note</button> }
                        @if (st.note) { <div class="seen" [class.ok]="st.status === 'pass'">{{ st.note }}</div> }
                      </li>
                    }
                  </ol>
                  @if (sc.note) { <p class="snote">{{ sc.note }}</p> }
                </div>
              }
            }
          </section>
        }
      </div>

      <div class="right scroll">
        @if (cur(); as sc) {
          <div class="panel">
            <h5><span class="mono">{{ sc.id }}</span> · {{ sc.scenario }}</h5>
            @if (sc.videos.length) {
              <div class="people">
                @for (p of sc.videos; track p.person) {
                  <button type="button" [class.on]="p.person === person()" [attr.data-p]="p.person" (click)="switchPerson(p.person)">{{ p.person }}</button>
                }
              </div>
              @for (src of [videoUrl()]; track src) {
                <video #video controls preload="auto" [src]="src" (timeupdate)="tick()" (seeked)="tick()" (loadedmetadata)="loaded()"></video>
              }
              <div class="strip">
                @for (g of segments(); track g.i) {
                  <div class="seg" [class]="'seg ' + g.status" [class.current]="g.i === curStep()" [attr.data-i]="g.i" [title]="g.title"
                       [style.left.%]="g.left" [style.width.%]="g.width" (click)="seekStep(g.i, true)"></div>
                }
                <div class="head" [style.left.%]="head()"></div>
              </div>
            } @else {
              <div class="novideo">No video was recorded for this scenario.@if (sc.screenshots.length) { Its screenshots: }</div>
              <div class="shots">@for (s of sc.screenshots; track s) { <a [href]="state.url(s)" target="_blank" rel="noopener"><img [src]="state.url(s)" alt=""></a> }</div>
            }
            @if (now(); as s) {
              <p class="now" [class]="'now ' + s.status">{{ curStep() + 1 }}/{{ sc.steps.length }} · {{ s.text }} — {{ s.status }}</p>
              @if (s.status === 'fail') {
                <p class="why">{{ s.note }}</p>
                <div class="shots">@for (x of s.screenshots; track x) { <a [href]="state.url(x)" target="_blank" rel="noopener"><img [src]="state.url(x)" alt="screenshot of the failed step"></a> }</div>
              } @else if (s.status === 'not-run' && s.note) { <p class="why soft">{{ s.note }}</p> }
            } @else if (sc.videos.length) { <p class="now">the page is opening…</p> }

            @if (state.canEdit()) {
              <div class="moment">
                <button type="button" class="btn" data-a="moment-note" (click)="noteNow()">Note at this moment</button>
                @if (sc.videos.length) { <span class="soft">{{ person() }} · {{ clock(time()) }}@if (curStep() >= 0) { · step {{ curStep() + 1 }} }</span> }
              </div>
            }

            <h6>Notes on this scenario</h6>
            @if (draft(); as d) {
              @if (d.scenario === sc.id) {
                <div class="n on">
                  <div class="who"><span class="dot">+</span>{{ where(d) }}</div>
                  <rv-note-form (save)="saveNew($event)" (cancel)="draft.set(null)" />
                </div>
              }
            }
            @for (n of notes(); track n.id) {
              <div class="n" [class.on]="n.id === note()" [attr.data-n]="n.id" (click)="openNote(n, true)">
                <div class="who">
                  <span class="dot">●</span>{{ where(n) }}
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
              @if (draft()?.scenario !== sc.id) { <p class="soft">No notes on this scenario. Use “+ note” on a step, or “Note at this moment”.</p> }
            }
          </div>
        }
      </div>
    </div>
    }
  `,
})
export class ScenariosTab {
  protected readonly state = inject(RunState);
  protected readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** ?scenario=<id> and ?note=<id> */
  readonly scenarioId = input<string | undefined>(undefined, { alias: 'scenario' });
  readonly note = input<string | undefined>(undefined);

  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  private readonly wanted = signal<string | null>(null);   // the person asked for; the scenario's main one otherwise
  protected readonly time = signal(0);
  private readonly duration = signal(0);
  private readonly picked = signal(-1);                      // the step clicked, when there is no video to be at it
  protected readonly draft = signal<Draft | null>(null);
  protected readonly editing = signal<string | null>(null);
  /** What to do once the video that is loading can be sought. */
  private pending: (() => void) | null = null;

  protected readonly scenarios = computed(() => this.state.manifest()?.scenarios ?? []);
  protected readonly cur = computed<Scenario | undefined>(() => {
    const all = this.scenarios();
    return all.find((s) => s.id === this.scenarioId()) ?? all.find((s) => s.steps.some((x) => x.status === 'fail')) ?? all[0];
  });
  protected readonly person = computed<string | null>(() => {
    const vs = this.cur()?.videos ?? [];
    return (vs.find((v) => v.person === this.wanted()) ?? vs.find((v) => v.person === this.cur()?.main) ?? vs[0])?.person ?? null;
  });
  protected readonly videoUrl = computed(() => {
    const v = this.cur()?.videos.find((x) => x.person === this.person());
    return v ? this.state.url(v.file) : '';
  });

  /** Each step's start second in the selected person's video; a step never reached starts where the last one did. */
  private readonly starts = computed<number[]>(() => {
    const sc = this.cur(); const p = this.person();
    if (!sc || !p) return [];
    const v = sc.videos.find((x) => x.person === p);
    const lead = v?.duration && v.seconds ? Math.max(0, v.duration - v.seconds) : 0;   // the recording starts a moment before the page does
    let last = 0;
    return sc.steps.map((s) => { const t = s.t[p]; if (typeof t === 'number') last = t + lead; return last; });
  });
  private readonly length = computed(() => {
    const v = this.cur()?.videos.find((x) => x.person === this.person());
    const st = this.starts();
    return Math.max(this.duration(), v?.seconds ?? 0, (st.length ? st[st.length - 1] : 0) + 2);
  });
  protected readonly curStep = computed(() => {
    if (!this.person()) return this.picked();
    const st = this.starts(); const t = this.time();
    let i = -1;
    for (let j = 0; j < st.length; j++) if (t >= st[j]) i = j;
    return i;
  });
  protected readonly now = computed<Step | null>(() => this.cur()?.steps[this.curStep()] ?? null);
  protected readonly head = computed(() => Math.min(100, (100 * this.time()) / this.length()));
  protected readonly segments = computed(() => {
    const sc = this.cur(); const st = this.starts(); const len = this.length();
    return (sc?.steps ?? []).map((s, i) => {
      const a = st[i] ?? 0, b = i + 1 < st.length ? st[i + 1] : len;
      return { i, status: s.status, title: `${i + 1}. ${s.text} — ${s.status}`, left: (100 * a) / len, width: Math.max(0.4, (100 * (b - a)) / len) };
    });
  });

  protected readonly tree = computed(() => {
    const features: { name: string; pass: number; fail: number; rules: { name: string; scenarios: Scenario[] }[] }[] = [];
    for (const sc of this.scenarios()) {
      let f = features.find((x) => x.name === sc.feature);
      if (!f) features.push((f = { name: sc.feature, pass: 0, fail: 0, rules: [] }));
      let r = f.rules.find((x) => x.name === sc.rule);
      if (!r) f.rules.push((r = { name: sc.rule, scenarios: [] }));
      r.scenarios.push(sc);
      if (verdict(sc) === 'pass') f.pass++; else if (verdict(sc) === 'fail') f.fail++;
    }
    return features;
  });
  protected readonly totals = computed(() => {
    const t = { pass: 0, fail: 0, none: 0, steps: { pass: 0, fail: 0, 'not-run': 0 } };
    for (const sc of this.scenarios()) { t[verdict(sc)]++; for (const s of sc.steps) t.steps[s.status]++; }
    return t;
  });
  protected readonly failures = computed(() => this.scenarios().flatMap((scenario) =>
    scenario.steps.flatMap((s, step) => (s.status === 'pass' ? [] : [{ key: `${scenario.id}:${step}`, scenario, step, s }]))).slice(0, 40));

  /** The notes on the selected scenario, in the order of its steps. */
  protected readonly notes = computed(() => this.state.featureNotes().filter((n) => n.scenario === this.cur()?.id)
    .sort((a, b) => (a.step ?? -1) - (b.step ?? -1) || (a.time ?? 0) - (b.time ?? 0)));
  private readonly counts = computed(() => {
    const m = new Map<string, number>();
    for (const n of this.state.featureNotes()) {
      m.set(n.scenario, (m.get(n.scenario) ?? 0) + 1);
      if (typeof n.step === 'number') m.set(`${n.scenario}:${n.step}`, (m.get(`${n.scenario}:${n.step}`) ?? 0) + 1);
    }
    return m;
  });

  constructor() {
    // another scenario: its recording from the start, as its main person
    effect(() => {
      this.cur()?.id;
      untracked(() => { this.time.set(0); this.duration.set(0); this.editing.set(null); });
    });
    // arriving at a note (from "All notes", or a link): its scenario is shown, the video put where the note is
    effect(() => {
      const id = this.note();
      const n = untracked(() => this.state.featureNotes().find((x) => x.id === id));
      if (n) untracked(() => this.openNote(n, false));
      setTimeout(() => document.querySelector('.scenario.selected')?.scrollIntoView({ block: 'nearest' }));
    });
    // while it plays, the step it is at stays in sight
    effect(() => {
      if (this.curStep() < 0) return;
      setTimeout(() => document.querySelector('.scenarios li.current')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    });
  }

  protected v = verdict;
  protected mark = (s: keyof typeof MARK) => MARK[s];
  protected word = (s: keyof typeof WORD) => WORD[s];
  protected kw = (text: string) => KEYWORD.exec(text)?.[1] ?? '';
  protected rest = (text: string) => text.replace(KEYWORD, '');
  protected people = (sc: Scenario) => sc.videos.map((x) => x.person).join(', ');
  protected stepNotes = (scenario: string, step: number) => this.counts().get(`${scenario}:${step}`) ?? 0;
  protected scenarioNotes = (scenario: string) => this.counts().get(scenario) ?? 0;
  protected clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

  protected where(n: Draft | FeatureNote): string {
    const parts: string[] = [];
    if (typeof n.step === 'number') parts.push(`step ${n.step + 1}`);
    if (n.person) parts.push(n.person);
    if (typeof n.time === 'number') parts.push(`at ${this.clock(n.time)}`);
    return parts.join(' · ') || 'the scenario';
  }

  private goto(scenario: string, note: string | null = null) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { scenario, note }, replaceUrl: true });
  }

  protected select(sc: Scenario) {
    if (sc.id === this.cur()?.id) return;
    this.wanted.set(null); this.pending = null; this.picked.set(-1);
    if (this.draft()?.scenario !== sc.id) this.draft.set(null);
    this.goto(sc.id);
  }

  protected clickStep(sc: Scenario, i: number) {
    if (sc.id !== this.cur()?.id) {
      this.select(sc);
      this.picked.set(i);
      this.pending = () => this.seekStep(i, true);     // its video is not loaded yet
    } else this.seekStep(i, true);
  }

  protected seekStep(i: number, play: boolean) {
    this.picked.set(i);
    if (this.person()) this.seekTime((this.starts()[i] ?? 0) + 0.05, play);
  }

  private seekTime(t: number, play: boolean) {
    const el = this.video()?.nativeElement;
    if (!el || el.readyState < 1) { this.pending = () => this.seekTime(t, play); return; }
    el.currentTime = t;
    this.time.set(t);
    if (play) el.play().catch(() => undefined);
  }

  protected switchPerson(p: string) {
    const el = this.video()?.nativeElement;
    const t = el?.currentTime ?? 0, playing = !!el && !el.paused;
    this.wanted.set(p);
    this.pending = () => this.seekTime(t, playing);    // the other person's video, at the same moment
  }

  protected loaded() {
    const el = this.video()?.nativeElement;
    if (!el) return;
    this.duration.set(isFinite(el.duration) ? el.duration : 0);
    const todo = this.pending; this.pending = null;
    if (todo) todo(); else this.tick();
  }

  protected tick() {
    const el = this.video()?.nativeElement;
    if (el) this.time.set(el.currentTime);
  }

  protected noteOnStep(e: Event, sc: Scenario, i: number) {
    e.stopPropagation();
    this.editing.set(null);
    this.draft.set({ scenario: sc.id, step: i });
    if (sc.id !== this.cur()?.id) { this.wanted.set(null); this.pending = () => this.seekStep(i, false); this.goto(sc.id); }
    else this.seekStep(i, false);
  }

  protected noteNow() {
    const sc = this.cur();
    if (!sc) return;
    const el = this.video()?.nativeElement;
    el?.pause();
    this.editing.set(null);
    const step = this.curStep() >= 0 ? { step: this.curStep() } : {};
    this.draft.set(el && this.person() ? { scenario: sc.id, ...step, person: this.person()!, time: round(el.currentTime) } : { scenario: sc.id, ...step });
  }

  protected async saveNew(text: string) {
    const d = this.draft();
    if (!d) return;
    this.draft.set(null);
    try {
      const n = await this.state.add({ type: 'feature', artifact: FEATURE_ARTIFACT, ...d }, text);
      this.goto(d.scenario, n.id);
    } catch { /* said in the page's strip */ }
  }

  protected async saveEdit(n: FeatureNote, text: string) {
    this.editing.set(null);
    try { await this.state.update(n.id, { note: text }); } catch { /* said in the page's strip */ }
  }

  protected async remove(e: Event, n: FeatureNote) {
    e.stopPropagation();
    if (!confirm('Remove this note?')) return;
    try { await this.state.remove(n.id); if (this.note() === n.id) this.goto(n.scenario); } catch { /* said in the page's strip */ }
  }

  /** Shows where a note is: its scenario, its person's video, at its second (or at the start of its step). */
  protected openNote(n: FeatureNote, mark: boolean) {
    if (this.editing() === n.id) return;
    const there = () => {
      if (typeof n.time === 'number' && this.person()) this.seekTime(n.time, false);
      else if (typeof n.step === 'number') this.seekStep(n.step, false);
    };
    const sameVideo = n.scenario === this.cur()?.id && (!n.person || n.person === this.person());
    if (n.person) this.wanted.set(n.person); else if (n.scenario !== this.cur()?.id) this.wanted.set(null);
    if (sameVideo) there(); else { this.pending = there; if (typeof n.step === 'number') this.picked.set(n.step); }
    if (mark || n.scenario !== this.cur()?.id) this.goto(n.scenario, n.id);
  }
}
