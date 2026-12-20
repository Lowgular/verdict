import {
  Directive,
  ElementRef,
  HostListener,
  Input,
  OnInit,
  inject,
} from '@angular/core';

@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector
  selector: '[lgResize]',
})
export class LgResizeDirective implements OnInit {
  /** Root element whose CSS variable gets updated (e.g., the .ide or .ide-center) */
  @Input({ required: true }) ide!: HTMLElement | ElementRef<HTMLElement>;
  /** Optional override; else read from aria-variable on the gutter */
  @Input() variable?: string;

  private rootEl!: HTMLElement;
  private dragging = false;
  private orientation: 'horizontal' | 'vertical' = 'horizontal';
  private unit: '%' | 'px' = '%';
  private min = 10; // as % or px depending on unit
  private max = 90;
  private el = inject(ElementRef<HTMLElement>);

  // NEW: tell the directive which edge the handle represents
  private edge: 'left' | 'right' | 'top' | 'bottom' = 'left';

  ngOnInit(): void {
    this.rootEl =
      this.ide instanceof ElementRef ? this.ide.nativeElement : this.ide;

    const host = this.el.nativeElement;
    const o = host.getAttribute('aria-orientation');
    if (o === 'vertical') this.orientation = 'vertical';

    // NEW: which edge to measure from
    const eAttr = host.getAttribute('aria-edge');
    if (
      eAttr === 'right' ||
      eAttr === 'bottom' ||
      eAttr === 'top' ||
      eAttr === 'left'
    ) {
      this.edge = eAttr;
    } else {
      // sensible default per orientation
      this.edge = this.orientation === 'vertical' ? 'top' : 'left';
    }

    const unitAttr = host.getAttribute('aria-unit');
    this.unit = unitAttr === 'px' ? 'px' : '%';

    const minAttr = host.getAttribute('aria-min');
    const maxAttr = host.getAttribute('aria-max');
    if (minAttr != null) this.min = parseFloat(minAttr);
    if (maxAttr != null) this.max = parseFloat(maxAttr);

    if (!this.variable) {
      const v = host.getAttribute('aria-variable');
      this.variable =
        v || (this.orientation === 'vertical' ? '--editor-h' : '--left-w');
    }

    host.setAttribute('role', 'separator');
    host.setAttribute('aria-valuemin', String(this.min));
    host.setAttribute('aria-valuemax', String(this.max));
    host.setAttribute('aria-valuenow', this.readNowValue());
  }

  @HostListener('document:pointermove', ['$event'])
  onMove(e: PointerEvent) {
    if (!this.dragging) return;

    const rect = this.rootEl.getBoundingClientRect();
    let raw: number;

    if (this.orientation === 'vertical') {
      if (this.edge === 'bottom') {
        // measure from bottom edge
        const y = rect.bottom - e.clientY;
        raw = this.unit === '%' ? (y / rect.height) * 100 : y;
      } else {
        // top (default)
        const y = e.clientY - rect.top;
        raw = this.unit === '%' ? (y / rect.height) * 100 : y;
      }
    } else {
      if (this.edge === 'right') {
        // measure from right edge
        const x = rect.right - e.clientX;
        raw = this.unit === '%' ? (x / rect.width) * 100 : x;
      } else {
        // left (default)
        const x = e.clientX - rect.left;
        raw = this.unit === '%' ? (x / rect.width) * 100 : x;
      }
    }

    const clamped = Math.max(this.min, Math.min(this.max, raw));
    const formatted =
      this.unit === '%' ? `${clamped.toFixed(2)}%` : `${Math.round(clamped)}px`;

    this.rootEl.style.setProperty(this.variable!, formatted);
    this.el.nativeElement.setAttribute(
      'aria-valuenow',
      this.unit === '%' ? clamped.toFixed(0) : String(Math.round(clamped)),
    );
  }

  private readNowValue(): string {
    const v = getComputedStyle(this.rootEl)
      .getPropertyValue(this.variable!)
      .trim();
    return v || (this.unit === '%' ? '0' : '0');
  }

  @HostListener('pointerdown', ['$event'])
  onDown(e: PointerEvent) {
    this.dragging = true;
    this.el.nativeElement.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  @HostListener('document:pointerup', ['$event'])
  @HostListener('document:pointercancel', ['$event'])
  onUp(e: PointerEvent) {
    // if (!this.dragging) return;
    this.dragging = false;
    // try {
    this.el.nativeElement.releasePointerCapture(e.pointerId);
    // } catch {}
  }
}
