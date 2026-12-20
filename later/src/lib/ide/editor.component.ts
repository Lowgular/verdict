import {
  AfterViewInit,
  Component,
  ElementRef,
  inject,
  input,
  OnDestroy,
  signal,
  ViewChild,
  ViewEncapsulation,
} from '@angular/core';
import { EditorType, EditorUiService } from './editor.ui-service';
import { FlatFileSystem, resolveLanguageFromFile } from './utils';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'lg-editor',
  templateUrl: './editor.component.html',
  encapsulation: ViewEncapsulation.None,
  styles: `
    .contentWidgets {
      width: 100%; // otherwise the content widgets will not expand width!
    }
    .lg-review-widget {
      min-width: auto !important;
    }
  `,
  standalone: true,
  imports: [],
})
// eslint-disable-next-line @angular-eslint/component-class-suffix
export class EditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild('editor')
  public editorContent!: ElementRef<HTMLDivElement>;

  private readonly editorUiService = inject(EditorUiService);

  filesSystem = input.required<FlatFileSystem>();

  protected activeFile = signal<string | undefined>(undefined);

  currentPath = this.activeFile.asReadonly();

  editorOptions = {
    theme: 'vs-dark',
    language: 'typescript',
    minimap: {
      enabled: false,
    },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    isReadonly: true,
  };

  activate(path: string) {
    const fileContent = this.filesSystem()[path] ?? '';
    this.editorUiService.createModel(
      fileContent,
      resolveLanguageFromFile(path),
    );
    this.activeFile.set(path);
  }

  deactivate() {
    // this.editorUiService.clearDiffModel();
    this.activeFile.set(undefined);
  }

  async ngAfterViewInit() {
    this.editorUiService.loadEditor().then(() => {
      // const nodeFiles = await this.webContainerService.readFiles(NODE_MODULES_PATH);
      // this.editorUiService.addNodeModulesTypeDefinitions(nodeFiles);
      // this.editorUiService.addTypeDefinitions(this.filesSystem());

      this.editorUiService.setTypescriptConfiguration();
      this.editorUiService.createEditor(this.editorContent.nativeElement, {
        ...this.editorOptions,
        readOnly: true,
      });

      this.editorUiService.registerShowCommentCommand();
      // this.editorUiService.registerShowCommentCommand();
    });
  }

  ngOnDestroy() {
    this.editorUiService.disposeEditor();
  }

  registerSelectionListener(
    callback: (selection: any, fileContent: string, editor: EditorType) => void,
  ) {
    this.editorUiService.registerSelectionListener(callback);
  }

  highlight(
    data: {
      editor: EditorType;
      range: {
        startLineNumber: number;
        startColumn: number;
        endLineNumber: number;
        endColumn: number;
      };
      color: string;
      opacity: number;
    }[],
  ) {
    this.editorUiService.createHighlightRanges(data);
  }
}
