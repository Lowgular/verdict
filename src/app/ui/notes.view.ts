import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Note, Picture } from '../data/model';
import { UiState } from './ui-state';
import { Views } from '../data/views';

const ON: Record<Picture, string> = { built: 'actual', window: 'whole window', reference: 'reference' };

/** Every note of the folder in one table; a row leads to its picture. */
@Component({
  selector: 'rv-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="uv-editor uv-all">
      <div class="vsc-tabs"><nav class="vsc-tablist"><a class="vsc-tab on"><span class="ci ci-comment"></span><span class="vsc-tab-name">All notes</span></a></nav></div>
      <div class="uv-table">
      <table class="table notes-table">
        <thead><tr><th>Screenshot</th><th>State</th><th>On</th><th>Note</th><th>Reviewer</th><th>Written</th></tr></thead>
        <tbody>
          @for (n of rows(); track n.id) {
            <tr class="click" tabindex="0" [attr.data-n]="n.id" (click)="open(n)" (keydown.enter)="open(n)">
              <td class="mono nowrap">{{ n.screen }}</td>
              <td class="mono nowrap">{{ n.state }}</td>
              <td class="nowrap soft">{{ on(n) }}</td>
              <td class="text">{{ n.note }}</td>
              <td class="nowrap" [class.soft]="state.mine(n)">{{ n.reviewer }}</td>
              <td class="nowrap soft">{{ when(n.created_at) }}</td>
            </tr>
          } @empty {
            <tr><td colspan="6" class="soft">No notes yet. Open Screens and click a picture to leave one at that point.</td></tr>
          }
        </tbody>
      </table>
      </div>
    </main>
  `,
})
export class NotesView {
  protected readonly state = inject(UiState);
  private readonly router = inject(Router);
  private readonly views = inject(Views);

  /** In the order of the screens, then of writing. */
  protected readonly rows = computed(() => {
    const order = (this.state.folder()?.screens ?? []).map((s) => s.id);
    const at = (n: Note) => { const i = order.indexOf(n.screen); return i < 0 ? order.length : i; };
    return [...this.state.notes()].sort((a, b) => at(a) - at(b) || a.screen.localeCompare(b.screen) || String(a.created_at).localeCompare(String(b.created_at)));
  });

  protected on(n: Note): string {
    return ON[n.picture] ?? n.picture;
  }
  protected when(v: unknown): string {
    return typeof v === 'string' ? v.slice(0, 16).replace('T', ' ') : '';
  }
  protected open(n: Note) {
    void this.router.navigate(this.views.commands('ui', n.screen, n.state), { queryParams: { note: n.id } });
  }
}
