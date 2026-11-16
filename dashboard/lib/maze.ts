import { MAZE_WINDOWS, type MazeWindow } from './constants.ts'

export type MazeType = '7d' | '3d'

export interface MazeMoment {
  percent: string
  at: string
}

/**
 * Parse the operator-editable ladder stored on `maze_settings.windows`
 * (`[[start_hour, end_hour, "50%"], ...]`; NULL means the built-in table).
 * Mirrors `parse_windows` in bot/maze_timing.py.
 */
export function parseMazeWindows(raw: unknown): MazeWindow[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const windows: MazeWindow[] = []
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 3) return null
    const [start, end, percent] = item
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      typeof percent !== 'string' ||
      !percent.trim()
    ) {
      return null
    }
    windows.push({ start, end, percent })
  }
  return windows
}

/** Last hour covered by the ladder, used in copy like "hour 0 to hour 164". */
export function mazeWindowSpan(windows: MazeWindow[]): number {
  return windows.reduce((max, window) => Math.max(max, window.end), 0)
}

/**
 * Discount moments for a maze event: the start of every discount window in the
 * active ladder. The ladder is the operator's `maze_settings.windows` when set,
 * otherwise the built-in table (constants.ts, mirrors bot/maze_timing.py).
 */
export function buildMazeMoments(
  eventStart: string | Date,
  eventEnd: string | Date,
  _type: MazeType = '7d',
  windows: MazeWindow[] = MAZE_WINDOWS,
): MazeMoment[] {
  const start = eventStart instanceof Date ? eventStart : new Date(eventStart)
  const end = eventEnd instanceof Date ? eventEnd : new Date(eventEnd)

  return windows
    .map((window) => ({
      percent: window.percent,
      at: new Date(start.getTime() + window.start * 3_600_000),
    }))
    .filter(
      (moment) => moment.at.getTime() >= start.getTime() && moment.at.getTime() <= end.getTime(),
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((moment) => ({ percent: moment.percent, at: moment.at.toISOString() }))
}

export function upcomingMazeMoments(
  moments: MazeMoment[],
  from: Date,
  limit = 3,
): MazeMoment[] {
  return moments
    .filter((moment) => new Date(moment.at).getTime() > from.getTime())
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    .slice(0, limit)
}
