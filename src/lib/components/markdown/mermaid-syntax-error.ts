// Mermaid's jison parsers, its langium parsers and its diagram detector each
// report invalid source in their own form.
const SYNTAX_ERROR_MESSAGE = /^(?:Parse error on line|Lexical error on line|Parsing failed:)/;

/** True when Mermaid rejected the diagram source, not when rendering it failed. */
export function isMermaidSyntaxError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'UnknownDiagramError' || SYNTAX_ERROR_MESSAGE.test(error.message);
}
