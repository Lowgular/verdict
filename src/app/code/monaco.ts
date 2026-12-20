import type * as Monaco from 'monaco-editor';

export type MonacoApi = typeof Monaco;

let loading: Promise<MonacoApi> | null = null;

/** Monaco, as its package ships it: the server gives node_modules/monaco-editor/min/vs at /vs/, and its own AMD
 *  loader brings in the editor and its workers. Loaded once, when the first file is opened. */
export function loadMonaco(): Promise<MonacoApi> {
  const w = window as unknown as { monaco?: MonacoApi; require?: any };
  if (w.monaco) return Promise.resolve(w.monaco);
  return (loading ??= new Promise<MonacoApi>((resolve, reject) => {
    // Monaco's workers (the diff, the languages) start from a data: address, so they are told where /vs/ is
    const origin = location.origin;
    (window as any).MonacoEnvironment = {
      getWorkerUrl: () => `data:text/javascript;charset=utf-8,${encodeURIComponent(
        `self.MonacoEnvironment = { baseUrl: '${origin}/' }; importScripts('${origin}/vs/base/worker/workerMain.js');`)}`,
    };
    const script = document.createElement('script');
    script.src = '/vs/loader.js';
    script.onload = () => {
      w.require.config({ paths: { vs: '/vs' } });
      w.require(['vs/editor/editor.main'], () => {
        // a review reads code, it does not type-check a part of a project: no red lines for imports it cannot see
        const ts = (w.monaco as any).languages.typescript;
        for (const d of [ts?.typescriptDefaults, ts?.javascriptDefaults]) d?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true });
        resolve(w.monaco!);
      }, (e: unknown) => reject(e));
    };
    script.onerror = () => reject(new Error('The editor (Monaco) could not be loaded from /vs/'));
    document.body.appendChild(script);
  }));
}

const LANGUAGES: Record<string, string> = {
  go: 'go', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript', js: 'javascript', mjs: 'javascript',
  cjs: 'javascript', jsx: 'javascript', json: 'json', css: 'css', scss: 'scss', less: 'less', html: 'html', md: 'markdown',
  yml: 'yaml', yaml: 'yaml', sql: 'sql', sh: 'shell', bash: 'shell', py: 'python', xml: 'xml', svg: 'xml', proto: 'proto',
  dockerfile: 'dockerfile', mod: 'go', graphql: 'graphql', rs: 'rust', java: 'java', rb: 'ruby', php: 'php',
};

/** Monaco's language of a path, from its extension (or its name: Dockerfile). */
export function languageOf(path: string): string {
  const name = path.split('/').pop()!.toLowerCase();
  if (name === 'dockerfile') return 'dockerfile';
  if (name === 'makefile') return 'plaintext';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return LANGUAGES[ext] ?? 'plaintext';
}
