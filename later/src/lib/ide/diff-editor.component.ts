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
import { MarkdownModule, MarkdownService } from 'ngx-markdown';
import { EditorType, EditorUiService } from './editor.ui-service';
import { FlatFileSystem, resolveLanguageFromFile } from './utils';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'lg-diff-editor',
  templateUrl: './diff-editor.component.html',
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
  imports: [MarkdownModule],
})
// eslint-disable-next-line @angular-eslint/component-class-suffix
export class DiffEditorComponent implements AfterViewInit, OnDestroy {
  private readonly markdownService = inject(MarkdownService);

  @ViewChild('editor')
  public editorContent!: ElementRef<HTMLDivElement>;

  private readonly editorUiService = inject(EditorUiService);

  originalFilesSystem = input.required<FlatFileSystem>();
  modifiedFilesSystem = input.required<FlatFileSystem>();

  /** Added for this tool: Monaco's theme ('vs' is the light one). */
  theme = input('vs-dark');
  /** Added for this tool: false shows a .md file as a diff like any other, so a note can be put on its lines. */
  renderMarkdown = input(true);
  /** Added for this tool: true once Monaco is loaded and the editor is there; activate() needs it. */
  private readonly _ready = signal(false);
  readonly ready = this._ready.asReadonly();

  protected activeFile = signal<string | undefined>(undefined);

  protected isMarkdown() {
    return this.renderMarkdown() && !!this.activeFile()?.endsWith('.md');
  }

  currentPath = this.activeFile.asReadonly();

  /** Line and column of the cursor (1-based). Shown when a code file is active. */
  protected cursorPosition = signal<{
    lineNumber: number;
    column: number;
  } | null>(null);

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
    const originalContent = this.originalFilesSystem()[path] ?? '';
    const modifiedContent = this.modifiedFilesSystem()[path] ?? '';
    this.editorUiService.createDiffModel(
      originalContent,
      modifiedContent,
      resolveLanguageFromFile(path),
    );
    this.activeFile.set(path);
  }

  deactivate() {
    // this.editorUiService.clearDiffModel();
    this.activeFile.set(undefined);
    this.cursorPosition.set(null);
  }

  async ngAfterViewInit() {
    this.editorUiService.loadEditor().then(() => {
      // const nodeFiles = await this.webContainerService.readFiles(NODE_MODULES_PATH);
      // this.editorUiService.addNodeModulesTypeDefinitions(nodeFiles);
      // this.editorUiService.addTypeDefinitions(this.filesSystem());

      this.editorUiService.setTypescriptConfiguration();
      this.editorUiService.createDiffEditor(this.editorContent.nativeElement, {
        ...this.editorOptions,
        theme: this.theme(),
        readOnly: true,
      });

      this.editorUiService.registerCursorPositionListener((pos) =>
        this.cursorPosition.set(pos),
      );
      this.editorUiService.registerShowCommentCommand();
      this._ready.set(true);
    });
  }

  ngOnDestroy() {
    this._ready.set(false);
    this.editorUiService.disposeEditor();
  }

  originalMarkdown() {
    return this.markdownService.parse(
      this.originalFilesSystem()[this.activeFile() ?? ''],
    ) as string;
  }

  modifiedMarkdown() {
    return this.markdownService.parse(
      this.modifiedFilesSystem()[this.activeFile() ?? ''],
    ) as string;
  }

  registerSelectionListener(
    callback: (selection: any, fileContent: string, editor: EditorType) => void,
  ) {
    this.editorUiService.registerSelectionListener(callback);
  }

  /** Added for this tool: scrolls the open file to its first change. */
  revealFirstDiff() {
    this.editorUiService.revealFirstDiff();
  }

  /** Added for this tool: scrolls to a range that a comment is on and makes its highlight the strong one. */
  focusRange(
    editor: EditorType,
    range: {
      startLineNumber: number;
      startColumn: number;
      endLineNumber: number;
      endColumn: number;
    },
  ) {
    this.editorUiService.revealLineInCenter(editor, range.startLineNumber);
    this.editorUiService.resetHighlight(range, editor);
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
    this.editorUiService.revealLineInCenter(
      data[0].editor,
      data[0].range.startLineNumber,
    );
  }
}
