import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { TesterCall, TraceAction } from './features-model';

/** An action of the page with its place in the step's trace group: what a note on it is kept by. */
export interface PlacedAction { index: number; action: TraceAction }
/** A call with what it did on the page; call null: actions no call is known for. */
export interface CallRow { call: TesterCall | null; actions: PlacedAction[] }

export const duration = (ms: number) => {
  if (ms < 50) return '<0.1 s';
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/** The step's calls, each with the page's actions that ran while it did. */
export function callRows(calls: TesterCall[], actions: TraceAction[], wall: number | null): CallRow[] {
  const rows: CallRow[] = calls.map((call) => ({ call, actions: [] }));
  const loose: PlacedAction[] = [];
  actions.forEach((action, index) => {
    const at = wall === null ? null : wall + action.start;
    const row = at === null ? undefined : rows.find(({ call }) => call?.start != null && call.end != null && at >= call.start && at <= call.end);
    (row?.actions ?? loose).push({ index, action });
  });
  return loose.length ? [...rows, { call: null, actions: loose }] : rows;
}

/** What the tester did in a step: folded, how much and how long; unfolded, every call and its actions. */
@Component({
  selector: 'fv-step-log',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (rows().length || ms() !== null) {
      <button type="button" class="pv-did" data-k="did" [disabled]="!rows().length" [attr.aria-expanded]="open()" [title]="open() ? 'Fold (↑)' : 'Unfold what the tester did (↓)'"
              (click)="$event.stopPropagation(); toggled.emit()">
        {{ summary() }}@if (failed(); as k) {<span class="pv-err"> · {{ k }} failed</span>}
      </button>
    }
    @if (open()) {
      <!-- what the tester said of the step, above what it did -->
      <ng-content />
      <ol class="pv-calls" data-k="actions">
        @for (r of rows(); track $index; let k = $index) {
          <li>
            @if (r.call; as c) {
              <button type="button" class="pv-call" [class.err]="!!c.error" [disabled]="!c.code" [attr.aria-expanded]="c.code ? shown() === k : null" [title]="c.code ? 'Show the code it ran' : ''"
                      (click)="$event.stopPropagation(); shown.set(shown() === k ? null : k)">
                <span class="pv-call-t">{{ c.title }}</span>
                @if (c.start !== null && c.end !== null) { <span class="soft mono pv-ms">{{ duration(c.end - c.start) }}</span> }
              </button>
              @if (c.error) { <div class="pv-err pv-call-e">{{ c.error }}</div> }
              @if (shown() === k && c.code) { <pre class="pv-code" (click)="$event.stopPropagation()">{{ c.code }}</pre> }
            }
            @if (r.actions.length) {
              <ol class="pv-actions">
                @for (a of r.actions; track a.index) {
                  <li [class.err]="!!a.action.error" [attr.data-action]="a.index + 1" (click)="$event.stopPropagation()">
                    <span class="mono soft">{{ a.index + 1 }}</span>
                    <span class="pv-call-t">{{ a.action.title }}@if (a.action.error) {<span class="pv-err"> — {{ a.action.error }}</span>}</span>
                    <span class="soft mono pv-ms">{{ duration(a.action.end - a.action.start) }}</span>
                  </li>
                }
              </ol>
            }
          </li>
        }
      </ol>
    }
  `,
})
export class StepLogComponent {
  readonly rows = input.required<CallRow[]>();
  readonly ms = input<number | null>(null);
  readonly open = input(false);
  /** The action selected in the player, by its index; null when none of this step is. */
  readonly current = input<number | null>(null);
  readonly toggled = output<void>();
  readonly picked = output<number>();

  protected readonly duration = duration;
  protected readonly shown = signal<number | null>(null);
  protected readonly failed = computed(() => this.rows().filter((r) => (r.call ? r.call.error : r.actions.some((a) => a.action.error))).length);
  protected readonly summary = computed(() => {
    const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
    const calls = this.rows().filter((r) => r.call).length;
    const actions = this.rows().reduce((sum, r) => sum + r.actions.length, 0);
    const ms = this.ms();
    return [count(calls, 'browser call'), count(actions, 'page action'), ms === null ? '' : duration(ms)].filter(Boolean).join(' · ');
  });
}
