import { Injectable, signal } from '@angular/core';

export type Kind = 'code' | 'features' | 'ui';
export const KINDS: Kind[] = ['code', 'features', 'ui'];

/**
 * What the server shows: one thing (view ui, view code, view features), or all of them a run has (view), in one
 * window with an activity bar. In that window each view's addresses start with its kind: /code/…, /features/…,
 * /ui/…; shown alone they start at /.
 */
@Injectable({ providedIn: 'root' })
export class Views {
  readonly all = signal(false);
  readonly has = signal<Record<Kind, boolean>>({ code: false, features: false, ui: false });

  /** The start of a view's addresses: '' alone, '/code' in the window of everything. */
  base(kind: Kind): string {
    return this.all() ? `/${kind}` : '';
  }
  /** A view's own part of an address's segments. */
  own(kind: Kind, segments: string[]): string[] {
    return this.all() && segments[0] === kind ? segments.slice(1) : segments;
  }
  /** ['/', 'a', 'b'] for the router, with the view's start. */
  commands(kind: Kind, ...parts: string[]): string[] {
    return this.all() ? ['/', kind, ...parts] : ['/', ...parts];
  }
}
