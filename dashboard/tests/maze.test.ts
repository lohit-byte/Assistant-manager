import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMazeMoments, upcomingMazeMoments } from '../lib/maze.ts'

test('7d maze moments follow the shared discount-window table', () => {
  const moments = buildMazeMoments('2030-01-01T00:00:00Z', '2030-01-08T00:00:00Z', '7d')
  assert.deepEqual(
    moments.map((m) => m.percent),
    ['50%', '20%', '10%', '10%', '10%', '20%'],
  )
  assert.ok(moments.every((m) => new Date(m.at) <= new Date('2030-01-08T00:00:00Z')))
  // Windows are anchored at the event start (mirrors bot/maze_timing.py).
  assert.equal(moments[0].at, '2030-01-01T00:00:00.000Z')
  assert.equal(moments[1].at, '2030-01-01T05:00:00.000Z')
})

test('a short event drops windows that start after it ends', () => {
  const moments = buildMazeMoments('2030-01-01T00:00:00Z', '2030-01-04T00:00:00Z', '3d')
  assert.deepEqual(
    moments.map((m) => m.percent),
    ['50%', '20%', '10%', '10%'],
  )
})

test('ordering and limit', () => {
  const moments = buildMazeMoments('2030-01-01T00:00:00Z', '2030-01-08T00:00:00Z', '7d')
  const up = upcomingMazeMoments(moments, new Date('2030-01-01T00:00:00Z'), 2)
  assert.equal(up.length, 2)
  assert.ok(new Date(up[0].at) <= new Date(up[1].at))
})
