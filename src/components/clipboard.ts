/** Copies text; resolves false when the browser refuses (no permission, insecure context) so the UI never claims "Copied" falsely. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
