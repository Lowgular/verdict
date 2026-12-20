import {
  ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, OnDestroy, output, signal, untracked, viewChild,
} from '@angular/core';
import type * as Monaco from 'monaco-editor';
import { Api } from '../data/api';
import { CodeFile, CodeNote, Pointer, samePlace } from './code-model';
import { CodeState } from './code-state';
import { languageOf, loadMonaco, MonacoApi } from './monaco';

/** The notes on one node: one pointer, one highlight, one bar above it and one box under it. */
interface Group { key: string; place: Pointer; notes: CodeNote[] }


const keyOf = (p: Pointer) => `${p.from_line}:${p.from_char}-${p.to_line}:${p.to_char}`;
const lines = (p: Pointer) => (p.from_line === p.to_line ? `line ${p.from_line}` : `lines ${p.from_line}–${p.to_line}`);
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/**
 * One file of the run in Monaco: a diff (where the agent started -> what it left) for a changed file, the file
 * alone for the others. The reviewer points at code on the agent's side: a selection, or a click, snaps to the
 * syntax node it means (the server's scoring, Lowgular's), and the notes panel opens a box for a note on it, as a
 * pin does on a picture. Notes sit on those nodes: every noted node is highlighted, has a one-line bar above it
 * that shows or hides its notes, and its notes open in a box under it.
 * The bar and the box live in the editor (a view zone keeps their room, an overlay widget holds them), as in
 * Lowgular's review and in VS Code's own comments.
 */
@Component({
  selector: 'rv-code-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ed-host" #host></div>
    @if (message(); as m) { <div class="ed-msg"><p>{{ m }}</p></div> }
  `,
})
export class CodeEditorComponent implements OnDestroy {
  private readonly api = inject(Api);
  private readonly state = inject(CodeState);

  readonly file = input<CodeFile | null>(null);
  /** This file's notes. */
  readonly notes = input<CodeNote[]>([]);
  /** The note in the address (?note=): its node is the strong one and its box is open. */
  readonly active = input<string | null>(null);
  /** Every box open, not just the ones asked for. */
  readonly showAll = input(false);
  /** The whole file in a diff, not only the changes with a few lines around them. */
  readonly whole = input(false);
  /** The two sides of a diff next to each other, not one under the other. */
  readonly sideBySide = input(true);
  /** A note was opened (its id) or closed (null): the page puts it in the address. */
  readonly select = output<string | null>();

  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  protected readonly message = signal<string | null>(null);

  private monaco: MonacoApi | null = null;
  private diff: Monaco.editor.IStandaloneDiffEditor | null = null;
  private single: Monaco.editor.IStandaloneCodeEditor | null = null;
  /** The editor the notes are on: the diff's modified side, or the file alone. */
  private ed: Monaco.editor.IStandaloneCodeEditor | null = null;
  private models: Monaco.editor.ITextModel[] = [];
  private decorations: Monaco.editor.IEditorDecorationsCollection | null = null;
  private zones: { id: string; overlay: Monaco.editor.IOverlayWidget; ro: ResizeObserver }[] = [];
  private zoneSeq = 0;
  private pickSeq = 0;
  private revealed: string | null = null;
  private revealedPick: Pointer | null = null;
  /** Bumped when an editor is built, so what draws on it runs again. */
  private readonly built = signal(0);

  /** The groups whose box was opened with their bar. */
  private readonly open = signal<ReadonlySet<string>>(new Set());
  /** The note whose words are being changed in its box. */
  private readonly editing = signal<string | null>(null);

  private readonly groups = computed<Group[]>(() => {
    const out: Group[] = [];
    for (const n of this.notes()) {
      if (n.side !== 'modified') continue;
      const g = out.find((x) => samePlace(x.place, n));
      if (g) g.notes.push(n); else out.push({ key: keyOf(n), place: n, notes: [n] });
    }
    return out;
  });

  constructor() {
    // a file: build the editor for it
    effect(() => {
      const f = this.file();
      untracked(() => void this.show(f));
    });
    effect(() => {
      const whole = this.whole();
      this.diff?.updateOptions({ hideUnchangedRegions: { enabled: !whole } });
    });
    effect(() => {
      const theme = this.state.theme();
      this.monaco?.editor.setTheme(theme === 'light' ? 'vs' : 'vs-dark');
    });
    effect(() => {
      const two = this.sideBySide();
      this.diff?.updateOptions({ renderSideBySide: two, useInlineViewWhenSpaceIsLimited: two });
    });
    // draw the notes, the picked node and the boxes again whenever any of them changes
    effect(() => {
      this.built(); this.groups(); this.active(); this.showAll(); this.state.picked(); this.open(); this.editing();
      untracked(() => this.render());
    });
  }

  ngOnDestroy() {
    this.dispose();
  }

  private async show(f: CodeFile | null) {
    const seq = ++this.pickSeq;
    this.state.picked.set(null); this.editing.set(null); this.open.set(new Set());
    this.revealed = null;
    if (!f) { this.dispose(); this.message.set(null); return; }
    if (f.skip) { this.dispose(); this.message.set(`${f.path} is not shown: ${f.skip}.`); return; }
    try {
      this.monaco ??= await loadMonaco();
    } catch (e) {
      this.message.set((e as Error).message);
      return;
    }
    if (seq !== this.pickSeq) return;
    this.message.set(null);
    this.build(f);
  }

  private dispose() {
    this.clearZones();
    this.decorations?.clear();
    this.decorations = null;
    this.diff?.dispose(); this.single?.dispose();
    this.models.forEach((m) => m.dispose());
    this.diff = this.single = this.ed = null;
    this.models = [];
  }

  private build(f: CodeFile) {
    this.dispose();
    const m = this.monaco!;
    m.editor.setTheme(this.state.theme() === 'light' ? 'vs' : 'vs-dark');
    const host = this.host().nativeElement;
    const language = languageOf(f.path);
    const common: Monaco.editor.IEditorOptions = {
      readOnly: true, domReadOnly: true, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
      fontSize: 13, lineHeight: 20, fontFamily: "Menlo, Monaco, 'Courier New', monospace", renderLineHighlight: 'none', contextmenu: false, glyphMargin: false,
      readOnlyMessage: { value: 'Select code, or click in it, to point at a node' }, stickyScroll: { enabled: true },
    };
    // a changed file is a diff; an added one is all new, so it is shown alone, as an unchanged one is
    if (f.status === 'M' || f.status === 'D') {
      this.diff = m.editor.createDiffEditor(host, {
        ...common, originalEditable: false, renderSideBySide: this.sideBySide(), useInlineViewWhenSpaceIsLimited: this.sideBySide(), ignoreTrimWhitespace: false, renderOverviewRuler: true,
        hideUnchangedRegions: { enabled: !this.whole(), contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
      });
      const original = m.editor.createModel(f.original ?? '', language);
      const modified = m.editor.createModel(f.modified ?? '', language);
      this.models = [original, modified];
      this.diff.setModel({ original, modified });
      this.ed = this.diff.getModifiedEditor();
      // a changed file opens at its first change, unless a note says where
      const once = this.diff.onDidUpdateDiff(() => {
        once.dispose();
        if (this.active() && this.notes().some((n) => n.id === this.active())) return;
        const first = this.diff?.getLineChanges()?.[0];
        if (first) this.ed?.revealLineNearTop(Math.max(1, first.modifiedStartLineNumber || first.originalStartLineNumber));
      });
    } else {
      const model = m.editor.createModel(f.modified ?? '', language);
      this.models = [model];
      this.single = m.editor.create(host, { ...common, model });
      this.ed = this.single;
    }
    const ed = this.ed;
    this.decorations = ed.createDecorationsCollection();
    ed.onMouseUp((e) => void this.mouseUp(e));
    ed.onKeyDown((e) => this.key(e));
    ed.onDidLayoutChange(() => this.fit());
    this.built.update((n) => n + 1);
  }

  // ---- pointing ----

  private async mouseUp(e: Monaco.editor.IEditorMouseEvent) {
    const m = this.monaco!, ed = this.ed, f = this.file();
    const T = m.editor.MouseTargetType;
    if (!ed || !f || ![T.CONTENT_TEXT, T.CONTENT_EMPTY, T.GUTTER_LINE_NUMBERS, T.GUTTER_LINE_DECORATIONS].includes(e.target.type)) return;
    const s = ed.getSelection();
    if (!s) return;
    const seq = ++this.pickSeq;
    let got;
    try {
      got = await this.api.point(f.path, 'modified', { from_line: s.startLineNumber, from_char: s.startColumn, to_line: s.endLineNumber, to_char: s.endColumn });
    } catch { return; }
    if (seq !== this.pickSeq || this.file() !== f) return;
    // a node that has notes already: open them (Lowgular's upsertPointer: one pointer per node)
    const g = this.groups().find((x) => samePlace(x.place, got.pointer));
    if (g) {
      this.state.picked.set(null);
      this.open.update((o) => new Set(o).add(g.key));
      this.select.emit(g.notes[0].id);
      return;
    }
    this.state.picked.set({ path: f.path, list: [got.pointer, ...got.wider], at: 0 });
    if (this.active()) this.select.emit(null);
    ed.setSelection(new m.Selection(s.positionLineNumber, s.positionColumn, s.positionLineNumber, s.positionColumn));
  }

  private key(e: Monaco.IKeyboardEvent) {
    const m = this.monaco!;
    if (!this.state.picked()) return;
    if (e.altKey && (e.keyCode === m.KeyCode.UpArrow || e.keyCode === m.KeyCode.DownArrow)) {
      this.state.widen(e.keyCode === m.KeyCode.UpArrow ? 1 : -1);
    } else if (e.keyCode === m.KeyCode.Escape) {
      this.state.picked.set(null);
    } else if (e.keyCode === m.KeyCode.Enter) {
      this.state.focusNote.update((n) => n + 1);
    } else return;
    e.preventDefault(); e.stopPropagation();
  }

  // ---- drawing ----

  private clearZones() {
    const ed = this.ed;
    if (!ed) { this.zones = []; return; }
    const zones = this.zones;
    this.zones = [];
    ed.changeViewZones((a) => zones.forEach((z) => a.removeZone(z.id)));
    zones.forEach((z) => { z.ro.disconnect(); ed.removeOverlayWidget(z.overlay); });
  }

  /** A piece of the page in the editor, after a line: its room is a view zone, it is an overlay widget kept on it. */
  private zone(afterLine: number, dom: HTMLElement, ordinal: number) {
    const ed = this.ed!;
    dom.classList.add('vd-zone');
    const overlayId = `vd-zone-${++this.zoneSeq}`;
    const overlay: Monaco.editor.IOverlayWidget = { getId: () => overlayId, getDomNode: () => dom, getPosition: () => null };
    ed.addOverlayWidget(overlay);
    this.place(dom);
    const zone: Monaco.editor.IViewZone = {
      afterLineNumber: Math.max(0, afterLine), heightInPx: Math.max(dom.offsetHeight, 20), domNode: el('div'), ordinal,
      suppressMouseDown: true,
      onDomNodeTop: (top) => { dom.style.top = `${top}px`; },
    };
    let id = '';
    ed.changeViewZones((a) => { id = a.addZone(zone); });
    // the box grows (a text box opens, a note is edited): its room grows with it
    const ro = new ResizeObserver(() => {
      const h = dom.offsetHeight;
      if (h && h !== zone.heightInPx) { zone.heightInPx = h; ed.changeViewZones((a) => a.layoutZone(id)); }
    });
    ro.observe(dom);
    this.zones.push({ id, overlay, ro });
  }

  private place(dom: HTMLElement) {
    const l = this.ed!.getLayoutInfo();
    dom.style.left = `${l.contentLeft}px`;
    dom.style.width = `${Math.max(240, Math.min(l.contentWidth - l.verticalScrollbarWidth - 12, 860))}px`;
  }
  private fit() {
    for (const z of this.zones) this.place(z.overlay.getDomNode());
  }

  private render() {
    const m = this.monaco, ed = this.ed;
    if (!m || !ed || !this.decorations) return;
    this.clearZones();
    const active = this.active();
    const decos: Monaco.editor.IModelDeltaDecoration[] = [];
    const range = (p: Pointer) => new m.Range(p.from_line, p.from_char, p.to_line, p.to_char);

    for (const g of this.groups()) {
      const on = g.notes.some((n) => n.id === active);
      decos.push({
        range: range(g.place),
        options: {
          className: on ? 'vd-ptr vd-on' : 'vd-ptr', stickiness: m.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          overviewRuler: { color: on ? '#e8590c' : '#1c58d9', position: m.editor.OverviewRulerLane.Right },
          linesDecorationsClassName: on ? 'vd-ptr-line vd-on' : 'vd-ptr-line',
        },
      });
      const opened = this.showAll() || on || this.open().has(g.key);
      this.zone(g.place.from_line - 1, this.bar(g, opened, on), 20);
      if (opened) this.zone(g.place.to_line, this.box(g, on), 10);
    }

    const p = this.state.picked();
    if (p && p.path === this.file()?.path) {
      const ptr = p.list[p.at];
      decos.push({ range: range(ptr), options: { className: 'vd-pick', linesDecorationsClassName: 'vd-pick-line',
        overviewRuler: { color: '#3794ff', position: m.editor.OverviewRulerLane.Full } } });
      if (this.revealedPick !== ptr) { this.revealedPick = ptr; ed.revealRangeInCenterIfOutsideViewport(range(ptr)); }
    }
    this.decorations.set(decos);

    // the note in the address: its node in view, once
    if (active && active !== this.revealed) {
      const g = this.groups().find((x) => x.notes.some((n) => n.id === active));
      if (g) {
        this.revealed = active;
        ed.revealRangeInCenterIfOutsideViewport(range(g.place));
      }
    }
    if (!active) this.revealed = null;
  }

  /** The line above a noted node: how many notes, and the switch that shows or hides them. */
  private bar(g: Group, opened: boolean, on: boolean): HTMLElement {
    const bar = el('div', 'vd-bar' + (on ? ' vd-on' : ''));
    const b = el('button', 'vd-lens', `${opened ? '▾' : '▸'} ${g.notes.length} ${g.notes.length === 1 ? 'note' : 'notes'}`);
    b.type = 'button';
    b.title = opened ? 'Hide the notes on this node' : 'Show the notes on this node';
    b.dataset['a'] = 'toggle-notes';
    b.onclick = () => {
      if (opened) {
        this.open.update((o) => { const n = new Set(o); n.delete(g.key); return n; });
        if (on) this.select.emit(null);
      } else {
        this.open.update((o) => new Set(o).add(g.key));
        this.select.emit(g.notes[0].id);
      }
    };
    bar.append(b, el('span', 'vd-kind', `${g.place.kind ?? 'lines'} · ${lines(g.place)}`));
    return bar;
  }

  /** The notes on a node, under it: the words, whose they are, and for one's own: change, remove; and one more note. */
  private box(g: Group, on: boolean): HTMLElement {
    const box = el('div', 'vd-box' + (on ? ' vd-on' : ''));
    for (const n of g.notes) {
      const item = el('div', 'vd-note' + (n.id === this.active() ? ' vd-on' : ''));
      item.dataset['n'] = n.id;
      if (this.editing() === n.id) {
        item.append(this.form(n.note, async (text) => { await this.state.update(n.id, text); this.editing.set(null); }, () => this.editing.set(null)));
      } else {
        const text = el('p', 'vd-text', n.note);
        const meta = el('div', 'vd-meta');
        if (!this.state.mine(n)) meta.append(el('span', 'vd-who', n.reviewer));
        if (this.state.mine(n)) {
          const edit = el('button', 'link', 'Edit'); edit.type = 'button'; edit.dataset['a'] = 'edit';
          edit.onclick = () => this.editing.set(n.id);
          const del = el('button', 'link del', 'Remove'); del.type = 'button'; del.dataset['a'] = 'del';
          del.onclick = async () => { if (confirm('Remove this note?')) { await this.state.remove(n.id).catch(() => undefined); if (this.active() === n.id) this.select.emit(null); } };
          meta.append(edit, del);
        }
        item.append(text, meta);
        item.onclick = (e) => { if (!(e.target as HTMLElement).closest('button')) this.select.emit(n.id); };
      }
      box.append(item);
    }
    const foot = el('div', 'vd-foot');
    if (this.state.canEdit()) {
      const more = el('button', 'link', '+ Another note on this node'); more.type = 'button'; more.dataset['a'] = 'add-another';
      more.onclick = () => {
        const f = this.file();
        if (!f) return;
        this.state.picked.set({ path: f.path, list: [g.place], at: 0 });
        this.state.focusNote.update((n) => n + 1);
      };
      foot.append(more);
    }
    const close = el('button', 'link', 'Close'); close.type = 'button'; close.dataset['a'] = 'close';
    close.onclick = () => {
      this.open.update((o) => { const s = new Set(o); s.delete(g.key); return s; });
      if (on) this.select.emit(null);
    };
    foot.append(el('span', 'sp'), close);
    box.append(foot);
    return box;
  }

  /** A text box with Save and Cancel; ⌘↵ saves, Esc cancels. What is typed is what is saved. */
  private form(text: string, save: (text: string) => Promise<void>, cancel: () => void): HTMLElement {
    const form = el('div', 'vd-form');
    const area = el('textarea', 'note-text');
    area.placeholder = 'Your note, in your own words';
    area.value = text;
    const go = async () => {
      if (!area.value.trim()) return;
      area.disabled = true;
      try { await save(area.value); } catch { area.disabled = false; }
    };
    area.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') cancel();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void go();
    };
    const row = el('div', 'row');
    const c = el('button', 'btn', 'Cancel'); c.type = 'button'; c.dataset['a'] = 'cancel'; c.onclick = cancel;
    const s = el('button', 'btn primary', 'Save'); s.type = 'button'; s.dataset['a'] = 'save'; s.onclick = () => void go();
    row.append(c, s);
    form.append(area, row);
    setTimeout(() => { area.focus(); area.selectionStart = area.value.length; });
    return form;
  }
}
