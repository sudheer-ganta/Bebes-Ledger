import assert from 'node:assert/strict'
import * as A from '../../client/src/lib/actions'
import { computeFinance } from '../../client/src/lib/finance'
import { hydrate } from '../../client/src/lib/hydrate'

process.env.TZ = 'Asia/Kolkata'

let state = hydrate(null)
// Receive salary on Tue Dec 8, 2026 (cycle Dec 8 .. Jan 7, 31 days; pool 5660 -> ~182.58/day)
// Week 1 segment: Tue Dec 8 .. Sun Dec 13 = 6 days (~1095.48)
state = A.receiveSalary('2026-12-08', 25160, '2026-12-08')(state)

// 1. Unused daily budget from Dec 8 rolls into Week 1 on Dec 9
const dec8 = computeFinance(state, '2026-12-08')
assert.equal(dec8.inRecovery, false)
assert.equal(dec8.rolledFromDaily, 0)

const dec9 = computeFinance(state, '2026-12-09')
assert.ok(dec9.rolledFromDaily > 180, 'Dec 8 unused daily budget rolled into Week 1')
assert.ok(Math.abs(dec9.weekLeft - dec8.weekLeft) < 1, 'Week budget keeps unused Dec 8 daily allowance')

// 2. Exceeding daily (300 > ~183) while Week 1 still positive does NOT trigger next-week recovery
state = A.addExpense({ date: '2026-12-09', amount: 300, title: 'Outing', category: 'Movies/Dates' })(state)
const dec9After300 = computeFinance(state, '2026-12-09')
assert.ok(dec9After300.todayLeft < 0)
assert.ok(dec9After300.weekLeft > 700)
assert.equal(dec9After300.inRecovery, false)

// 3. Exceeding BOTH daily and Week 1 (~1095) by spending another 1200 -> 1500 total (~405 over week)
state = A.addExpense({ date: '2026-12-09', amount: 1200, title: 'Big trip', category: 'Rides' })(state)
const dec9Over = computeFinance(state, '2026-12-09')
assert.ok(dec9Over.todayLeft < 0)
assert.ok(dec9Over.weekLeft < -390)
assert.equal(dec9Over.inRecovery, true)
assert.ok(dec9Over.recoveryDeficit > 390)
assert.equal(dec9Over.recoveryDays, 3)

// 4. Next Monday (Dec 14): Week 2 starts with priorDeficit (~405); still in recovery on Day 1 & Day 2, recovers on Day 3
const dec14 = computeFinance(state, '2026-12-14') // +182.58 earned -> ~222 still unrecovered
assert.equal(dec14.inRecovery, true)
assert.ok(dec14.recoveryDeficit > 200)

const dec15 = computeFinance(state, '2026-12-15') // +365.16 earned -> ~39 still unrecovered
assert.equal(dec15.inRecovery, true)
assert.ok(dec15.recoveryDeficit > 30 && dec15.recoveryDeficit < 60)

const dec16 = computeFinance(state, '2026-12-16') // +547.74 earned >= 405 -> recovered!
assert.equal(dec16.inRecovery, false)
assert.equal(dec16.recoveryDeficit, 0)

console.log('bot-finance: all assertions passed')
