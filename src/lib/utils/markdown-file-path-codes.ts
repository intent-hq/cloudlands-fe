import { parseDetectedFilePath } from '$lib/utils/file-path-detector';

/**
 * Mark standalone inline `<code>` elements that hold a file path (with optional
 * line suffix like `:100` or `#L100`) as clickable buttons. Returns the input
 * string unchanged when nothing matches so Svelte `{@html}` does not re-render.
 */
export function decorateFilePathCodesInHtml(html: string, enabled: boolean): string {
  if (!enabled || typeof document === 'undefined' || !html.includes('<code')) return html;

  const template = document.createElement('template');
  template.innerHTML = html;
  let changed = false;

  for (const code of template.content.querySelectorAll<HTMLElement>('code')) {
    if (
      code.childElementCount > 0 ||
      code.closest('pre, a, [data-mention], [data-primitive-type], .code-block')
    ) {
      continue;
    }

    const text = code.textContent?.trim() ?? '';
    const parsed = parseDetectedFilePath(text);
    if (!parsed) continue;
    // Require a path separator or explicit line suffix in chat inline code so bare
    // expressions like `console.log`, `process.env`, or `example.org` stay plain code.
    if (!parsed.path.includes('/') && parsed.line === undefined) continue;

    code.classList.add('is-file-path');
    code.setAttribute('data-file-path', parsed.raw);
    code.setAttribute('role', 'button');
    code.setAttribute('tabindex', '0');
    changed = true;
  }

  return changed ? template.innerHTML : html;
}
