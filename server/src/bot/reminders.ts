import type { Appliance, AppState, DayKey, MealSlot } from '../../../client/src/types'
import * as A from '../../../client/src/lib/actions'
import { addDays, fmtDate, toISO } from '../../../client/src/lib/date'
import { dayStats, getDayLog, splitKeyFor } from '../../../client/src/lib/day'
import { DAY_FOCUS, DEFAULT_GYM_PLAN } from '../../../client/src/lib/defaults'
import { hydrate } from '../../../client/src/lib/hydrate'
import { fmt, litres, num } from '../../../client/src/lib/util'
import { brokeStatus, moneyToday, openTasks, runCommand, userName } from './commands'

export type MealReminderSlot = 'breakfast' | 'lunch' | 'snack' | 'dinner'

export type ReminderKind =
  | 'morning'
  | 'evening'
  | 'night'
  | `water:${string}`
  | `meal:${MealReminderSlot}`

export interface ReminderState {
  date: string
  /** Keys like 'morning', 'water:09', 'meal:breakfast', 'evening', 'night' -> ISO timestamp */
  sent: Record<string, string>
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
    'Bitch, what did you eat for breakfast? 🍳 It is 11 AM and my breakfast ledger is tragic and empty.',
    '11 AM check-in, darling — bitch, what u ate for breakfast? Don’t tell me you’re running on air and audacity.',
    'Breakfast police here 🚨 What did you eat this morning? Pick an option below or type what you had!',
  ],
  lunch: [
    'Bitch, what did you eat for lunch? 🍛 1 PM and zero lunch logged—feed those muscles!',
    'It is 1 PM, bébé. What was lunch? Tap below or type what you ate!',
    'Lunch check-in 🍽️ Bitch, what u ate? Pick below so I can tally your protein.',
  ],
  snack: [
    '4 PM snack check 🥜 Bitch, what did you eat? Grab eggs, peanuts, milk or fruit—don’t crash before gym.',
    'Afternoon slump alert ⚡ What are we snacking on at 4 PM? Tap below or reply!',
    'Bitch, it’s 4 PM — what’s the evening snack? Don’t skip calories on a muscle-gain plan!',
  ],
  dinner: [
    '9 PM dinner check 🍲 Bitch, what did you eat for dinner? Finish your protein before bed!',
    'It’s 9 PM, darling — what did you have for dinner? Pick below or type it out.',
    'Dinner roll call 🌙 Bitch, what u ate tonight? Log it so your daily scorecard is accurate.',
  ],
}

const WATER_NUDGES = [
  'Take a sip right now, darling 💧',
  'Hydration checkup — go drink a glass of water 💧',
  'Pause and take a few sips of water 💧',
  'Your muscles are begging for water — chug a glass 💧',
  'Hourly water check! Drink up so we hit 2 L today 💧',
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

  // Hourly water check-ins from 8 AM to 10 PM (window: HH:00–HH:45)
  if (h >= 8 && h <= 22 && m <= 45) due.push(`water:${pad2(h)}`)

  // Meal check-ins (only fire if not logged yet; window: HH:00–HH:45)
  if (h === 11 && m <= 45) due.push('meal:breakfast')
  if (h === 13 && m <= 45) due.push('meal:lunch')
  if (h === 16 && m <= 45) due.push('meal:snack')
  if (h === 21 && m <= 45) due.push('meal:dinner')

  // 8:00 PM — evening all-things check-in (window: 20:00–20:45)
  if (h === 20 && m <= 45) due.push('evening')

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
  const open = openTasks(s, m.fv, now)

  const lines = [`🌅 Good morning, ${name} — ${dateStr}`]

  if (m.fv.pending) {
    if (now.getDate() === s.finance.paydayDay) {
      lines.push(`💸 Payday today! Send "salary ${s.finance.salary}" once it lands so I can allocate your month.`)
    } else {
      lines.push(brokeStatus(s, today))
    }
  } else {
    lines.push(
      `💰 Today's limit: ${fmt(Math.max(0, m.left))}${m.week !== null ? ` · ${fmt(Math.max(0, m.week))} left this week` : ''}.`,
    )
  }

  lines.push('')
  if (key === 'sun') {
    lines.push(`🏋️ Gym today: ${focus} (rest, stretch & weekly review)`)
  } else {
    lines.push(`🏋️ Gym today: ${focus}`)
    for (const ex of plan.slice(0, 5)) {
      lines.push(`• ${ex.name} (${ex.sets}×${ex.reps})`)
    }
  }

  lines.push('')
  lines.push(`✅ Today's targets:`)
  lines.push(`• 💧 Water: ${litres(st.waterTarget)} (hourly sip checks start at 8 AM)`)
  lines.push(`• 🚶 Steps: ${num(st.stepTarget)} (60-min gym walk = ${num(s.targets.walkCredit)})`)
  lines.push(`• 🥩 Protein: ${s.targets.proteinG}g (breakfast 11 AM · lunch 1 PM · snack 4 PM · dinner 9 PM)`)
  lines.push(`• 🛏️ Sleep: In bed by 11 PM`)

  if (open.length) {
    lines.push('')
    lines.push(`📌 To-do / due:`)
    for (const t of open.slice(0, 4)) {
      lines.push(`• ${t.title}${t.due ? ` (${fmtDate(t.due)})` : ''}`)
    }
    if (open.length > 4) lines.push(`• …and ${open.length - 4} more ("tasks" to view all)`)
  }

  lines.push('')
  lines.push(`Start with 1 glass of water — tap below or reply "glass"!`)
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
  const expectedMl = Math.round(st.waterTarget * Math.min(1, Math.max(0.07, (hour - 7) / 14)))
  const behind = expectedMl - st.waterMl
  const paceNote =
    leftMl === 0
      ? `Target already hit (${litres(st.waterMl)} / ${litres(st.waterTarget)}) ✅`
      : behind > 250
        ? `You're ~${litres(behind)} behind pace for ${hour > 12 ? `${hour - 12} PM` : `${hour} AM`}.`
        : `${litres(leftMl)} left (~${glassesLeft} glass${glassesLeft === 1 ? '' : 'es'}).`

  return {
    text: [
      `${pickByHour(WATER_NUDGES, now)}`,
      `💧 ${litres(st.waterMl)} / ${litres(st.waterTarget)} — ${paceNote}`,
      `Tap a button below or reply "glass" / "water 500".`,
    ].join('\n'),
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
      `🥩 Protein so far: ${st.proteinG}g / ${s.targets.proteinG}g (${proteinLeft}g left).`,
      `Pick from the menu below or just type what you ate (e.g. "ate 3 eggs p18").`,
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
  const open = openTasks(s, m.fv, now)

  const pending: string[] = []
  if (st.waterMl < st.waterTarget) {
    pending.push(`💧 Water: ${litres(st.waterMl)} / ${litres(st.waterTarget)} (${litres(st.waterTarget - st.waterMl)} left)`)
  }
  if (st.steps < st.stepTarget) {
    pending.push(`🚶 Steps: ${num(st.steps)} / ${num(st.stepTarget)} (${num(st.stepTarget - st.steps)} left${!log.habits?.walk ? ' — tap Walk Done if you walked' : ''})`)
  }
  if (key !== 'sun' && !log.habits?.gym) {
    pending.push(`🏋️ Gym (${DAY_FOCUS[key]}) not ticked yet`)
  }
  if (st.proteinG < s.targets.proteinG) {
    pending.push(`🥩 Protein: ${st.proteinG}g / ${s.targets.proteinG}g (${s.targets.proteinG - st.proteinG}g short)`)
  }
  const uncheckedHabits = s.habits.filter((h) => h.id !== 'walk' && h.id !== 'gym' && !log.habits?.[h.id])
  if (uncheckedHabits.length) {
    pending.push(`✅ Habits open: ${uncheckedHabits.map((h) => h.label).join(', ')}`)
  }
  const dueOrHigh = open.filter((t) => (t.due && t.due <= today) || t.priority === 'high')
  if (dueOrHigh.length) {
    pending.push(`📌 Tasks due: ${dueOrHigh.slice(0, 3).map((t) => t.title).join('; ')}`)
  }

  if (!ignoreCondition && pending.length === 0) return null

  return {
    text: [
      `🎭 8 PM check-in, ${name}`,
      pending.length
        ? `Still open before tonight:\n${pending.map((p) => `• ${p}`).join('\n')}`
        : `Everything is ticked off for today—bravo, darling!`,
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
  const open = openTasks(s, m.fv, now)

  const moneyOk = m.fv.pending ? m.spent === 0 : m.left >= 0
  const waterOk = st.waterMl >= st.waterTarget
  const stepsOk = st.steps >= st.stepTarget || !!log.habits?.walk
  const proteinOk = st.proteinG >= s.targets.proteinG
  const score = [moneyOk, waterOk, stepsOk, proteinOk].filter(Boolean).length

  const verdict =
    score === 4
      ? `4/4 — A flawless day, ${name}. I shall tell no one, lest it go to your head.`
      : score === 3
        ? `3/4 — Respectable, ${name}. Nearly legendary.`
        : score >= 1
          ? `${score}/4 — Room for theatrical improvement tomorrow, ${name}.`
          : `0/4 — A catastrophe in four acts. Sleep it off and reset at 7 AM.`

  const moneyLine = m.fv.pending
    ? `💸 Money: ${fmt(m.spent)} spent today (waiting for salary on ${fmtDate(m.fv.cycle.nextPayday)})`
    : m.left < 0
      ? `💸 Money: ${fmt(m.spent)} spent (${fmt(-m.left)} over ${fmt(m.fv.dailyLimit)} limit) · ${fmt(Math.max(0, m.fv.remaining))} pool left`
      : `💸 Money: ${fmt(m.spent)} spent (${fmt(m.left)} under ${fmt(m.fv.dailyLimit)} limit) · ${fmt(Math.max(0, m.fv.remaining))} pool left`

  const doneHabits = s.habits.filter((h) => log.habits?.[h.id])
  const missedHabits = s.habits.filter((h) => !log.habits?.[h.id])

  const tomorrowKey: DayKey = splitKeyFor(s, tomorrow)
  const tomorrowFocus = DAY_FOCUS[tomorrowKey]
  const tomorrowDateStr = fmtDate(tomorrow, { weekday: 'short', day: 'numeric', month: 'short' })

  const lines = [
    `🌙 Daily Summary — ${dateStr}`,
    verdict,
    '',
    moneyLine,
    `💧 Water: ${litres(st.waterMl)} / ${litres(st.waterTarget)} ${waterOk ? '✅' : `(${litres(st.waterTarget - st.waterMl)} short)`}`,
    `🚶 Steps: ${num(st.steps)} / ${num(st.stepTarget)} ${stepsOk ? '✅' : `(${num(st.stepTarget - st.steps)} short)`}`,
    `🥩 Protein: ${st.proteinG}g / ${s.targets.proteinG}g ${proteinOk ? '✅' : `(${s.targets.proteinG - st.proteinG}g short)`}`,
    `🍽️ Meals logged: ${st.mealsLogged}`,
    `✅ Habits: ${doneHabits.length}/${s.habits.length}${missedHabits.length ? ` (missed: ${missedHabits.map((h) => h.label).join(', ')})` : ' — all done!'}`,
  ]

  if (open.length) {
    lines.push('')
    lines.push(`📌 Carried to tomorrow (${open.length}):`)
    for (const t of open.slice(0, 4)) lines.push(`• ${t.title}`)
  }

  lines.push('')
  lines.push(`☀️ Tomorrow (${tomorrowDateStr}): ${tomorrowFocus}. Sleep well, darling! 🛌`)
  return { text: lines.join('\n') }
}

export function buildReminderMessage(
  kind: ReminderKind,
  state: AppState,
  now: Date,
  ignoreCondition = false,
): ReminderMessage | null {
  if (kind === 'morning') return buildMorning(state, now)
  if (kind === 'evening') return buildEvening(state, now, ignoreCondition)
  if (kind === 'night') return buildNight(state, now)
  if (kind.startsWith('water:')) return buildWater(state, now, ignoreCondition)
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

  return { state, reply: `Didn't recognize that tap, ${name}. Send "help" to see commands.`, changed: false }
}

/** Normalize shorthand force flags like "water", "breakfast", "lunch", "snack", "dinner" to a ReminderKind. */
export function parseReminderKind(raw: string, now = new Date()): ReminderKind | null {
  const k = raw.trim().toLowerCase()
  if (k === 'morning' || k === 'evening' || k === 'night') return k
  if (k === 'water') return `water:${pad2(now.getHours())}`
  if (k.startsWith('water:')) return k as ReminderKind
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
    stored && stored.date === today ? { date: today, sent: { ...stored.sent } } : emptyReminderState(today)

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
