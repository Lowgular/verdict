import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { Router } from '@angular/router';
import { Kind, Views } from '../data/views';

const ICON: Record<Kind, { icon: string; title: string }> = {
  code: { icon: 'ci-files', title: 'Explorer: the code' },
  features: { icon: 'ci-beaker', title: 'Testing: the scenarios' },
  ui: { icon: 'ci-device-desktop', title: 'UI: the screenshots' },
};

/**
 * VS Code's activity bar, the same in every view: an icon per view of the run (in the window of everything;
 * shown alone, only its own), the one shown marked — clicked again, it shows or hides its side bar — then the
 * theme switch and the reviewer.
 */
@Component({
  selector: 'rv-activity',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'vsc-activity', role: 'navigation', 'aria-label': 'Views' },
  template: `
    @for (k of kinds(); track k) {
      <button type="button" [class.on]="k === current() && sideOpen()" [class.here]="k === current()" [title]="icon(k).title" [attr.data-a]="'view-' + k" (click)="pick(k)">
        <span [class]="'ci ' + icon(k).icon"></span>
      </button>
    }
    <span class="sp"></span>
    <button type="button" data-a="theme" [title]="theme() === 'dark' ? 'Light theme' : 'Dark theme'" (click)="switchTheme.emit()"><span class="ci ci-color-mode"></span></button>
    <span class="vsc-account" [title]="'Reviewer: ' + reviewer()"><span class="ci ci-account"></span></span>
  `,
})
export class ActivityBarComponent {
  private readonly views = inject(Views);
  private readonly router = inject(Router);
  /** The view shown. */
  readonly current = input.required<Kind>();
  readonly sideOpen = input(true);
  readonly theme = input<'dark' | 'light'>('dark');
  readonly reviewer = input('');
  readonly toggleSide = output<void>();
  readonly switchTheme = output<void>();

  protected kinds(): Kind[] {
    const has = this.views.has();
    return this.views.all() ? (['code', 'features', 'ui'] as Kind[]).filter((k) => has[k]) : [this.current()];
  }
  protected icon = (k: Kind) => ICON[k];
  protected pick(k: Kind) {
    if (k === this.current()) this.toggleSide.emit();
    else void this.router.navigateByUrl(this.views.base(k) || '/');
  }
}
