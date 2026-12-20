/** Stand-in for `src/main/open-external`: a "browser" that follows redirects to the loopback. */
export async function openExternal(url: string): Promise<void> {
  const response = await fetch(url, { redirect: 'follow' });
  await response.text();
}
