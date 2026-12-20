import { Injectable } from '@angular/core';
import type * as monaco from 'monaco-editor';
import * as Prism from 'prismjs';
import { FlatFileSystem } from './utils';

import { CommentWidget } from './comment-widget';
import { getExports, getImports } from './ts-utils';
import { getIconFromColor, resolveLanguageFromFile } from './utils';

export type EditorType = 'original' | 'modified' | 'default';

@Injectable({ providedIn: 'root' })
export class EditorUiService {
  monaco!: typeof monaco;
  private editor?: monaco.editor.IStandaloneCodeEditor;
  private diffEditor?: monaco.editor.IStandaloneDiffEditor;
  fired = false;
  private srcExports: string[] = [];
  private nodeExports: string[] = [];
  private nodeModulesExtraLibs: any = [];
  // Adapted for this tool: the ids are kept per editor. One shared list lost the ids of one side of a diff as
  // soon as the other side was touched, so highlights of removed comments stayed on screen.
  private _highlightDecorationIds = new Map<
    monaco.editor.IStandaloneCodeEditor,
    string[]
  >();
  private _viewZoneIds = new Set<string>();
  private activeWidgets: Map<string, CommentWidget> = new Map();
  private activeCodeLensIds: Map<string, monaco.IDisposable> = new Map();
  private _selectionListener: monaco.IDisposable | undefined;
  private _cursorPositionDisposables: monaco.IDisposable[] = [];

  getEditor(): monaco.editor.IStandaloneCodeEditor | undefined {
    if (this.editor) {
      return this.editor;
    }
    if (this.diffEditor) {
      return this.diffEditor.getModifiedEditor();
    }
    return undefined;
  }

  getActiveEditors(): monaco.editor.IStandaloneCodeEditor[] {
    const editors: monaco.editor.IStandaloneCodeEditor[] = [];
    if (this.editor) {
      editors.push(this.editor);
    }
    if (this.diffEditor) {
      editors.push(this.diffEditor.getModifiedEditor());
      editors.push(this.diffEditor.getOriginalEditor());
    }
    return editors;
  }

  getEditorByType(
    type: EditorType,
  ): monaco.editor.IStandaloneCodeEditor | undefined {
    if (type === 'default') {
      return this.editor;
    }
    if (type === 'modified') {
      return this.diffEditor?.getModifiedEditor();
    }
    if (type === 'original') {
      return this.diffEditor?.getOriginalEditor();
    }
    return undefined;
  }

  async setSuggestions() {
    const completionItemProvider: monaco.languages.CompletionItemProvider = {
      provideCompletionItems: (
        model: monaco.editor.ITextModel,
        position: monaco.Position,
        context: monaco.languages.CompletionContext,
        token: monaco.CancellationToken,
      ): monaco.languages.ProviderResult<monaco.languages.CompletionList> => {
        const imports = getImports(model);

        const word = model.getWordUntilPosition(position);

        const availableImports = [
          ...this.srcExports,
          ...this.nodeExports,
        ].filter((exp) => exp.includes(word.word) && !imports.includes(exp));

        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };

        return {
          suggestions: availableImports.map((identifier) => ({
            command: {
              id: 'editor.action.quickFix',
              title: `Import ${identifier}`,
              arguments: [],
              tooltip: `Import ${identifier}`,
            },
            label: identifier,
            kind: 9, // FIXME: Mat Hardcoded kind, what should be here?
            documentation: `Import ${identifier}`,
            insertText: identifier,
            range: range,
          })),
        };
      },
    };

    this.monaco.languages.registerCompletionItemProvider(
      'typescript',
      completionItemProvider,
    );
  }

  registerShowCommentCommand() {
    this.monaco.editor.addCommand({
      id: 'showComment',
      run: (...args) => {
        // console.log('showComment', args);
        let content = '',
          range: monaco.IRange | null = null,
          editor: EditorType = 'default';
        if (args.length === 5) {
          [, content, range, editor] = args;
        } else if (args.length === 2) {
          [, [content, range, editor]] = args;
        }

        const fallbackColor = 'info';

        if (content && range && fallbackColor && editor) {
          this.revealLineInCenter(editor, range.endLineNumber);
          // this.highlightExistingRange(range);
          this.resetHighlight(range, editor);
          setTimeout(() => {
            const widgetNode = this.addWidget(
              editor,
              content,
              range.endLineNumber,
              ['lg-review-widget'],
            );

            if (widgetNode) {
              this.addEmptyViewZone(
                editor,
                {
                  afterLineNumber: range.endLineNumber,
                  heightInPixels: widgetNode.offsetHeight,
                },
                [],
              );
              Prism.highlightAllUnder(widgetNode);
            }
          });
        }
      },
    });
  }

  registerCursorPositionListener(
    callback: (position: { lineNumber: number; column: number }) => void,
  ): void {
    this._cursorPositionDisposables.forEach((d) => d.dispose());
    this._cursorPositionDisposables = [];
    const editors = this.getActiveEditors();
    editors.forEach((editor) => {
      const d = editor.onDidChangeCursorPosition((e) => {
        callback({
          lineNumber: e.position.lineNumber,
          column: e.position.column,
        });
      });
      this._cursorPositionDisposables.push(d);
      const pos = editor.getPosition();
      if (pos) {
        callback({ lineNumber: pos.lineNumber, column: pos.column });
      }
    });
  }

  registerSelectionListener(
    callback: (
      selection: monaco.IRange | null,
      fileContent: string,
      editor: EditorType,
    ) => void,
  ) {
    this._selectionListener?.dispose();

    const selectionHandler = (
      editor: monaco.editor.IStandaloneCodeEditor,
      editorType: EditorType,
    ) => {
      const selection = editor!.getSelection();
      const fileContent = editor!.getValue(); // Get entire file content
      callback(selection, fileContent, editorType);
    };
    // Adapted for this tool: the listeners are kept, so registering again replaces them.
    const disposables: monaco.IDisposable[] = [];
    if (this.editor) {
      disposables.push(
        this.editor.onMouseUp((e) => selectionHandler(this.editor!, 'default')),
      );
    }
    if (this.diffEditor) {
      const modifiedEditor = this.diffEditor.getModifiedEditor();
      disposables.push(
        modifiedEditor.onMouseUp((e) =>
          selectionHandler(modifiedEditor, 'modified'),
        ),
      );
      const originalEditor = this.diffEditor.getOriginalEditor();
      disposables.push(
        originalEditor.onMouseUp((e) =>
          selectionHandler(originalEditor, 'original'),
        ),
      );
    }
    this._selectionListener = {
      dispose: () => disposables.forEach((d) => d.dispose()),
    };
  }

  private _firstDiffListener: monaco.IDisposable | undefined;

  /** Added for this tool: scrolls a diff to its first change, once the diff is computed. */
  revealFirstDiff() {
    const diffEditor = this.diffEditor;
    this._firstDiffListener?.dispose();
    this._firstDiffListener = undefined;
    if (!diffEditor) return;
    if (diffEditor.getLineChanges()) {
      diffEditor.revealFirstDiff();
      return;
    }
    this._firstDiffListener = diffEditor.onDidUpdateDiff(() => {
      this._firstDiffListener?.dispose();
      this._firstDiffListener = undefined;
      diffEditor.revealFirstDiff();
    });
  }

  revealLineInCenter(editorType: EditorType, lineNumber: number) {
    // a line asked for wins over the first change of the diff
    this._firstDiffListener?.dispose();
    this._firstDiffListener = undefined;
    const editor = this.getEditorByType(editorType);
    if (!editor) return;
    editor.revealLineInCenter(lineNumber);
  }

  invokeShowCommentCommand(comment: {
    editor: EditorType;
    content: string;
    range: monaco.IRange;
  }) {
    const editor = this.getEditorByType(comment.editor);
    if (editor) {
      editor.trigger('myExtension', 'showComment', [
        comment.content,
        comment.range,
        comment.editor,
      ]);
    }
  }

  hideCommentCodeLenses() {
    this.activeCodeLensIds.forEach((provider) => {
      provider.dispose();
    });
    this.activeCodeLensIds.clear();
  }

  getLineDiffState(lineNumber: number): 'added' | 'removed' | 'default' {
    if (this.diffEditor) {
      const diffModel =
        this.diffEditor.getModel() as monaco.editor.IDiffEditorModel;

      if (!diffModel) return 'default';
      // Validate line numbers are within range
      const originalLineCount = diffModel.original.getLineCount();
      const modifiedLineCount = diffModel.modified.getLineCount();

      if (
        lineNumber < 1 ||
        lineNumber > Math.max(originalLineCount, modifiedLineCount)
      ) {
        console.warn(
          `Line number ${lineNumber} is out of range. Original: ${originalLineCount}, Modified: ${modifiedLineCount}`,
        );
        return 'default';
      }

      // Check if line exists in both models
      const originalLineExists = lineNumber <= originalLineCount;
      const modifiedLineExists = lineNumber <= modifiedLineCount;

      if (!originalLineExists && modifiedLineExists) {
        return 'added';
      }
      if (originalLineExists && !modifiedLineExists) {
        return 'removed';
      }

      // If line exists in both, get the content to compare
      if (originalLineExists && modifiedLineExists) {
        const originalLine = diffModel.original.getLineContent(lineNumber);
        const modifiedLine = diffModel.modified.getLineContent(lineNumber);

        if (!originalLine && modifiedLine) {
          return 'added';
        }
        if (originalLine && !modifiedLine) {
          return 'removed';
        }
      }

      return 'default';
    }
    return 'default';
  }

  registerContentWidget(pointer: {
    editor: EditorType;
    range: monaco.IRange;
    content: string;
    button: {
      text: string;
      colors: string[];
    };
  }) {
    const editor = this.getEditorByType(pointer.editor);
    if (!editor) return;

    const showCommentButton = document.createElement('span');
    showCommentButton.innerHTML = `${pointer.button.colors.map((c) => getIconFromColor(c)).join(' ')}<b style="padding: 1px 5px">${pointer.button.text}</b>`;
    showCommentButton.style.cursor = 'pointer';
    showCommentButton.style.fontSize = '11px';
    showCommentButton.style.lineHeight = '1';
    showCommentButton.style.whiteSpace = 'nowrap';
    showCommentButton.style.display = 'inline-block';
    showCommentButton.style.padding = '2px 0px';
    showCommentButton.style.borderRadius = '3px';
    showCommentButton.onclick = () =>
      this.invokeShowCommentCommand({
        editor: pointer.editor,
        content: pointer.content,
        range: pointer.range,
        // color: pointer.color, we want to keep info border
      });

    const widget = {
      // Adapted for this tool: the id was the start line alone, so two comments starting on one line shared it.
      getId: () =>
        `comment-${pointer.editor}-${pointer.range.startLineNumber}-${pointer.range.startColumn}-${pointer.range.endLineNumber}-${pointer.range.endColumn}`,
      getDomNode: () => {
        return showCommentButton;
      },
      getPosition: () => ({
        position: {
          lineNumber: pointer.range.startLineNumber,
          column: pointer.range.startColumn,
        },
        // monaco.editor.ContentWidgetPositionPreference.ABOVE
        preference: [1],
      }),
    };

    editor.addContentWidget(widget);

    const diffState = this.getLineDiffState(pointer.range.startLineNumber);
    const classMap = {
      default: [],
      added: ['cdr', 'line-insert'],
      removed: ['cdr', 'line-delete'],
    };
    const classNames = classMap[diffState] || [];

    const domNode = document.createElement('div');
    domNode.classList.add(...classNames);

    let viewZoneId: string;
    editor.changeViewZones((changeAccessor) => {
      viewZoneId = changeAccessor.addZone({
        afterLineNumber: pointer.range.startLineNumber - 1,
        heightInLines: 1,
        domNode: domNode,
      });
    });

    // Store both widget and view zone for cleanup
    this.activeCodeLensIds.set('comment' + (this.activeCodeLensIds.size + 1), {
      dispose: () => {
        editor.removeContentWidget(widget);
        editor.changeViewZones((changeAccessor) => {
          changeAccessor.removeZone(viewZoneId);
        });
      },
    });
  }

  registerDecorations(comment: {
    range: monaco.IRange;
    message: string;
    color: string;
  }) {
    const editor = this.getEditor();
    if (!editor) return;


    // Use decorations instead of code lenses - they're editor-specific
    const decorationId = editor.deltaDecorations(
      [],
      [
        {
          range: comment.range,
          options: {
            after: {
              content: getIconFromColor(comment.color) + ' show comment',
            },
            hoverMessage: {
              value: comment.message,
            },
          },
        },
      ],
    );

    // Store the decoration ID for cleanup
    this.activeCodeLensIds.set('comment' + (this.activeCodeLensIds.size + 1), {
      dispose: () => {
        editor.deltaDecorations(decorationId, []);
      },
    });
  }

  public resetHighlight(range?: monaco.IRange, only?: EditorType) {
    const editors = this.getActiveEditors();
    const onlyEditor = only ? this.getEditorByType(only) : undefined;
    editors.forEach((editor) => {
      const ids = this._highlightDecorationIds.get(editor) ?? [];
      // Get current decorations and modify their classes
      const currentDecorations = editor.getModel()?.getAllDecorations() || [];
      const modifiedDecorations = currentDecorations
        .filter((decoration) => ids.includes(decoration.id))
        .map((decoration) => {
          const isActiveRange =
            range &&
            (!onlyEditor || onlyEditor === editor) &&
            decoration.range.startLineNumber === range.startLineNumber &&
            decoration.range.startColumn === range.startColumn &&
            decoration.range.endLineNumber === range.endLineNumber &&
            decoration.range.endColumn === range.endColumn;

          const opacityValue = isActiveRange
            ? 'bg-opacity-50'
            : 'bg-opacity-10';
          const className =
            decoration.options.className?.replace(/bg-opacity-[0-9]{2}/, '') +
            ' ' +
            opacityValue;
          return {
            range: decoration.range,
            options: {
              ...decoration.options,
              className,
            },
          };
        });

      // Update decorations with modified classes
      this._highlightDecorationIds.set(
        editor,
        editor.deltaDecorations(ids, modifiedDecorations),
      );
    });
  }

  /** Added for this tool: takes every highlight away (resetHighlight only dims them). */
  public clearHighlights() {
    this.getActiveEditors().forEach((editor) => {
      const ids = this._highlightDecorationIds.get(editor) ?? [];
      editor.deltaDecorations(ids, []);
    });
    this._highlightDecorationIds.clear();
  }

  public highlightExistingRange(range: monaco.IRange) {
    const editor = this.getEditor();
    if (!editor) return;

    this.resetHighlight(range);

    // this._highlightDecorationIds = this.editor.deltaDecorations(
    //   this._highlightDecorationIds,
    //   [
    //     {
    //       range,
    //       options: {
    //         className: 'bg-' + color + ' bg-opacity-50',
    //         isWholeLine: false,
    //       },
    //     },
    //   ],
    // );
  }

  public createHighlightRanges(
    data: {
      range: {
        startLineNumber: number;
        startColumn: number;
        endLineNumber: number;
        endColumn: number;
      };
      editor: EditorType;
      color?: string;
      opacity?: number;
    }[],
  ) {
    this.clearSelection();
    this.resetHighlight();

    if (data.length === 0) return;

    const decorations = data.reduce(
      (acc, item) => {
        const decoration = {
          range: item.range,
          options: {
            className:
              'bg-' + item.color + ' bg-opacity-' + (item.opacity || 10),
            isWholeLine: false,
          },
        };
        acc[item.editor].push(decoration);
        return acc;
      },
      {
        original: [] as monaco.editor.IModelDeltaDecoration[],
        modified: [] as monaco.editor.IModelDeltaDecoration[],
        default: [] as monaco.editor.IModelDeltaDecoration[],
      },
    );
    // console.log(decorations);
    Object.keys(decorations).forEach((editorType) => {
      const editor = this.getEditorByType(editorType as EditorType);
      const decs = decorations[editorType as EditorType];
      // only the editors the data names: the two sides of a diff are given one after the other
      if (!editor || decs.length === 0) return;
      this._highlightDecorationIds.set(
        editor,
        editor.deltaDecorations(
          this._highlightDecorationIds.get(editor) ?? [],
          decs,
        ),
      );
    });
  }

  public clearSelection() {
    const editors = this.getActiveEditors();
    editors.forEach((editor) => {
      // Clear selection by setting it to an empty range at the current position
      const position = editor.getPosition();
      if (position) {
        editor.setSelection({
          startLineNumber: position.lineNumber,
          startColumn: position.column,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        });
      }
    });
  }

  public addWidget(
    editorType: EditorType,
    content: string,
    afterLineNumber: number,
    classes: string[] = [],
  ): HTMLElement | undefined {
    const editor = this.getEditorByType(editorType);
    if (!editor) return;
    this.removeWidgets();
    const widget = new CommentWidget(content, afterLineNumber, classes, () => {
      this.resetHighlight();
      this.removeWidgets();
      this.removeAllViewZones();
    });
    editor.addContentWidget(widget);
    this.activeWidgets.set(widget.getId(), widget);

    return widget.getDomNode();
  }

  removeWidgets(): void {
    // could be problematic
    this.getActiveEditors().forEach((editor) => {
      this.activeWidgets.forEach((widget) => {
        editor.removeContentWidget(widget);
      });
    });
    this.activeWidgets.clear();
  }

  public addEmptyViewZone(
    editorType: EditorType,
    data: {
      afterLineNumber: number;
      heightInPixels: number;
    },
    classes: string[] = [],
  ) {
    const editor = this.getEditorByType(editorType);
    if (!editor) return;

    const lineHeight = editor.getOption(
      // monaco.editor.EditorOption.lineHeight
      67,
    );
    const heightInLines = Math.max(
      1,
      Math.ceil(data.heightInPixels / lineHeight || 1),
    );
    this.removeAllViewZones();
    editor.changeViewZones((changeAccessor: any) => {
      const domNode = document.createElement('div');
      domNode.classList.add(...classes);
      this._viewZoneIds.add(
        changeAccessor.addZone({
          afterLineNumber: data.afterLineNumber,
          heightInLines,
          domNode,
        }),
      );
    });
  }

  removeAllViewZones(): void {
    const editors = this.getActiveEditors();
    editors.forEach((editor) => {
      editor.changeViewZones((changeAccessor: any) => {
        [...this._viewZoneIds].forEach((id) => {
          changeAccessor.removeZone(id);
        });
      });
    });
  }

  createModel(value: string, language?: string, uri?: string) {
    const model = this.monaco.editor.createModel(
      value,
      language,
      uri ? this.monaco.Uri.file(uri) : undefined,
    );

    this.editor?.setModel(model);
  }

  createDiffModel(
    originaValue: string,
    modifiedValue: string,
    language = 'text/plain',
  ) {
    const originalModel = this.monaco.editor.createModel(
      originaValue,
      language,
    );
    const modifiedModel = this.monaco.editor.createModel(
      modifiedValue,
      language,
    );

    // Adapted for this tool: the pair shown before is disposed (they piled up, one pair per opened file).
    const previous = this.diffEditor?.getModel();
    this.diffEditor?.setModel({
      original: originalModel,
      modified: modifiedModel,
    });
    previous?.original.dispose();
    previous?.modified.dispose();
  }

  clearDiffModel() {
    this.diffEditor?.setModel(null);
  }

  setLanguage(
    model: monaco.editor.ITextModel,
    mimeTypeOrLanguageId: string,
  ): void {
    this.monaco.editor.setModelLanguage(model, mimeTypeOrLanguageId);
  }

  updateOptions(
    options: monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions,
  ): void {
    this.editor?.updateOptions(options);
  }

  loadEditor(): Promise<void> {
    return new Promise((resolve) => {
      const onGotAmdLoader = () => {
        // Load monaco
        (window as any).require(['vs/editor/editor.main'], () => {
          this.monaco = (window as any)['monaco'] as typeof monaco;
          resolve();
        });
      };

      // Load AMD loader if necessary
      if (!(window as any).require) {
        const loaderScript = document.createElement('script');
        loaderScript.type = 'text/javascript';
        loaderScript.src = '/vs/loader.js'; // adapted: absolute, so it loads from any route
        loaderScript.addEventListener('load', onGotAmdLoader);
        document.body.appendChild(loaderScript);
      } else {
        onGotAmdLoader();
      }
    });
  }

  createDiffEditor(
    containerElement: HTMLElement,
    options?: monaco.editor.IStandaloneEditorConstructionOptions,
  ): monaco.editor.IStandaloneDiffEditor {
    this.diffEditor = this.monaco.editor.createDiffEditor(
      containerElement,
      options,
    );
    return this.diffEditor;
  }

  createEditor(
    containerElement: HTMLElement,
    options?: monaco.editor.IStandaloneEditorConstructionOptions,
  ): monaco.editor.IStandaloneCodeEditor {
    this.editor = this.monaco.editor.create(containerElement, options);
    return this.editor;
  }

  disposeEditor(): void {
    this._firstDiffListener?.dispose();
    this._firstDiffListener = undefined;
    this._selectionListener?.dispose();
    this._selectionListener = undefined;
    this._cursorPositionDisposables.forEach((d) => d.dispose());
    this._cursorPositionDisposables = [];
    if (this.editor) {
      this.monaco.editor.getModels().forEach((model) => model.dispose());
      this.editor.dispose();
      this.editor = undefined;
    }
    if (this.diffEditor) {
      this.monaco.editor.getModels().forEach((model) => model.dispose());
      this.diffEditor.dispose();
      this.diffEditor = undefined;
    }
  }

  setTypescriptConfiguration(): void {
    this.monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
      target: this.monaco.languages.typescript.ScriptTarget.ES2016,
      allowNonTsExtensions: true,
      moduleResolution:
        this.monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      module: this.monaco.languages.typescript.ModuleKind.CommonJS,
      noEmit: true,
      typeRoots: ['node_modules/@types'],
      emitDecoratorMetadata: true,
      experimentalDecorators: true,
    });
  }

  makeModelActive(path: string) {
    const model = this.monaco.editor.getModel(this.monaco.Uri.parse(path));
    this.editor?.setModel(model);

    this.srcExports = getExports(
      this.monaco.editor
        .getModels()
        .map((model) => model.createSnapshot().read() || ''),
    );

    // FIXME: Mat Maybe model should be part of editor.ui-service?
    return model;
  }

  removeModel(path: string) {
    const model = this.monaco.editor.getModel(this.monaco.Uri.parse(path));
    model?.dispose();
    this._fireOnDidExtraLibsChangeSoon();
  }

  addNodeModulesTypeDefinitions(files: FlatFileSystem) {
    this.nodeModulesExtraLibs = Object.keys(files).map((path) => ({
      content: files[path],
      filePath: path.startsWith('file://') ? path : `file://${path}`,
    }));

    this.monaco.languages.typescript.typescriptDefaults.setExtraLibs(
      this.nodeModulesExtraLibs,
    );

    this.nodeExports = getExports(Object.values(files));
  }

  addTypeDefinitions(files: FlatFileSystem) {
    const models = Object.keys(files).map((path) => ({
      content: files[path],
      filePath: path.startsWith('file://') ? path : `file://${path}`,
    }));

    models.forEach((lib) => {
      this.monaco.editor.createModel(
        lib.content,
        resolveLanguageFromFile(lib.filePath),
        this.monaco.Uri.parse(lib.filePath),
      );
    });
    this._fireOnDidExtraLibsChangeSoon();
  }

  addKeyBinding(keys: number, callback: () => void): void {
    // @todo: fire only once when pressing keys
    this.editor?.addCommand(keys, () => {
      callback();
    });
  }

  // TODO: Hack to call _fireOnDidExtraLibsChangeSoon
  _fireOnDidExtraLibsChangeSoon(): void {
    this.monaco.languages.typescript.typescriptDefaults.setExtraLibs(
      this.nodeModulesExtraLibs,
    );
  }
}
