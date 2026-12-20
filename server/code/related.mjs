// "Changed + 1": the files next to the change — what the changed files import, and what imports them — found
// by searching the files, for every language the same way: read a file's imports, and find the files they
// point to. TypeScript and JavaScript (relative paths, the tsconfig's baseUrl and paths, the repository's own
// packages by the name in their package.json), SCSS and CSS (@import, @use), Go (a package is the folder its
// import path names, below the go.mod whose module path it starts with). Who imports a changed file is found
// with git grep for its name, then checked by resolving the hit's imports. Nothing is written anywhere.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const STYLE = /\.(scss|sass|css|less)$/;
const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '.json'];
const MAX_IMPORTERS = 150;   // past this many, a changed file's importers are not listed one by one (a core file)

// Go imports a package, not a file: a file is next to a changed Go file only where it uses what that file
// declares — `alias.Name` for a function, a type, a variable or a constant, `.Method(` for a method.
const COMMON_METHODS = new Set(['Error', 'String', 'Get', 'Set', 'Save', 'Delete', 'Update', 'Close', 'Run', 'Start', 'Stop', 'Len', 'Less', 'Swap', 'Init', 'Name', 'Type', 'Value', 'IsValid', 'PreSave', 'PreUpdate', 'ToJSON', 'Auditable', 'Clone']);

/** What a Go file declares at its top level: { names: functions, types, variables, constants; methods }. */
export function goDecls(text) {
  const names = new Set(), methods = new Set();
  for (const m of text.matchAll(/^func\s+(\w+)\s*[\[(]/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^func\s+\([^)]*\)\s+(\w+)\s*[\[(]/gm)) if (!COMMON_METHODS.has(m[1]) && m[1].length > 3) methods.add(m[1]);
  for (const m of text.matchAll(/^type\s+(\w+)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^(?:var|const)\s+(\w+)/gm)) names.add(m[1]);
  for (const b of text.matchAll(/^(?:var|const|type)\s*\(([\s\S]*?)^\)/gm)) for (const m of b[1].matchAll(/^\t(\w+)\b/gm)) names.add(m[1]);
  names.delete('_');
  return { names, methods };
}

/** A Go file's imports: [{ path, alias }] — the alias as given, else the path's last part. */
export function goImports(text) {
  const out = [];
  const add = (alias, p) => out.push({ path: p, alias: alias && alias !== '_' && alias !== '.' ? alias : p.split('/').filter((x) => !/^v\d+$/.test(x)).pop() });
  for (const m of text.matchAll(/^import\s+(\w+\s+)?"([^"]+)"/gm)) add(m[1]?.trim(), m[2]);
  for (const b of text.matchAll(/^import\s*\(([\s\S]*?)\)/gm)) for (const m of b[1].matchAll(/^\s*(\w+\s+|_\s+|\.\s+)?"([^"]+)"/gm)) add(m[1]?.trim(), m[2]);
  return out;
}

/** The declarations of a Go file that a diff touches: those whose lines (from their line to the next top-level
 *  declaration) hold a changed line. */
export function goChangedDecls(text, changedLines) {
  const lines = text.split('\n');
  const starts = [];
  lines.forEach((l, i) => { if (/^(func|type|var|const)\b/.test(l)) starts.push(i + 1); });
  const touched = [];
  starts.forEach((from, k) => {
    const to = (starts[k + 1] ?? lines.length + 1) - 1;
    if (changedLines.some((n) => n >= from && n <= to)) touched.push(lines.slice(from - 1, to).join('\n'));
  });
  return goDecls(touched.join('\n'));
}

/** Whether a Go file, importing a package as `alias`, uses any of what one of its files declares. */
const goUses = (text, alias, decls) => {
  for (const n of decls.names) if (text.includes(`${alias}.${n}`) && new RegExp(`\\b${alias}\\.${n}\\b`).test(text)) return true;
  for (const n of decls.methods) if (text.includes(`.${n}(`)) return true;
  return false;
};

function git(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn('git', ['-c', 'core.quotepath=off', ...args], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } });
    const out = [];
    child.stdout.on('data', (c) => out.push(c));
    child.on('close', () => resolve(Buffer.concat(out).toString('utf8')));
    child.on('error', () => resolve(''));
  });
}

const cache = new Map();
const read = (root, p) => {
  const k = root + '\0' + p;
  if (!cache.has(k)) { let t = ''; try { t = fs.readFileSync(path.join(root, p), 'utf8'); } catch { /* none */ } cache.set(k, t); }
  return cache.get(k);
};
/** JSON with comments and trailing commas, as tsconfig.json is written. */
const looseJson = (text) => {
  try { return JSON.parse(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1').replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
};

/** The module specifiers a file imports. */
export function importsOf(file, text) {
  const out = [];
  if (SCRIPT.test(file)) {
    for (const m of text.matchAll(/(?:^|[^\w.$])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
    for (const m of text.matchAll(/(?:^|[^\w.$])import\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
    for (const m of text.matchAll(/(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
    for (const m of text.matchAll(/jest\.mock\(\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  } else if (STYLE.test(file)) {
    for (const m of text.matchAll(/@(?:import|use|forward)\s+['"]([^'"]+)['"]/g)) out.push(m[1]);
  } else if (file.endsWith('.go')) {
    const blocks = [...text.matchAll(/^import\s*\(([\s\S]*?)\)/gm)].map((m) => m[1]);
    for (const m of text.matchAll(/^import\s+(?:\w+\s+)?"([^"]+)"/gm)) out.push(m[1]);
    for (const b of blocks) for (const m of b.matchAll(/"([^"]+)"/g)) out.push(m[1]);
  }
  return [...new Set(out)];
}

/**
 * What the repository knows to resolve imports with: its files, its tsconfigs, its packages, its Go modules.
 * @param {string} root the checkout
 * @param {string[]} paths every file of it (the snapshot's list)
 */
export function makeResolver(root, paths) {
  const known = new Set(paths);
  const dirs = new Map();   // folder -> its files
  for (const p of paths) { const d = path.posix.dirname(p); (dirs.get(d) ?? dirs.set(d, []).get(d)).push(p); }

  // TypeScript: every tsconfig.json, its folder, baseUrl and paths
  const tsconfigs = paths.filter((p) => p.endsWith('tsconfig.json') && !p.includes('node_modules')).map((p) => {
    const json = looseJson(read(root, p)) ?? {};
    const dir = path.posix.dirname(p);
    const opts = json.compilerOptions ?? {};
    const base = opts.baseUrl ? path.posix.normalize(path.posix.join(dir, opts.baseUrl)) : null;
    return { dir, base, paths: opts.paths ?? {} };
  }).sort((a, b) => b.dir.length - a.dir.length);
  const tsconfigOf = (file) => tsconfigs.find((t) => t.dir === '.' || file.startsWith(t.dir + '/'));

  // the repository's own packages, by the name in their package.json
  const packages = new Map();
  for (const p of paths.filter((x) => x.endsWith('package.json') && !x.includes('node_modules'))) {
    const name = looseJson(read(root, p))?.name;
    if (typeof name === 'string' && name && !packages.has(name)) packages.set(name, path.posix.dirname(p));
  }

  // Go: module path -> folder
  const modules = paths.filter((p) => p.endsWith('go.mod')).map((p) => {
    const m = /^module\s+(\S+)/m.exec(read(root, p));
    return m ? { module: m[1], dir: path.posix.dirname(p) } : null;
  }).filter(Boolean).sort((a, b) => b.module.length - a.module.length);

  /** A path as a file: itself, with an extension, or its folder's index. */
  const asFile = (p, style = false) => {
    p = path.posix.normalize(p).replace(/^\.\//, '');
    if (known.has(p)) return p;
    if (style) {
      const d = path.posix.dirname(p), b = path.posix.basename(p);
      for (const name of [b, `_${b}`]) for (const ext of ['.scss', '.sass', '.css', '']) {
        const c = d === '.' ? name + ext : `${d}/${name}${ext}`;
        if (known.has(c)) return c;
      }
      return null;
    }
    for (const ext of EXTS) if (known.has(p + ext)) return p + ext;
    for (const ext of EXTS) if (known.has(`${p}/index${ext}`)) return `${p}/index${ext}`;
    return null;
  };

  /**
   * The files an import of `from` points to: one file for a script or a style, a Go package's files (its tests
   * left out); [] for what is outside the repository (react, fmt).
   */
  function resolve(from, spec) {
    if (from.endsWith('.go')) {
      const mod = modules.find((m) => spec === m.module || spec.startsWith(m.module + '/'));
      if (!mod) return [];
      const dir = path.posix.normalize(path.posix.join(mod.dir, spec.slice(mod.module.length)));
      return (dirs.get(dir) ?? []).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'));
    }
    const style = STYLE.test(from);
    if (spec.startsWith('.')) {
      const hit = asFile(path.posix.join(path.posix.dirname(from), spec), style);
      return hit ? [hit] : [];
    }
    if (style) {
      const hit = asFile(path.posix.join(path.posix.dirname(from), spec), true);
      return hit ? [hit] : [];
    }
    const ts = tsconfigOf(from);
    if (ts) {
      for (const [pattern, targets] of Object.entries(ts.paths)) {
        const star = pattern.endsWith('*') ? pattern.slice(0, -1) : null;
        if (star !== null ? spec.startsWith(star) : spec === pattern) {
          for (const t of targets) {
            const target = star !== null ? t.replace('*', spec.slice(star.length)) : t;
            const hit = asFile(path.posix.join(ts.base ?? ts.dir, target));
            if (hit) return [hit];
          }
        }
      }
      if (ts.base) { const hit = asFile(path.posix.join(ts.base, spec)); if (hit) return [hit]; }
    }
    // a package of the repository: @mattermost/types/posts -> <its folder>/src/posts, or <its folder>/posts
    const parts = spec.split('/');
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    const dir = packages.get(name);
    if (dir) {
      const rest = spec.slice(name.length).replace(/^\//, '');
      for (const c of rest ? [`${dir}/src/${rest}`, `${dir}/${rest}`, `${dir}/lib/${rest}`] : [`${dir}/src/index`, `${dir}/index`]) {
        const hit = asFile(c);
        if (hit) return [hit];
      }
    }
    return [];
  }

  /** The Go import path of a folder, for git grep. */
  const goImportPath = (dir) => {
    const mod = modules.filter((m) => m.dir === '.' || dir === m.dir || dir.startsWith(m.dir + '/')).sort((a, b) => b.dir.length - a.dir.length)[0];
    if (!mod) return null;
    const rest = mod.dir === '.' ? dir : dir.slice(mod.dir.length).replace(/^\//, '');
    return rest ? `${mod.module}/${rest}` : mod.module;
  };

  return { resolve, goImportPath, known };
}

/**
 * The files one import away from the changed ones.
 * @param {string} root the checkout (its working tree is read)
 * @param {string[]} paths every file of the snapshot
 * @param {string[]} changed the changed files (deleted ones are skipped: nothing imports them any more)
 * @returns {Promise<{ related: Array<{ path, uses: string[], usedBy: string[] }>, many: Array<{ path, importers: number }> }>}
 *   uses: the changed files this file imports; usedBy: the changed files that import it;
 *   many: changed files imported by more than MAX_IMPORTERS files, whose importers are not listed
 */
export async function relatedFiles(root, paths, changed, { base = 'start', added = new Set() } = {}) {
  const { resolve, goImportPath, known } = makeResolver(root, paths);
  const present = changed.filter((p) => fs.existsSync(path.join(root, p)));
  const isChanged = new Set(changed);
  const out = new Map();
  const entry = (p) => out.get(p) ?? out.set(p, { path: p, uses: [], usedBy: [] }).get(p);
  const many = [];

  // what the changed files import
  const declsOf = new Map();
  const decls = (f) => declsOf.get(f) ?? declsOf.set(f, goDecls(read(root, f))).get(f);
  /** What a changed Go file changed: all it declares when it is new, else the declarations its diff touches. */
  const changedDecls = async (c) => {
    if (added.has(c)) return decls(c);
    const diff = await git(root, ['diff', '-U0', base, '--', c]);
    const touched = [];
    for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const from = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
      for (let i = 0; i < Math.max(n, 1); i++) touched.push(from + i);
    }
    return goChangedDecls(read(root, c), touched);
  };
  for (const c of present) {
    const text = read(root, c);
    if (c.endsWith('.go')) {
      for (const { path: spec, alias } of goImports(text)) {
        for (const target of resolve(c, spec)) {
          if (target !== c && !isChanged.has(target) && goUses(text, alias, decls(target))) entry(target).usedBy.push(c);
        }
      }
      continue;
    }
    for (const spec of importsOf(c, text)) {
      for (const target of resolve(c, spec)) {
        if (target !== c && !isChanged.has(target)) entry(target).usedBy.push(c);
      }
    }
  }

  // what imports the changed files: git grep for a name it would be imported by, then check the hit's imports
  for (const c of present) {
    let needle;
    if (c.endsWith('.go')) needle = goImportPath(path.posix.dirname(c));
    else if (SCRIPT.test(c) || STYLE.test(c)) {
      const base = path.posix.basename(c).replace(/\.(d\.ts|[^.]+)$/, '').replace(/^_/, '');
      needle = base === 'index' ? path.posix.basename(path.posix.dirname(c)) : base;
    }
    if (!needle) continue;
    const mine = c.endsWith('.go') ? await changedDecls(c) : null;
    if (mine && !mine.names.size && !mine.methods.size) continue;   // nothing another file could use changed
    const globs = c.endsWith('.go') ? ['*.go'] : ['*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.scss', '*.sass', '*.css', '*.less'];
    const hits = (await git(root, ['grep', '-l', '-F', '--untracked', '-e', needle, '--', ...globs])).split('\n').filter((h) => h && known.has(h) && h !== c);
    const importers = [];
    for (const h of hits) {
      const text = read(root, h);
      if (c.endsWith('.go')) {
        if (path.posix.dirname(h) === path.posix.dirname(c)) continue;   // its own package
        const imp = goImports(text).find((i) => i.path === needle);
        if (imp && goUses(text, imp.alias, mine)) importers.push(h);
        continue;
      }
      if (importsOf(h, text).some((spec) => resolve(h, spec).includes(c))) importers.push(h);
    }
    if (importers.length > MAX_IMPORTERS) { many.push({ path: c, importers: importers.length }); continue; }
    for (const h of importers) if (!isChanged.has(h)) entry(h).uses.push(c);
  }
  return { related: [...out.values()].sort((a, b) => a.path.localeCompare(b.path)), many };
}
