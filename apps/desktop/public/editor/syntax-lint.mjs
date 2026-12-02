// Syntax errors in JSON, YAML and dotenv files, underlined as the editor types, with the
// message on hover (@codemirror/lint). JSON is read by jsonc-parser
// (window.JsoncParser, loaded by the pages): strict in a .json file, with
// comments and trailing commas allowed in the JSON-with-comments files VS Code
// knows (tsconfig, jsconfig, .vscode settings, devcontainer, .jsonc). YAML's
// errors are the nodes its parser (lang-yaml) could not read. A dotenv file's
// are found by env.mjs.
//
// When the file has a language server, its diagnostics are the ones shown:
// lsp-hook.mjs empties this compartment while it is connected (two sources
// would each replace the other's).
import { Compartment } from '@codemirror/state';
import { linter } from '@codemirror/lint';
import { syntaxTree } from '@codemirror/language';
import { languageNameField, languageEntry } from './languages.mjs';
import { envDiagnostics } from './env.mjs';
import { editorContext } from './prefs.mjs';

const syntaxLintCompartment = new Compartment();

const JSONC_FILE = /(^|[\\/])(tsconfig[^\\/]*\.json|jsconfig[^\\/]*\.json|\.vscode[\\/][^\\/]+\.json|\.?devcontainer\.json|[^\\/]+\.jsonc|\.eslintrc\.json|\.babelrc)$/i;

/** "CommaExpected" as "Comma expected". */
function errorText(code) {
  const words = String(code).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The JSON errors of `text` as diagnostics; `jsonc` allows comments and trailing commas. */
function jsonDiagnostics(text, { jsonc = false, parser = (typeof window !== 'undefined' && window.JsoncParser) || null } = {}) {
  if (!parser || !text.trim()) return [];
  const errors = [];
  parser.parse(text, errors, { disallowComments: !jsonc, allowTrailingComma: jsonc, allowEmptyContent: true });
  return errors.map(e => ({
    from: Math.min(e.offset, text.length),
    to: Math.min(text.length, e.offset + Math.max(1, e.length)),
    severity: 'error',
    message: errorText(parser.printParseErrorCode ? parser.printParseErrorCode(e.error) : e.error),
    source: 'JSON',
  }));
}

/** YAML's errors: the parts of the text its parser could not read, as diagnostics. */
function yamlDiagnostics(state) {
  const out = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (!node.type.isError) return;
      // An error at the very end (an unclosed bracket) marks the last character
      // that is not a space or a line break, so that it shows.
      let from = node.from;
      let to = Math.max(node.to, Math.min(state.doc.length, from + 1));
      if (from >= state.doc.length) {
        let end = state.doc.length;
        while (end > 0 && /\s/.test(state.doc.sliceString(end - 1, end))) end--;
        from = Math.max(0, end - 1);
        to = Math.min(state.doc.length, from + 1);
      }
      const last = out[out.length - 1];
      if (last && last.to >= from) { last.to = Math.max(last.to, to); return; }
      out.push({ from, to, severity: 'error', message: 'YAML syntax error', source: 'YAML' });
    },
  });
  return out;
}

const syntaxLinter = linter((view) => {
  const name = view.state.field(languageNameField, false);
  if (name === 'JSON') {
    const context = view.state.facet(editorContext);
    const file = context.file || context.filename || '';
    return jsonDiagnostics(view.state.doc.toString(), { jsonc: JSONC_FILE.test(file) });
  }
  if (name === 'YAML') return yamlDiagnostics(view.state);
  if (name === 'Env') return envDiagnostics(view.state.doc.toString());
  return [];
}, { delay: 500 });

/** The syntax errors of JSON, YAML and dotenv files (nothing for the other languages). */
function syntaxLint() {
  return syntaxLinter;
}

// A longer file is not read again after every key.
const MAX_CHECKED = 1024 * 1024;

/**
 * What a file's syntax check finds, for the file's tab: null when the file has
 * no check here (only dotenv files do), else { errors, warnings, first } with
 * `first` the line and message of the first error. It reads text, not an
 * editor, so a tab can say it before the file is shown.
 */
function syntaxCheck(filename, text) {
  if (languageEntry(filename)?.name !== 'Env') return null;
  const source = String(text ?? '');
  if (source.length > MAX_CHECKED) return null;
  const found = envDiagnostics(source);
  const errors = found.filter(d => d.severity === 'error');
  const [first] = errors;
  return {
    errors: errors.length,
    warnings: found.length - errors.length,
    first: first ? `Line ${source.slice(0, first.from).split('\n').length}: ${first.message}` : '',
  };
}

export { syntaxLint, syntaxLintCompartment, jsonDiagnostics, yamlDiagnostics, JSONC_FILE, syntaxCheck };
