import { isAbsolutePath, isTildePath } from '$lib/utils/path-utils';

/** Convert a viewer/tree path to a contained workspace-relative file path. */
export function workspaceRelativeFilePath(
  filePath: string | null | undefined,
  root: string | null | undefined,
): string | null {
  if (!filePath || isTildePath(filePath)) return null;
  // A backslash is a filename character on POSIX, not a separator. Prefer
  // the workspace root to disambiguate relative paths from Windows paths.
  const windowsStyle = /^[A-Za-z]:[/\\]|^[/\\]{2}/.test(root ?? filePath);
  const normalized = windowsStyle ? filePath.replace(/\\/g, '/') : filePath;
  let relativePath = normalized;
  if (isAbsolutePath(filePath)) {
    if (!root) return null;
    const normalizedRoot = (windowsStyle ? root.replace(/\\/g, '/') : root).replace(/\/+$/, '');
    const caseInsensitive = windowsStyle;
    const comparedPath = caseInsensitive ? normalized.toLowerCase() : normalized;
    const comparedRoot = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
    if (!comparedPath.startsWith(`${comparedRoot}/`)) return null;
    relativePath = normalized.slice(normalizedRoot.length + 1);
  }
  const segments = relativePath.split('/');
  if (
    segments.some(
      (segment) => !segment || segment === '.' || segment === '..' || segment.includes('\0'),
    ) ||
    /^[A-Za-z]:/.test(segments[0])
  )
    return null;
  return segments.join('/');
}

const ROOT_MEDIA_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

export function rootMediaMimeForPath(filePath: string | null | undefined): string | undefined {
  const ext = filePath?.split('.').pop()?.toLowerCase() ?? '';
  return ROOT_MEDIA_MIME_BY_EXT[ext];
}

export function sanitizeDownloadName(raw: string, fallbackId?: string): string {
  const cleaned = raw
    .replace(/[/\\]+/g, '-')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallbackId || 'artifact';
  }
  if (fallbackId) {
    const extMatch = /\.([A-Za-z0-9]{1,12})$/.exec(fallbackId);
    if (extMatch) {
      const expectedExt = `.${extMatch[1]}`;
      if (!cleaned.toLowerCase().endsWith(expectedExt.toLowerCase())) {
        return `${cleaned}${expectedExt}`;
      }
    }
  }
  return cleaned;
}

export function isTextPreviewableMime(mime?: string): boolean {
  if (!mime) return true;
  const normalized = mime.toLowerCase();
  return (
    normalized.startsWith('text/') ||
    normalized === 'application/json' ||
    normalized === 'application/xml' ||
    normalized === 'image/svg+xml'
  );
}
