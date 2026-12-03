import { useEffect, useRef, useState } from 'react';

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

/**
 * A confirmation that clears itself ("Copied", "Downloaded"), so the button reads as itself again and can be
 * used as often as needed. Each new `flash` restarts the timer.
 */
export function useFlash<T>(ms = 1800): [T | null, (v: T | null) => void] {
  const [value, setValue] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = (v: T | null) => {
    clearTimeout(timer.current);
    setValue(v);
    if (v !== null) timer.current = setTimeout(() => setValue(null), ms);
  };
  return [value, flash];
}
