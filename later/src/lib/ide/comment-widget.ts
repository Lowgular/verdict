export class CommentWidget {
  private readonly _domNode: HTMLElement;
  private readonly _lineNumber: number;
  private readonly _onClose: (() => void) | undefined;

  constructor(
    content: string,
    lineNumber: number,
    classes: string[] = [],
    onClose?: () => void,
  ) {
    this._lineNumber = lineNumber;
    this._onClose = onClose;
    this._domNode = this._createDomNode(content, classes);
  }
  private _createDomNode(content: string, classes: string[]): HTMLElement {
    const domNode = document.createElement('div');

    domNode.classList.add(...classes);

    // Full-width & box sizing so padding/borders don't shrink it
    domNode.setAttribute('role', 'region');
    domNode.setAttribute('aria-label', 'Review comments');
    domNode.style.display = 'block';
    domNode.style.width = '100%';
    domNode.style.minWidth = '100%';
    domNode.style.boxSizing = 'border-box';

    // Your design tokens
    domNode.style.background = 'var(--surface)';
    domNode.style.color = 'var(--text)';
    domNode.style.padding = 'var(--pad-2)';
    domNode.style.border = '1px solid var(--container-outline-weak)';
    domNode.style.borderRadius = 'var(--radius)';
    domNode.style.position = 'relative';
    domNode.style.boxShadow = 'var(--card-shadow)';

    // Content wrapper — also force full width
    const contentWrapper = document.createElement('div');
    contentWrapper.style.display = 'block';
    contentWrapper.style.width = '100%';
    contentWrapper.style.maxWidth = '100%';
    contentWrapper.style.boxSizing = 'border-box';
    contentWrapper.innerHTML = content;

    // Close button
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.textContent = 'Close';
    closeButton.style.appearance = 'none';
    closeButton.style.background = 'transparent';
    closeButton.style.border = '0';
    closeButton.style.color = 'var(--primary)';
    closeButton.style.fontWeight = '700';
    closeButton.style.fontSize = '12px';
    closeButton.style.padding = '0';
    closeButton.style.marginTop = '8px';
    closeButton.style.cursor = 'pointer';
    closeButton.style.lineHeight = '1';
    closeButton.style.borderRadius = '6px';
    closeButton.addEventListener(
      'mouseenter',
      () => (closeButton.style.textDecoration = 'underline'),
    );
    closeButton.addEventListener(
      'mouseleave',
      () => (closeButton.style.textDecoration = 'none'),
    );
    closeButton.addEventListener('focus', () => {
      closeButton.style.outline = '2px solid var(--primary)';
      closeButton.style.outlineOffset = '2px';
    });
    closeButton.addEventListener('blur', () => {
      closeButton.style.outline = 'none';
      closeButton.style.outlineOffset = '0';
    });
    closeButton.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._onClose?.();
    });

    domNode.appendChild(contentWrapper);
    domNode.appendChild(closeButton);
    return domNode;
  }

  // private _createDomNode(content: string, classes: string[]): HTMLElement {
  //   const domNode = document.createElement('div');

  //   domNode.classList.add(
  //     ...classes,
  //     'w-100',
  //     'bg-dark',
  //     'text-light',
  //     'p-2',
  //     'border',
  //     'border-1',
  //     'position-relative',
  //   );

  //   // Create content wrapper
  //   const contentWrapper = document.createElement('div');
  //   contentWrapper.innerHTML = content;

  //   // Create close button
  //   const closeButton = document.createElement('button');
  //   closeButton.innerHTML = 'Close';
  //   closeButton.classList.add(
  //     'btn',
  //     'btn-sm',
  //     'border-0',
  //     'bg-transparent',
  //     'text-primary',
  //     'fw-bold',
  //     'p-0',
  //     'mt-2',
  //   );
  //   closeButton.style.cursor = 'pointer';
  //   closeButton.style.lineHeight = '1';

  //   closeButton.addEventListener('click', (e) => {
  //     e.preventDefault();
  //     e.stopPropagation();
  //     if (this._onClose) {
  //       this._onClose();
  //     }
  //   });

  //   domNode.appendChild(contentWrapper);
  //   domNode.appendChild(closeButton);

  //   return domNode;
  // }

  getDomNode(): HTMLElement {
    return this._domNode;
  }

  getPosition() {
    return {
      position: {
        lineNumber: this._lineNumber,
        column: 0,
      },
      preference: [2],
    };
  }

  getId(): string {
    return `pattern-comment`;
  }
}
