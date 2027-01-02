import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, OnDestroy, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { Api } from '../data/api';
import { Config } from '../data/model';
import { NoteFormComponent } from '../ui/note-form.component';
import { ActivityBarComponent } from '../shell/activity-bar.component';
import { Views } from '../data/views';
import { CallsModel, FeatureNote, FeaturesInfo, NoteState, NoteTarget, PlayedStep, Scenario, TraceAction, TraceFrame, TraceModel, TraceStep } from './features-model';
import { callRows, duration, StepLogComponent } from './step-log.component';

type State = 'pass' | 'fail' | 'blocked' | 'playing' | 'none' | 'not-played' | 'changed';
interface TreeRow {
  kind: 'dir' | 'file' | 'scenario';
  key: string; path: string; label: string; depth: number; open?: boolean; state: State;
  feature?: string; scenario?: Scenario; tally?: { pass: number; all: number; stale: number; title: string };
  /** What the range did to it (a folder: whether anything under it changed). */
  git?: 'A' | 'M' | null; dim?: boolean;
}
interface Step { n: number; text: string; background: boolean; played: PlayedStep | null }
/** Where the player is: a step, and inside it (stepped into) an action, by its index. */
interface Spot { step: number; action: number | null }
interface Shot { src: string; box: { left: number; top: number; width: number; height: number } | null; what: string }

const THEME = 'verdict.code.theme';
const WIDTHS = 'verdict.features.widths';
const NOTES_OPEN = 'verdict.features.notes';
const TIMELINE = 'verdict.features.timeline';
const EXPLORER = 'verdict.features.explorer';
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };
const kept = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const url = (run: string, file: string) => `/runs/${encodeURIComponent(run)}/${file}`;
const FILTER = 'verdict.features.filter';
const TAG = 'verdict.features.tag';
const LOG_OPEN = 'verdict.features.log';
const GIT_TITLE: Record<string, string> = { A: 'New: never played', M: 'Out of sync: its steps are not the ones its last run played' };
const TARGETS: { k: NoteTarget; label: string; title: string }[] = [
  { k: 'app', label: 'App', title: 'The app does the wrong thing: the code is to change' },
  { k: 'scenario', label: 'Scenario', title: 'The feature file says the wrong thing: the scenario is to change' },
  { k: 'tester', label: 'Tester', title: 'The tester played or judged it wrong: it is to be played again' },
];
const MARK_STATE: Record<string, State> = { '✓': 'pass', '✗': 'fail', '○': 'not-played' };
const PLAY_MS = 2500;

/**
 * The feature files of a project over a range of commits, laid out as an editor: on top the range; on the left,
 * as VS Code's Testing view, every feature file with its scenarios, what the range changed marked as git marks
 * it, and under them what was merged; a changed file opens as a diff; in the middle the player of the open scenario — its steps down the side, the
 * picture of the one you are on as large as it fits, ◀ ▶ from step to step, and a step's chevron to unfold and walk its
 * actions one by one, as in a debugger; the film (timeline), the requests and the console folded until asked
 * for; on the right the notes, each pinned to a step, an action, or a point of the picture. It shows what
 * a tester left and plays nothing itself. The address is the scenario, ?person=&step=&action= the spot.
 */
@Component({
  selector: 'rv-features',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NoteFormComponent, ActivityBarComponent, StepLogComponent],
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
                       (toggleSide)="toggleExplorer()" (switchTheme)="switchTheme()" />

          @if (explorerOpen()) {
            <aside class="vsc-side">
              <div class="sb-title"><span>Testing</span><span class="sp"></span>
                <span class="fv-sum" [title]="totals().pass + ' passed, ' + totals().fail + ' failed, ' + totals().none + ' not played'">
                  <span class="ci ci-pass-filled fv-pass"></span>{{ totals().pass }}
                  <span class="ci ci-error fv-fail"></span>{{ totals().fail }}
                  <span class="ci ci-circle-large-outline fv-none"></span>{{ totals().none }}
                </span>
                <span class="fv-run-split fv-run-side">
                  @if (anyStoppable()) {
                    <button type="button" class="fv-run fv-stop" data-a="stop-all" title="Stop everything that is playing: the agents end, their browsers close, nothing of those runs is kept" (click)="stopRun()">
                      <span class="ci ci-debug-stop"></span> Stop
                    </button>
                  } @else {
                    <button type="button" class="fv-run" data-a="run-all" [disabled]="anyPlaying()" [title]="anyPlaying() ? 'Playing, started in a terminal: stop it there' : tag() ? 'The runner plays the ' + tagged().length + ' scenarios tagged @' + tag() : 'The runner plays all ' + info()!.scenarios.length + ' scenarios'" (click)="runSet(allOrTag(), tagged().length)">
                      <span class="ci" [class.ci-play]="!anyPlaying()" [class.ci-loading]="anyPlaying()" [class.fv-spin]="anyPlaying()"></span> {{ anyPlaying() ? 'Playing' : tag() ? 'Run @' + tag() : 'Run all' }}
                    </button>
                  }
                  <button type="button" class="fv-run fv-run-more" data-a="run-all-more" [disabled]="anyPlaying()" title="More ways to run" aria-haspopup="menu" [attr.aria-expanded]="allMenu()" (click)="allMenu.set(!allMenu())"><span class="ci ci-chevron-down"></span></button>
                  @if (allMenu()) {
                    <div class="fv-run-menu" role="menu">
                      <button type="button" role="menuitem" data-a="run-all-headed" (click)="runSet(allOrTag(), tagged().length, true)"><span class="ci ci-browser"></span> {{ tag() ? 'Run @' + tag() : 'Run all' }}, headed</button>
                    </div>
                  }
                </span>
              </div>
              <div class="fl-bar" data-k="filters">
                <button type="button" [class]="'rg-chip' + (filter() === 'play' ? ' on' : '')" data-filter="play" title="New scenarios, changed ones, and the ones a sync asked to play again" (click)="setFilter('play')"><span class="ci ci-sync"></span> To play {{ counts().play }}</button>
                <button type="button" [class]="'rg-chip' + (filter() === 'today' ? ' on' : '')" data-filter="today" title="Scenarios whose run is of the last 24 hours: what there is to look at" (click)="setFilter('today')">Played today {{ counts().today }}</button>
                <button type="button" [class]="'rg-chip' + (filter() === 'notes' ? ' on' : '')" data-filter="notes" title="Scenarios with notes that are not closed or rejected" (click)="setFilter('notes')"><span class="ci ci-comment"></span> {{ counts().notes }}</button>
                @if (allTags().length) {
                  <span [class]="'fv-tag-box' + (tag() ? ' on' : '')">
                    <span class="ci ci-tag"></span>
                    <input type="text" data-k="tag" list="fv-tags" placeholder="tag" spellcheck="false" autocomplete="off" [value]="tag()"
                           title="Only the scenarios with this tag: a ticket (PROJ-12), a criterion (ac-14). * stands for anything: PROJ-*. Run and the notes' brief then mean these scenarios."
                           (input)="setTag($any($event.target).value)" (keydown.escape)="setTag('')" />
                    @if (tag()) { <button type="button" class="ib" data-a="tag-clear" title="Every tag" (click)="setTag('')"><span class="ci ci-close"></span></button> }
                    <datalist id="fv-tags">@for (t of allTags(); track t) { <option [value]="t"></option> }</datalist>
                  </span>
                }
              </div>
              <div class="ex-list fv-tree">
                @for (r of tree(); track r.key) {
                  @if (r.kind === 'scenario') {
                    <div [class]="'ex-row fv-tc' + (r.scenario!.id === scenario()?.id && !diffFile() ? ' on' : '') + ''" [style.padding-left.px]="6 + r.depth * 8"
                         [attr.title]="r.scenario!.name + (r.scenario!.status.state === 'changed' ? '\n\nOut of sync: its steps changed since its last run' : r.scenario!.result ? '\n\n' + (r.scenario!.result!.verdict ?? '') + ' — ' + r.scenario!.result!.summary : '\n\nNew: not played yet')"
                         [attr.data-id]="r.scenario!.id" (click)="go(r.scenario!.id)">
                      <span class="ex-twist"></span>
                      <ng-container *ngTemplateOutlet="state; context: { $implicit: r.state }" />
                      <span class="ex-name">{{ r.label }}</span>
                      @if (r.scenario!.status.replay) { <span class="ci ci-debug-restart fv-stale" title="A sync asked for it to be played again: its code changed"></span> }
                      @if (scenarioCounts().get(r.scenario!.id); as k) { <span class="ex-notes" [title]="k + (k === 1 ? ' note' : ' notes')"><span class="ci ci-comment"></span>{{ k }}</span> }
                      @if (validResult(r.scenario!); as res) { <span class="fv-tally" [title]="passed(r.scenario!) + ' of ' + res.steps.length + ' steps passed'">{{ passed(r.scenario!) }}/{{ res.steps.length }}</span> }
                    </div>
                  } @else {
                    <div [class]="'ex-row ' + r.kind + (r.kind === 'file' && r.feature === feature() ? ' fv-here' : '') + (r.kind === 'file' && diffFile() === r.path ? ' on' : '')" [style.padding-left.px]="6 + r.depth * 8"
                         [attr.title]="r.path" [attr.data-path]="r.path" (click)="toggle(r.path)">
                      <span class="ci ex-twist" [class.ci-chevron-down]="r.open" [class.ci-chevron-right]="!r.open"></span>
                      <span class="ex-name">{{ r.label }}</span>
                      @if (r.tally?.stale; as k) { <span class="fv-stale-n" [title]="k + ' to play: no run of their steps as they are, or asked to be played again'"><span class="ci ci-sync"></span>{{ k }}</span> }
                      @if (r.state !== 'playing') {
                        <button type="button" class="ib fv-go" [attr.data-run]="r.path" [title]="'Run the ' + idsUnder(r.path).length + ' scenarios of this ' + (r.kind === 'file' ? 'file' : 'folder')" (click)="$event.stopPropagation(); runSet({ path: r.path }, idsUnder(r.path).length)"><span class="ci ci-play"></span></button>
                        <button type="button" class="ib fv-go" [attr.data-run-headed]="r.path" title="Run them headed: the browsers in windows on this screen" (click)="$event.stopPropagation(); runSet({ path: r.path }, idsUnder(r.path).length, true)"><span class="ci ci-browser"></span></button>
                      }
                      @if (r.kind === 'file') { <button type="button" class="ib fv-diff" [attr.data-diff]="r.path" title="Open the file whole" (click)="$event.stopPropagation(); openDiff(r.path)"><span class="ci ci-file-code"></span></button> }
                      @if (r.tally; as t) { <span class="fv-tally" [title]="t.title">{{ t.pass }}/{{ t.all }}</span> }

                    </div>
                  }
                }
                @if (!tree().length) { <p class="cn-empty">{{ filter() ? 'No scenario ' + (tag() ? 'tagged @' + tag() + ' ' : '') + (filter() === 'play' ? 'is to play' : filter() === 'today' ? 'was played in the last 24 hours' : 'has an open note') + '.' : tag() ? 'No scenario is tagged @' + tag() + '.' : 'No feature files.' }}</p> }
                @if (info()!.orphans.length && !filter() && !tag()) {
                  <div class="ex-row dir fv-orphans-head" (click)="orphansOpen.set(!orphansOpen())" title="Runs of scenarios that are gone or were rewritten: an earlier commit still shows them">
                    <span class="ci ex-twist" [class.ci-chevron-down]="orphansOpen()" [class.ci-chevron-right]="!orphansOpen()"></span><span class="ex-name soft">Earlier runs, of scenarios gone since</span><span class="fv-tally">{{ info()!.orphans.length }}</span></div>
                  @if (orphansOpen()) {
                    @for (o of info()!.orphans; track o.key) {
                      <div class="ex-row fv-tc fv-orphan" [style.padding-left.px]="22" [title]="o.id + '\n\nNo scenario has these steps any more. Its run is kept as ' + o.key + '.'">
                        <span class="ex-name">{{ o.scenario || o.id.split('/').at(-1) }}</span><span class="fv-tally">{{ o.verdict ?? '' }}</span>
                      </div>
                    }
                  }
                }
              </div>
              @if (info()!.sync; as sy) {
                <div class="lg" [class.open]="logOpen()" data-k="sync">
                  <div class="sb-title lg-title" (click)="toggleLog()" [title]="'What the tester last synced' + (sy.at ? ', ' + day(sy.at) : '')">
                    <span class="ci" [class.ci-chevron-down]="logOpen()" [class.ci-chevron-right]="!logOpen()"></span>
                    <span>Last sync</span><span class="sp"></span>
                    <span class="lg-tickets">{{ day(sy.at) }}</span>
                  </div>
                  @if (logOpen()) {
                    <div class="lg-list">
                      @if (sy.summary) { <p class="lg-sum">{{ sy.summary }}</p> }
                      @if (sy.changes?.length) {
                        <div class="lg-h">What it did to the scenarios</div>
                        @for (c of sy.changes; track $index) {
                          <div class="lg-row" [attr.data-change]="c.scenario" [title]="c.why" (click)="goNamed(c.file, c.scenario)">
                            <div class="lg-head"><span [class]="'fs-badge git-' + (c.action === 'add' ? 'A' : c.action === 'remove' ? 'D' : 'M')">{{ c.action === 'add' ? 'added' : c.action === 'remove' ? 'removed' : 'rewritten' }}</span><span class="lg-subject">{{ c.scenario }}</span></div>
                            <div class="lg-why">{{ c.why }}</div>
                          </div>
                        }
                      }
                      @if (sy.replay?.length) {
                        <div class="lg-h">To play again: the steps hold, the code changed</div>
                        @for (id of sy.replay; track id) { <div class="lg-row" (click)="go(id)"><div class="lg-head"><span class="ci ci-debug-restart"></span><span class="lg-subject">{{ nameOf(id) }}</span></div></div> }
                      }
                      @if (sy.merged?.length) {
                        <div class="lg-h">What was merged{{ sy.from ? ' since ' + short(sy.from) : '' }}</div>
                        @for (c of sy.merged; track c.short) {
                          <div class="lg-row plain" [title]="c.short + ' ' + c.subject">
                            <div class="lg-head"><span class="ci" [class.ci-git-merge]="c.merge" [class.ci-git-commit]="!c.merge"></span><span class="lg-subject">{{ c.subject }}</span></div>
                            <div class="lg-meta">@for (t of c.tickets; track t) { <span class="lg-ticket">{{ t }}</span> } <span class="mono soft">{{ c.short }}</span></div>
                          </div>
                        }
                      }
                    </div>
                  }
                </div>
              }
            </aside>
            <div class="vsc-sash" (pointerdown)="drag($event, 'left')"></div>
          } @else { <span></span><span></span> }

          <ng-template #state let-st>
            <span class="fv-state" [title]="st === 'changed' ? 'out of sync' : st === 'none' ? 'new' : st">
              @switch (st) {
                @case ('playing') { <span class="ci ci-loading fv-spin"></span> }
                @case ('pass') { <span class="ci ci-pass-filled fv-pass"></span> }
                @case ('fail') { <span class="ci ci-error fv-fail"></span> }
                @case ('blocked') { <span class="ci ci-circle-slash fv-blocked"></span> }
                @case ('not-played') { <span class="ci ci-circle-slash fv-none"></span> }
                @case ('changed') { <span class="ci ci-sync fv-stale"></span> }
                @default { <span class="ci ci-circle-large-outline fv-none"></span> }
              }
            </span>
          </ng-template>

          <main class="fv-main">
            <section class="fv-detail">
              @if (diffFile(); as df) {
                <!-- a feature file, whole: each scenario with its state and its run's verdict -->
                <div class="vsc-tabs pv-bar">
                  <span class="df-name"><span class="ci ci-file-code"></span> {{ df }}</span>
                  <span class="sp"></span>
                  <button type="button" class="ib" data-a="close-diff" title="Close the file (Esc)" (click)="closeDiff()"><span class="ci ci-close"></span></button>
                </div>
                @if (fileLines(); as lines) {
                  <div class="fs-sum" data-k="file-sum">
                    @let fs = fileSum();
                    <span>{{ fs.all }} {{ fs.all === 1 ? 'scenario' : 'scenarios' }}</span>
                    @if (fs.added) { <span class="fs-badge git-A">{{ fs.added }} new</span> }
                    @if (fs.changed) { <span class="fs-badge git-M">{{ fs.changed }} out of sync</span> }
                    @if (fs.play) { <span class="fs-badge play" title="New, changed, or asked to be played again"><span class="ci ci-sync"></span> {{ fs.play }} to play</span> }
                    @else { <span class="fs-badge ok"><span class="ci ci-check"></span> every scenario has a run of its steps</span> }
                  </div>
                  <div class="df fs" data-k="file-now">
                    @for (l of lines; track $index) {
                      <div [class]="'df-line' + (l.head ? ' head' : '') + (l.scenario ? ' sc' : '')" [attr.data-line]="l.b"
                           [attr.data-scenario]="l.scenario?.id" [title]="l.scenario ? 'Open this scenario and its run' : ''" (click)="l.scenario && go(l.scenario.id)">
                        <span class="df-no">{{ l.b }}</span><span class="fs-bar"></span><span class="df-text">{{ l.text }}</span>
                        @if (l.scenario; as sc) {
                          <span class="fs-marks">
                            @if (sc.status.state === 'new') { <span class="fs-badge git-A" [title]="gitTitle('A')">new</span> }
                            @if (sc.status.state === 'changed') { <span class="fs-badge git-M" [title]="gitTitle('M')">out of sync</span> }
                            @if (toPlay(sc)) {
                              <span class="fs-badge play" [title]="sc.status.replay ? 'A sync asked for it to be played again' : sc.result ? 'Its steps changed since its last run' : 'Never played'"><span class="ci ci-sync"></span> to play</span>
                            } @else if (sc.result) {
                              <span [class]="'fs-badge v-' + (sc.result.verdict ?? 'none')">{{ sc.result.verdict ?? '—' }} {{ passed(sc) }}/{{ sc.result.steps.length }}</span>
                            }
                            @if (scenarioCounts().get(sc.id); as k) { <span class="ex-notes"><span class="ci ci-comment"></span>{{ k }}</span> }
                          </span>
                        }
                      </div>
                    }
                  </div>
                } @else { <p class="cn-empty">Reading the file…</p> }
              } @else { @if (scenario(); as s) {
                <!-- the player's bar: ◀ ▶, into and out of a step, play, the film; whose browser -->
                <div class="vsc-tabs pv-bar">
                  <div class="pv-nav">
                    <button type="button" class="pv-btn" data-a="prev" [disabled]="!s.result || !canPrev()" [title]="inside() ? 'Previous action (←)' : 'Previous step (←)'" (click)="prev()"><span class="ci ci-chevron-left"></span></button>
                    <span class="pv-pos mono" data-k="pos">
                      @if (spot(); as sp) { Step {{ pad(sp.step) }}<span class="soft"> / {{ pad(steps().length) }}</span>
                        @if (inside() && sp.action !== null) { <span class="soft"> · action </span>{{ sp.action + 1 }}<span class="soft"> / {{ actions().length }}</span> }
                      } @else { <span class="soft">—</span> }
                    </span>
                    <button type="button" class="pv-btn" data-a="next" [disabled]="!s.result || !canNext()" [title]="inside() ? 'Next action (→)' : 'Next step (→)'" (click)="next()"><span class="ci ci-chevron-right"></span></button>
                    <span class="pv-sep"></span>
                    <button type="button" class="pv-btn" data-a="play" [disabled]="!s.result" [title]="playing() ? 'Stop (Space)' : 'Play: the next ' + (inside() ? 'action' : 'step') + ' every few seconds (Space)'" (click)="togglePlay()">
                      <span class="ci" [class.ci-debug-start]="!playing()" [class.ci-debug-stop]="playing()"></span>
                    </button>
                  </div>
                  @if (s.tags.length) {
                    <span class="fv-tags" data-k="tags">
                      @for (t of s.tags; track t) { <button type="button" [class]="'fv-tag' + (isTag(t) ? ' on' : '')" [attr.data-tag]="t" [title]="isTag(t) ? 'Every tag again' : 'Only the scenarios tagged @' + t" (click)="setTag(isTag(t) ? '' : t)">&#64;{{ t }}</button> }
                    </span>
                  }
                  <span class="sp"></span>
                  <div class="vsc-actions">
                    @if (people().length > 1) {
                      @for (p of people(); track p) {
                        <button type="button" [class]="'fv-person' + (p === personOf() ? ' on' : '')" [attr.data-person]="p"
                                [title]="'The browser of ' + p + (p === personOf() ? ' (this step happened here)' : '')" (click)="showPerson(p)">{{ p }}</button>
                      }
                    }
                    @if (runError(); as re) { <span class="fv-run-error" [title]="re">Run could not start: {{ re }}</span> }
                    <span class="fv-run-split">
                      @if (s.playing && s.stoppable) {
                        <button type="button" class="fv-run fv-stop" data-a="stop" title="Stop playing it: the agent ends, its browser closes, nothing of this run is kept. Scenarios started with it stop too." (click)="stopRun(s.id)">
                          <span class="ci ci-debug-stop"></span> Stop
                        </button>
                      } @else {
                        <button type="button" class="fv-run" data-a="run" [disabled]="!!s.playing" [title]="s.playing ? 'Playing since ' + s.playing + ', started in a terminal: stop it there' : 'The runner plays this scenario in a browser (headless) and leaves the evidence here'" (click)="run(s)">
                          <span class="ci" [class.ci-play]="!s.playing" [class.ci-loading]="!!s.playing" [class.fv-spin]="!!s.playing"></span> {{ s.playing ? 'Playing…' : 'Run' }}
                        </button>
                      }
                      <button type="button" class="fv-run fv-run-more" data-a="run-more" [disabled]="!!s.playing" title="More ways to run" aria-haspopup="menu" [attr.aria-expanded]="runMenu()" (click)="runMenu.set(!runMenu())">
                        <span class="ci ci-chevron-down"></span>
                      </button>
                      @if (runMenu()) {
                        <div class="fv-run-menu" role="menu">
                          <button type="button" role="menuitem" data-a="run-headed" title="The runner plays it with its browser in a window on this screen" (click)="run(s, true)">
                            <span class="ci ci-browser"></span> Run headed
                          </button>
                        </div>
                      }
                    </span>
                    <button type="button" class="ib" [class.on]="timelineOpen()" data-a="timeline" [disabled]="!trace()" title="The film of the run, as a strip on top (T)" (click)="toggleTimeline()"><span class="ci ci-history"></span></button>
                    <button type="button" class="ib" title="Copy a link to this spot" data-a="copy-link" (click)="copyLink()"><span class="ci" [class.ci-link]="!copied()" [class.ci-check]="copied()"></span></button>
                    @if (traceZip(); as z) {
                      <a class="ib" [href]="z" target="_blank" rel="noopener" title="Open the whole trace in Playwright's own viewer (page snapshots, sources)"><span class="ci ci-link-external"></span></a>
                    }
                    <button type="button" class="ib vsc-secondary" [class.waiting]="!notesOpen() && !!composing()" data-a="notes" title="Toggle Secondary Side Bar: the notes (⌥⌘B)" (click)="toggleNotes()">
                      <span class="ci" [class.ci-layout-sidebar-right]="notesOpen()" [class.ci-layout-sidebar-right-off]="!notesOpen()"></span>
                    </button>
                  </div>
                </div>

                @if (!s.result || s.playing || (s.status.state === 'changed' && !lastRun())) {
                  <!-- not played yet, out of sync, or playing now: its steps as the feature file says them, with no run's marks -->
                  <div class="pv-body">
                    <nav class="pv-steps" data-k="steps">
                      @if (backgroundCount(); as k) {
                        <div class="pv-step" data-a="background" (click)="backgroundOpen.set(!backgroundOpen())">
                          <div class="pv-step-head">
                            <span class="pv-twist"><span class="ci" [class.ci-chevron-down]="backgroundOpen()" [class.ci-chevron-right]="!backgroundOpen()"></span></span>
                            <span class="pv-text"><b>Background</b> <span class="soft">· {{ k }} {{ k === 1 ? 'step' : 'steps' }}, before every scenario of the file</span></span>
                          </div>
                        </div>
                      }
                      @for (st of steps(); track st.n) {
                        @let live = liveState(s, st.n);
                        <div class="pv-step" [class.on]="live === 'playing'" [class.failed]="live === 'fail'" [attr.data-step]="st.n" [attr.data-live]="live || null" [style.display]="st.background && !backgroundOpen() && live !== 'playing' ? 'none' : null" [style.padding-left.px]="st.background ? 18 : null">
                          <div class="pv-step-head">
                            <span class="pv-twist"></span>
                            @if (s.playing) {
                              <span class="pv-live">
                                @switch (live) {
                                  @case ('playing') { <span class="ci ci-loading fv-spin" title="The agent is on this step"></span> }
                                  @case ('pass') { <span class="ci ci-pass-filled fv-pass" title="Passed"></span> }
                                  @case ('fail') { <span class="ci ci-error fv-fail" title="Failed"></span> }
                                  @case ('not-played') { <span class="ci ci-circle-slash fv-none" title="Not played"></span> }
                                }
                              </span>
                            }
                            <span class="mono pv-n">{{ pad(st.n) }}</span>
                            <span class="pv-text">
                              @let sp = split(st.text);
                              @if (sp.mark; as mk) { <span [class]="'ci fv-mark ' + mk.icon" [title]="mk.title"></span> }
                              {{ sp.head }}
                              @if (sp.rows) {
                                <table class="pv-table-data">@for (r of sp.rows; track $index) { <tr>@for (c of r; track $index) { <td>{{ c }}</td> }</tr> }</table>
                              }
                              @if (sp.rest) { <span class="pv-rest">{{ sp.rest }}</span> }
                            </span>
                          </div>
                        </div>
                      }
                    </nav>
                    <div class="pv-stage">
                      <div class="fv-empty">
                        @if (s.playing) {
                          <p><span class="ci ci-loading fv-spin"></span> Playing{{ s.progress?.current ? ': step ' + pad(s.progress!.current!) + ' of ' + pad(s.steps.length) : '' }}. An agent is going through the steps in a browser; each shows here as it is judged, and the run when it is done.</p>
                        } @else {
                          @if (s.status.state === 'changed') {
                            <p data-k="out-of-sync"><span class="ci ci-sync fv-stale"></span> <b>Out of sync</b>: its steps changed since its last run.</p>
                            @if (changedSteps(s); as ch) {
                              <div class="sd sd-in" data-k="steps-diff">
                                @for (l of ch; track $index) { <div [class]="'sd-line ' + (l.t === '+' ? 'add' : 'del')"><span class="sd-sign">{{ l.t === '+' ? '+' : '−' }}</span><span>{{ l.text }}</span></div> }
                              </div>
                            }
                            <p><button type="button" class="fv-run" data-a="last-run" (click)="lastRun.set(true)"><span class="ci ci-history"></span> Show the last run</button></p>
                            <p>Press Run above, or play it in a terminal:</p>
                          } @else {
                            <p>New: not played yet. Press Run above, or play it in a terminal:</p>
                          }
                          <p><code>{{ playCommand(s) }}</code> <button type="button" class="ib" title="Copy the command" (click)="copy(playCommand(s))"><span class="ci" [class.ci-link]="copiedCmd() !== playCommand(s)" [class.ci-check]="copiedCmd() === playCommand(s)"></span></button></p>
                        }
                      </div>
                    </div>
                  </div>
                } @else {
                  @if (timelineOpen() && trace(); as t) {
                    <div class="pv-film" data-k="timeline">
                      @for (f of filmstrip(); track f.t) {
                        <button type="button" class="pv-film-f" [class.on]="f === filmAt()" [title]="clock(f.t)" (click)="seekTo(f.t)">
                          <img [src]="frameUrl(f)" alt="" loading="lazy" draggable="false" />
                        </button>
                      }
                    </div>
                  }
                  <div class="pv-body">
                    <!-- the steps, read in full; the one you are on unfolds its tester's note, and its actions when stepped into -->
                    <nav class="pv-steps" data-k="steps">
                      <div class="pv-verdict" [class]="'pv-verdict v-' + (s.result.verdict ?? 'none')">
                        <ng-container *ngTemplateOutlet="state; context: { $implicit: s.result.verdict ?? 'none' }" />
                        <b>{{ s.result.verdict ?? '—' }}</b>
                        <span class="soft">{{ passed(s) }} of {{ s.result.steps.length }} steps passed</span>
                        @if (totalTime(); as t) { <span class="soft" data-k="total" title="The whole run, from the tester's start to its finish">· {{ t }}</span> }
                        <span class="sp"></span>
                        <button type="button" class="ib" data-a="unfold-all" [title]="opened().size ? 'Fold every step' : 'Unfold every step'" (click)="twistAll()"><span class="ci" [class.ci-unfold]="!opened().size" [class.ci-fold]="opened().size"></span></button>
                      </div>
                      @if (runWords(s); as rw) {
                        <div [class]="'pv-run ' + rw.kind" data-k="run-state">
                          <span [class]="'ci ' + rw.icon"></span>
                          <span>{{ rw.text }}</span>
                        </div>
                        @if (changedSteps(s); as ch) {
                          <div class="sd" data-k="steps-diff">
                            @for (l of ch; track $index) { <div [class]="'sd-line ' + (l.t === '+' ? 'add' : 'del')"><span class="sd-sign">{{ l.t === '+' ? '+' : '−' }}</span><span>{{ l.text }}</span></div> }
                          </div>
                        }
                      }
                      @if (backgroundCount(); as k) {
                        <div class="pv-step" data-a="background" (click)="backgroundOpen.set(!backgroundOpen())">
                          <div class="pv-step-head">
                            <span class="pv-twist"><span class="ci" [class.ci-chevron-down]="backgroundOpen()" [class.ci-chevron-right]="!backgroundOpen()"></span></span>
                            <span class="pv-text"><b>Background</b> <span class="soft">· {{ k }} {{ k === 1 ? 'step' : 'steps' }}, before every scenario of the file</span></span>
                          </div>
                        </div>
                      }
                      @for (st of steps(); track st.n) {
                        <div class="pv-step" [class.on]="st.n === spot()?.step" [class.failed]="stepState(st) === 'fail'" [class.unplayed]="stepState(st) === 'not-played'" [attr.data-step]="st.n" (click)="pick(st.n)"
                             [style.display]="st.background && !backgroundOpen() && st.n !== spot()?.step ? 'none' : null" [style.padding-left.px]="st.background ? 18 : null">
                          <div class="pv-step-head">
                            @if (stepLogs().get(st.n)?.rows?.length || st.played?.note) {
                              <button type="button" class="pv-twist" [attr.data-a]="'twist-' + st.n" [title]="isOpen(st) ? 'Fold (↑)' : 'Unfold what the tester did (↓)'" (click)="$event.stopPropagation(); twist(st)">
                                <span class="ci" [class.ci-chevron-down]="isOpen(st)" [class.ci-chevron-right]="!isOpen(st)"></span>
                              </button>
                            } @else { <span class="pv-twist"></span> }
                            @if (stepState(st) === 'pass' || stepState(st) === 'fail') { <ng-container *ngTemplateOutlet="state; context: { $implicit: stepState(st) }" /> }
                            @else { <span class="fv-state"></span> }
                            <span class="mono pv-n">{{ pad(st.n) }}</span>
                            <span class="pv-text">
                              @let sp = split(st.text);
                              @if (sp.mark; as mk) { <span [class]="'ci fv-mark ' + mk.icon" [title]="mk.title"></span> }
                              {{ sp.head }}
                              @if (sp.rows) {
                                <table class="pv-table-data">@for (r of sp.rows; track $index) { <tr>@for (c of r; track $index) { <td>{{ c }}</td> }</tr> }</table>
                              }
                              @if (sp.rest) { <span class="pv-rest">{{ sp.rest }}</span> }
                            </span>
                            @if (stepNotes().get(st.n); as k) { <span class="ex-notes" [title]="k + (k === 1 ? ' note' : ' notes')"><span class="ci ci-comment"></span>{{ k }}</span> }
                          </div>
                          @if (stepLogs().get(st.n); as log) {
                            <fv-step-log [rows]="log.rows" [ms]="log.ms" [open]="isOpen(st)" [current]="null"
                                         (toggled)="twist(st)">
                              @if (st.played?.note; as tn) { <p class="pv-note">{{ tn }}</p> }
                            </fv-step-log>
                          }
                          @if (st.n === spot()?.step) {
                            @if (people().length > 1 && ownerOf(st)) { <div class="pv-who soft">in {{ ownerOf(st) }}'s browser</div> }
                          }
                        </div>
                      }
                    </nav>

                    <div class="pv-stage">
                      <div class="pv-screen" data-k="screen">
                        @if (shot(); as sh) {
                          <div class="pv-shot" [style.aspect-ratio]="ratio()" [style.--r]="ratioNum()" [class.pin-mode]="canEdit()" (click)="pinAt($event)">
                            <img [src]="sh.src" [alt]="sh.what" draggable="false" />
                            @if (sh.box; as b) { <span class="pv-box" [style.left.%]="b.left" [style.top.%]="b.top" [style.width.%]="b.width" [style.height.%]="b.height"></span> }
                            @for (p of pins(); track p.id; let i = $index) {
                              <button type="button" class="pin" [class.on]="p.id === activeNote()" [class.other]="!mine(p)" [attr.data-n]="p.id"
                                      [style.left.%]="p.x" [style.top.%]="p.y" [title]="p.note" (click)="$event.stopPropagation(); openNote(p)">{{ pinNumber(p) }}</button>
                            }
                            @if (draft(); as d) { <span class="pin new on" [style.left.%]="d.x" [style.top.%]="d.y"></span> }
                          </div>
                        } @else {
                          <div class="fv-novideo">No picture of this step: {{ spotStep()?.played?.status === 'not-played' ? 'it was not played' : 'its browser left no trace or frame' }}.</div>
                        }
                      </div>
                      <div class="pv-caption">
                        <span class="soft">{{ shot()?.what ?? '' }}</span>
                        <span class="sp"></span>
                        @if (canEdit() && shot()) { <span class="soft">click the picture to pin a note there</span> }
                      </div>
                      <!-- requests and console of this step (or the whole run), folded until asked for -->
                      <div class="pv-drawer" [class.open]="drawer() !== 'none'">
                        <div class="pv-drawer-bar">
                          <button type="button" [class]="'pv-tab' + (drawer() === 'network' ? ' on' : '')" data-a="network" (click)="toggleDrawer('network')">
                            <span class="ci" [class.ci-chevron-right]="drawer() !== 'network'" [class.ci-chevron-down]="drawer() === 'network'"></span> Network <span class="pv-count">{{ requests().length }}</span>
                            @if (failedRequests()) { <span class="pv-count bad">{{ failedRequests() }} failed</span> }
                          </button>
                          <button type="button" [class]="'pv-tab' + (drawer() === 'console' ? ' on' : '')" data-a="console" (click)="toggleDrawer('console')">
                            <span class="ci" [class.ci-chevron-right]="drawer() !== 'console'" [class.ci-chevron-down]="drawer() === 'console'"></span> Console <span class="pv-count">{{ logs().length }}</span>
                            @if (errorLogs()) { <span class="pv-count bad">{{ errorLogs() }} errors</span> }
                          </button>
                          <span class="sp"></span>
                          <label class="pv-scope soft"><input type="checkbox" [checked]="wholeRun()" (change)="wholeRun.set(!wholeRun())" data-a="whole-run" /> whole run</label>
                        </div>
                        @if (drawer() === 'network') {
                          <div class="pv-table" data-k="network-list">
                            @for (r of requests(); track $index) {
                              <div class="pv-row" [class.bad]="r.failed || r.status >= 400">
                                <span class="mono pv-c-m">{{ r.method }}</span>
                                <span class="mono pv-c-s">{{ r.failed ? '✗' : r.status }}</span>
                                <span class="pv-c-u" [title]="r.url + (r.failed ? '\n' + r.failed : '')"><span class="soft">{{ host(r.url) }}</span>{{ pathOf(r.url) }}</span>
                                <span class="soft pv-c-t">{{ r.type }}</span>
                                <span class="soft mono pv-c-z">{{ size(r.size) }}</span>
                                <span class="soft mono pv-c-z">{{ r.ms }} ms</span>
                              </div>
                            } @empty { <p class="soft pv-none">No requests {{ wholeRun() ? 'in this trace' : 'during this ' + (inside() ? 'action' : 'step') }}.</p> }
                          </div>
                        }
                        @if (drawer() === 'console') {
                          <div class="pv-table" data-k="console-list">
                            @for (c of logs(); track $index) {
                              <div class="pv-row" [class.bad]="c.type === 'error'" [class.warn]="c.type === 'warning'">
                                <span class="mono pv-c-m">{{ c.type }}</span>
                                <span class="pv-c-u pv-wrap">{{ c.text }}</span>
                              </div>
                            } @empty { <p class="soft pv-none">Nothing in the console {{ wholeRun() ? 'in this trace' : 'during this ' + (inside() ? 'action' : 'step') }}.</p> }
                          </div>
                        }
                      </div>
                    </div>
                  </div>
                }
              } @else {
                <div class="fv-empty"><p>Choose a scenario.</p></div>
              } }
            </section>
          </main>

          @if (notesOpen()) {
            <div class="vsc-sash" (pointerdown)="drag($event, 'right')"></div>
            <aside class="vsc-side vsc-notes">
              <div class="sb-title"><span>Notes</span><span class="sb-count">{{ scenarioNotes().length }}</span><span class="sp"></span>
                <button type="button" class="ib" data-a="export" [disabled]="!noteCounts().accepted && !noteCounts().open"
                        [title]="(noteCounts().accepted ? 'Copy the ' + noteCounts().accepted + ' accepted notes of every scenario as a brief for whoever fixes them' : 'Copy the ' + noteCounts().open + ' open notes as a brief (none is accepted yet)') + (tag() ? ': only those of the scenarios tagged @' + tag() : '')" (click)="exportNotes()">
                  <span class="ci" [class.ci-export]="!exported()" [class.ci-check]="exported()"></span>
                </button>
              </div>
              @if (notesError(); as e) { <p class="vsc-error">{{ e }}</p> }
              <div class="cn-list">
                @if (composing()) {
                  <div class="cn-new" data-k="new-note">
                    <div class="cn-new-head">
                      <span class="ci ci-comment-draft"></span><span class="cn-new-title">New note</span><span class="sp"></span>
                      <button type="button" class="ib" title="Cancel (Esc)" (click)="cancelNote()"><span class="ci ci-close"></span></button>
                    </div>
                    <div class="cn-where">
                      @if (spot(); as sp) { <span class="mono">Step {{ pad(sp.step) }}</span> <span class="soft fv-line">{{ stepText(sp.step) }}</span> }
                      @else { <span>The scenario as a whole</span> }
                    </div>
                    @if (currentAction(); as a) { <div class="fv-action"><span class="ci ci-list-ordered"></span> {{ (spot()?.action ?? 0) + 1 }}. {{ a.title }}</div> }
                    @if (drawer() !== 'none') { <div class="fv-action"><span class="ci ci-list-ordered"></span> with {{ drawer() === 'network' ? 'Network' : 'Console' }} open{{ wholeRun() ? ' (whole run)' : '' }}</div> }
                    <p class="soft fv-hint">@if (draft()) { Pinned where you clicked; click the picture again to move it. } @else { Click the picture to pin it to a point. }</p>
                    <div class="nt-row" data-k="new-target"><span class="soft">What is wrong:</span>
                      @for (t of targets; track t.k) { <button type="button" [class]="'nt-chip' + (newTarget() === t.k ? ' on' : '')" [attr.data-target]="t.k" [title]="t.title" (click)="pickNewTarget(t.k)">{{ t.label }}</button> }
                    </div>
                    <rv-note-form (save)="add($event)" (cancel)="cancelNote()" />
                  </div>
                }
                @for (n of scenarioNotes(); track n.id) {
                  <div class="n" [class.on]="n.id === activeNote()" [attr.data-n]="n.id" (click)="openNote(n)">
                    <div class="who">
                      <span class="mono">{{ n.step !== null ? 'Step ' + pad(n.step) : 'Scenario' }}</span>
                      @if (n.x != null) { <span class="ci ci-pin soft" title="pinned to a point of the picture"></span> }
                      @if (n.person && people().length > 1) { <span class="fv-who">{{ n.person }}</span> }
                      <span class="sp"></span>
                      @if (!mine(n)) { <span class="by">{{ n.reviewer }}</span> }
                      @if (mine(n) && editing() !== n.id) {
                        <button type="button" class="ib" title="Edit" data-a="edit" (click)="$event.stopPropagation(); editing.set(n.id)"><span class="ci ci-edit"></span></button>
                        <button type="button" class="ib" title="Remove" data-a="del" (click)="remove($event, n)"><span class="ci ci-trash"></span></button>
                      }
                    </div>
                    @if (n.step_text) { <div class="cn-snip fv-line" [title]="n.step_text">{{ n.step_text }}</div> }
                    @if (n.action) { <div class="fv-action" [title]="n.action"><span class="ci ci-list-ordered"></span> @if (n.ordinal) {{{ n.ordinal }}. }{{ n.action }}</div> }
                    @if (n.panel) { <div class="fv-action soft">with {{ n.panel.startsWith('network') ? 'Network' : 'Console' }} open{{ n.panel.endsWith(':all') ? ' (whole run)' : '' }}</div> }
                    @if (editing() === n.id) {
                      <rv-note-form [text]="n.note" (click)="$event.stopPropagation()" (save)="saveEdit(n, $event)" (cancel)="editing.set(null)" />
                    } @else {
                      <p class="cn-text">{{ n.note }}</p>
                    }
                    @if (n.picture && (noteState(n) === 'verify' || noteStale(n))) {
                      <a class="nt-pic" [href]="'/api/features/notes/picture?id=' + n.id" target="_blank" rel="noopener" (click)="$event.stopPropagation()" title="The picture this note was written on">
                        <img [src]="'/api/features/notes/picture?id=' + n.id" alt="" loading="lazy" /><span class="soft">as it was when written</span></a>
                    }
                    <div class="nt-row" (click)="$event.stopPropagation()">
                      @for (t of targets; track t.k) {
                        <button type="button" [class]="'nt-chip' + (n.target === t.k ? ' on' : '')" [disabled]="!mine(n)" [attr.data-target]="t.k" [title]="t.title" (click)="setTarget(n, t.k)">{{ t.label }}</button>
                      }
                      <span class="sp"></span>
                      <span [class]="'nt-state s-' + noteState(n)" [attr.data-state]="noteState(n)" [title]="stateTitle(n)">{{ noteState(n) === 'verify' ? 'to verify' : noteState(n) }}</span>
                    </div>
                    @if (mine(n)) {
                      <div class="nt-row nt-acts" (click)="$event.stopPropagation()">
                        @switch (noteState(n)) {
                          @case ('open') {
                            <button type="button" class="nt-act go" data-a="accept" title="To be fixed: it goes into the brief" (click)="setState(n, 'accepted')"><span class="ci ci-check"></span> Accept</button>
                            <button type="button" class="nt-act" data-a="reject" title="Not to be fixed" (click)="setState(n, 'rejected')"><span class="ci ci-close"></span> Reject</button>
                          }
                          @case ('accepted') {
                            <button type="button" class="nt-act" data-a="reopen" (click)="setState(n, 'open')">Reopen</button>
                            <button type="button" class="nt-act" data-a="close" title="Fixed, and seen to be" (click)="setState(n, 'closed')">Close</button>
                          }
                          @case ('verify') {
                            <button type="button" class="nt-act go" data-a="close" title="The new run shows it fixed" (click)="setState(n, 'closed')"><span class="ci ci-check"></span> Fixed: close</button>
                            <button type="button" class="nt-act" data-a="still" title="The new run shows it still: it stays accepted, from now" (click)="setState(n, 'accepted')">Still there</button>
                          }
                          @default { <button type="button" class="nt-act" data-a="reopen" (click)="setState(n, 'open')">Reopen</button> }
                        }
                      </div>
                    }
                  </div>
                } @empty {
                  @if (!composing()) {
                    <p class="cn-empty">No notes on this scenario yet. Click a step's picture to pin one to that point; clicking a note brings you back there.</p>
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
          <span class="vsc-si" title="to play: no run of their steps as they are, or asked to be played again"><span class="ci ci-circle-large-outline"></span> {{ totals().none }}</span>
          <span class="sp"></span>
          <span class="vsc-si soft" title="keys">← → step · ↓ unfold · ↑ fold · Space play · T film</span>
          @if (info()!.url) { <span class="vsc-si" title="where the scenarios are played">{{ info()!.url }}</span> }
          <span class="vsc-si" data-k="note-counts" [title]="'Notes on the scenarios: ' + noteCounts().open + ' open, ' + noteCounts().accepted + ' accepted, ' + noteCounts().verify + ' to verify, ' + noteCounts().done + ' closed or rejected'"><span class="ci ci-comment"></span> {{ noteCounts().open }} open · {{ noteCounts().accepted }} accepted · {{ noteCounts().verify }} to verify</span>
          <span class="vsc-si" [title]="'Where the runs are kept (' + info()!.runs.store + ')'"><span class="ci ci-archive"></span> {{ info()!.runs.where }}</span>
          @if (config(); as c) {
            <span class="vsc-si"><span class="ci ci-account"></span> {{ c.reviewer }}</span>
            <span class="vsc-si"><span class="ci ci-database"></span> {{ c.notes === 'supabase' ? 'Supabase' : (c.notesFile || 'notes.json') }}</span>
          }
        </footer>
      }
    </div>
  `,
})
export class FeaturesPage implements OnDestroy {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly views = inject(Views);
  private readonly title = inject(Title);

  protected readonly info = signal<FeaturesInfo | null>(null);
  protected readonly config = signal<Config | null>(null);
  protected readonly error = signal<string | null>(null);
  /** Why the last Run did not start, next to the button. */
  protected readonly runError = signal<string | null>(null);
  protected readonly theme = signal<'dark' | 'light'>(kept(THEME) === 'light' ? 'light' : 'dark');
  /** The scenarios' tree: folded by default, the player takes the room; the activity bar opens it. */
  protected readonly explorerOpen = signal(kept(EXPLORER) !== 'no');
  protected readonly notesOpen = signal(kept(NOTES_OPEN) === 'yes');
  protected readonly timelineOpen = signal(kept(TIMELINE) === 'yes');
  private readonly widths = (() => { try { return JSON.parse(kept(WIDTHS) ?? '{}'); } catch { return {}; } })();
  protected readonly left = signal<number>(this.widths.left ?? 300);
  protected readonly right = signal<number>(this.widths.right ?? 320);
  protected readonly closed = signal<ReadonlySet<string>>(new Set());

  // ---- what is listed, a file whole, the last sync ----
  /** Only some scenarios listed: the ones to play, the ones played in the last 24 hours, or the ones with open notes. */
  protected readonly filter = signal<'' | 'play' | 'today' | 'notes'>((kept(FILTER) ?? '') as '' | 'play' | 'today' | 'notes');
  protected setFilter(f: 'play' | 'today' | 'notes') { const next = this.filter() === f ? '' : f; this.filter.set(next); keep(FILTER, next); }
  private readonly dayAgo = signal(Date.now() - 86400000);
  private playedToday = (s: Scenario) => !!s.result && Date.parse(s.result.finished ?? s.result.taken) > this.dayAgo();
  private readonly openNotes = computed(() => { const m = new Set<string>(); for (const n of this.notes()) { const st = this.noteState(n); if (st !== 'closed' && st !== 'rejected') m.add(n.scenario); } return m; });
  /** The tag the list is narrowed to ("PROJ-12", "PROJ-*"), as typed; Run all and the notes' brief then mean its scenarios. */
  protected readonly tag = signal((kept(TAG) ?? '').trim());
  protected setTag(t: string) { const next = t.trim().replace(/^@/, ''); this.tag.set(next); keep(TAG, next); }
  private readonly tagIs = computed(() => {
    const t = this.tag();
    if (!t) return null;
    const re = new RegExp('^' + t.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
    return (x: string) => re.test(x);
  });
  protected isTag = (t: string) => !!this.tagIs()?.(t);
  private hasTag = (s: Scenario) => { const is = this.tagIs(); return !is || s.tags.some(is); };
  protected readonly allTags = computed(() => [...new Set((this.info()?.scenarios ?? []).flatMap((s) => s.tags))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  /** The scenarios Run all means: those of the tag, or all. */
  protected readonly tagged = computed(() => (this.info()?.scenarios ?? []).filter((s) => this.hasTag(s)));
  protected allOrTag = () => (this.tag() ? { path: '', tag: this.tag() } : { path: '' });
  private listed = (s: Scenario) => { const f = this.filter(); return this.hasTag(s) && (!f || (f === 'play' ? this.toPlay(s) : f === 'today' ? this.playedToday(s) : this.openNotes().has(s.id))); };
  protected readonly counts = computed(() => {
    const all = this.tagged();
    return { play: all.filter((s) => this.toPlay(s)).length, today: all.filter((s) => this.playedToday(s)).length, notes: all.filter((s) => this.openNotes().has(s.id)).length };
  });
  protected readonly logOpen = signal(kept(LOG_OPEN) !== 'no');
  protected readonly orphansOpen = signal(false);
  /** The feature file shown whole in place of the player. */
  protected readonly diffFile = signal<string | null>(new URLSearchParams(location.search).get('file'));
  private readonly fileText = signal<{ file: string; lines: string[] } | null>(null);
  private diffLine: number | null = null;
  protected readonly targets = TARGETS;
  protected readonly newTarget = signal<NoteTarget | null>(null);
  protected readonly exported = signal(false);
  protected short = (sha: string | null | undefined) => (sha ?? '').slice(0, 8);
  protected gitTitle = (g: string) => GIT_TITLE[g] ?? '';
  protected day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  protected toggleLog() { const on = !this.logOpen(); this.logOpen.set(on); keep(LOG_OPEN, on ? 'yes' : 'no'); }
  protected nameOf = (id: string) => this.info()?.scenarios.find((s) => s.id === id)?.name ?? id;
  /** A scenario the sync's report names, by its file and its name. */
  protected goNamed(file: string, name: string) {
    const s = this.info()?.scenarios.find((x) => x.name === name && (file.endsWith(x.file) || x.file.endsWith(file))) ?? this.info()?.scenarios.find((x) => x.name === name);
    if (s) this.go(s.id);
  }
  protected openDiff(file: string, line: number | null = null) {
    this.diffLine = line;
    if (this.diffFile() !== file) this.fileText.set(null);
    this.diffFile.set(file);
    void this.loadDiff();
  }
  protected closeDiff() { this.diffFile.set(null); this.fileText.set(null); }
  private async loadDiff() {
    const file = this.diffFile();
    if (!file) return;
    try {
      const d = await this.api.getFeatureFile(file);
      if (this.diffFile() !== file) return;
      this.fileText.set(d);
      if (this.diffLine !== null) { const line = this.diffLine; this.diffLine = null; setTimeout(() => document.querySelector(`.df-line[data-line="${line}"]`)?.scrollIntoView({ block: 'start' })); }
    } catch { if (this.diffFile() === file) this.closeDiff(); }
  }
  /** The file's lines, numbered; the lines that start a scenario are headings and carry the scenario. */
  protected readonly fileLines = computed(() => {
    const f = this.fileText();
    if (!f) return null;
    const at = new Map((this.info()?.scenarios ?? []).filter((s) => s.file === f.file).map((s) => [s.line, s]));
    return f.lines.map((text, i) => ({ text, b: i + 1, head: /^\s*(Feature|Rule|Background|Scenario|Scenario Outline|Example):/.test(text), scenario: at.get(i + 1) ?? null }));
  });
  protected readonly fileSum = computed(() => {
    const here = (this.info()?.scenarios ?? []).filter((s) => s.file === this.diffFile());
    return { all: here.length, added: here.filter((s) => s.status.state === 'new').length, changed: here.filter((s) => s.status.state === 'changed').length, play: here.filter((s) => this.toPlay(s)).length };
  });
  /** The steps that differ between the run shown and the scenario as it is: the ones gone and the new ones. */
  protected changedSteps = (s: Scenario) => { const d = (s.status.diff ?? []).filter((l) => l.t !== ' '); return d.length ? d : null; };
  /** What the run shown is a run of, when that is not plainly "these steps, now". */
  protected runWords = (s: Scenario): { kind: string; icon: string; text: string } | null => {
    if (s.status.state === 'changed') return { kind: 'warn', icon: 'ci-sync', text: 'Out of sync: this is its last run, of the steps as they were then.' };
    if (s.status.replay) return { kind: 'warn', icon: 'ci-debug-restart', text: 'A sync asked for this to be played again: its steps hold, the code behind them changed.' };
    return null;
  };

  // ---- the player ----
  /** Each person's trace of the open scenario, as /api/features/trace gives it. */
  protected readonly traces = signal<Record<string, TraceModel>>({});
  protected readonly spot = signal<Spot | null>(null);
  protected readonly inside = signal(false);
  /** The person whose browser is shown when the step itself does not say (it has no group in any trace). */
  private readonly chosen = signal('');
  /** A moment picked on the film: its frame is shown until the next move. */
  protected readonly calls = signal<CallsModel | null>(null);
  /** An out-of-date result is shown only when asked for. */
  protected readonly lastRun = signal(false);
  /** The steps unfolded by hand: they stay so while you go from step to step. */
  protected readonly opened = signal<ReadonlySet<number>>(new Set());
  protected readonly seek = signal<number | null>(null);
  protected readonly playing = signal(false);
  /** The Run button's chevron menu: Run headed. */
  protected readonly runMenu = signal(false);
  /** The menu of the list's Run all button: headed. */
  protected readonly allMenu = signal(false);
  private playTimer: ReturnType<typeof setInterval> | null = null;
  protected readonly drawer = signal<'none' | 'network' | 'console'>('none');
  protected readonly wholeRun = signal(false);
  protected readonly copied = signal(false);
  private wanted: { person: string | null; step: number; action: number | null } | null = null;

  // ---- notes ----
  protected readonly notes = signal<FeatureNote[]>([]);
  protected readonly notesError = signal<string | null>(null);
  private readonly notesReadable = signal(false);
  protected readonly canEdit = computed(() => this.notesReadable() && !!this.config());
  protected mine = (n: FeatureNote) => this.canEdit() && n.reviewer === this.config()?.reviewer;
  protected readonly composing = signal(false);
  protected readonly draft = signal<{ x: number; y: number } | null>(null);
  protected readonly editing = signal<string | null>(null);
  protected readonly activeNote = signal<string | null>(null);
  protected readonly scenarioNotes = computed(() => {
    const id = this.scenario()?.id;
    return this.notes().filter((n) => n.scenario === id)
      .sort((a, b) => (a.step ?? 0) - (b.step ?? 0) || (a.ordinal ?? 0) - (b.ordinal ?? 0) || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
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
  private readonly reread = () => void this.load();

  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url), startWith(this.router.url)), { initialValue: this.router.url });
  private readonly path = computed(() => {
    const tree = this.router.parseUrl(this.url());
    return this.views.own('features', tree.root.children['primary']?.segments.map((s) => s.path) ?? []).join('/');
  });
  protected readonly scenario = computed(() => this.info()?.scenarios.find((s) => s.id === this.path()) ?? null);
  /** Which run is shown: the scenario and when its result was left. */
  private readonly shownRun = computed(() => { const s = this.scenario(); return s ? `${s.id} ${s.result?.key ?? ''} ${s.result?.taken ?? ''}` : ''; });
  protected readonly feature = computed(() => this.scenario()?.feature ?? (this.info()?.scenarios.some((s) => s.feature === this.path()) ? this.path() : null));

  /** Folders, feature files and, under each file, its scenarios: as VS Code's Testing view lists tests. A chain
   *  of folders with nothing else in them is one row ("apps/web/content/pages"), as VS Code's compact folders. */
  protected readonly tree = computed<TreeRow[]>(() => {
    const info = this.info();
    if (!info) return [];
    interface Dir { name: string; path: string; dirs: Map<string, Dir>; files: string[] }
    const root: Dir = { name: '', path: '', dirs: new Map(), files: [] };
    const listed = info.scenarios.filter((x) => this.listed(x));
    const filtering = !!this.filter() || !!this.tag();
    for (const file of info.files) {
      if (filtering && !listed.some((x) => x.file === file)) continue;
      const parts = file.split('/');
      let at = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const path = parts.slice(0, i + 1).join('/');
        if (!at.dirs.has(parts[i])) at.dirs.set(parts[i], { name: parts[i], path, dirs: new Map(), files: [] });
        at = at.dirs.get(parts[i])!;
      }
      at.files.push(file);
    }
    const rows: TreeRow[] = [];
    const closed = this.closed();
    const of = (prefix: string) => info.scenarios.filter((s) => s.file === prefix || s.file.startsWith(prefix + '/'));
    const walk = (dir: Dir, depth: number) => {
      for (const d of [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        let cur = d, label = d.name;
        while (!cur.files.length && cur.dirs.size === 1) { cur = [...cur.dirs.values()][0]; label += '/' + cur.name; }
        const open = !closed.has(cur.path);
        rows.push({ kind: 'dir', key: 'd:' + cur.path, path: cur.path, label, depth, open, state: this.stateOfAll(of(cur.path)), tally: this.tallyOf(of(cur.path)) });
        if (open) walk(cur, depth + 1);
      }
      for (const file of dir.files) {
        const scenarios = info.scenarios.filter((s) => s.file === file);
        const open = !closed.has(file);
        rows.push({ kind: 'file', key: 'f:' + file, path: file, label: file.split('/').at(-1)!, depth, open, feature: scenarios[0]?.feature ?? file.slice(0, -'.feature'.length), state: this.stateOfAll(scenarios), tally: this.tallyOf(scenarios) });
        if (open) for (const s of scenarios) {
          if (filtering && !this.listed(s)) continue;
          rows.push({ kind: 'scenario', key: 's:' + s.id, path: s.id, label: s.name, depth: depth + 1, state: this.stateOf(s), scenario: s, git: s.status.state === 'new' ? 'A' : s.status.state === 'changed' ? 'M' : null, dim: s.status.state === 'changed' });
        }
      }
    };
    walk(root, 0);
    return rows;
  });

  /** The people who played, in the order the tester named them (who acts first comes first). */
  protected readonly people = computed(() => {
    const r = this.scenario()?.result;
    if (!r) return [];
    const order = r.steps.map((x) => x.person ?? '');
    const rank = (p: string) => { const i = order.indexOf(p); return i < 0 ? 999 : i; };
    return r.traceFiles.map((f) => f.replace(/\.zip$/, '')).sort((a, b) => rank(a) - rank(b));
  });
  protected readonly steps = computed<Step[]>(() => {
    const s = this.scenario();
    if (!s) return [];
    const played = new Map((s.result?.steps ?? []).map((p) => [Number(p.n), p]));
    return s.steps.map((st) => ({ n: st.n, text: st.text, background: st.background, played: played.get(st.n) ?? null }));
  });
  /** The Background's steps are folded under one row until it is opened. */
  protected readonly backgroundOpen = signal(false);
  protected readonly backgroundCount = computed(() => this.steps().filter((st) => st.background).length);
  protected readonly spotStep = computed(() => { const sp = this.spot(); return sp ? this.steps().find((s) => s.n === sp.step) ?? null : null; });

  /** Whose browser a step happened in: the tester's word, else the trace with the most of it (a browser started again leaves more than one). */
  protected ownerOf = (st: Step | null): string => {
    if (!st) return '';
    const people = this.people(), traces = this.traces();
    const did = (p: string) => traces[p]?.steps.find((g) => g.n === st.n)?.actions.length ?? -1;
    const said = st.played?.person && people.includes(st.played.person) ? st.played.person : '';
    if (said && did(said) > 0) return said;
    const most = people.reduce((best, p) => (did(p) > did(best) ? p : best), said || (people[0] ?? ''));
    return did(most) >= 0 ? most : said;
  };
  /** The browser shown now: the step's own, or the one picked. */
  protected readonly personOf = computed(() => this.ownerOf(this.spotStep()) || this.chosen() || this.people()[0] || '');
  protected readonly trace = computed(() => this.traces()[this.personOf()] ?? null);
  protected readonly group = computed<TraceStep | null>(() => { const sp = this.spot(); return sp ? this.trace()?.steps.find((g) => g.n === sp.step) ?? null : null; });
  protected readonly actions = computed<TraceAction[]>(() => this.group()?.actions ?? []);
  protected readonly currentAction = computed(() => { const sp = this.spot(); return this.inside() && sp?.action != null ? this.actions()[sp.action] ?? null : null; });
  protected readonly ratio = computed(() => { const v = this.trace()?.viewport; return v ? `${v.width} / ${v.height}` : '16 / 9'; });
  protected readonly ratioNum = computed(() => { const v = this.trace()?.viewport; return v ? v.width / v.height : 16 / 9; });
  protected readonly traceZip = computed(() => {
    const s = this.scenario(), p = this.personOf();
    if (!s?.result || !p || !s.result.traceFiles.includes(`${p}.zip`)) return null;
    return `/trace/index.html?trace=${encodeURIComponent(location.origin + url(s.result.key, `trace/${p}.zip`) + `?v=${encodeURIComponent(s.result.taken)}`)}`;
  });

  /** The picture of the spot: a moment of the film when one was picked; an action's frame just after it, with
   *  what it acted on outlined; a step's own frame (the tester's), else the film's last frame of the step. */
  protected readonly shot = computed<Shot | null>(() => {
    const s = this.scenario(), t = this.trace(), sp = this.spot(), st = this.spotStep();
    if (!s || !sp) return null;
    const seek = this.seek();
    if (seek !== null && t) { const f = this.frameNear(t, seek, 'before'); if (f) return { src: this.frameUrl(f), box: null, what: `The film at ${this.clock(f.t)}` }; }
    const a = this.currentAction();
    if (a && t) {
      const f = this.frameNear(t, a.end, 'after');
      const v = t.viewport;
      const box = a.box && v ? { left: (a.box.x / v.width) * 100, top: (a.box.y / v.height) * 100, width: (a.box.width / v.width) * 100, height: (a.box.height / v.height) * 100 } : null;
      if (f) return { src: this.frameUrl(f), box, what: `Just after action ${sp.action! + 1}: ${a.title}` };
    }
    if (st?.played?.frame && s.result) return { src: url(s.result.key, st.played.frame) + `?v=${encodeURIComponent(s.result?.taken ?? '')}`, box: null, what: `The frame the tester took at step ${this.pad(st.n)}` };
    const g = this.group();
    if (g && t) { const f = this.frameNear(t, g.end, 'before'); if (f) return { src: this.frameUrl(f), box: null, what: `The film at the end of step ${this.pad(sp.step)}` }; }
    return null;
  });
  /** The notes pinned to what is shown: this step, and this action when stepped into one. */
  protected readonly pins = computed(() => {
    const sp = this.spot();
    if (!sp || this.seek() !== null) return [];
    const ord = this.inside() && sp.action !== null ? sp.action + 1 : null;
    return this.scenarioNotes().filter((n) => n.step === sp.step && n.x != null && n.y != null && (!n.person || n.person === this.personOf())) as (FeatureNote & { x: number; y: number })[];
  });
  protected pinNumber = (n: FeatureNote) => this.scenarioNotes().indexOf(n) + 1;

  // the film strip: as many frames as fit, spread over the run
  protected readonly filmstrip = computed<TraceFrame[]>(() => {
    const f = this.trace()?.frames ?? [];
    const want = 40;
    if (f.length <= want) return f;
    const out: TraceFrame[] = [];
    for (let i = 0; i < want; i++) out.push(f[Math.round((i * (f.length - 1)) / (want - 1))]);
    return out;
  });
  protected readonly filmAt = computed(() => {
    const t = this.seek() ?? this.currentAction()?.end ?? this.group()?.end ?? null;
    if (t === null) return null;
    let best: TraceFrame | null = null;
    for (const f of this.filmstrip()) if (f.t <= t) best = f;
    return best ?? this.filmstrip()[0] ?? null;
  });

  // the requests and the console of the spot (its step, or its action), or of the whole run
  private readonly window = computed<[number, number] | null>(() => {
    if (this.wholeRun()) return null;
    const a = this.currentAction(), g = this.group();
    if (a) return [a.start, a.end + 500];
    return g ? [g.start, g.end] : [-1, -1];
  });
  private within = (t: number | null) => { const w = this.window(); return !w || (t !== null && t >= w[0] && t <= w[1]); };
  protected readonly requests = computed(() => (this.trace()?.network ?? []).filter((r) => this.within(r.t)));
  protected readonly failedRequests = computed(() => this.requests().filter((r) => r.failed || r.status >= 400).length);
  protected readonly logs = computed(() => (this.trace()?.console ?? []).filter((c) => this.within(c.t)));
  protected readonly errorLogs = computed(() => this.logs().filter((c) => c.type === 'error').length);

  protected readonly facts = computed(() => {
    const i = this.info();
    if (!i) return [];
    return (['env', 'task', 'agent', 'model'] as const).map((k) => ({ k, v: i.facts[k] }))
      .filter((x): x is { k: typeof x.k; v: string } => !!x.v && !((x.k === 'env' || x.k === 'task') && i.run.includes(x.v)));
  });
  protected readonly totals = computed(() => {
    const all = this.info()?.scenarios ?? [];
    return {
      pass: all.filter((s) => this.validResult(s)?.verdict === 'pass').length,
      fail: all.filter((s) => { const r = this.validResult(s); return r && r.verdict !== 'pass'; }).length,
      none: all.filter((s) => this.toPlay(s)).length,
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
    // a scenario opened (or played again): its people's traces, and the spot from the address or the first step
    // (not at each reading of the report: what you unfolded stays)
    effect(() => {
      this.shownRun();
      untracked(() => {
        const s = this.scenario();
        const taken = s?.result?.taken;
        this.stop();
        this.traces.set({});
        this.calls.set(null);
        this.opened.set(new Set());
        this.unfoldedFrom.clear();
        this.lastRun.set(false);
        this.seek.set(null);
        this.composing.set(false); this.draft.set(null); this.activeNote.set(null);
        if (!s) { this.spot.set(null); return; }
        const q = this.router.parseUrl(this.router.url).queryParams;
        const step = Number(q['step']), action = Number(q['action']);
        this.wanted = Number.isInteger(step) && step > 0 ? { person: q['person'] ?? null, step, action: Number.isInteger(action) && action > 0 ? action - 1 : null } : null;
        if (!this.wanted || !this.steps().some((st) => st.n === step)) this.wanted = null;
        if (this.wanted) this.wanted.action = null;   // a step is the smallest place: its actions are listed, not walked
        this.inside.set(false);
        const shown = s.result?.steps.find((x) => x.frame)?.n ?? s.steps[0]?.n;
        this.spot.set(this.wanted ? { step: this.wanted.step, action: this.wanted.action } : s.steps.length ? { step: s.steps.some((x) => x.n === shown) ? shown! : s.steps[0].n, action: null } : null);
        if (this.wanted?.person) this.chosen.set(this.wanted.person);
        void this.loadTraces(s, taken);
      });
    });
    // the address follows the spot, so a link to the page is a link to it
    effect(() => {
      const s = this.scenario(), sp = this.spot(), p = this.personOf(), inside = this.inside();
      this.diffFile();
      if (!s || !sp) return;
      untracked(() => {
        const query: Record<string, string> = { step: String(sp.step) };
        const df = this.diffFile();
        if (df) query['file'] = df;
        if (this.people().length > 1 && p) query['person'] = p;
        if (inside && sp.action !== null) query['action'] = String(sp.action + 1);
        const tree = this.router.createUrlTree(this.views.commands('features', ...s.id.split('/')), { queryParams: query });
        if (this.router.serializeUrl(tree) !== this.router.url) void this.router.navigateByUrl(tree, { replaceUrl: true });
      });
    });
    // the step (and action) you are on stays in view in the list
    effect(() => {
      const sp = this.spot(); this.inside();
      if (!sp) return;
      setTimeout(() => {
        const el = document.querySelector(sp.action !== null && this.inside() ? '.pv-actions li.on' : '.pv-step.on');
        el?.scrollIntoView({ block: 'nearest' });
      });
    });
    window.addEventListener('keydown', this.keys);
    window.addEventListener('pointerdown', this.closeRunMenu);
    // the report is read again when the page comes back into view: what was played meanwhile shows up
    window.addEventListener('focus', this.reread);
  }

  /** Reads the report again every 2 s while the page is in view: an edited feature file, or a run, shows up at once. */
  private readonly poll = setInterval(() => { if (document.visibilityState === 'visible') void this.load(); }, 2000);

  ngOnDestroy() {
    window.removeEventListener('keydown', this.keys);
    window.removeEventListener('pointerdown', this.closeRunMenu);
    window.removeEventListener('focus', this.reread);
    clearInterval(this.poll);
    this.stop();
  }

  private async loadTraces(s: Scenario, taken: string | undefined) {
    const people = this.people();
    const got: Record<string, TraceModel> = {};
    const [calls] = await Promise.all([
      s.result ? this.api.getCalls(s.result.key).catch(() => null) : null,
      ...people.map(async (p) => { try { got[p] = await this.api.getTrace(s.result!.key, p); } catch { /* no trace: the step frames still show */ } }),
    ]);
    if (this.scenario()?.id !== s.id || this.scenario()?.result?.taken !== taken) return;
    this.traces.set(got);
    this.calls.set(calls);
  }

  private readonly keys = (e: KeyboardEvent) => {
    if (e.altKey && e.metaKey && e.code === 'KeyB') { e.preventDefault(); this.toggleNotes(); return; }
    const el = e.target as HTMLElement | null;
    if (el?.matches?.('textarea, input:not([type=checkbox]), select') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); this.next(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); this.prev(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); this.down(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); const st = this.spotStep(); if (st && this.isOpen(st)) this.twist(st); else this.prev(); }
    else if (e.key === 'Escape') { if (this.diffFile()) this.closeDiff(); else if (this.runMenu()) this.runMenu.set(false); else if (this.composing()) this.cancelNote(); else if (this.inside()) this.stepOut(); }
    else if (e.key === ' ') { e.preventDefault(); this.togglePlay(); }
    else if (e.key === 't' || e.key === 'T') this.toggleTimeline();
  };

  private async load() {
    try {
      const [config, info] = await Promise.all([this.api.getConfig(), this.api.getFeatures()]);
      this.dayAgo.set(Date.now() - 86400000);
      if (this.diffFile()) void this.loadDiff();
      try { this.notes.set(await this.api.listFeatureNotes()); this.notesReadable.set(true); this.notesError.set(null); }
      catch (e) { this.notesError.set(`The notes cannot be read: ${(e as Error).message}`); }
      this.config.set(config);
      this.info.set(info);
      this.error.set(null);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  /** A press outside the Run button and its menu closes the menu. */
  private readonly closeRunMenu = (e: PointerEvent) => { if (!(e.target as Element).closest('.fv-run-split')) { this.runMenu.set(false); this.allMenu.set(false); } };

  /** Plays the scenario through the server, headed: its browser in a window; the 2 s reading shows it playing, then its result. */
  protected run(s: Scenario, headed = false) { return this.runSet({ id: s.id }, 1, headed); }

  /** The runner plays one scenario, or every scenario of a feature file or a folder ('' is all). More than a few is asked about first: each takes an agent some minutes. */
  protected async runSet(which: { id?: string; path?: string; tag?: string }, count: number, headed = false) {
    this.runMenu.set(false);
    this.allMenu.set(false);
    this.runError.set(null);
    if (!count) return;
    if (count > 3 && !window.confirm(`Play ${count} scenarios${headed ? ', headed' : ''}? Each takes an agent a few minutes.`)) return;
    try { await this.api.play(which, headed); } catch (e) { this.runError.set((e as Error).message); window.alert('Run could not start: ' + (e as Error).message); return; }
    await this.load();
  }
  /** A step while its scenario is played: judged (pass, fail, not-played), the one the agent is on, or not reached yet (''). */
  protected liveState(s: Scenario, n: number): 'pass' | 'fail' | 'not-played' | 'playing' | '' {
    if (!s.playing) return '';
    const judged = s.progress?.steps.find((p) => p.n === n);
    return judged ? judged.status : s.progress?.current === n ? 'playing' : '';
  }
  /** The scenarios of a feature file, or of every file under a folder. */
  protected idsUnder(path: string): string[] {
    return (this.info()?.scenarios ?? []).filter((s) => s.file === path || s.file.startsWith(path + '/')).map((s) => s.id);
  }
  protected readonly anyStoppable = computed(() => (this.info()?.scenarios ?? []).some((s) => !!s.playing && s.stoppable));
  /** Stops the run of one scenario (with what was started beside it), or everything the viewer started. */
  protected async stopRun(id?: string) {
    this.runError.set(null);
    try { await this.api.stop(id); } catch (e) { this.runError.set((e as Error).message); }
    await this.load();
  }
  protected readonly anyPlaying = computed(() => (this.info()?.scenarios ?? []).some((s) => !!s.playing));

  protected go(id: string, replace = false) {
    if (!replace) this.closeDiff();
    void this.router.navigateByUrl(this.views.base('features') + '/' + id.split('/').map(encodeURIComponent).join('/'), { replaceUrl: replace });
  }
  protected toggle(path: string) {
    const next = new Set(this.closed());
    if (next.has(path)) next.delete(path); else next.add(path);
    this.closed.set(next);
  }

  /** A scenario's state, or a feature's: failed when one failed, passed when all passed, playing while one plays. */
  private stateOf(s: Scenario): State {
    return s.playing ? 'playing' : s.status.state === 'changed' ? 'changed' : (s.result?.verdict ?? 'none');
  }
  /** Its run, when it is a run of its steps as they are: only that one counts as passed or failed. */
  protected validResult = (s: Scenario) => (s.status.state === 'played' ? s.result : null);
  /** No run of its steps as they are, or asked to be played again. */
  protected toPlay = (s: Scenario) => s.status.state !== 'played' || s.status.replay;
  private stateOfAll(all: Scenario[]): State {
    const st = all.map((s) => (s.playing ? 'playing' : this.validResult(s)?.verdict ?? 'none') as State);
    if (st.includes('playing')) return 'playing';
    if (st.includes('fail')) return 'fail';
    if (st.includes('blocked')) return 'blocked';
    return st.length && st.every((x) => x === 'pass') ? 'pass' : 'none';
  }
  private tallyOf(all: Scenario[]) {
    if (!all.length) return undefined;
    const pass = all.filter((s) => this.validResult(s)?.verdict === 'pass').length;
    const fail = all.filter((s) => { const r = this.validResult(s); return r && r.verdict !== 'pass'; }).length;
    const stale = all.filter((s) => this.toPlay(s)).length;
    return { pass, all: all.length, stale, title: `${pass} passed, ${fail} failed, of ${all.length}${stale ? `; ${stale} to play` : ''}` };
  }
  protected stepState = (st: Step): State => {
    if (st.played?.status) return st.played.status as State;
    const mark = this.traces()[this.ownerOf(st)]?.steps.find((g) => g.n === st.n)?.mark;
    return mark ? MARK_STATE[mark] ?? 'none' : 'none';
  };

  /** A step's words, its data table (as rows of cells) and anything else under it (a doc string). */
  /** "[TODO]", "[FIX]" or "[LATER]" right after a step's keyword: what is left to do there, shown as an icon. */
  private readonly MARKS: Record<string, { icon: string; title: string }> = {
    TODO: { icon: 'ci-sparkle', title: 'TODO: a new feature, still to be built' },
    FIX: { icon: 'ci-bug', title: 'FIX: built, but it does not do this yet' },
    LATER: { icon: 'ci-watch', title: 'LATER: left for later on purpose' },
  };
  protected split = (text: string) => {
    const [first, ...more] = text.split('\n');
    const m = /^(\S+)\s+\[(TODO|FIX|LATER)\]\s*/.exec(first);
    const head = m ? `${m[1]} ${first.slice(m[0].length)}` : first;
    const rows = more.filter((l) => /^\s*\|/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    const rest = more.filter((l) => !/^\s*\|/.test(l)).join('\n').trim();
    return { head, mark: m ? this.MARKS[m[2]] : null, rows: rows.length ? rows : null, rest: rest || null };
  };
  protected host = (u: string) => { try { return new URL(u).host; } catch { return ''; } };
  protected pathOf = (u: string) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
  protected playCommand = (s: Scenario) => `verdict run ${s.file}:${s.line}`;
  protected readonly copiedCmd = signal<string | null>(null);
  protected async copy(text: string) {
    try { await navigator.clipboard.writeText(text); this.copiedCmd.set(text); setTimeout(() => this.copiedCmd.set(null), 1500); } catch { /* no clipboard */ }
  }
  protected passed = (s: Scenario) => (s.result?.steps ?? []).filter((x) => x.status === 'pass').length;
  protected pad = (n: number) => String(n).padStart(2, '0');
  protected stepText = (n: number) => this.steps().find((st) => st.n === n)?.text.split('\n')[0] ?? '';
  protected clock = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  protected size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} kB` : `${b} B`);
  protected frameUrl = (f: TraceFrame) => this.api.traceFile(this.scenario()!.result!.key, this.personOf(), f.src);
  /** The film's frame at a moment: the first one after it (what the action left), or the last one before it. */
  private frameNear(t: TraceModel, at: number, side: 'after' | 'before'): TraceFrame | null {
    const f = t.frames;
    if (!f.length) return null;
    let i = f.findIndex((x) => x.t >= at);
    if (side === 'after') return i < 0 ? f[f.length - 1] : f[i];
    if (i < 0) return f[f.length - 1];
    return f[Math.max(0, f[i].t === at ? i : i - 1)];
  }

  // ---- moving ----
  private moved() { this.seek.set(null); this.draft.set(null); if (!this.composing()) this.activeNote.set(null); }
  protected pick(n: number) {
    this.moved();
    const action = this.inside() ? 0 : null;
    this.spot.set({ step: n, action });
    if (this.inside() && !this.actions().length) this.spot.set({ step: n, action: null });
  }
  protected pickAction(n: number, i: number) { this.moved(); this.inside.set(true); this.spot.set({ step: n, action: i }); }
  protected canNext = computed(() => {
    const sp = this.spot(), all = this.steps();
    if (!sp) return false;
    if (this.inside() && sp.action !== null && sp.action < this.actions().length - 1) return true;
    return all.findIndex((s) => s.n === sp.step) < all.length - 1;
  });
  protected canPrev = computed(() => {
    const sp = this.spot();
    if (!sp) return false;
    if (this.inside() && sp.action !== null && sp.action > 0) return true;
    return this.steps().findIndex((s) => s.n === sp.step) > 0;
  });
  /** The next step; stepped into one, its next action, and after its last the next step's first. */
  protected next() {
    const sp = this.spot(), all = this.steps();
    if (!sp) return;
    this.moved();
    if (this.inside() && sp.action !== null && sp.action < this.actions().length - 1) { this.spot.set({ step: sp.step, action: sp.action + 1 }); return; }
    const i = all.findIndex((s) => s.n === sp.step);
    if (i < all.length - 1) {
      this.spot.set({ step: all[i + 1].n, action: null });
      if (this.inside() && this.actions().length) this.spot.set({ step: all[i + 1].n, action: 0 });
    } else this.stop();
  }
  protected prev() {
    const sp = this.spot(), all = this.steps();
    if (!sp) return;
    this.moved();
    if (this.inside() && sp.action !== null && sp.action > 0) { this.spot.set({ step: sp.step, action: sp.action - 1 }); return; }
    const i = all.findIndex((s) => s.n === sp.step);
    if (i > 0) {
      this.spot.set({ step: all[i - 1].n, action: null });
      if (this.inside() && this.actions().length) this.spot.set({ step: all[i - 1].n, action: this.actions().length - 1 });
    }
  }
  /** What the tester did in each step, and how long it took: its log's calls with the trace's actions. */
  protected readonly stepLogs = computed(() => {
    const calls = this.calls(), traces = this.traces();
    return new Map(this.steps().map((st) => {
      const did = calls?.steps.find((c) => c.n === st.n), trace = traces[this.ownerOf(st)];
      const group = trace?.steps.find((g) => g.n === st.n);
      return [st.n, { rows: callRows(did?.calls ?? [], group?.actions ?? [], trace?.wall ?? null), ms: did?.ms ?? (group ? group.end - group.start : null) }];
    }));
  });
  protected readonly totalTime = computed(() => {
    const r = this.scenario()?.result;
    const ms = this.calls()?.ms ?? Date.parse(r?.finished ?? '') - Date.parse(r?.started ?? '');
    return ms > 0 ? duration(ms) : '';
  });
  /** Where the player was when a step was unfolded by its chevron: folding it brings that back. */
  private readonly unfoldedFrom = new Map<number, Spot>();
  protected isOpen = (st: Step) => this.opened().has(st.n) || (this.inside() && this.spot()?.step === st.n);
  /** The chevron: unfolds what the tester did in the step and walks its actions, or folds it again. */
  protected twist(st: Step) {
    const open = !this.isOpen(st);
    this.opened.update((was) => { const now = new Set(was); if (open) now.add(st.n); else now.delete(st.n); return now; });
    if (!open) {
      // folded again: back to where you were before it was unfolded, so its tester's note folds away with it
      const was = this.unfoldedFrom.get(st.n);
      this.unfoldedFrom.delete(st.n);
      if (this.spot()?.step === st.n) {
        this.stepOut();
        if (was && this.steps().some((x) => x.n === was.step)) this.spot.set(was);
      }
      return;
    }
    if (this.spot()?.step !== st.n) {
      const from = this.spot();
      if (from) this.unfoldedFrom.set(st.n, { step: from.step, action: null });
      this.moved(); this.inside.set(false); this.spot.set({ step: st.n, action: null });
    }
  }
  /** ↓: unfolds the step, then goes into its actions, then on. */
  private down() {
    const st = this.spotStep();
    if (st && !this.isOpen(st) && this.stepLogs().get(st.n)?.rows.length) this.twist(st);
    else this.next();
  }
  protected twistAll() {
    if (this.opened().size) { this.opened.set(new Set()); this.stepOut(); }
    else this.opened.set(new Set(this.steps().filter((st) => this.stepLogs().get(st.n)?.rows.length).map((st) => st.n)));
  }
  protected stepInto() {
    const sp = this.spot();
    if (!sp || !this.actions().length) return;
    this.moved(); this.inside.set(true); this.spot.set({ step: sp.step, action: 0 });
  }
  protected stepOut() {
    const sp = this.spot();
    this.moved(); this.inside.set(false);
    if (sp) this.spot.set({ step: sp.step, action: null });
  }
  protected seekTo(t: number) {
    const g = this.trace()?.steps.find((x) => t >= x.start && t <= x.end);
    this.draft.set(null);
    if (g?.n != null && this.steps().some((s) => s.n === g.n)) { this.inside.set(false); this.spot.set({ step: g.n, action: null }); }
    this.seek.set(t);
  }
  protected showPerson(p: string) {
    this.chosen.set(p);
    // a step of the other person: the first step played in this browser
    const own = this.ownerOf(this.spotStep());
    if (own && own !== p) {
      const first = this.steps().find((s) => this.ownerOf(s) === p);
      if (first) { this.moved(); this.inside.set(false); this.spot.set({ step: first.n, action: null }); }
    }
  }
  protected togglePlay() { if (this.playing()) this.stop(); else this.play(); }
  private play() {
    if (!this.canNext()) return;
    this.playing.set(true);
    this.playTimer = setInterval(() => { if (this.canNext()) this.next(); else this.stop(); }, PLAY_MS);
  }
  private stop() { if (this.playTimer) clearInterval(this.playTimer); this.playTimer = null; this.playing.set(false); }
  protected toggleExplorer() { const open = !this.explorerOpen(); this.explorerOpen.set(open); keep(EXPLORER, open ? 'yes' : 'no'); }
  protected toggleTimeline() { const open = !this.timelineOpen(); this.timelineOpen.set(open); keep(TIMELINE, open ? 'yes' : 'no'); }
  protected toggleDrawer(which: 'network' | 'console') { this.drawer.set(this.drawer() === which ? 'none' : which); }

  // ---- notes ----
  /** A click on the picture: a note pinned there (or, while one is written, its pin moved there). */
  protected pinAt(e: MouseEvent) {
    if (!this.canEdit() || this.seek() !== null) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(v * 100) / 100));
    this.draft.set({ x: clamp(((e.clientX - r.left) / r.width) * 100), y: clamp(((e.clientY - r.top) / r.height) * 100) });
    this.stop();
    if (!this.composing()) this.compose(true);
  }
  protected compose(keepDraft = false) {
    this.editing.set(null);
    this.activeNote.set(null);
    if (!keepDraft) this.draft.set(null);
    if (!this.notesOpen()) this.toggleNotes();
    this.composing.set(true);
  }
  protected cancelNote() { this.composing.set(false); this.draft.set(null); }

  protected async add(text: string) {
    const s = this.scenario(), sp = this.spot();
    if (!s) return;
    const st = this.spotStep(), a = this.currentAction(), d = this.draft();
    try {
      const note = await this.api.createFeatureNote({
        scenario: s.id, feature: s.file, step: sp?.step ?? null, step_text: st ? st.text : null,
        person: this.personOf() || null, action: a?.title ?? null, ordinal: a && sp?.action != null ? sp.action + 1 : null,
        x: d?.x ?? null, y: d?.y ?? null, panel: this.drawer() === 'none' ? null : this.drawer() + (this.wholeRun() ? ':all' : ''), note: text,
        target: this.newTarget(), checksum: s.checksum, frame: this.shot()?.src ?? null,
      });
      this.composing.set(false); this.draft.set(null); this.newTarget.set(null);
      this.activeNote.set(note.id);
      this.notesError.set(null);
    } catch (e) {
      this.notesError.set(`The note was not saved: ${(e as Error).message}`);
    }
    await this.rereadNotes();
  }
  protected async saveEdit(n: FeatureNote, text: string) {
    this.editing.set(null);
    try { await this.api.updateFeatureNote(n.id, { note: text }); this.notesError.set(null); }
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
  /** What was decided of a note; accepted, and its scenario played again since: to verify. */
  protected noteState = (n: FeatureNote): NoteState | 'verify' => {
    const state = n.state ?? 'open';
    if (state !== 'accepted') return state;
    const run = this.info()?.scenarios.find((s) => s.id === n.scenario)?.result;
    return run && (run.finished ?? run.taken) > (n.updated_at ?? n.created_at ?? '') ? 'verify' : 'accepted';
  };
  /** The scenario's steps are not the ones the note was written on. */
  protected noteStale = (n: FeatureNote) => { const s = this.info()?.scenarios.find((x) => x.id === n.scenario); return !!n.checksum && !!s && s.checksum !== n.checksum; };
  protected stateTitle = (n: FeatureNote) => ({
    open: 'Open: nothing decided yet', accepted: 'Accepted: to be fixed; it goes into the brief', rejected: 'Rejected: not to be fixed', closed: 'Closed: fixed, and seen to be',
    verify: 'Accepted, and its scenario was played again since: look whether the new run shows it fixed',
  })[this.noteState(n)];
  protected readonly noteCounts = computed(() => {
    const c = { open: 0, accepted: 0, verify: 0, done: 0 };
    for (const n of this.notes()) { const st = this.noteState(n); if (st === 'open' || st === 'accepted' || st === 'verify') c[st]++; else c.done++; }
    return c;
  });
  /** What a new note says is wrong; the words are still to type, so the box keeps the keys. */
  protected pickNewTarget(t: NoteTarget) {
    this.newTarget.set(this.newTarget() === t ? null : t);
    (document.querySelector('.cn-new textarea') as HTMLTextAreaElement | null)?.focus();
  }
  protected async setTarget(n: FeatureNote, target: NoteTarget) {
    try { await this.api.updateFeatureNote(n.id, { target: n.target === target ? null : target }); this.notesError.set(null); }
    catch (e) { this.notesError.set(`The note was not saved: ${(e as Error).message}`); }
    await this.rereadNotes();
  }
  protected async setState(n: FeatureNote, state: NoteState) {
    try { await this.api.updateFeatureNote(n.id, { state }); this.notesError.set(null); }
    catch (e) { this.notesError.set(`The note was not saved: ${(e as Error).message}`); }
    await this.rereadNotes();
  }
  /** The accepted notes (the open ones when none is accepted yet) of every scenario, copied as a brief. */
  protected async exportNotes() {
    try {
      const text = await this.api.exportFeatureNotes(this.noteCounts().accepted ? 'accepted' : 'open', this.tag());
      await navigator.clipboard.writeText(text);
      this.exported.set(true); setTimeout(() => this.exported.set(false), 1500);
    } catch (e) { this.notesError.set(`The notes were not copied: ${(e as Error).message}`); }
  }
  private async rereadNotes() {
    try { this.notes.set(await this.api.listFeatureNotes()); } catch { /* the list stays as it was */ }
  }

  /** A note: back to its spot — its person, its step, its action (stepped into) — with its pin shown. */
  protected openNote(n: FeatureNote) {
    if (this.editing() === n.id) return;
    this.stop(); this.seek.set(null); this.draft.set(null); this.composing.set(false);
    this.activeNote.set(n.id);
    if (n.person && this.people().includes(n.person)) this.chosen.set(n.person);
    if (n.step === null) return;
    // the panel it was written with, open again; else as you left it
    if (n.panel) { const [which, all] = n.panel.split(':'); this.drawer.set(which as 'network' | 'console'); this.wholeRun.set(all === 'all'); }
    this.inside.set(false);
    this.spot.set({ step: n.step, action: null });
  }

  protected async copyLink() {
    try { await navigator.clipboard.writeText(location.href); this.copied.set(true); setTimeout(() => this.copied.set(false), 1500); } catch { /* no clipboard */ }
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
