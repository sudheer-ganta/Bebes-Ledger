import assert from 'node:assert/strict'
import * as A from '../../client/src/lib/actions'
import { hydrate } from '../../client/src/lib/hydrate'
import type { AppState } from '../../client/src/types'
import {
  applyInteractiveSelection, buildBudgetBanner, buildReminder, buildReminderMessage, dueReminderKinds,
  parseReminderKind, runRemindersTick, type ReminderMessage, type ReminderState,
} from '../src/bot/reminders'

process.env.TZ = 'Asia/Kolkata'

const at = (h: number, m = 0) => new Date(2026, 11, 8, h, m, 0) // Tue, 8 Dec 2026

function freshState(): AppState {
  const base = hydrate(null)
  return { ...base, targets: { ...base.targets, waterMl: 2000, minWaterMl: 2000 } }
}

// 1. Schedule windows
assert.deepEqual(dueReminderKinds(at(7, 0)), ['morning'])
assert.deepEqual(dueReminderKinds(at(8, 15)), ['water:08', 'steps:08'])
assert.deepEqual(dueReminderKinds(at(11, 5)), ['water:11', 'steps:11', 'meal:breakfast'])
assert.deepEqual(dueReminderKinds(at(13, 10)), ['water:13', 'steps:13', 'meal:lunch'])
assert.deepEqual(dueReminderKinds(at(16, 0)), ['water:16', 'steps:16', 'meal:snack'])
assert.deepEqual(dueReminderKinds(at(20, 0)), ['water:20', 'steps:20', 'evening'])
assert.deepEqual(dueReminderKinds(at(21, 0)), ['water:21', 'steps:21', 'meal:dinner'])
assert.deepEqual(dueReminderKinds(at(22, 0)), ['water:22', 'steps:22', 'seeds'])
assert.deepEqual(dueReminderKinds(at(23, 30)), ['night'])
assert.deepEqual(dueReminderKinds(at(23, 10)), [])

// 2. Water reminder includes 3 quick-reply buttons and stops once 2 L reached
let state = freshState()
const waterMsg = buildReminderMessage('water:10', state, at(10, 0))
assert.ok(waterMsg)
assert.match(waterMsg.text, /2 L/)
assert.equal(waterMsg.interactive?.kind, 'buttons')
assert.equal(waterMsg.interactive.buttons.length, 3)
assert.ok(waterMsg.interactive.buttons.every((b) => b.title.length <= 20))
state = A.addWater('2026-12-08', 2000)(state)
assert.equal(buildReminder('water:10', state, at(10, 0)), null)

// 3. Meal reminders include interactive list options (<= 24 char titles, <= 10 rows) and skip when logged
state = freshState()
const bfMsg = buildReminderMessage('meal:breakfast', state, at(11, 0))
assert.ok(bfMsg)
assert.match(bfMsg.text, /breakfast/i)
assert.equal(bfMsg.interactive?.kind, 'list')
assert.ok(bfMsg.interactive.rows.length <= 10)
assert.ok(bfMsg.interactive.rows.some((r) => r.id === 'meal:breakfast:custom'))
assert.ok(bfMsg.interactive.rows.every((r) => r.title.length <= 24))

// Selecting a preset meal logs it and suppresses subsequent breakfast reminder
const sel1 = applyInteractiveSelection('meal:breakfast:eggs3', state, at(11, 5))
assert.equal(sel1.changed, true)
assert.match(sel1.reply, /3 boiled eggs/)
assert.match(sel1.reply, /\+18g protein/)
state = sel1.state
assert.equal(buildReminder('meal:breakfast', state, at(11, 10)), null)

// Selecting "custom" prompts without mutating
const selCustom = applyInteractiveSelection('meal:lunch:custom', state, at(13, 5))
assert.equal(selCustom.changed, false)
assert.match(selCustom.reply, /Tell me what you had for lunch/i)

// Selecting "skip" acknowledges without adding a fake meal
const selSkip = applyInteractiveSelection('meal:snack:skip', state, at(16, 5))
assert.equal(selSkip.changed, false)
assert.match(selSkip.reply, /skipped snacks/i)

// Water button tap logs 500 ml
const selWater = applyInteractiveSelection('water:500', state, at(10, 5))
assert.equal(selWater.changed, true)
assert.match(selWater.reply, /\+500 mL/)
state = selWater.state

// 4. Morning kickoff & Nightly summary content
const morningMsg = buildReminderMessage('morning', freshState(), at(7, 0))
assert.ok(morningMsg)
assert.match(morningMsg.text, /Good morning/)
assert.match(morningMsg.text, /Biceps/) // Tue, 8 Dec 2026
assert.match(morningMsg.text, /2 L/)
assert.equal(morningMsg.interactive?.kind, 'buttons')

const nightMsg = buildReminderMessage('night', state, at(23, 30))
assert.ok(nightMsg)
assert.match(nightMsg.text, /Daily Summary/)
assert.match(nightMsg.text, /Meals logged: 1/)
assert.match(nightMsg.text, /Tomorrow/)
assert.equal(nightMsg.interactive, undefined)

// 5. Dedup via runRemindersTick
let mem: ReminderState | null = null
const sentLog: ReminderMessage[] = []
const makeDeps = (now: Date) => ({
  load: async () => state as unknown as Record<string, unknown>,
  loadReminderState: async () => mem,
  saveReminderState: async (r: ReminderState) => { mem = r },
  send: async (msg: ReminderMessage) => { sentLog.push(msg); return [{ channel: 'telegram:1', ok: true }] },
  now: () => now,
})

const r1 = await runRemindersTick(makeDeps(at(16, 5)))
assert.deepEqual(r1.sent.map((x) => x.kind), ['water:16', 'steps:16', 'meal:snack'])
assert.equal(r1.sent[0].interactive?.kind, 'buttons')
assert.equal(r1.sent[1].interactive?.kind, 'list')
assert.equal(r1.sent[2].interactive?.kind, 'list')
const r2 = await runRemindersTick(makeDeps(at(16, 20)))
assert.equal(r2.sent.length, 0)
assert.deepEqual(r2.skipped.map((x) => x.reason), ['already-sent', 'already-sent', 'already-sent'])

// 5b. Steps hourly menu (6 options <= 24 char titles, stops once 9,500 hit)
let sState = freshState()
const stepsMsg = buildReminderMessage('steps:10', sState, at(10, 0))
assert.ok(stepsMsg)
assert.equal(stepsMsg.interactive?.kind, 'list')
assert.ok(stepsMsg.interactive.rows.length >= 5 && stepsMsg.interactive.rows.length <= 10)
assert.ok(stepsMsg.interactive.rows.every((r) => r.title.length <= 24))
const stepTap = applyInteractiveSelection('steps:2000', sState, at(10, 5))
assert.equal(stepTap.changed, true)
assert.match(stepTap.reply, /\+2,000 steps logged/)
sState = stepTap.state
const stepCustom = applyInteractiveSelection('steps:custom', sState, at(10, 6))
assert.equal(stepCustom.changed, false)
assert.match(stepCustom.reply, /steps set/)
sState = A.addSteps('2026-12-08', 7500)(sState)
assert.equal(buildReminder('steps:11', sState, at(11, 0)), null)

// 6. Shorthand parser
assert.equal(parseReminderKind('breakfast', at(11, 0)), 'meal:breakfast')
assert.equal(parseReminderKind('water', at(14, 0)), 'water:14')
assert.equal(parseReminderKind('steps', at(14, 0)), 'steps:14')
assert.equal(parseReminderKind('night', at(23, 30)), 'night')
assert.equal(parseReminderKind('bogus', at(10, 0)), null)

// 7. Live pinned budget banner (pre-salary, normal + rolled, recovery)
const preBanner = buildBudgetBanner(freshState(), new Date(2026, 11, 7, 15, 0, 0))
assert.match(preBanner, /Waiting for salary/)

let bState = A.receiveSalary('2026-12-08', 25160, '2026-12-08')(freshState())
const day2Banner = buildBudgetBanner(bState, new Date(2026, 11, 9, 10, 0, 0))
assert.match(day2Banner, /🟢 Daily:/)
assert.match(day2Banner, /rolled in/)

bState = A.addExpense({ date: '2026-12-09', amount: 1500, title: 'Big outing', category: 'Rides' })(bState)
const recBanner = buildBudgetBanner(bState, new Date(2026, 11, 9, 18, 0, 0))
assert.match(recBanner, /STILL NOT RECOVERED/)
assert.match(recBanner, /from next week/)

// 8. Nightly seeds reminder (10 PM + 11:30 PM fallback) and 1-tap completion
let seedState = freshState()
const seedsMsg = buildReminderMessage('seeds', seedState, at(22, 0))
assert.ok(seedsMsg)
assert.match(seedsMsg.text, /soak your seeds/i)
assert.equal(seedsMsg.interactive?.kind, 'buttons')
assert.match(buildReminder('night', seedState, at(23, 30)) ?? '', /soak your seeds/i)

const seedTap = applyInteractiveSelection('cmd:seeds', seedState, at(22, 5))
assert.equal(seedTap.changed, true)
assert.match(seedTap.reply, /Seeds soaked/)
seedState = seedTap.state
assert.equal(buildReminderMessage('seeds', seedState, at(22, 10)), null)
assert.doesNotMatch(buildReminder('night', seedState, at(23, 30)) ?? '', /soak your seeds/i)

console.log('bot-reminders: all assertions passed')
