import { describe, expect, it } from 'vitest';
import { isMermaidSyntaxError } from './mermaid-syntax-error';

class UnknownDiagramError extends Error {
  override name = 'UnknownDiagramError';
}

describe('isMermaidSyntaxError', () => {
  it.each([
    new Error(
      "Parse error on line 2:\n...[Missing close --> B[Invalid\nExpecting 'SQE', got 'SQS'",
    ),
    new Error('Lexical error on line 1. Unrecognized text.'),
    new Error('Parsing failed: unexpected character: ->{<- at offset: 9'),
    new UnknownDiagramError('No diagram type detected matching given configuration for text: x'),
  ])('treats invalid diagram source as a syntax error: %s', (error) => {
    expect(isMermaidSyntaxError(error)).toBe(true);
  });

  it.each([
    new TypeError("Cannot read properties of undefined (reading 'getBBox')"),
    new Error('Could not find a suitable point for the given distance'),
    new UnknownDiagramError('Diagram flowchart-elk not found.'),
    'Parse error on line 1',
    undefined,
  ])('keeps render failures and non-errors as errors: %s', (error) => {
    expect(isMermaidSyntaxError(error)).toBe(false);
  });
});
