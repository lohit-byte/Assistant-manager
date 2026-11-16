import { MAZE_WINDOWS } from './constants.ts'

export type MazeType = '7d' | '3d'

export interface MazeMoment {
  percent: string
  at: string
}

/**
 * Discount moments for a maze event: the start of every discount window in
 * the shared table (constants.ts, mirrors bot/maze_timing.py). Stored on the
 * event row so the bot and the site share one timeline.
 */
export function buildMazeMoments(
  eventStart: string | Date,
  eventEnd: string | Date,
  _type: MazeType = '7d',
): MazeMoment[] {
  const start = eventStart instanceof Date ? eventStart : new Date(eventStart)
  const end = eventEnd instanceof Date ? eventEnd : new Date(eventEnd)

  return MAZE_WINDOWS.map((window) => ({
    percent: window.percent,
    at: new Date(start.getTime() + window.start * 3_600_000),
  }))
    .filter((moment) => moment.at.getTime() >= start.getTime() && moment.at.getTime() <= end.getTime())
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
