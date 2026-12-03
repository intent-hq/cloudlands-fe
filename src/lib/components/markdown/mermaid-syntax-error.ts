// Mermaid's jison parsers, its langium parsers and its diagram detector each
// report invalid source in their own form.
const SYNTAX_ERROR_MESSAGE = /^(?:Parse error on line|Lexical error on line|Parsing failed:)/;

/** True when Mermaid rejected the diagram source, not when rendering it failed. */
export function isMermaidSyntaxError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // UnknownDiagramError also reports a detected type whose loader is missing,
  // which is a configuration failure, not invalid source.
  if (error.name === 'UnknownDiagramError') {
    // i18n-ignore (Mermaid's own error text, matched rather than shown)
    return error.message.startsWith('No diagram type detected');
  }
  return SYNTAX_ERROR_MESSAGE.test(error.message);
}
