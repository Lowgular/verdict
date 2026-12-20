import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Session } from './session';

/** In every header: the project, the reviewer, and where the notes are saved. */
@Component({
  selector: 'rv-session',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (session.config(); as c) {
      <span class="session" title="Set with NOTES_PROJECT and NOTES_REVIEWER; notes are kept in {{ c.notesBackend === 'supabase' ? 'Supabase' : 'each run\'s notes.json' }}">
        <span class="soft">project</span>&ngsp;<b data-k="project">{{ c.project }}</b>
        <span class="soft">reviewer</span>&ngsp;<b data-k="reviewer">{{ c.reviewer }}</b>
        <span class="soft">notes in</span>&ngsp;<span class="backend" data-k="backend">{{ c.notesBackend === 'supabase' ? 'Supabase' : 'notes.json' }}</span>
      </span>
    }
  `,
})
export class SessionBadgeComponent {
  protected readonly session = inject(Session);
}
