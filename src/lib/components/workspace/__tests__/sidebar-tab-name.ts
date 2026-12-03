const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Matches a sidebar section tab by label whether or not it is announced "(in use)":
 * Shells adds that suffix while the workspace has terminals or a live script (cloudlands-fe #4809).
 */
export function inUseTab(label: string): RegExp {
  return new RegExp(`^${escape(label)}(?: \\(in use\\))?$`);
}
