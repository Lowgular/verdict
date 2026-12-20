import type { IRange } from 'monaco-editor';

// In reality monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions
export type EditorOptions = {
  readonly readOnly: boolean | string;
  readonly fontSize?: number;
};

export type Comment = {
  readonly range: IRange;
  readonly messages: { text: string; color: string }[];
};

export type FlatFileSystem = Record<string, string>;
