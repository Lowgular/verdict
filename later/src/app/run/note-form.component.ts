import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, input, output, viewChild } from '@angular/core';

/** The box a note is written in. What is typed is what is saved: not trimmed, not reworded. */
@Component({
  selector: 'rv-note-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <textarea #box class="note-text" placeholder="Your note, in your own words" [value]="text()"
              (keydown)="key($event)"></textarea>
    <div class="row">
      <button type="button" class="btn" data-a="cancel" (click)="cancel.emit()">Cancel</button>
      <button type="button" class="btn primary" data-a="save" (click)="submit()">Save</button>
    </div>
  `,
})
export class NoteFormComponent implements AfterViewInit {
  readonly text = input('');
  readonly save = output<string>();
  readonly cancel = output<void>();
  private readonly box = viewChild.required<ElementRef<HTMLTextAreaElement>>('box');

  ngAfterViewInit() {
    const el = this.box().nativeElement;
    el.focus();
    el.selectionStart = el.value.length;
  }

  protected key(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Escape') this.cancel.emit();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) this.submit();
  }

  protected submit() {
    const value = this.box().nativeElement.value;
    if (value.trim()) this.save.emit(value);
  }
}
