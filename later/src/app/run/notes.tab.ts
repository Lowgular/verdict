import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { isCodeNote, isFeatureNote, isUiNote, Note } from '../data/model';
import { RunState } from './run-state';

const ON = /^ui-review\/(baseline|built|built-window)\/(.+)\.png$/;
const SIDE: Record<string, string> = { baseline: 'reference', built: 'built', 'built-window': 'whole window' };
interface Row { note: Note; type: string; where: string; detail: string; link: { tab: string; params: Record<string, string> } | null }

/** Every note of the run in one table, whatever it is on; a row leads to its place. */
@Component({
  selector: 'rv-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scroll pad">
      <div class="toolbar">
        <div class="pills" role="group" aria-label="Types of note">
          @for (f of filters(); track f.type) {
            <button type="button" class="pill" [attr.aria-pressed]="f.type === filter()" (click)="filter.set(f.type)">{{ f.type }}<small>{{ f.count }}</small></button>
          }
        </div>
      </div>
      <table class="table notes-table">
        <thead><tr><th>Type</th><th>Where</th><th>Note</th><th>Reviewer</th><th>Written</th></tr></thead>
        <tbody>
          @for (r of shown(); track r.note.id) {
            <tr [class.click]="r.link" [attr.tabindex]="r.link ? 0 : null" [attr.data-n]="r.note.id" (click)="open(r)" (keydown.enter)="open(r)">
              <td><span class="type" [attr.data-type]="r.type">{{ r.type }}</span></td>
              <td class="where"><span class="mono">{{ r.where }}</span>@if (r.detail) { <div class="soft">{{ r.detail }}</div> }</td>
              <td class="text">{{ r.note.note }}</td>
              <td class="nowrap" [class.soft]="mine(r.note)">{{ r.note.reviewer }}</td>
              <td class="nowrap soft">{{ when(r.note.created) }}</td>
            </tr>
          } @empty {
            <tr><td colspan="5" class="soft">No notes yet. They are written in the Screens, Scenarios and Code tabs.</td></tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class NotesTab {
  private readonly state = inject(RunState);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly filter = signal('all');

  private readonly rows = computed<Row[]>(() => {
    const scenarios = new Map((this.state.manifest()?.scenarios ?? []).map((s) => [s.id, s]));
    return this.state.notes().map((n): Row => {
      const type = typeof n.type === 'string' ? n.type : '?';
      if (isUiNote(n)) {
        const m = ON.exec(n.artifact);
        if (m) return { note: n, type, where: m[2].replace('__', ' / '), detail: SIDE[m[1]], link: { tab: 'screens', params: { state: m[2], note: n.id } } };
      }
      if (isFeatureNote(n)) {
        const sc = scenarios.get(n.scenario);
        const at = [typeof n.step === 'number' ? `step ${n.step + 1}` : '', n.person ?? '', typeof n.time === 'number' ? `at ${n.time}s` : ''].filter(Boolean).join(' · ');
        const step = typeof n.step === 'number' ? sc?.steps[n.step]?.text : undefined;
        return { note: n, type, where: [n.scenario, at].filter(Boolean).join(' · '), detail: [sc?.scenario, step].filter(Boolean).join(' — '), link: { tab: 'scenarios', params: { scenario: n.scenario, note: n.id } } };
      }
      if (isCodeNote(n)) {
        const r = n.range;
        return { note: n, type, where: `${n.path}:${r.startLine}${r.endLine !== r.startLine ? '–' + r.endLine : ''}`, detail: n.side, link: { tab: 'code', params: { note: n.id } } };
      }
      return { note: n, type, where: typeof n.artifact === 'string' ? n.artifact : '', detail: '', link: null };
    });
  });
  protected readonly filters = computed(() => {
    const counts = new Map<string, number>();
    for (const r of this.rows()) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
    const known = ['ui', 'feature', 'code'];
    const types = [...known, ...[...counts.keys()].filter((t) => !known.includes(t)).sort()];
    return [{ type: 'all', count: this.rows().length }, ...types.map((type) => ({ type, count: counts.get(type) ?? 0 }))];
  });
  protected readonly shown = computed(() => (this.filter() === 'all' ? this.rows() : this.rows().filter((r) => r.type === this.filter())));

  protected mine(n: Note): boolean {
    return this.state.mine(n);
  }

  protected when(v: unknown): string {
    return typeof v === 'string' ? v.slice(0, 16).replace('T', ' ') : '';
  }

  protected open(r: Row) {
    if (r.link) void this.router.navigate(['..', r.link.tab], { relativeTo: this.route, queryParams: r.link.params });
  }
}
