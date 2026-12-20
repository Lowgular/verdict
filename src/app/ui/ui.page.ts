import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { Views } from '../data/views';
import { ActivityBarComponent } from '../shell/activity-bar.component';
import { UiState } from './ui-state';

const THEME = 'verdict.code.theme';
const kept = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };

/**
 * The UI review of a run, laid out as an editor: the screenshots on the left with their states under them,
 * the state's reference and actual side by side as two browser windows, the notes pinned on them on the right.
 */
@Component({
  selector: 'rv-ui',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, ActivityBarComponent],
  providers: [UiState],
  template: `
    <div class="vsc uv" [class.light]="state.theme() === 'light'">
      <header class="vsc-title">
        <span class="vsc-brand">{{ state.folder()?.name }}</span>
        <span class="sp"></span>
        <span class="vsc-caption" [title]="factsTitle()">
          @if (state.here(); as h) { {{ h }} — }{{ state.folder()?.run }}@if (state.folder()?.within; as w) {<span class="vsc-fact">{{ w }}</span>}
          @for (f of facts(); track f.k) {<span class="vsc-fact">{{ f.k }} {{ f.v }}</span>}
        </span>
        <span class="sp"></span>
      </header>
      @if (state.error(); as e) {
        <div class="vsc-message"><p class="problem">This folder could not be read: {{ e }}</p></div>
      } @else if (!state.folder()) {
        <div class="vsc-message"><p>Reading the screenshots…</p></div>
      } @else {
        <div class="uv-body">
          <rv-activity current="ui" [sideOpen]="state.sideOpen()" [theme]="state.theme()" [reviewer]="state.reviewer()"
                       (toggleSide)="state.sideOpen.set(!state.sideOpen())" (switchTheme)="state.switchTheme()" />
          <router-outlet />
        </div>
        <footer class="vsc-status">
          <span class="vsc-si" [title]="state.folder()!.dir"><span class="ci ci-device-desktop"></span> {{ state.folder()!.screens.length }} screenshots · {{ states() }} states</span>
          <span class="vsc-si" title="states photographed"><span class="ci ci-pass-filled"></span> {{ taken() }}</span>
          <span class="vsc-si" title="states not photographed"><span class="ci ci-circle-large-outline"></span> {{ states() - taken() }}</span>
          <a class="vsc-si vsc-si-click" [href]="allNotes()" title="Every note on these screenshots" data-a="all-notes"><span class="ci ci-comment"></span> {{ state.notes().length }}</a>
          <span class="sp"></span>
          @if (state.notesError(); as e) { <span class="vsc-si uv-err" [title]="e">{{ e }}</span> }
          @if (state.folder()!.url) { <span class="vsc-si" title="where the pictures were taken">{{ state.folder()!.url }}</span> }
          @if (state.config(); as c) {
            <span class="vsc-si"><span class="ci ci-account"></span> {{ c.reviewer }}</span>
            <span class="vsc-si"><span class="ci ci-database"></span> {{ c.notes === 'supabase' ? 'Supabase' : 'notes.json' }}</span>
          }
        </footer>
      }
    </div>
  `,
})
export class UiPage {
  protected readonly state = inject(UiState);
  private readonly title = inject(Title);
  private readonly router = inject(Router);
  private readonly views = inject(Views);

  protected readonly facts = computed(() => {
    const f = this.state.folder();
    if (!f) return [];
    return (['env', 'task', 'agent', 'model'] as const).map((k) => ({ k, v: f.facts[k] }))
      .filter((x): x is { k: typeof x.k; v: string } => !!x.v && !((x.k === 'env' || x.k === 'task') && f.run.includes(x.v)));
  });
  protected readonly factsTitle = computed(() => {
    const f = this.state.folder();
    return f ? [`run: ${f.run}`, ...Object.entries(f.facts).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].join('\n') : '';
  });
  protected readonly states = computed(() => (this.state.folder()?.screens ?? []).reduce((n, s) => n + s.states.length, 0));
  protected readonly taken = computed(() => (this.state.folder()?.screens ?? []).reduce((n, s) => n + s.states.filter((t) => t.actual).length, 0));
  protected readonly allNotes = () => this.views.base('ui') + '/-/notes';

  constructor() {
    void this.state.load();
    effect(() => { const f = this.state.folder(); if (f) this.title.setTitle(`${f.run} · ui — ${f.name}`); });
  }
}
