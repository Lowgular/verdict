/* eslint-disable @angular-eslint/component-selector */
import {
  ChangeDetectionStrategy,
  Component,
  contentChild,
  effect,
  output,
  Signal,
  signal,
} from '@angular/core';
import { FileTabComponent } from './file-tab.component';
import { LgResizeDirective } from './ide-gutter.directive';
import { EditorOptions } from './model';
import { ReadonlyProjectExplorerComponent } from './readonly-project-explorer.component';

interface EditorComponent {
  activate(path: string): void;
  deactivate(): void;
}

@Component({
  selector: 'lg-ide',
  templateUrl: './ide.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./ide.component.scss'],
  imports: [LgResizeDirective],
})
// eslint-disable-next-line @angular-eslint/component-class-suffix
export class IDEComponent {
  private readonly editor: Signal<EditorComponent | undefined> =
    contentChild('editor');
  private readonly projectExplorer = contentChild(
    ReadonlyProjectExplorerComponent,
  );
  private readonly fileTab = contentChild(FileTabComponent);

  pathChanged = output<string | undefined>();

  options: EditorOptions = { readOnly: false };

  leftPane = contentChild('left', { descendants: true });
  bottomPane = contentChild('bottom', { descendants: true });
  rightPane = contentChild('right', { descendants: true });

  protected readonly layout = signal({
    left: false,
    right: false,
    bottom: false,
  });

  constructor() {
    effect(() => {
      this.layout.set({
        left: !!this.leftPane(),
        right: !!this.rightPane(),
        bottom: !!this.bottomPane(),
      });
    });

    effect(() => {
      const projectExplorer = this.projectExplorer();
      if (projectExplorer) {
        projectExplorer.clickedFile.subscribe((path) =>
          this.toggleSelection(path),
        );
      }
    });

    effect(() => {
      const fileTab = this.fileTab();
      if (fileTab) {
        fileTab.selected.subscribe((path) => {
          this.toggleSelection(path);
        });
      }
    });
  }

  toggleSelection(path: string | undefined): void {
    if (path === undefined) {
      this.unselectFile();
    } else {
      this.selectFile(path);
    }
    this.pathChanged.emit(path);
  }

  selectFile(path: string): void {
    this.fileTab()?.activate(path);
    this.editor()?.activate(path);
    this.projectExplorer()?.activate(path);
  }

  unselectFile() {
    this.projectExplorer()?.deactivate();
    this.fileTab()?.deactivate();
    this.editor()?.deactivate();
  }

  toggleLeft() {
    this.layout.set({ ...this.layout(), left: !this.layout().left });
  }
  toggleRight() {
    this.layout.set({ ...this.layout(), right: !this.layout().right });
  }

  toggleBottom() {
    this.layout.set({ ...this.layout(), bottom: !this.layout().bottom });
  }
}
