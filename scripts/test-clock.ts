import { vi } from 'vitest';

// Seed the simulation at a repeatable local afternoon before the store is imported.
// Calendar boundary tests supply their own times. Timers other than Date run normally.
vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 4, 15, 30) });
