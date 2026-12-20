import {
  ChangeDetectionStrategy, Component, computed, effect, ElementRef, input, OnDestroy, output, signal, untracked, viewChild,
} from '@angular/core';
import { Related, Status } from './code-model';

interface Dir { name: string; path: string; dirs: Map<string, Dir>; files: string[]; changed: number; notes: number }
interface Row {
  kind: 'dir' | 'file';
  path: string;
  label: string;
  /** For a file found by the filter: its folder. */
  dir?: string;
  depth: number;
  open?: boolean;
  status?: Status;
  changed: number;
  notes: number;
}

const ROW = 22;

function tree(paths: string[], status: Map<string, Status>, notes: Map<string, number>): Dir {
  const root: Dir = { name: '', path: '', dirs: new Map(), files: [], changed: 0, notes: 0 };
  for (const p of paths) {
    const parts = p.split('/');
    const c = status.has(p) ? 1 : 0, n = notes.get(p) ?? 0;
    let d = root;
    d.changed += c; d.notes += n;
    for (let i = 0; i < parts.length - 1; i++) {
      let next = d.dirs.get(parts[i]);
      if (!next) { next = { name: parts[i], path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [], changed: 0, notes: 0 }; d.dirs.set(parts[i], next); }
      d = next;
      d.changed += c; d.notes += n;
    }
    d.files.push(p);
  }
  return root;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
const STATUS_WORD: Record<Status, string> = { A: 'added', M: 'modified', D: 'deleted' };
/** The colour of a file's icon, by its extension, near VS Code's own icon theme. */
const ICON_COLOR: Record<string, string> = {
  go: '#519aba', ts: '#519aba', tsx: '#519aba', mts: '#519aba', js: '#cbcb41', jsx: '#cbcb41', mjs: '#cbcb41', json: '#cbcb41',
  css: '#519aba', scss: '#f55385', less: '#519aba', html: '#e37933', md: '#519aba', sql: '#f55385', yml: '#a074c4', yaml: '#a074c4',
  sh: '#4d5a5e', mod: '#519aba', sum: '#519aba', svg: '#a074c4', png: '#a074c4', txt: '#c5c5c5', list: '#c5c5c5',
};

/**
 * The run's files, as an editor's explorer lists them: every path of the checkout, or only the changed ones.
 * A changed file says A, M or D; a folder says how many changed files it holds; both say how many notes.
 * Folders with one folder in them are shown as one row (a/b/c), as VS Code does. Only the rows in view are drawn.
 */
@Component({
  selector: 'rv-explorer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sb-title"><span>Explorer</span></div>
    <div class="sb-section">
      <span class="ci ci-chevron-down"></span>
      <span class="sb-root" [title]="root_name()">{{ root_name() }}</span>
      <span class="sp"></span>
      <span class="ex-modes" role="group" aria-label="Which files">
        <button type="button" [attr.aria-pressed]="mode() === 'changed'" data-a="changed-only" title="Only the files the agent changed" (click)="pick('changed')"><span class="ci ci-source-control"></span>{{ status().size }}</button>
        <button type="button" [attr.aria-pressed]="mode() === 'near'" data-a="changed-plus-one" [disabled]="!related()"
                [title]="related() ? 'The changed files, and the ' + related()!.size + ' files one import away: what imports them, and what they import' : 'Working out the files one import away…'"
                (click)="pick('near')"><span class="ci ci-git-compare"></span>+1 @if (related(); as r) { {{ r.size }} } @else { <span class="ci ci-loading fv-spin"></span> }</button>
        <button type="button" [attr.aria-pressed]="mode() === 'all'" data-a="all-files" title="Every file of the checkout" (click)="pick('all')"><span class="ci ci-files"></span>{{ paths().length }}</button>
      </span>
    </div>
    <div class="ex-filter">
      <span class="ci ci-search"></span>
      <input type="search" placeholder="Find a file" [value]="filter()" (input)="filter.set($any($event.target).value)"
             (keydown.escape)="filter.set('')" aria-label="Find a file" />
    </div>
    <div class="ex-list" #list (scroll)="scrolled()" role="tree">
      <div class="ex-room" [style.height.px]="rows().length * ${ROW}">
        <div class="ex-rows" [style.transform]="'translateY(' + first() * ${ROW} + 'px)'">
          @for (r of shown(); track r.path) {
            <div role="treeitem" [class]="rowClass(r)"
                 [style.padding-left.px]="6 + r.depth * 8" [attr.title]="r.path" [attr.data-path]="r.path" (click)="click(r)">
              @for (g of guides(r.depth); track $index) { <span class="ex-guide" [style.left.px]="12 + g * 8"></span> }
              @if (r.kind === 'dir') { <span class="ci ex-twist" [class.ci-chevron-down]="r.open" [class.ci-chevron-right]="!r.open"></span> }
              @else { <span class="ex-twist"></span><span class="ci ci-file-code ex-icon" [style.color]="iconColor(r.path)"></span> }
              <span class="ex-name">{{ r.label }}@if (r.dir) {<span class="ex-dir">{{ r.dir }}</span>}</span>
              @if (r.notes) { <span class="ex-notes" [title]="r.notes + (r.notes === 1 ? ' note' : ' notes')"><span class="ci ci-comment"></span>{{ r.notes }}</span> }
              @if (r.kind === 'file' && r.status) { <span class="ex-st" [title]="word(r.status)">{{ r.status }}</span> }
              @else if (r.kind === 'file' && link(r.path)) { <span class="ex-link" [title]="link(r.path)!.title">{{ link(r.path)!.mark }}</span> }
              @else if (r.kind === 'dir' && r.changed) { <span class="ex-dot" title="changed files in it">●</span> }
            </div>
          }
        </div>
      </div>
      @if (!rows().length) { <p class="ex-none">{{ filter() ? 'No file matches.' : 'No files.' }}</p> }
    </div>
  `,
})
export class ExplorerComponent implements OnDestroy {
  readonly paths = input<string[]>([]);
  readonly status = input<Map<string, Status>>(new Map());
  readonly notes = input<Map<string, number>>(new Map());
  /** "Changed + 1": what links a file to the change; null while it is worked out. */
  readonly related = input<Map<string, Related> | null>(null);
  /** The open file. */
  readonly current = input<string | null>(null);
  readonly open = output<string>();
  /** The name of the checkout's folder, as VS Code names the folder it has open. */
  readonly root_name = input('');

  /** Changed + 1 is the default, once it is there. */
  protected readonly mode = signal<'changed' | 'near' | 'all'>('changed');
  private chosen = false;
  protected readonly filter = signal('');
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  private readonly top = signal(0);
  private readonly height = signal(600);
  private readonly ro = new ResizeObserver((e) => this.height.set(e[0]?.contentRect.height || 600));

  /** The paths the mode shows. */
  private readonly pool = computed(() => {
    const m = this.mode(), rel = this.related();
    if (m === 'all') return this.paths();
    if (m === 'near' && rel) return this.paths().filter((p) => this.status().has(p) || rel.has(p));
    return this.paths().filter((p) => this.status().has(p));
  });

  private readonly root = computed(() => {
    const all = this.pool();
    return tree(all, this.status(), this.notes());
  });

  protected readonly rows = computed<Row[]>(() => {
    const q = this.filter().trim().toLowerCase();
    if (q) {
      // what the filter finds: files, flat, the closest matches first
      const pool = this.pool();
      const hits = pool.filter((p) => p.toLowerCase().includes(q));
      const rank = (p: string) => (p.split('/').pop()!.toLowerCase().includes(q) ? 0 : 1);
      hits.sort((a, b) => rank(a) - rank(b) || a.length - b.length || byName(a, b));
      return hits.slice(0, 2000).map((p) => {
        const i = p.lastIndexOf('/');
        return { kind: 'file', path: p, label: p.slice(i + 1), dir: i > 0 ? p.slice(0, i) : '', depth: 0, status: this.status().get(p), changed: 0, notes: this.notes().get(p) ?? 0 };
      });
    }
    const out: Row[] = [];
    const open = this.expanded();
    const visit = (dir: Dir, depth: number) => {
      for (const sub of [...dir.dirs.values()].sort((a, b) => byName(a.name, b.name))) {
        let d = sub, label = sub.name;
        while (!d.files.length && d.dirs.size === 1) { d = [...d.dirs.values()][0]; label += '/' + d.name; }
        const isOpen = open.has(d.path);
        out.push({ kind: 'dir', path: d.path, label, depth, open: isOpen, changed: d.changed, notes: d.notes });
        if (isOpen) visit(d, depth + 1);
      }
      for (const f of [...dir.files].sort((a, b) => byName(a, b))) {
        out.push({ kind: 'file', path: f, label: f.slice(f.lastIndexOf('/') + 1), depth, status: this.status().get(f), changed: 0, notes: this.notes().get(f) ?? 0 });
      }
    };
    visit(this.root(), 0);
    return out;
  });

  protected readonly first = computed(() => Math.max(0, Math.floor(this.top() / ROW) - 10));
  protected readonly shown = computed(() => this.rows().slice(this.first(), this.first() + Math.ceil(this.height() / ROW) + 20));

  /** How a file of Changed + 1 is linked to the change: ← it uses a changed file, → a changed file uses it. */
  protected link(p: string): { mark: string; title: string } | null {
    const r = this.related()?.get(p);
    if (!r) return null;
    const name = (x: string) => x.slice(x.lastIndexOf('/') + 1);
    const parts = [];
    if (r.uses.length) parts.push(`uses what changed in ${r.uses.map(name).join(', ')}`);
    if (r.usedBy.length) parts.push(`used by ${r.usedBy.map(name).join(', ')}`);
    return { mark: r.uses.length && r.usedBy.length ? '⇄' : r.uses.length ? '←' : '→', title: `One import away: ${parts.join('; ')}` };
  }

  protected pick(m: 'changed' | 'near' | 'all') { this.chosen = true; this.mode.set(m); }

  constructor() {
    // Changed + 1 is the default as soon as it is there, unless another view was chosen meanwhile
    effect(() => { if (this.related() && !this.chosen) untracked(() => this.mode.set('near')); });
    // the folders of every changed file start open
    effect(() => {
      const changed = [...this.status().keys()];
      untracked(() => this.expand(changed));
    });
    // the open file: its folders open, its row in view
    effect(() => {
      const p = this.current();
      this.rows();
      if (!p) return;
      untracked(() => {
        if (!this.filter() && this.mode() !== 'all' && !this.pool().includes(p) && this.paths().includes(p)) {
          this.mode.set(this.related()?.has(p) ? 'near' : 'all');
        }
        this.expand([p]);
        queueMicrotask(() => this.reveal(p));
      });
    });
    effect(() => { this.ro.observe(this.list().nativeElement); });
  }

  ngOnDestroy() { this.ro.disconnect(); }

  private expand(files: string[]) {
    const next = new Set(this.expanded());
    const before = next.size;
    for (const f of files) {
      const parts = f.split('/');
      for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/'));
    }
    if (next.size !== before) this.expanded.set(next);
  }

  private revealed: string | null = null;
  private reveal(p: string) {
    if (this.revealed === p) return;
    const i = this.rows().findIndex((r) => r.path === p);
    if (i < 0) return;
    this.revealed = p;
    const el = this.list().nativeElement;
    const y = i * ROW;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - ROW) el.scrollTop = Math.max(0, y - el.clientHeight / 3);
  }

  protected scrolled() { this.top.set(this.list().nativeElement.scrollTop); }

  protected click(r: Row) {
    if (r.kind === 'file') { this.open.emit(r.path); return; }
    const next = new Set(this.expanded());
    if (next.has(r.path)) next.delete(r.path); else next.add(r.path);
    this.expanded.set(next);
  }

  protected word = (s: Status) => STATUS_WORD[s];
  protected rowClass(r: Row): string {
    const c = ['ex-row', r.kind];
    if (r.kind === 'file' && r.status) c.push('git-' + r.status);
    if (r.kind === 'dir' && r.changed) c.push('git-dir');
    if (r.path === this.current()) c.push('on');
    return c.join(' ');
  }
  protected guides = (depth: number) => Array.from({ length: depth }, (_, i) => i);
  protected iconColor = (p: string) => ICON_COLOR[p.slice(p.lastIndexOf('.') + 1).toLowerCase()] ?? '#c5c5c5';
}
