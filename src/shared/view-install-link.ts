// Deep links name a public repository. Never accept arbitrary download URLs or local paths.
export function viewInstallRepository(slug: string | null | undefined): string | undefined {
  if (!slug || !/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(slug)) return;
  return 'https://github.com/' + slug;
}
