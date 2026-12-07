import assert from 'node:assert/strict'
import { hydrate } from '../../client/src/lib/hydrate'
import { evaluateQuestBudget, pickRecommendedQuest, questStats, SIDE_QUESTS } from '../../client/src/lib/quests'
import { computeFinance } from '../../client/src/lib/finance'
import { runCommand } from '../src/bot/commands'
import { buildReminder } from '../src/bot/reminders'

process.env.TZ = 'Asia/Kolkata'

assert.equal(SIDE_QUESTS.length, 30)
assert.equal(new Set(SIDE_QUESTS.map((q) => q.number)).size, 30)

const dec7 = new Date(2026, 11, 7, 10, 0, 0) // pre-salary Mon
const dec8 = new Date(2026, 11, 8, 9, 0, 0)  // payday Tue
const dec12 = new Date(2026, 11, 12, 10, 0, 0) // Saturday (weekend)

// 1. Pre-salary: only ₹0 quests fit
let state = hydrate(null)
const preRec = pickRecommendedQuest(state, '2026-12-07', true)
assert.ok(preRec)
assert.equal(preRec.quest.estCost, 0)
assert.equal(evaluateQuestBudget(SIDE_QUESTS[0], computeFinance(state, '2026-12-07')).fitsNow, false)

// 2. Post-salary: weekend picks affordable outing; ₹1200 city trip checked against available budget
let r = runCommand(state, 'salary 25160', dec8)
state = r.state
const postStats = questStats(state, '2026-12-12')
assert.ok(postStats.availableBudget > 250)
const wkndRec = pickRecommendedQuest(state, '2026-12-12', true)
assert.ok(wkndRec)
assert.ok(wkndRec.quest.estCost > 0)
assert.equal(wkndRec.budget.fitsNow, true)

// 3. Bot commands: "quests", natural phrasing ("which side quest u choose this week"), "quest done 9", "5am"
r = runCommand(state, 'quests', dec12)
assert.match(r.reply, /0 \/ 30 done/)
assert.equal(r.changed, false)

const rNat = runCommand(state, 'which side quest u choose this week', dec12)
assert.match(rNat.reply, /30 Side Quests/)
assert.match(rNat.reply, /Best next quest: #\d+/)
assert.equal(Boolean(rNat.unsure), false)

r = runCommand(state, 'quest done 9', dec12)
assert.equal(r.changed, true)
assert.match(r.reply, /Quest #9 done/)
assert.match(r.reply, /1 \/ 30/)
state = r.state

r = runCommand(state, '5am', dec12)
assert.equal(r.changed, true)
assert.match(r.reply, /1 \/ 30 days/)
state = r.state

// Same day 5am does not double count
const rDup = runCommand(state, '5am', dec12)
assert.equal(rDup.changed, false)
assert.match(rDup.reply, /already logged/)

// 4. Morning & Night reminders mention Side Quests
const morning = buildReminder('morning', state, dec12) ?? ''
assert.match(morning, /Today's Side Quest: #/)
const night = buildReminder('night', state, dec12) ?? ''
assert.match(night, /Side Quests: 1\/30 done \(\+1 today!\)/)

console.log('bot-quests: all assertions passed')
