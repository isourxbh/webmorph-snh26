import { useEffect, useState } from 'react';
import { deviceFor, type UIContext } from '../engine/context';

const mq = (q: string) => typeof window !== 'undefined' && window.matchMedia?.(q).matches;

/** Live environment signals: viewport size, input type and OS-level accessibility preferences. */
export function useEnvironment(): UIContext {
  const read = (): UIContext => {
    const width = window.innerWidth, height = window.innerHeight;
    return {
      device: deviceFor(width), width, height,
      pointer: mq('(pointer: coarse)') ? 'coarse' : 'fine',
      a11y: {
        largeText: false,
        highContrast: !!(mq('(prefers-contrast: more)') || mq('(forced-colors: active)')),
        reducedMotion: !!mq('(prefers-reduced-motion: reduce)'),
        screenReader: false,
      },
    };
  };
  const [env, setEnv] = useState(read);
  useEffect(() => {
    let raf = 0;
    const update = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setEnv(read())); };
    window.addEventListener('resize', update);
    const queries = ['(prefers-contrast: more)', '(prefers-reduced-motion: reduce)', '(pointer: coarse)'].map((q) => window.matchMedia(q));
    queries.forEach((q) => q.addEventListener?.('change', update));
    return () => { window.removeEventListener('resize', update); queries.forEach((q) => q.removeEventListener?.('change', update)); };
  }, []);
  return env;
}
