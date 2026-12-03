import ts from 'typescript';

// Shared parsing for source-scanning architecture checks. Read source through the
// TypeScript parser, never a hand-written brace or quote scanner: a regex literal and a
// constant `kind` each fooled one in cloudlands-fe#4840 across three review rounds.
// A check should report what it cannot read (`parseErrors`, a `stringValue` of null)
// instead of skipping it.
export { ts };

const SVELTE_BLOCK_PATTERN =
  /<!--[\s\S]*?-->|(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/script\s*>|<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style\s*>/g;
const JS_EXTENSION_PATTERN = /\.[cm]?jsx?$/;

const blank = (text) => text.replace(/[^\n]/g, ' ');

// A block's content made safe to join with the next block: Svelte parses each block on
// its own, so a trailing line comment or a missing semicolon must not run into the next
// block. The trailing line comment is blanked and the closing tag becomes `;`.
function closedBlock(content, closeTag) {
  const block = ts.createSourceFile('block.ts', content, ts.ScriptTarget.Latest, false);
  const end = block.endOfFileToken.pos;
  const comments = [
    ...(ts.getTrailingCommentRanges(content, end) ?? []),
    ...(ts.getLeadingCommentRanges(content, end) ?? []),
  ];
  const last = comments.at(-1);
  const safe =
    last?.kind === ts.SyntaxKind.SingleLineCommentTrivia && last.end === content.length
      ? content.slice(0, last.pos) + blank(content.slice(last.pos))
      : content;
  return `${safe};${blank(closeTag.slice(1))}`;
}

function splitSvelte(text) {
  let script = '';
  let markup = '';
  let kept = 0;
  for (const match of text.matchAll(SVELTE_BLOCK_PATTERN)) {
    const [whole, openTag, content] = match;
    markup += text.slice(kept, match.index) + blank(whole);
    script += blank(text.slice(kept, match.index));
    if (openTag === undefined) script += blank(whole);
    else {
      const contentEnd = openTag.length + content.length;
      script += blank(openTag) + closedBlock(content, whole.slice(contentEnd));
    }
    kept = match.index + whole.length;
  }
  return { script: script + blank(text.slice(kept)), markup: markup + text.slice(kept) };
}

// The component's `<script>` contents in place, everything else blanked to spaces
// (newlines kept), so offsets and lines match the component. Each block ends at its
// closing tag (see `closedBlock`), so one parse reads every block and their shared scope.
export const svelteScriptText = (text) => splitSvelte(text).script;

// Each `<script>` block of a component, in order: `{ openTag, isModule, text }`. `text` is
// the component with everything but this block's content blanked, so a source parsed
// from it (under a `.ts` name, not the component's) keeps the component's offsets and
// lines.
export function svelteScriptBlocks(text) {
  const blocks = [];
  for (const match of text.matchAll(SVELTE_BLOCK_PATTERN)) {
    const [, openTag, content] = match;
    if (openTag === undefined) continue;
    const contentStart = match.index + openTag.length;
    const contentEnd = contentStart + content.length;
    blocks.push({
      openTag,
      isModule: /\smodule\b|\scontext\s*=\s*["']module["']/.test(openTag),
      text: blank(text.slice(0, contentStart)) + content + blank(text.slice(contentEnd)),
    });
  }
  return blocks;
}

// The component's markup in place, with script and style blocks and HTML comments
// blanked. Markup is not parsed; a check can only search it as text.
export const svelteMarkupText = (text) => splitSvelte(text).markup;

const OPERAND_END_TOKENS = new Set([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
]);

// Contextual keywords (`as`, `type`, `of`, …) are usually names, so `/` after one divides.
const endsOperand = (token) =>
  OPERAND_END_TOKENS.has(token) ||
  (token > ts.SyntaxKind.LastReservedWord && token <= ts.SyntaxKind.LastKeyword);

// Index of the unmatched `}` at or after `start`, or -1. The TypeScript scanner reads the
// code, so `<`, quotes, template literals, regex literals and comments never end it
// early. A `/` after a block keyword such as `#if` starts a regex.
function closingBrace(text, start) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard);
  scanner.setText(text, start);
  const open = [];
  let previous;
  for (;;) {
    let token = scanner.scan();
    if (token === ts.SyntaxKind.EndOfFileToken) return -1;
    if (
      (token === ts.SyntaxKind.SlashToken || token === ts.SyntaxKind.SlashEqualsToken) &&
      !endsOperand(previous)
    ) {
      token = scanner.reScanSlashToken();
    }
    if (token === ts.SyntaxKind.OpenBraceToken || token === ts.SyntaxKind.TemplateHead) {
      open.push(token);
    } else if (token === ts.SyntaxKind.CloseBraceToken) {
      const innermost = open.pop();
      if (innermost === undefined) return scanner.getTokenStart();
      if (innermost === ts.SyntaxKind.TemplateHead) {
        token = scanner.reScanTemplateToken(false);
        if (token === ts.SyntaxKind.TemplateMiddle) open.push(innermost);
      }
    }
    previous = token;
  }
}

// Index of the `}` closing the JavaScript `{` at `openIndex` (a `${…}` substitution or
// an object literal), or -1 when it never closes.
export const expressionEnd = (text, openIndex) => closingBrace(text, openIndex + 1);

// Index of the `}` closing the Svelte markup tag whose `{` is at `openIndex` (`{#if …}`,
// `{:else if …}`, `{/if}`, `{@const …}`, `{value}`), or -1 when it never closes
// (cloudlands-fe#5291: a `<=` in an `{#if}` condition was read as an HTML tag start).
// Svelte reads `{/` as a block close, never a regex.
export const svelteTagEnd = (text, openIndex) =>
  closingBrace(text, openIndex + (text[openIndex + 1] === '/' ? 2 : 1));

// A source file for `.ts` / `.js` text, or for the script blocks of a `.svelte`
// component (see `svelteScriptText`). Node positions are offsets into `text`.
export function parseSource(text, fileName = 'source.ts') {
  if (fileName.endsWith('.svelte')) {
    return ts.createSourceFile(
      fileName,
      svelteScriptText(text),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
  }
  const kind = JS_EXTENSION_PATTERN.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
}

// Syntax errors the parser recovered from: `{ line, message }`. A recovered tree can
// drop or reshape code, so a check should fail on these rather than trust its reading.
export const parseErrors = (sourceFile) =>
  (sourceFile.parseDiagnostics ?? []).map((diagnostic) => ({
    line: sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
  }));

// 1-based line of the node's first token.
export const lineOf = (node) =>
  node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;

// Visits every descendant in source order; return `false` to skip a node's children.
export function walk(node, visit) {
  ts.forEachChild(node, (child) => {
    if (visit(child) !== false) walk(child, visit);
  });
}

// The static name of an object literal member, or null for a computed key or a spread.
export function propertyName(property) {
  const name = property.name;
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

// The object literal's own member named `name`; the last one wins, as at runtime.
export const ownProperty = (object, name) =>
  object.properties.findLast((property) => propertyName(property) === name);

// The value expression of the own property `name`: the initializer, the identifier of a
// shorthand property, or undefined for a missing property or a method/accessor.
export function propertyValue(object, name) {
  const property = ownProperty(object, name);
  if (!property) return undefined;
  if (ts.isPropertyAssignment(property)) return property.initializer;
  if (ts.isShorthandPropertyAssignment(property)) return property.name;
  return undefined;
}

// Every object literal under `root` with an own property `name`, in source order.
export function findObjectLiterals(root, name) {
  const objects = [];
  walk(root, (node) => {
    if (ts.isObjectLiteralExpression(node) && ownProperty(node, name)) objects.push(node);
  });
  return objects;
}

// The expression without parentheses, `as`, `satisfies`, `!` or `<T>` wrappers.
export function unwrapExpression(node) {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

// The value of a string literal or substitution-free template, or null for anything a
// check cannot read statically (identifiers, calls, `${…}` templates, concatenation).
export function stringValue(node) {
  const expression = unwrapExpression(node);
  return expression && ts.isStringLiteralLike(expression) ? expression.text : null;
}

// Local name → module specifier for every named import (`{ a, b as c }`), type-only
// included. Default and namespace imports are not named imports.
export function namedImports(sourceFile) {
  const imports = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      imports.set(element.name.text, statement.moduleSpecifier.text);
    }
  }
  return imports;
}
