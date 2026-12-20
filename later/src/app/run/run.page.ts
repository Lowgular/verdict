import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { SessionBadgeComponent } from '../data/session-badge.component';
import { Session } from '../data/session';
import { RunState } from './run-state';

@Component({
  selector: 'rv-run',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, RouterOutlet, SessionBadgeComponent],
  providers: [RunState],
  template: `
    <div class="page">
      <header class="bar">
        <a class="brand" routerLink="/" title="All runs">{{ session.name() }}</a>
        <a class="back" routerLink="/" title="All runs">← Runs</a>
        <h1 class="mono run" [title]="run()">{{ run() }}</h1>
        <span class="facts" [title]="factsTitle()">
          @for (f of facts(); track f.k) { <span class="fact"><span class="soft">{{ f.k }}</span> {{ f.v }}</span> }
        </span>
        <span class="sp"></span>
        <rv-session />
        <nav class="tabs" aria-label="Views of this run">
          <a routerLink="screens" routerLinkActive="on" [class.dim]="!screens()">Screens @if (counts().ui) { <small>{{ counts().ui }}</small> }</a>
          <a routerLink="scenarios" routerLinkActive="on" [class.dim]="!scenarios()">Scenarios @if (counts().feature) { <small>{{ counts().feature }}</small> }</a>
          <a routerLink="code" routerLinkActive="on" [class.dim]="!code()">Code @if (counts().code) { <small>{{ counts().code }}</small> }</a>
          <a routerLink="notes" routerLinkActive="on">All notes <small>{{ state.notes().length }}</small></a>
        </nav>
      </header>
      @if (state.notesError(); as e) { <p class="problem strip">{{ e }}</p> }
      @if (state.error(); as e) { <div class="scroll pad"><p class="problem">This run could not be read: {{ e }}</p></div> }
      @else if (!state.manifest()) { <div class="scroll pad"><p class="soft">Reading the run…</p></div> }
      @else { <router-outlet /> }
    </div>
  `,
})
export class RunPage {
  protected readonly state = inject(RunState);
  private readonly title = inject(Title);
  protected readonly session = inject(Session);
  /** The route's :run */
  readonly run = input.required<string>();

  /** run.json's facts. env and task are left out when the run's name already says them; the title has all. */
  protected readonly facts = computed(() => {
    const r = this.state.manifest()?.run ?? {};
    const name = this.run();
    return ['env', 'task', 'agent', 'model', 'started']
      .filter((k) => r[k] != null && r[k] !== '')
      .filter((k) => !((k === 'env' || k === 'task') && name.includes(String(r[k]))))
      .map((k) => ({ k, v: k === 'started' ? String(r[k]).slice(0, 16).replace('T', ' ') : String(r[k]) }));
  });
  protected readonly factsTitle = computed(() => Object.entries(this.state.manifest()?.run ?? {})
    .filter(([, v]) => v != null && v !== '' && typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join('\n'));
  protected readonly screens = computed(() => !!this.state.manifest()?.screens.length);
  protected readonly scenarios = computed(() => !!this.state.manifest()?.scenarios.length);
  protected readonly code = computed(() => !!this.state.manifest()?.code.available);
  protected readonly counts = computed(() => ({
    ui: this.state.uiNotes().length, feature: this.state.featureNotes().length, code: this.state.codeNotes().length,
  }));

  constructor() {
    effect(() => {
      const run = this.run();
      const name = this.session.name();
      this.title.setTitle(name ? `${run} — ${name}` : run);
      untracked(() => void this.state.load(run));
    });
  }
}
