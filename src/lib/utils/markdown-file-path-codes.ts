import { parseDetectedFilePath } from '$lib/utils/file-path-detector';
import { parseIntentLink } from '$shared/utils/intent-link-parser';
import { parseFilePathLineSuffix } from '$shared/utils/link-helpers';

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[a-z]:\/(?!\/)/i;

function isWorkspaceFileHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return false;

  if (trimmed.startsWith('intent://')) {
    const info = parseIntentLink(trimmed);
    return info.valid && info.type === 'file';
  }

  const basePath = parseFilePathLineSuffix(trimmed).path.replace(/\\/g, '/');
  if (!basePath) return false;
  return WINDOWS_ABSOLUTE_PATH_PATTERN.test(basePath) || !SCHEME_PATTERN.test(basePath);
}

export interface DecorateFileLinksOptions {
  decorateInlineCodes: boolean;
  decorateFileAnchors: boolean;
}

/**
 * Mark standalone inline `<code>` file paths (with optional line suffix like `:100`
 * or `#L100`) as clickable buttons, and tag workspace file `<a>` links so all file
 * links share consistent pill shading and monospace styling. Returns the input
 * string unchanged when nothing matches so Svelte `{@html}` does not re-render.
 */
export function decorateFilePathCodesInHtml(
  html: string,
  enabledOrOptions: boolean | DecorateFileLinksOptions,
): string {
  const { decorateInlineCodes, decorateFileAnchors } =
    typeof enabledOrOptions === 'boolean'
      ? { decorateInlineCodes: enabledOrOptions, decorateFileAnchors: enabledOrOptions }
      : enabledOrOptions;

  if (typeof document === 'undefined' || (!decorateInlineCodes && !decorateFileAnchors)) {
    return html;
  }

  const scanCodes = decorateInlineCodes && html.includes('<code');
  const scanAnchors = decorateFileAnchors && html.includes('<a');
  if (!scanCodes && !scanAnchors) return html;

  const template = document.createElement('template');
  template.innerHTML = html;
  let changed = false;

  if (scanCodes) {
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
  }

  if (scanAnchors) {
    for (const anchor of template.content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (
        anchor.closest('[data-mention], [data-primitive-type]') ||
        anchor.querySelector('img, video, svg') ||
        !anchor.textContent?.trim()
      ) {
        continue;
      }

      const rawHref = anchor.getAttribute('href') ?? '';
      if (!isWorkspaceFileHref(rawHref)) continue;

      anchor.classList.add('is-file-path');
      anchor.setAttribute('data-file-link', 'true');
      changed = true;
    }
  }

  return changed ? template.innerHTML : html;
}
