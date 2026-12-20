import type * as monaco from 'monaco-editor';

// (Adapted for this tool: a comment quoting a build log, with a path on its author's machine, was removed.)

export function getExports(models: string[]): string[] {
  return models.reduce((state, model) => {
    // Temporary cut CodeLocator to remove typescript from the bundle
    // const codeLocator = CodeLocator.fromText(model);
    // return [...state, ...codeLocator.getExports()];

    return state;
  }, [] as string[]);
}

export function getImports(model: monaco.editor.ITextModel): string[] {
  const text = model.createSnapshot().read();

  if (!text) {
    return [];
  }

  return [];
  // Temporary cut CodeLocator to remove typescript from the bundle
  // const codeLocator = CodeLocator.fromText(text);
  // return codeLocator.getImports();
}
