import type { SimSnapshot } from './store';
import type { Entities } from '../engine/entities';
import type { IntentId } from '../engine/intents';

/**
 * A saved workspace: the task (request, scope, active step, progress, pins) together with the simulation
 * snapshot that produced its numbers and checkmarks, plus notes and a plain-text handoff for a colleague.
 * Stored locally (localStorage) — a backend would keep the same shape.
 */
export interface SavedWorkspace {
  id: string;
  name: string;
  notes: string;
  savedAt: number;
  intent: IntentId;
  query: string;
  entities: Entities;
  stage: number;
  completed: string[];
  stepView: 'step' | 'all';
  pinned: string[];
  hidden: string[];
  summary: { task: string; scope: string; step: string; incident?: string };
  handoff: string;
  sim: SimSnapshot;
}

const KEY = 'webmorph.workspaces.v1';
const MAX = 8;

export function loadWorkspaces(): SavedWorkspace[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; }
}

/** Saves newest first; if storage is full, drops the oldest until it fits. Returns the list actually kept. */
export function storeWorkspaces(list: SavedWorkspace[]): { kept: SavedWorkspace[]; ok: boolean } {
  let kept = list.slice(0, MAX);
  while (kept.length) {
    try { localStorage.setItem(KEY, JSON.stringify(kept)); return { kept, ok: kept.length === Math.min(list.length, MAX) }; } catch { kept = kept.slice(0, -1); }
  }
  try { localStorage.setItem(KEY, '[]'); } catch { /* ignore */ }
  return { kept: [], ok: false };
}
