// Which syntax node a selection means: the reviewer points at code by selecting it (or clicking in it), and the
// pointer snaps to a whole node. This is the scoring of Lowgular's code review (code-locator's
// findScoredNodesByPosition): every allowed node that overlaps the selection scores |start Δ| + |end Δ|, and the
// lowest wins — so a rough selection lands on the node it was meant for, and a click lands on the smallest
// allowed node around it. The parser is tree-sitter (Go, TypeScript, TSX/JavaScript, HTML, CSS, and SCSS/Less
// read as CSS), so it is not TypeScript alone; the allowed kinds are Lowgular's declarations, plus statements,
// JSX and HTML elements, CSS rules and declarations. Every other file — and any place a grammar cannot read
// (a node with a parse error in it is never pointed at) — is pointed at by whole lines.
import fs from 'node:fs';
import path from 'node:path';
import { Language, Parser } from 'web-tree-sitter';
import { ROOT } from '../config.mjs';

const GRAMMARS = path.join(ROOT, 'grammars');

const LANGUAGE_OF = {
  '.go': 'go',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.tsx': 'tsx', '.jsx': 'tsx', '.js': 'tsx', '.mjs': 'tsx', '.cjs': 'tsx',
  '.css': 'css', '.scss': 'scss', '.less': 'scss',
  '.html': 'html', '.htm': 'html',
};
/** The grammar file of a language: SCSS and Less are read with the CSS grammar. */
const GRAMMAR = { scss: 'css' };
/** SCSS's // comments are not CSS: they are blanked (same length, so every offset stays) before it is read. */
const PREPARE = {
  scss: (text) => text.replace(/(^|[^:"'\\])\/\/[^\n]*/g, (m, pre) => pre + ' '.repeat(m.length - pre.length)),
};

const DECLARATIONS = {
  go: ['function_declaration', 'method_declaration', 'type_declaration', 'type_spec', 'field_declaration',
    'method_elem', 'var_declaration', 'var_spec', 'const_declaration', 'const_spec', 'short_var_declaration',
    'parameter_declaration', 'import_declaration', 'import_spec', 'func_literal'],
  ts: ['enum_declaration', 'type_alias_declaration', 'interface_declaration', 'class_declaration',
    'abstract_class_declaration', 'lexical_declaration', 'variable_declaration', 'variable_declarator',
    'public_field_definition', 'method_definition', 'method_signature', 'property_signature', 'required_parameter',
    'optional_parameter', 'function_declaration', 'generator_function_declaration', 'arrow_function',
    'function_expression', 'import_statement', 'export_statement', 'pair'],
  css: ['rule_set', 'declaration', 'media_statement', 'keyframes_statement', 'import_statement', 'at_rule'],
  html: ['element', 'script_element', 'style_element', 'attribute'],
};
const STATEMENTS = {
  go: ['if_statement', 'for_statement', 'return_statement', 'expression_statement', 'assignment_statement',
    'inc_statement', 'dec_statement', 'defer_statement', 'go_statement', 'send_statement',
    'expression_switch_statement', 'type_switch_statement', 'select_statement', 'expression_case', 'type_case',
    'default_case', 'communication_case', 'labeled_statement'],
  ts: ['if_statement', 'else_clause', 'for_statement', 'for_in_statement', 'while_statement', 'do_statement',
    'return_statement', 'expression_statement', 'switch_statement', 'switch_case', 'switch_default',
    'try_statement', 'catch_clause', 'throw_statement'],
  css: [],
};
const JSX = ['jsx_element', 'jsx_self_closing_element', 'jsx_attribute', 'jsx_expression'];

const ALLOWED = {
  go: new Set([...DECLARATIONS.go, ...STATEMENTS.go]),
  typescript: new Set([...DECLARATIONS.ts, ...STATEMENTS.ts]),
  tsx: new Set([...DECLARATIONS.ts, ...STATEMENTS.ts, ...JSX]),
  css: new Set(DECLARATIONS.css),
  scss: new Set(DECLARATIONS.css),
  html: new Set(DECLARATIONS.html),
};

export const languageOf = (file) => LANGUAGE_OF[path.extname(file).toLowerCase()] ?? null;

let ready;
const languages = new Map();
async function parserFor(language) {
  ready ??= Parser.init();
  await ready;
  if (!languages.has(language)) {
    languages.set(language, Language.load(fs.readFileSync(path.join(GRAMMARS, `tree-sitter-${GRAMMAR[language] ?? language}.wasm`))));
  }
  const parser = new Parser();
  parser.setLanguage(await languages.get(language));
  return parser;
}

/** Offsets of the starts of lines, for turning 1-based line and column (the editor's) into an offset and back. */
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}
const toOffset = (starts, text, line, char) => {
  const l = Math.min(Math.max(line, 1), starts.length);
  return Math.min(starts[l - 1] + Math.max(char, 1) - 1, l < starts.length ? starts[l] - 1 : text.length);
};
function toPlace(starts, offset) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  return { line: lo + 1, char: offset - starts[lo] + 1 };
}

/** One parse per text: the same file is pointed at many times in a row. */
const trees = new Map();
async function treeOf(language, text) {
  const key = language + '\0' + text;
  if (trees.has(key)) return trees.get(key);
  const parser = await parserFor(language);
  const tree = parser.parse(PREPARE[language] ? PREPARE[language](text) : text);
  parser.delete();
  if (trees.size >= 8) { const [k, t] = trees.entries().next().value; t.delete(); trees.delete(k); }
  trees.set(key, tree);
  return tree;
}

const SNIPPET = 4000;

/**
 * The node a selection means, and the larger allowed nodes around it (for widening).
 * @param {string} file  the path, for its language
 * @param {string} text  the file's text, as the editor shows it
 * @param {{ from_line, from_char, to_line, to_char }} sel  1-based, as the editor gives it; empty for a click
 * @returns {Promise<{ pointer: Pointer, wider: Pointer[] }>}  Pointer: { kind, from_line, from_char, to_line, to_char, snippet }
 *   With no grammar for the file, the pointer is the selection's whole lines and kind is null.
 */
export async function pointAt(file, text, sel) {
  const starts = lineStarts(text);
  const start = toOffset(starts, text, sel.from_line, sel.from_char);
  const end = Math.max(start, toOffset(starts, text, sel.to_line, sel.to_char));
  const pointer = (a, b, kind) => {
    const from = toPlace(starts, a), to = toPlace(starts, b);
    return { kind, from_line: from.line, from_char: from.char, to_line: to.line, to_char: to.char, snippet: text.slice(a, b).slice(0, SNIPPET) };
  };
  const lines = () => {
    const a = starts[toPlace(starts, start).line - 1];
    const lastLine = toPlace(starts, end > start && text[end - 1] === '\n' ? end - 1 : end).line;
    const b = lastLine < starts.length ? starts[lastLine] - 1 : text.length;
    return { pointer: pointer(a, b, null), wider: [] };
  };

  const language = languageOf(file);
  if (!language) return lines();
  const allowed = ALLOWED[language];
  const tree = await treeOf(language, text);

  // Lowgular's scoring: every allowed node that overlaps the selection, by how far its ends are from the selection's
  const scored = [];
  const visit = (node) => {
    const a = node.startIndex, b = node.endIndex;
    const overlaps = start === end ? a <= start && start < b : a < end && start < b;
    if (!overlaps) return;
    if (allowed.has(node.type) && !node.hasError) scored.push({ node, score: Math.abs(a - start) + Math.abs(b - end) });
    for (const child of node.namedChildren) visit(child);
  };
  visit(tree.rootNode);
  if (!scored.length) return lines();
  scored.sort((x, y) => x.score - y.score || (x.node.endIndex - x.node.startIndex) - (y.node.endIndex - y.node.startIndex));
  const best = scored[0].node;

  // the allowed nodes around it, nearest first, each a little larger
  const wider = [];
  for (let up = best.parent; up; up = up.parent) {
    if (!allowed.has(up.type) || up.hasError) continue;
    const last = wider.at(-1) ?? best;
    if (up.startIndex === last.startIndex && up.endIndex === last.endIndex) continue;
    wider.push(up);
  }
  const of = (n) => pointer(n.startIndex, n.endIndex, n.type);
  return { pointer: of(best), wider: wider.map(of) };
}
