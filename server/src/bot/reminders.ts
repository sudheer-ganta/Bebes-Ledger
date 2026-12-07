import type { Appliance, AppState, DayKey, MealSlot } from '../../../client/src/types'
import * as A from '../../../client/src/lib/actions'
import { addDays, fmtDate, toISO } from '../../../client/src/lib/date'
import { dayStats, getDayLog, splitKeyFor } from '../../../client/src/lib/day'
import { DAY_FOCUS, DEFAULT_GYM_PLAN } from '../../../client/src/lib/defaults'
import { computeFinance } from '../../../client/src/lib/finance'
import { hydrate } from '../../../client/src/lib/hydrate'
import { pickRecommendedQuest, questStats } from '../../../client/src/lib/quests'
import { fmt, litres, num } from '../../../client/src/lib/util'
import { brokeStatus, moneyToday, openTasks, runCommand, userName } from './commands'

export type MealReminderSlot = 'breakfast' | 'lunch' | 'snack' | 'dinner'

export type ReminderKind =
  | 'morning'
  | 'evening'
  | 'seeds'
  | 'night'
  | `water:${string}`
  | `steps:${string}`
  | `meal:${MealReminderSlot}`

export interface ReminderState {
  date: string
  /** Keys like 'morning', 'water:09', 'meal:breakfast', 'evening', 'night' -> ISO timestamp */
  sent: Record<string, string>
  /** Live auto-pinned Telegram budget message IDs by chatId */
  pinnedTelegram?: Record<string, number>
}

export interface InteractiveOption {
  id: string
  title: string
  description?: string
}

export type InteractiveSpec =
  | { kind: 'buttons'; buttons: Array<{ id: string; title: string }> }
  | { kind: 'list'; buttonLabel: string; sectionTitle: string; rows: InteractiveOption[] }

export interface ReminderMessage {
  text: string
  interactive?: InteractiveSpec
}

export interface MealChoice {
  id: string
  title: string
  description: string
  mealTitle: string
  protein: number
  appliances: Appliance[]
}

export const emptyReminderState = (date = ''): ReminderState => ({ date, sent: {} })

const MEAL_SLOT_CONFIG: Record<
  MealReminderSlot,
  { label: string; canonicalSlot: MealSlot; slots: MealSlot[]; choices: MealChoice[] }
> = {
  breakfast: {
    label: 'breakfast',
    canonicalSlot: 'Breakfast',
    slots: ['Breakfast', 'Pre-Workout'],
    choices: [
      { id: 'eggs3', title: '3 boiled eggs', description: '18g protein · Egg Boiler', mealTitle: '3 boiled eggs', protein: 18, appliances: ['Egg Boiler'] },
      { id: 'eggs2_milk', title: '2 eggs + milk', description: '18g protein · quick morning fuel', mealTitle: '2 eggs + milk', protein: 18, appliances: ['Egg Boiler', 'Kettle'] },
      { id: 'oats', title: 'Eggs, oats, milk & nuts', description: '21g protein · heavy muscle-gain meal', mealTitle: 'egg, oats, milk, nuts & seeds', protein: 21, appliances: ['Egg Boiler', 'Kettle'] },
      { id: 'dosa', title: '2 dosas / idli', description: '4g protein · PG / mess tiffin', mealTitle: '2 dosas', protein: 4, appliances: [] },
      { id: 'poha', title: 'Poha / upma + 2 eggs', description: '15g protein · carb + protein', mealTitle: 'poha/upma + 2 eggs', protein: 15, appliances: ['Egg Boiler'] },
      { id: 'pb_banana', title: 'Peanut butter + banana', description: '12g protein · no cook', mealTitle: 'peanut butter + banana', protein: 12, appliances: [] },
    ],
  },
  lunch: {
    label: 'lunch',
    canonicalSlot: 'Lunch',
    slots: ['Lunch'],
    choices: [
      { id: 'dal_egg', title: 'Rice, dal, curd + 1 egg', description: '22g protein · PG lunch', mealTitle: 'rice + dal + curd + 1 egg', protein: 22, appliances: ['Egg Boiler'] },
      { id: 'chicken', title: 'Chicken curry + rice', description: '38g protein · high-protein lunch', mealTitle: 'chicken curry + rice', protein: 38, appliances: ['Pan'] },
      { id: 'paneer', title: 'Paneer bhurji + 2 roti', description: '28g protein · pan-cooked', mealTitle: 'paneer bhurji + 2 roti', protein: 28, appliances: ['Pan'] },
      { id: 'soya', title: 'Soya chunks + rice', description: '30g protein · kettle + pan', mealTitle: 'soya chunks masala + rice', protein: 30, appliances: ['Kettle', 'Pan'] },
      { id: 'egg_curry', title: '3-egg curry + rice', description: '24g protein · egg boiler + pan', mealTitle: '3-egg curry + rice', protein: 24, appliances: ['Egg Boiler', 'Pan'] },
      { id: 'mess', title: 'PG / mess thali', description: '15g protein · estimated', mealTitle: 'PG / mess thali', protein: 15, appliances: [] },
    ],
  },
  snack: {
    label: 'snacks',
    canonicalSlot: 'Evening Snack',
    slots: ['Evening Snack'],
    choices: [
      { id: 'eggs2', title: '2 boiled eggs', description: '12g protein · Egg Boiler', mealTitle: '2 boiled eggs', protein: 12, appliances: ['Egg Boiler'] },
      { id: 'peanuts', title: 'Peanuts + banana + milk', description: '24g protein · kettle + no cook', mealTitle: 'peanuts + banana + warm milk', protein: 24, appliances: ['Kettle'] },
      { id: 'egg_puff', title: 'Egg puff + chai', description: '7g protein · bakery snack', mealTitle: 'egg puff + chai', protein: 7, appliances: [] },
      { id: 'sprouts', title: 'Sprouted moong + curd', description: '16g protein · clean snack', mealTitle: 'sprouted moong + curd', protein: 16, appliances: [] },
      { id: 'milk_nuts', title: 'Milk + banana + nuts', description: '14g protein · pre-gym fuel', mealTitle: 'milk + banana + nuts', protein: 14, appliances: ['Kettle'] },
    ],
  },
  dinner: {
    label: 'dinner',
    canonicalSlot: 'Dinner',
    slots: ['Dinner'],
    choices: [
      { id: 'chicken', title: 'Chicken + rice / roti', description: '38g protein · high-protein dinner', mealTitle: 'chicken + rice / roti', protein: 38, appliances: ['Pan'] },
      { id: 'paneer', title: 'Paneer + 2 chapati', description: '28g protein · pan-cooked', mealTitle: 'paneer bhurji + 2 chapati', protein: 28, appliances: ['Pan'] },
      { id: 'bhurji', title: '3-egg bhurji + rice', description: '22g protein · quick pan dinner', mealTitle: '3-egg bhurji + rice', protein: 22, appliances: ['Pan'] },
      { id: 'soya', title: 'Soya masala + rice', description: '30g protein · high-protein veg', mealTitle: 'soya chunks masala + rice', protein: 30, appliances: ['Kettle', 'Pan'] },
      { id: 'curd_eggs', title: 'Curd rice + 2 eggs', description: '19g protein · light & easy', mealTitle: 'curd rice + 2 boiled eggs', protein: 19, appliances: ['Egg Boiler'] },
      { id: 'mess', title: 'PG / outside dinner', description: '15g protein · estimated', mealTitle: 'PG / outside dinner', protein: 15, appliances: [] },
    ],
  },
}

const MEAL_NUDGES: Record<MealReminderSlot, string[]> = {
  breakfast: [
    '🍳 11 AM — Bitch, what did you eat for breakfast?',
    '🍳 Morning check-in — bitch, what u ate for breakfast? Don’t run on an empty stomach.',
    '🚨 Breakfast check! What did you eat this morning?',
  ],
  lunch: [
    '🍛 1 PM — Bitch, what did you eat for lunch?',
    '🍽️ Lunchtime check-in — what did you have for lunch today?',
    '🍛 1 PM already! Bitch, what u ate for lunch? Feed those muscles.',
  ],
  snack: [
    '🥜 4 PM — Bitch, what are you snacking on?',
    '⚡ 4 PM check-in — grab a quick snack before gym! What did you eat?',
    '🥜 Afternoon snack check — bitch, what u ate at 4 PM?',
  ],
  dinner: [
    '🍲 9 PM — Bitch, what did you eat for dinner?',
    '🌙 9 PM check-in — what’s for dinner tonight?',
    '🍲 Dinner roll call — bitch, what u ate tonight?',
  ],
}

const WATER_NUDGES = [
  '💧 Hydration check — take a quick sip right now!',
  '💧 Time for some water — drink a glass!',
  '💧 Quick pause: go take a few sips of water.',
  '💧 Hourly water check — keep it moving toward 2 L!',
  '💧 Drink up! Your muscles need that water.',
]

const STEP_NUDGES = [
  '🚶 Hourly step check — get up and move for 5 minutes!',
  '🚶 Quick movement break! How many steps did you get this hour?',
  '🚶 Time to stretch your legs — keep those steps climbing!',
  '🚶 Step checkup — pick what you walked or log your 60m gym walk.',
  '🚶 Keep moving toward your daily step goal!',
]

function pickByHour(arr: string[], now: Date, salt = 0): string {
  return arr[(now.getDate() + now.getHours() + salt) % arr.length]
}

const pad2 = (n: number) => String(n).padStart(2, '0')

export function hasMealLogged(s: AppState, date: string, slot: MealReminderSlot): boolean {
  const accepted = MEAL_SLOT_CONFIG[slot].slots
  return s.meals.some((m) => m.date === date && accepted.includes(m.slot))
}

/**
 * Determine all reminder keys that are due at `now` (within generous windows so hourly / 15-min
 * external crons never miss a beat, while deduplication guarantees each fires once per day).
 */
export function dueReminderKinds(now: Date): ReminderKind[] {
  const h = now.getHours()
  const m = now.getMinutes()
  const due: ReminderKind[] = []

  // 7:00 AM — morning kickoff (window: 07:00–07:45)
  if (h === 7 && m <= 45) due.push('morning')

  // Hourly water & step check-ins from 8 AM to 10 PM (window: HH:00–HH:45)
  if (h >= 8 && h <= 22 && m <= 45) {
    due.push(`water:${pad2(h)}`)
    due.push(`steps:${pad2(h)}`)
  }

  // Meal check-ins (only fire if not logged yet; window: HH:00–HH:45)
  if (h === 11 && m <= 45) due.push('meal:breakfast')
  if (h === 13 && m <= 45) due.push('meal:lunch')
  if (h === 16 && m <= 45) due.push('meal:snack')
  if (h === 21 && m <= 45) due.push('meal:dinner')

  // 8:00 PM — evening all-things check-in (window: 20:00–20:45)
  if (h === 20 && m <= 45) due.push('evening')

  // 10:00 PM — soak seeds & nuts for tomorrow morning (window: 22:00–22:45)
  if (h === 22 && m <= 45) due.push('seeds')

  // 11:30 PM — daily summary (window: 23:25–23:59)
  if (h === 23 && m >= 25) due.push('night')

  return due
}

function buildMorning(s: AppState, now: Date): ReminderMessage {
  const name = userName(s)
  const today = toISO(now)
  const dateStr = fmtDate(today, { weekday: 'short', day: 'numeric', month: 'short' })
  const m = moneyToday(s, today)
  const st = dayStats(s, today)
  const key = splitKeyFor(s, today)
  const focus = DAY_FOCUS[key]
  const plan = s.gymPlan?.[key] ?? DEFAULT_GYM_PLAN[key] ?? []
  const open = openTasks(s, m.fv, now).filter((t) => !t.id.startsWith('auto:nudge:'))

  const lines = [`🌅 Good morning, ${name}! (${dateStr})`, '']

  if (m.fv.pending) {
    if (now.getDate() === s.finance.paydayDay) {
      lines.push(`💸 Today is payday — reply "salary ${s.finance.salary}" once it hits your account.`)
    } else {
      lines.push(brokeStatus(s, today))
    }
  } else {
    lines.push(
      `💸 Budget: ${fmt(Math.max(0, m.left))} safe today · ${m.fv.weekLeft < 0 ? `−${fmt(-m.fv.weekLeft)} week` : `${fmt(m.fv.weekLeft)} left this week`}.`,
    )
    if (m.fv.inRecovery) {
      lines.push(`🔴 Still not recovered: ${fmt(m.fv.recoveryDeficit)} from next week (~${m.fv.recoveryDays}d to recover).`)
    }
  }

  lines.push('')
  if (key === 'sun') {
    lines.push(`🏋️ Today's Gym: ${focus} (rest & stretch)`)
  } else {
    lines.push(`🏋️ Today's Gym — ${focus}:`)
    lines.push(plan.slice(0, 5).map((ex) => `${ex.name} (${ex.sets}×${ex.reps})`).join(' · '))
  }

  lines.push('')
  lines.push(`🎯 Daily Goals:`)
  lines.push(`• Water: ${litres(st.waterTarget)}`)
  lines.push(`• Steps: ${num(st.stepTarget)} (gym walk counts as ${num(s.targets.walkCredit)})`)
  lines.push(`• Protein: ${s.targets.proteinG}g`)
  lines.push(`• Sleep: In bed by 11 PM`)

  if (open.length) {
    lines.push('')
    lines.push(`📌 To-do today:`)
    for (const t of open.slice(0, 4)) {
      lines.push(`• ${t.title}${t.due ? ` (${fmtDate(t.due)})` : ''}`)
    }
    if (open.length > 4) lines.push(`• …and ${open.length - 4} more`)
  }

  const isWeekend = now.getDay() === 0 || now.getDay() === 6
  const recQuest = pickRecommendedQuest(s, today, isWeekend)
  if (recQuest) {
    lines.push('')
    lines.push(`🧭 Today's Side Quest: #${recQuest.quest.number} ${recQuest.quest.title} (${recQuest.budget.reason})`)
  }

  lines.push('')
  lines.push(`Start with a glass of water 💧`)
  return {
    text: lines.join('\n'),
    interactive: {
      kind: 'buttons',
      buttons: [
        { id: 'water:250', title: '+250 ml Glass' },
        { id: 'cmd:walk', title: '60m Walk Done' },
        { id: 'cmd:today', title: 'Check Status' },
      ],
    },
  }
}

function buildWater(s: AppState, now: Date, ignoreCondition = false): ReminderMessage | null {
  const today = toISO(now)
  const st = dayStats(s, today)
  if (!ignoreCondition && st.waterMl >= st.waterTarget) return null

  const leftMl = Math.max(0, st.waterTarget - st.waterMl)
  const glassMl = Math.max(100, s.targets.glassMl || 250)
  const glassesLeft = Math.max(1, Math.ceil(leftMl / glassMl))
  const hour = now.getHours()
  const timeLabel = hour === 12 ? '12 PM' : hour > 12 ? `${hour - 12} PM` : `${hour} AM`
  const expectedMl = Math.round(st.waterTarget * Math.min(1, Math.max(0.07, (hour - 7) / 14)))
  const behind = expectedMl - st.waterMl
  const statusLine =
    leftMl === 0
      ? `You've already hit ${litres(st.waterTarget)} today ✅`
      : behind > 300
        ? `At ${litres(st.waterMl)} / ${litres(st.waterTarget)} — a bit behind for ${timeLabel} (~${glassesLeft} glass${glassesLeft === 1 ? '' : 'es'} left).`
        : `At ${litres(st.waterMl)} / ${litres(st.waterTarget)} — ${litres(leftMl)} to go (~${glassesLeft} glass${glassesLeft === 1 ? '' : 'es'}).`

  return {
    text: `${pickByHour(WATER_NUDGES, now)}\n${statusLine}`,
    interactive: {
      kind: 'buttons',
      buttons: [
        { id: 'water:250', title: '+250 ml Glass' },
        { id: 'water:500', title: '+500 ml Bottle' },
        { id: 'water:1000', title: '+1 Litre' },
      ],
    },
  }
}

function buildSteps(s: AppState, now: Date, ignoreCondition = false): ReminderMessage | null {
  const today = toISO(now)
  const st = dayStats(s, today)
  if (!ignoreCondition && st.steps >= st.stepTarget) return null

  const log = getDayLog(s, today)
  const leftSteps = Math.max(0, st.stepTarget - st.steps)
  const hour = now.getHours()
  const timeLabel = hour === 12 ? '12 PM' : hour > 12 ? `${hour - 12} PM` : `${hour} AM`
  const expectedSteps = Math.round(st.stepTarget * Math.min(1, Math.max(0.07, (hour - 7) / 14)))
  const behind = expectedSteps - st.steps
  const statusLine =
    leftSteps === 0
      ? `You've hit ${num(st.stepTarget)} steps today ✅`
      : behind > 800
        ? `At ${num(st.steps)} / ${num(st.stepTarget)} — a bit behind for ${timeLabel} (${num(leftSteps)} to go).`
        : `At ${num(st.steps)} / ${num(st.stepTarget)} — ${num(leftSteps)} steps to go.`

  const rows: InteractiveOption[] = [
    { id: 'steps:500', title: '+500 steps', description: '~5 min walk around PG / office' },
    { id: 'steps:1000', title: '+1,000 steps', description: '~10 min brisk walk' },
    { id: 'steps:2000', title: '+2,000 steps', description: '~20 min walk' },
    { id: 'steps:3000', title: '+3,000 steps', description: '~30 min walk' },
    ...(!log.habits?.walk
      ? [{ id: 'cmd:walk', title: '60m Gym Walk (+5,500)', description: 'Ticks your 60-min round-trip walk' }]
      : [{ id: 'steps:5000', title: '+5,000 steps', description: '~50 min long walk' }]),
    { id: 'steps:custom', title: 'Custom (type steps)', description: 'Reply with phone count e.g. "steps set 6400"' },
  ]

  return {
    text: `${pickByHour(STEP_NUDGES, now, 3)}\n${statusLine}`,
    interactive: {
      kind: 'list',
      buttonLabel: 'Log steps',
      sectionTitle: 'Quick step options',
      rows,
    },
  }
}

function buildMeal(s: AppState, now: Date, slot: MealReminderSlot, ignoreCondition = false): ReminderMessage | null {
  const today = toISO(now)
  if (!ignoreCondition && hasMealLogged(s, today, slot)) return null

  const st = dayStats(s, today)
  const proteinLeft = Math.max(0, s.targets.proteinG - st.proteinG)
  const line = pickByHour(MEAL_NUDGES[slot], now, slot.length)
  const cfg = MEAL_SLOT_CONFIG[slot]

  const rows: InteractiveOption[] = [
    ...cfg.choices.map((c) => ({
      id: `meal:${slot}:${c.id}`,
      title: c.title,
      description: c.description,
    })),
    {
      id: `meal:${slot}:skip`,
      title: `Skipped ${cfg.label}`,
      description: '0g · mark this meal handled',
    },
    {
      id: `meal:${slot}:custom`,
      title: 'Other (type what u ate)',
      description: 'Reply with your own custom meal',
    },
  ]

  return {
    text: [
      line,
      `Protein today: ${st.proteinG}g / ${s.targets.proteinG}g (${proteinLeft}g left).`,
      ``,
      `Pick from the menu below or just reply with what you had.`,
    ].join('\n'),
    interactive: {
      kind: 'list',
      buttonLabel: 'Pick what you ate',
      sectionTitle: `${cfg.canonicalSlot} options`,
      rows: rows.slice(0, 10),
    },
  }
}

function buildEvening(s: AppState, now: Date, ignoreCondition = false): ReminderMessage | null {
  const name = userName(s)
  const today = toISO(now)
  const st = dayStats(s, today)
  const log = getDayLog(s, today)
  const m = moneyToday(s, today)
  const key = splitKeyFor(s, today)
  const open = openTasks(s, m.fv, now).filter((t) => !t.id.startsWith('auto:nudge:'))

  const pending: string[] = []
  if (st.waterMl < st.waterTarget) {
    pending.push(`Water: ${litres(st.waterTarget - st.waterMl)} left (at ${litres(st.waterMl)} / ${litres(st.waterTarget)})`)
  }
  if (st.steps < st.stepTarget) {
    pending.push(`Steps: ${num(st.stepTarget - st.steps)} more to hit ${num(st.stepTarget)}`)
  }
  if (key !== 'sun' && !log.habits?.gym) {
    pending.push(`Gym: ${DAY_FOCUS[key]} session not ticked yet`)
  }
  if (st.proteinG < s.targets.proteinG) {
    pending.push(`Protein: ${s.targets.proteinG - st.proteinG}g more to reach ${s.targets.proteinG}g`)
  }
  const uncheckedHabits = s.habits.filter((h) => h.id !== 'walk' && h.id !== 'gym' && !log.habits?.[h.id])
  if (uncheckedHabits.length) {
    pending.push(`Habits left: ${uncheckedHabits.map((h) => h.label).join(', ')}`)
  }
  const dueOrHigh = open.filter(
    (t) => !t.id.startsWith('auto:nudge:') && ((t.due && t.due <= today) || t.priority === 'high'),
  )
  if (dueOrHigh.length) {
    pending.push(`Tasks due: ${dueOrHigh.slice(0, 3).map((t) => t.title).join(', ')}`)
  }

  if (!ignoreCondition && pending.length === 0) return null

  return {
    text: [
      `🌆 8 PM check-in, ${name}`,
      '',
      pending.length
        ? `Still left before tonight:\n${pending.map((p) => `• ${p}`).join('\n')}`
        : `Everything is done for today — nice work! 🎉`,
    ].join('\n'),
    interactive: {
      kind: 'buttons',
      buttons: [
        { id: 'cmd:walk', title: '60m Walk Done' },
        { id: 'cmd:gym', title: 'Gym Done' },
        { id: 'water:250', title: '+250 ml Glass' },
      ],
    },
  }
}

function buildNight(s: AppState, now: Date): ReminderMessage {
  const name = userName(s)
  const today = toISO(now)
  const tomorrow = addDays(today, 1)
  const dateStr = fmtDate(today, { weekday: 'short', day: 'numeric', month: 'short' })
  const m = moneyToday(s, today)
  const st = dayStats(s, today)
  const log = getDayLog(s, today)
  const open = openTasks(s, m.fv, now).filter((t) => !t.id.startsWith('auto:nudge:'))

  const moneyOk = m.fv.pending ? m.spent === 0 : m.left >= 0
  const waterOk = st.waterMl >= st.waterTarget
  const stepsOk = st.steps >= st.stepTarget || !!log.habits?.walk
  const proteinOk = st.proteinG >= s.targets.proteinG
  const score = [moneyOk, waterOk, stepsOk, proteinOk].filter(Boolean).length

  const verdict =
    score === 4
      ? `4/4 goals hit today, ${name} — crushed it! 🔥`
      : score === 3
        ? `Solid day, ${name} — 3 out of 4 goals hit.`
        : score >= 1
          ? `${score}/4 goals hit today, ${name} — let's push harder tomorrow.`
          : `Tough day, ${name} (0/4) — get some sleep and reset fresh at 7 AM.`

  const moneyLine = m.fv.pending
    ? `💸 Spending: ${fmt(m.spent)} today (payday on ${fmtDate(m.fv.cycle.nextPayday)})`
    : m.fv.inRecovery
      ? `🔴 Spending: ${fmt(m.spent)} today · Still not recovered: ${fmt(m.fv.recoveryDeficit)} from next week (~${m.fv.recoveryDays}d)`
      : m.left < 0
        ? `💸 Spending: ${fmt(m.spent)} (${fmt(-m.left)} over ${fmt(m.fv.dailyLimit)} limit · ${fmt(Math.max(0, m.fv.weekLeft))} left this week)`
        : `💸 Spending: ${fmt(m.spent)} (${fmt(m.left)} under ${fmt(m.fv.dailyLimit)} limit · ${fmt(Math.max(0, m.fv.weekLeft))} left this week)`

  const doneHabits = s.habits.filter((h) => log.habits?.[h.id])
  const missedHabits = s.habits.filter((h) => !log.habits?.[h.id])

  const tomorrowKey: DayKey = splitKeyFor(s, tomorrow)
  const tomorrowFocus = DAY_FOCUS[tomorrowKey]
  const tomorrowDateStr = fmtDate(tomorrow, { weekday: 'short', day: 'numeric', month: 'short' })

  const qStats = questStats(s, today)
  const doneToday = Object.values(s.sideQuests ?? {}).filter((q) => q.done && q.doneOn === today).length

  const lines = [
    `🌙 Daily Summary — ${dateStr}`,
    verdict,
    '',
    moneyLine,
    `💧 Water: ${litres(st.waterMl)} / ${litres(st.waterTarget)} ${waterOk ? '✅' : `(${litres(st.waterTarget - st.waterMl)} short)`}`,
    `🚶 Steps: ${num(st.steps)} / ${num(st.stepTarget)} ${stepsOk ? '✅' : `(${num(st.stepTarget - st.steps)} short)`}`,
    `🥩 Protein: ${st.proteinG}g / ${s.targets.proteinG}g ${proteinOk ? '✅' : `(${s.targets.proteinG - st.proteinG}g short)`}`,
    `🍽️ Meals logged: ${st.mealsLogged}`,
    `✅ Habits: ${doneHabits.length}/${s.habits.length}${missedHabits.length && missedHabits.length <= 3 ? ` (missed: ${missedHabits.map((h) => h.label).join(', ')})` : missedHabits.length ? '' : ' — all done!'}`,
    `🧭 Side Quests: ${qStats.doneCount}/${qStats.total} done${doneToday ? ` (+${doneToday} today!)` : ''}`,
  ]

  if (open.length) {
    lines.push('')
    lines.push(`📌 Carried to tomorrow:`)
    for (const t of open.slice(0, 4)) lines.push(`• ${t.title}`)
  }

  lines.push('')
  if (!log.habits?.seeds) {
    lines.push(`🌱 Before bed: don't forget to soak your seeds & nuts for tomorrow morning!`)
  }
  lines.push(`☀️ Tomorrow (${tomorrowDateStr}): ${tomorrowFocus}. Good night! 🛌`)
  return { text: lines.join('\n') }
}

function buildSeeds(s: AppState, now: Date, ignoreCondition = false): ReminderMessage | null {
  const name = userName(s)
  const today = toISO(now)
  const log = getDayLog(s, today)
  if (!ignoreCondition && log.habits?.seeds) return null

  return {
    text: [
      `🌱 10 PM reminder, ${name} — soak your seeds & nuts for tomorrow!`,
      `Put chia / flax / pumpkin / sunflower seeds or almonds & raisins in water before bed.`,
    ].join('\n'),
    interactive: {
      kind: 'buttons',
      buttons: [{ id: 'cmd:seeds', title: 'Seeds Soaked ✅' }],
    },
  }
}

export function buildReminderMessage(
  kind: ReminderKind,
  state: AppState,
  now: Date,
  ignoreCondition = false,
): ReminderMessage | null {
  if (kind === 'morning') return buildMorning(state, now)
  if (kind === 'evening') return buildEvening(state, now, ignoreCondition)
  if (kind === 'seeds') return buildSeeds(state, now, ignoreCondition)
  if (kind === 'night') return buildNight(state, now)
  if (kind.startsWith('water:')) return buildWater(state, now, ignoreCondition)
  if (kind.startsWith('steps:')) return buildSteps(state, now, ignoreCondition)
  if (kind.startsWith('meal:')) {
    const slot = kind.slice('meal:'.length) as MealReminderSlot
    if (!(slot in MEAL_SLOT_CONFIG)) return null
    return buildMeal(state, now, slot, ignoreCondition)
  }
  return null
}

/** Backwards-compatible text-only helper. */
export function buildReminder(kind: ReminderKind, state: AppState, now: Date, ignoreCondition = false): string | null {
  return buildReminderMessage(kind, state, now, ignoreCondition)?.text ?? null
}

/** Live pinned budget status text (Daily + Week + Next-Week Recovery) for Telegram pin/edit. */
export function buildBudgetBanner(state: AppState, now = new Date()): string {
  const today = toISO(now)
  const dateStr = fmtDate(today, { weekday: 'short', day: 'numeric', month: 'short' })
  const fv = computeFinance(state, today)
  if (fv.pending) {
    const spent = state.expenses.filter((e) => e.date === today).reduce((a, e) => a + e.amount, 0)
    return [
      `📌 Live Budget — ${dateStr}`,
      `💸 Waiting for salary (${fv.cycle.daysToPayday}d until ${fmtDate(fv.cycle.nextPayday)})`,
      `Spent today: ${fmt(spent)}`,
    ].join('\n')
  }
  const dailyLine = fv.todayLeft < 0
    ? `🟠 Daily: −${fmt(-fv.todayLeft)} over (limit ${fmt(fv.dailyLimit)})`
    : `🟢 Daily: ${fmt(fv.todayLeft)} left / ${fmt(fv.dailyLimit)}`
  const rolledNote = fv.rolledFromDaily >= 1 && !fv.inRecovery ? ` (+${fmt(fv.rolledFromDaily)} rolled in)` : ''
  const weekLine = fv.weekLeft < 0
    ? `🔴 Week: −${fmt(-fv.weekLeft)} over`
    : `${fv.inRecovery ? '🟠' : '🟢'} Week: ${fmt(fv.weekLeft)} left${rolledNote}`
  const lines = [`📌 Live Budget — ${dateStr}`, dailyLine, weekLine]
  if (fv.inRecovery) {
    lines.push(
      `🔴 STILL NOT RECOVERED: ${fmt(fv.recoveryDeficit)} from next week (~${fv.recoveryDays}d${fv.recoveredOn ? `, by ${fmtDate(fv.recoveredOn)}` : ''})`,
    )
  }
  lines.push(`💰 Pool left: ${fmt(fv.remaining)} (${fv.cycle.daysLeft}d to payday)`)
  return lines.join('\n')
}

/** Handle a user tapping an interactive button or meal list row from WhatsApp / Telegram. */
export function applyInteractiveSelection(
  actionId: string,
  state: AppState,
  now = new Date(),
): { state: AppState; reply: string; changed: boolean } {
  const today = toISO(now)
  const name = userName(state)

  if (actionId.startsWith('water:')) {
    const ml = Number(actionId.slice('water:'.length))
    if (!Number.isFinite(ml) || ml <= 0) {
      return { state, reply: `That water amount looked suspicious, ${name}. Try "water 250".`, changed: false }
    }
    const label = ml === 250 ? 'Glass' : ml === 500 ? 'Bottle' : 'Water'
    const before = dayStats(state, today).waterMl
    const next = A.addWater(today, ml, label)(state)
    const after = dayStats(next, today)
    const left = Math.max(0, after.waterTarget - after.waterMl)
    const status =
      after.waterMl >= after.waterTarget
        ? `Target reached (${litres(after.waterMl)} / ${litres(after.waterTarget)}) ✅ Dewy and triumphant!`
        : `${litres(before)} → ${litres(after.waterMl)} / ${litres(after.waterTarget)} (${litres(left)} to go).`
    return { state: next, reply: `💧 +${num(ml)} mL logged! ${status}`, changed: true }
  }

  if (actionId.startsWith('steps:')) {
    const raw = actionId.slice('steps:'.length)
    if (raw === 'custom') {
      return {
        state,
        reply: `Reply with your steps (e.g. "steps 2500" to add, or "steps set 6400" for your phone total), ${name}!`,
        changed: false,
      }
    }
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) {
      return { state, reply: `That step count looked off, ${name}. Try "steps 1000".`, changed: false }
    }
    const before = dayStats(state, today).steps
    const next = A.addSteps(today, n)(state)
    const after = dayStats(next, today)
    const left = Math.max(0, after.stepTarget - after.steps)
    const status =
      after.steps >= after.stepTarget
        ? `Target reached (${num(after.steps)} / ${num(after.stepTarget)}) ✅`
        : `${num(before)} → ${num(after.steps)} / ${num(after.stepTarget)} (${num(left)} to go).`
    return { state: next, reply: `🚶 +${num(n)} steps logged! ${status}`, changed: true }
  }

  if (actionId.startsWith('meal:')) {
    const [, slotRaw, choiceId] = actionId.split(':')
    const slot = slotRaw as MealReminderSlot
    const cfg = MEAL_SLOT_CONFIG[slot]
    if (!cfg) return { state, reply: `Unknown meal slot. Just type what you ate, ${name}!`, changed: false }

    if (choiceId === 'custom') {
      return {
        state,
        reply: `Tell me what you had for ${cfg.label}, ${name}! (e.g. "ate 2 idli and vada" or "ate 200g chicken p45")`,
        changed: false,
      }
    }
    if (choiceId === 'skip') {
      const st = dayStats(state, today)
      const left = Math.max(0, state.targets.proteinG - st.proteinG)
      return {
        state,
        reply: `Noted — skipped ${cfg.label}, ${name}. Make sure to cover your remaining ${left}g protein today!`,
        changed: false,
      }
    }

    const choice = cfg.choices.find((c) => c.id === choiceId)
    if (!choice) return { state, reply: `Couldn't find that option—just type what you ate, ${name}!`, changed: false }

    const next = A.addMeal({
      date: today,
      slot: cfg.canonicalSlot,
      title: choice.mealTitle,
      appliances: choice.appliances,
      cost: 0,
      protein: choice.protein,
    })(state)
    const st = dayStats(next, today)
    const left = Math.max(0, next.targets.proteinG - st.proteinG)
    return {
      state: next,
      reply: `🍽️ Logged ${cfg.canonicalSlot}: ${choice.mealTitle} (+${choice.protein}g protein)\n🥩 Protein today: ${st.proteinG}g / ${next.targets.proteinG}g (${left}g left).`,
      changed: true,
    }
  }

  if (actionId === 'cmd:walk') {
    const r = runCommand(state, 'walk', now)
    return { state: r.state, reply: r.reply, changed: r.changed }
  }
  if (actionId === 'cmd:today') {
    const r = runCommand(state, 'today', now)
    return { state: r.state, reply: r.reply, changed: r.changed }
  }
  if (actionId === 'cmd:gym') {
    const log = getDayLog(state, today)
    if (log.habits?.gym) {
      return { state, reply: `🏋️ Gym session is already ticked for today, ${name}!`, changed: false }
    }
    const next = A.toggleHabit(today, 'gym')(state)
    return { state: next, reply: `🏋️ Gym session ticked for today! Magnificent work, ${name}.`, changed: true }
  }
  if (actionId === 'cmd:seeds') {
    const log = getDayLog(state, today)
    if (log.habits?.seeds) {
      return { state, reply: `🌱 Seeds are already marked soaked for tonight, ${name}!`, changed: false }
    }
    const next = A.toggleHabit(today, 'seeds')(state)
    return { state: next, reply: `🌱 Seeds soaked & noted for tomorrow morning, ${name}!`, changed: true }
  }

  return { state, reply: `Didn't recognize that tap, ${name}. Send "help" to see commands.`, changed: false }
}

/** Normalize shorthand force flags like "water", "breakfast", "lunch", "snack", "dinner" to a ReminderKind. */
export function parseReminderKind(raw: string, now = new Date()): ReminderKind | null {
  const k = raw.trim().toLowerCase()
  if (k === 'morning' || k === 'evening' || k === 'seeds' || k === 'night') return k
  if (k === 'water') return `water:${pad2(now.getHours())}`
  if (k.startsWith('water:')) return k as ReminderKind
  if (k === 'steps' || k === 'step') return `steps:${pad2(now.getHours())}`
  if (k.startsWith('steps:')) return k as ReminderKind
  if (k === 'breakfast' || k === 'lunch' || k === 'snack' || k === 'dinner') return `meal:${k}`
  if (k.startsWith('meal:') && k.slice(5) in MEAL_SLOT_CONFIG) return k as ReminderKind
  return null
}

export interface ReminderDeps {
  load: () => Promise<Record<string, unknown> | null>
  loadReminderState: () => Promise<ReminderState | null>
  saveReminderState: (r: ReminderState) => Promise<void>
  send: (msg: ReminderMessage) => Promise<Array<{ channel: string; ok: boolean; error?: string }>>
  now?: () => Date
}

export interface ReminderTickResult {
  date: string
  checked: ReminderKind[]
  sent: Array<{
    kind: ReminderKind
    text: string
    interactive?: InteractiveSpec
    deliveries: Array<{ channel: string; ok: boolean; error?: string }>
  }>
  skipped: Array<{ kind: ReminderKind; reason: 'already-sent' | 'condition-not-met' | 'no-data' }>
}

export async function runRemindersTick(deps: ReminderDeps, forceKind?: ReminderKind): Promise<ReminderTickResult> {
  const now = deps.now?.() ?? new Date()
  const today = toISO(now)
  const kinds = forceKind ? [forceKind] : dueReminderKinds(now)
  const result: ReminderTickResult = { date: today, checked: kinds, sent: [], skipped: [] }
  if (!kinds.length) return result

  const raw = await deps.load()
  if (!raw) {
    for (const kind of kinds) result.skipped.push({ kind, reason: 'no-data' })
    return result
  }

  const state = hydrate(raw as Partial<AppState>)
  const stored = await deps.loadReminderState()
  const mem: ReminderState =
    stored && stored.date === today
      ? { date: today, sent: { ...stored.sent }, ...(stored.pinnedTelegram ? { pinnedTelegram: stored.pinnedTelegram } : {}) }
      : { ...emptyReminderState(today), ...(stored?.pinnedTelegram ? { pinnedTelegram: stored.pinnedTelegram } : {}) }

  let memChanged = false
  for (const kind of kinds) {
    if (!forceKind && mem.sent[kind]) {
      result.skipped.push({ kind, reason: 'already-sent' })
      continue
    }
    const message = buildReminderMessage(kind, state, now, Boolean(forceKind))
    if (!message) {
      result.skipped.push({ kind, reason: 'condition-not-met' })
      continue
    }
    const deliveries = await deps.send(message)
    if (!forceKind && deliveries.some((d) => d.ok)) {
      mem.sent[kind] = now.toISOString()
      memChanged = true
    }
    result.sent.push({ kind, text: message.text, interactive: message.interactive, deliveries })
  }

  if (memChanged) {
    await deps.saveReminderState(mem)
  }
  return result
}
