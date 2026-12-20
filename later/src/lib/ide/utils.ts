// Adapted for this tool: the original knew ts, js and html only.
const LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less',
  json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml', xml: 'xml', svg: 'xml',
  go: 'go', py: 'python', rb: 'ruby', rs: 'rust', java: 'java', kt: 'kotlin', cs: 'csharp',
  php: 'php', sql: 'sql', sh: 'shell', bash: 'shell', zsh: 'shell', feature: 'plaintext',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', swift: 'swift', graphql: 'graphql', ini: 'ini', toml: 'ini',
};

export const resolveLanguageFromFile = (filePath: string): string => {
  const fileName = getFileNameFromPath(filePath);
  if (fileName === 'Dockerfile') return 'dockerfile';
  if (fileName === 'Makefile') return 'plaintext';
  const fileExt = fileName?.split('.').pop()?.toLowerCase() ?? '';
  return LANGUAGES[fileExt] ?? 'plaintext';
};

export const getFileNameFromPath = (filePath: string): string => {
  const name = filePath.split('/').pop();
  return name || filePath;
};

export const getIconFromColor = (color: string): string => {
  switch (color) {
    case 'warning':
      return '<span class="chip chip--warning no-bg"><span class="dot"></span></span>'; // Yellow circle
    case 'danger':
      return '<span class="chip chip--danger no-bg"><span class="dot"></span></span>'; // Red circle
    case 'secondary':
      return '<span class="chip chip--neutral no-bg"><span class="dot"></span></span>'; // White circle
    case 'info':
      return '<span class="chip chip--info no-bg"><span class="dot"></span></span>'; // Light blue circle
    case 'success':
      return '<span class="chip chip--success no-bg"><span class="dot"></span></span>'; // Green circle
    default:
      return ''; // Default white circle
  }
};

export type FlatFileSystem = Record<string, string>;
