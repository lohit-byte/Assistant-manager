/** Sample data for the /studio preview. No network, no auth, no live guild. */

export type AttackState = 'verified' | 'submitted' | 'excused' | 'missing'

export type Checkpoint = {
  label: string
  at: string
  state: 'done' | 'current' | 'todo'
}

export type Player = {
  name: string
  tag: string
  attacks: number
  status: AttackState
  last: string
  note: string
  checkpoints: Checkpoint[]
}

export const GUILD = {
  name: 'Ashfall Alliance',
  members: 24,
  war: 'Defence',
  endsAt: '21:48',
  attackCap: 144,
  attacksUsed: 63,
  missing: 5,
  excused: 7,
  checkedIn: 23,
  latencyMs: 42,
}

export const PLAYERS: Player[] = [
  {
    name: 'Rhea',
    tag: 'captain',
    attacks: 6,
    status: 'verified',
    last: '20:41',
    note: 'node 7 · two hits left in reserve',
    checkpoints: [
      { label: 'Attacks logged', at: '20:38', state: 'done' },
      { label: 'Verified by staff', at: '20:41', state: 'done' },
      { label: 'Counted', at: '20:42', state: 'done' },
    ],
  },
  {
    name: 'Kai',
    tag: 'officer',
    attacks: 4,
    status: 'submitted',
    last: '20:36',
    note: 'two attacks unlogged · pinged 21:29',
    checkpoints: [
      { label: 'Attacks logged', at: '20:36', state: 'done' },
      { label: 'Awaiting verification', at: 'now', state: 'current' },
      { label: 'Counted', at: '—', state: 'todo' },
    ],
  },
  {
    name: 'Tomas',
    tag: 'member',
    attacks: 2,
    status: 'missing',
    last: '19:58',
    note: 'four attacks missing · last ping 21:29',
    checkpoints: [
      { label: 'Attacks logged', at: '19:58', state: 'done' },
      { label: 'Missing 4', at: '21:29', state: 'current' },
      { label: 'Escalated', at: '—', state: 'todo' },
    ],
  },
  {
    name: 'Nyx',
    tag: 'member',
    attacks: 6,
    status: 'verified',
    last: '20:22',
    note: 'node 3 cleared',
    checkpoints: [
      { label: 'Attacks logged', at: '20:20', state: 'done' },
      { label: 'Verified by staff', at: '20:22', state: 'done' },
      { label: 'Counted', at: '20:23', state: 'done' },
    ],
  },
  {
    name: 'Bram',
    tag: 'member',
    attacks: 3,
    status: 'missing',
    last: '18:11',
    note: 'three attacks missing · no reply',
    checkpoints: [
      { label: 'Attacks logged', at: '18:11', state: 'done' },
      { label: 'Missing 3', at: '21:14', state: 'current' },
      { label: 'Escalated', at: '—', state: 'todo' },
    ],
  },
  {
    name: 'Sable',
    tag: 'member',
    attacks: 0,
    status: 'excused',
    last: '20:04',
    note: 'power cut · excused by Rhea',
    checkpoints: [
      { label: 'Excuse requested', at: '19:52', state: 'done' },
      { label: 'Approved by Rhea', at: '20:04', state: 'done' },
      { label: 'Excused', at: '20:04', state: 'current' },
    ],
  },
  {
    name: 'Iris',
    tag: 'member',
    attacks: 6,
    status: 'verified',
    last: '19:47',
    note: 'node 11 cleared',
    checkpoints: [
      { label: 'Attacks logged', at: '19:44', state: 'done' },
      { label: 'Verified by staff', at: '19:47', state: 'done' },
      { label: 'Counted', at: '19:48', state: 'done' },
    ],
  },
  {
    name: 'Dax',
    tag: 'member',
    attacks: 1,
    status: 'submitted',
    last: '19:31',
    note: 'five attacks unlogged · pinged 21:29',
    checkpoints: [
      { label: 'Attacks logged', at: '19:31', state: 'done' },
      { label: 'Awaiting verification', at: 'now', state: 'current' },
      { label: 'Counted', at: '—', state: 'todo' },
    ],
  },
]

export const ACTIVITY = [
  { at: '21:32', text: 'Kai logged attack 3 on node 12', tone: 'normal' },
  { at: '21:29', text: 'Bot pinged 3 players with missing attacks', tone: 'warn' },
  { at: '21:24', text: 'Rhea verified the roster for defence', tone: 'good' },
  { at: '21:18', text: 'Maze discount opens in 15 minutes', tone: 'accent' },
  { at: '21:04', text: 'Sable excused · power cut, approved by Rhea', tone: 'normal' },
  { at: '20:58', text: 'Roster sync finished · 48 of 48 members', tone: 'good' },
]

export const TICKER = [
  'Defence ends 21:48 local',
  'Bot heartbeat 42 ms',
  '5 attacks missing · 3 pinged',
  'Maze discount in 15 min',
  'Roster synced 2 min ago',
  'Next war opens Friday 21:00',
]

export const WEEK = [
  { day: 'Mon', war: true, maze: false, note: 'war 21:00' },
  { day: 'Tue', war: true, maze: true, note: 'maze 23:00' },
  { day: 'Wed', war: false, maze: false, note: 'rest' },
  { day: 'Thu', war: true, maze: true, note: 'war 21:00' },
  { day: 'Fri', war: true, maze: false, note: 'war 21:00' },
  { day: 'Sat', war: true, maze: true, note: 'maze 23:00' },
  { day: 'Sun', war: false, maze: false, note: 'rest' },
]

/** 14 rows is enough to read the texture; the preview labels the rest. */
export const ATTENDANCE: { name: string; marks: ('present' | 'late' | 'missed' | 'excused')[] }[] = [
  { name: 'Rhea', marks: ['present', 'present', 'present', 'present', 'present', 'present', 'present'] },
  { name: 'Kai', marks: ['present', 'late', 'present', 'present', 'present', 'late', 'present'] },
  { name: 'Tomas', marks: ['present', 'present', 'missed', 'present', 'present', 'present', 'missed'] },
  { name: 'Nyx', marks: ['present', 'present', 'present', 'present', 'present', 'present', 'present'] },
  { name: 'Bram', marks: ['late', 'present', 'present', 'missed', 'present', 'present', 'missed'] },
  { name: 'Sable', marks: ['present', 'excused', 'present', 'present', 'excused', 'present', 'present'] },
  { name: 'Iris', marks: ['present', 'present', 'present', 'present', 'present', 'present', 'present'] },
  { name: 'Dax', marks: ['present', 'present', 'late', 'present', 'present', 'missed', 'present'] },
  { name: 'Wren', marks: ['present', 'present', 'present', 'present', 'present', 'present', 'excused'] },
  { name: 'Odo', marks: ['late', 'present', 'present', 'present', 'late', 'present', 'present'] },
  { name: 'Mira', marks: ['present', 'present', 'present', 'excused', 'present', 'present', 'present'] },
  { name: 'Ash', marks: ['present', 'missed', 'present', 'present', 'present', 'present', 'present'] },
]

export const COMMANDS = [
  { id: 'war', label: 'Go to the war board', hint: 'Overview' },
  { id: 'roster', label: 'Open the roster', hint: 'Planner' },
  { id: 'sync', label: 'Run a roster sync', hint: '48 members' },
  { id: 'sound', label: 'Toggle interface sound', hint: 'Audio' },
  { id: 'theme', label: 'Switch light / dark', hint: 'Appearance' },
  { id: 'report', label: 'Copy the war report', hint: 'Clipboard' },
]

export function statusLabel(status: AttackState) {
  return status === 'verified'
    ? 'Verified'
    : status === 'submitted'
      ? 'Submitted'
      : status === 'excused'
        ? 'Excused'
        : 'Missing'
}
