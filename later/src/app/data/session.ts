import { computed, inject, Injectable, signal } from '@angular/core';
import { AppConfig } from './model';
import { RunStore } from './run-store';

/** Who is reviewing which project, and where the notes are kept. Asked of the store once. */
@Injectable({ providedIn: 'root' })
export class Session {
  readonly config = signal<AppConfig | null>(null);
  /** What the tool is called; empty until the server said. */
  readonly name = computed(() => this.config()?.name ?? '');

  constructor() {
    inject(RunStore).getConfig().then((c) => this.config.set(c), () => undefined);
  }
}
