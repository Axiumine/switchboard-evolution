// A Babel plugin (babel.config.js): every literal colour of the app's source goes
// through the app theme.
//
// The screens are written in the colours of the app's own (dark) look. With another
// theme each of those is mapped by app-themes.js (paint, src/app-theme/active.ts).
// Doing it as the app is built covers StyleSheet.create, inline styles and colour
// props alike, in new code too, with no rewrite of the screens. With the default
// theme paint() gives every colour back as it was written.
//
//   color: '#fff'              →  color: _themed          with, after the imports,
//                                                         var _themed = _paint('#fff', 'color');
//   `hsl(${h}, 78%, 72%)`      →  _paint(`hsl(${h}, 78%, 72%)`, 'color')
//
// A literal becomes a variable of its module, not a call where it is used: the theme
// is the same for as long as the app runs (it restarts to change it), and a worklet
// can read a variable, but cannot call the app's code.
//
// Only whole literals count: hex, rgb(), rgba(), hsl(), hsla(), and 'white' or
// 'black' where a colour is expected. A template counts when it starts as rgb() or
// hsl(), never as '#' ('#12' is a pull request's number). A colour that must stay
// as written (over a photo, behind a web page) goes in `fixed` of src/theme.ts.

const path = require('path');

const MODULE = '@/app-theme/active';
const SOURCE = `${path.resolve(__dirname, '..', 'src').replace(/\\/g, '/')}/`;
// The theme's own modules, generated files, the shared copies and the highlighter,
// which choose their colours themselves.
const SKIPPED = /(?:^|\/)__tests__\/|^shared\/vendor\/|\.generated\.|^app-theme\/|^theme\.ts$|^diffs\/highlight\.ts$/;

const COLOR = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?)\([^()]*\))$/i;
const NAMED = /^(?:white|black)$/;
const FUNCTION_START = /^(?:rgba?|hsla?)\(/i;
// Where 'white' or 'black' is a colour rather than a word.
const COLOR_PROPERTY = /color$|^(?:fill|stroke|background)$/i;
// app-themes.js paints borders apart (high contrast themes).
const BORDER_PROPERTY = /^(?:border|outline)/;
const COMPARISONS = new Set(['==', '===', '!=', '!==', 'in']);

/** Whether the app theme paints the colours of a file. */
function isPainted(filename) {
  const file = String(filename || '').replace(/\\/g, '/');
  if (!file.startsWith(SOURCE) || !/\.[jt]sx?$/.test(file)) return false;
  return !SKIPPED.test(file.slice(SOURCE.length));
}

/** The style property or JSX attribute a value goes to; '' when it is not plain. */
function propertyOf(literal) {
  let at = literal;
  while (at.parentPath) {
    const parent = at.parentPath;
    if (parent.isObjectProperty() && at.key === 'value') {
      const { key, computed } = parent.node;
      return computed ? '' : key.name ?? String(key.value);
    }
    if (parent.isJSXAttribute()) return String(parent.node.name.name);
    const through = (parent.isConditionalExpression() && at.key !== 'test')
      || parent.isLogicalExpression() || parent.isJSXExpressionContainer()
      || parent.isTSAsExpression() || parent.isTSSatisfiesExpression() || parent.isTSNonNullExpression();
    if (!through) return '';
    at = parent;
  }
  return '';
}

/** Whether a string is not a value: a key, a module's name, a type, or one side of a comparison. */
function isNotAValue(literal) {
  const parent = literal.parentPath;
  if (literal.key === 'key' && (parent.isObjectProperty() || parent.isObjectMethod() || parent.isClassProperty())) return true;
  if (parent.isImportDeclaration() || parent.isExportDeclaration() || parent.isTSLiteralType() || parent.isTSEnumMember()) return true;
  if (parent.isMemberExpression() && literal.key === 'property') return true;
  if (parent.isSwitchCase() && literal.key === 'test') return true;
  return parent.isBinaryExpression() && COMPARISONS.has(parent.node.operator);
}

module.exports = function paintColors({ types: t }) {
  return {
    name: 'switchboard-paint-colors',
    visitor: {
      // The whole file at once, before the presets' transforms (the React Compiler's too).
      Program(program, state) {
        if (!isPainted(state.filename)) return;
        let paint = null;
        const painted = new Map(); // value + border → the variable that holds it painted
        const declarations = [];
        const wrapped = new WeakSet(); // templates already inside a call
        const painter = () => {
          paint = paint || program.scope.generateUidIdentifier('paint');
          return t.cloneNode(paint);
        };
        const call = (value, property) => t.callExpression(painter(), property ? [value, t.stringLiteral(property)] : [value]);
        const put = (at, expression) => {
          at.replaceWith(at.parentPath.isJSXAttribute() ? t.jsxExpressionContainer(expression) : expression);
          at.skip();
        };

        program.traverse({
          StringLiteral(literal) {
            const { value } = literal.node;
            const named = NAMED.test(value);
            if (!named && !COLOR.test(value)) return;
            if (isNotAValue(literal)) return;
            const property = propertyOf(literal);
            if (named && !COLOR_PROPERTY.test(property)) return;
            const border = BORDER_PROPERTY.test(property) ? property : '';
            const key = `${border} ${value}`;
            let name = painted.get(key);
            if (!name) {
              name = program.scope.generateUidIdentifier('themed');
              painted.set(key, name);
              declarations.push(t.variableDeclarator(name, call(t.stringLiteral(value), border)));
            }
            put(literal, t.cloneNode(name));
          },
          TemplateLiteral(template) {
            const { node } = template;
            if (wrapped.has(node)) return;
            if (template.parentPath.isTaggedTemplateExpression() || template.parentPath.isTSLiteralType()) return;
            if (!FUNCTION_START.test(node.quasis[0].value.raw)) return;
            const property = propertyOf(template);
            wrapped.add(node); // the call holds this same template
            put(template, call(node, BORDER_PROPERTY.test(property) ? property : ''));
          },
        });

        if (!paint) return;
        const added = [t.importDeclaration([t.importSpecifier(t.cloneNode(paint), t.identifier('paint'))], t.stringLiteral(MODULE))];
        if (declarations.length) added.push(t.variableDeclaration('var', declarations));
        // Before the module's first statement that runs, wherever its imports are.
        const first = program.get('body').find((statement) => !statement.isImportDeclaration());
        if (first) first.insertBefore(added);
        else program.pushContainer('body', added);
      },
    },
  };
};

module.exports.isPainted = isPainted;
