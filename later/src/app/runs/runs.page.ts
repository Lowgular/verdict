import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { RunSummary } from '../data/model';
import { RunStore } from '../data/run-store';
import { Session } from '../data/session';
import { SessionBadgeComponent } from '../data/session-badge.component';

const text = (v: unknown) => (v == null ? '' : String(v));

@Component({
  selector: 'rv-runs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SessionBadgeComponent],
  template: `
    <div class="page">
      <header class="bar">
        <span class="brand">{{ session.name() }}</span>
        <h1>Runs</h1>
        <span class="soft">{{ shown().length }} of {{ runs().length }}</span>
        <span class="sp"></span>
        <rv-session />
        <input class="search" type="search" placeholder="Search env, task, agent, model, run…" aria-label="Search runs"
               [value]="query()" (input)="query.set($any($event.target).value)">
      </header>
      <div class="scroll pad">
        @if (error(); as e) { <p class="problem">{{ e }}</p> }
        @else if (loading()) { <p class="soft">Reading the runs…</p> }
        @else {
          <table class="table">
            <thead><tr><th>Run</th><th>Env</th><th>Task</th><th>Agent</th><th>Model</th><th>Started</th><th>Has</th><th class="num">Notes</th></tr></thead>
            <tbody>
              @for (r of shown(); track r.id) {
                <tr class="click" tabindex="0" (click)="open(r)" (keydown.enter)="open(r)">
                  <td class="mono">{{ r.id }}</td>
                  <td>{{ t(r.run['env']) }}</td>
                  <td>{{ t(r.run['task']) }}</td>
                  <td>{{ t(r.run['agent']) }}@if (r.run['agent_version']) { <span class="soft"> {{ t(r.run['agent_version']) }}</span> }</td>
                  <td>{{ t(r.run['model']) }}</td>
                  <td class="nowrap soft" [title]="t(r.run['started'])">{{ when(r.run['started']) }}</td>
                  <td class="nowrap">
                    <span class="has" [class.on]="r.has.screens">screens</span>
                    <span class="has" [class.on]="r.has.scenarios">scenarios</span>
                    <span class="has" [class.on]="r.has.code">code</span>
                  </td>
                  <td class="num nowrap">
                    @if (r.notesError) { <span class="problem" [title]="r.notesError">unreadable</span> }
                    @else if (r.notes.total) {
                      <b>{{ r.notes.total }}</b>
                      <span class="soft"> · {{ r.notes.ui }} ui · {{ r.notes.feature }} feature · {{ r.notes.code }} code@if (r.notes.other) { · {{ r.notes.other }} other }</span>
                    } @else { <span class="soft">–</span> }
                  </td>
                </tr>
              } @empty {
                <tr><td colspan="8" class="soft">{{ runs().length ? 'No run matches.' : 'No runs here: a runs folder holds one folder per run.' }}</td></tr>
              }
            </tbody>
          </table>
        }
      </div>
    </div>
  `,
})
export class RunsPage {
  private readonly store = inject(RunStore);
  private readonly router = inject(Router);
  protected readonly session = inject(Session);

  protected readonly runs = signal<RunSummary[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly query = signal('');
  protected readonly t = text;

  protected readonly shown = computed(() => {
    const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.runs();
    return this.runs().filter((r) => {
      const hay = [r.id, ...Object.values(r.run).map(text), ...Object.entries(r.has).filter(([, v]) => v).map(([k]) => k)].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  });

  constructor() {
    this.store.listRuns().then(
      (runs) => { this.runs.set(runs); this.loading.set(false); },
      (e) => { this.error.set(`The runs could not be read: ${e.message}`); this.loading.set(false); },
    );
  }

  protected when(v: unknown): string {
    const d = new Date(text(v));
    return isNaN(d.getTime()) ? text(v) : d.toISOString().slice(0, 16).replace('T', ' ');
  }

  protected open(r: RunSummary) {
    const tab = r.has.screens ? 'screens' : r.has.scenarios ? 'scenarios' : r.has.code ? 'code' : 'screens';
    this.router.navigate(['/runs', r.id, tab]);
  }
}
