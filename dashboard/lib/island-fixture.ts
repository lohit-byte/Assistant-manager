import { DEFAULT_DROP, type IslandLadder } from './island'

/**
 * Placeholder ladder for wiring the full purchase flow before a live event is
 * captured. Every progress_total equals the sum of its counts so the ladder
 * validates. Replace with a real capture via the admin ladder editor.
 */
export const FIXTURE_LADDER: IslandLadder = {
  event_kind: 'cells',
  duration_hours: 96,
  drop: DEFAULT_DROP,
  nodes: [
    { label: 'x20', cells: 20, counts: { gold: 25, food: 14, breed: 4 }, progress_total: 43, price: null, ignored: false },
    { label: 'x50', cells: 50, counts: { gold: 52, food: 28, fight: 3, hatch: 7, pvp: 10 }, progress_total: 100, price: null, ignored: false },
    { label: 'x100', cells: 100, counts: { gold: 80, food: 40, fight: 6, hatch: 10, pvp: 20 }, progress_total: 156, price: null, ignored: false },
    { label: 'x150', cells: 150, counts: { gold: 110, food: 55, fight: 8, hatch: 14, pvp: 28 }, progress_total: 215, price: null, ignored: false },
    { label: 'x200', cells: 200, counts: { gold: 140, food: 70, fight: 10, hatch: 18, pvp: 36 }, progress_total: 274, price: null, ignored: false },
    { label: 'x250', cells: 250, counts: { gold: 170, food: 85, fight: 12, hatch: 22, pvp: 44 }, progress_total: 333, price: null, ignored: false },
    { label: 'x300', cells: 300, counts: { gold: 200, food: 100, fight: 14, hatch: 26, pvp: 52 }, progress_total: 392, price: null, ignored: false },
    { label: 'x400', cells: 400, counts: { gold: 260, food: 130, fight: 18, hatch: 34, pvp: 68 }, progress_total: 510, price: null, ignored: false },
    { label: 'x500', cells: 500, counts: { gold: 320, food: 160, fight: 22, hatch: 42, pvp: 84 }, progress_total: 628, price: null, ignored: false },
    { label: 'x600', cells: 600, counts: { gold: 380, food: 190, fight: 26, hatch: 50, pvp: 100 }, progress_total: 746, price: null, ignored: false },
  ],
}
