// Chat command handler in the voice of Moira Rose (Schitt's Creek)
// Directed as a loving, dramatic aristocratic mother and strict financial comptroller for Sudheer.
import type { AppState, ExpenseCategory, MealSlot, Priority, TaskCategory, DayKey } from '../../../client/src/types'
import * as A from '../../../client/src/lib/actions'
import { addDays, fmtDate, toISO } from '../../../client/src/lib/date'
import { dayStats } from '../../../client/src/lib/day'
import { computeFinance, getCycle } from '../../../client/src/lib/finance'
import { deriveAutoTasks } from '../../../client/src/lib/smart'
import { fmt, litres, num } from '../../../client/src/lib/util'
import { answer, classify, CONFIDENT, INTENTS, train } from './brain'
import { CRISIS_MEALS, DAY_FOCUS, DAY_KEYS, DEFAULT_GYM_PLAN, GROCERY_WEEKS } from '../../../client/src/lib/defaults'
import { evaluateQuestBudget, pickRecommendedQuest, questStats, SIDE_QUESTS } from '../../../client/src/lib/quests'
import { estimateProtein, isRequest, mealTitle, nearly, normalise, parseAmount, parseStepsFix, parseWaterFix, POLITE, UNITS, unknownFoods } from './parse'

export interface BotResult {
  state: AppState
  reply: string
  changed: boolean
  /** true when the rules didn't really understand the message (Gemini may answer instead) */
  fallback?: boolean
  /** the rules answered, but only as a guess: let Gemini (if on) answer instead, however short the message */
  unsure?: boolean
}

const pick = (arr: string[]): string => arr[Math.floor(Math.random() * arr.length)]

export const userName = (s: AppState): string => (s.profile?.name && s.profile.name !== 'Me' ? s.profile.name : 'Sudheer')

export const HELP = [
  '🎭 Bébé\'s Ledger — Directed by Moira Rose 🎭',
  '"One must maintain standards, even when cast down into pecuniary exile!"',
  '',
  'Command your theatrical mother & financial comptroller, Sudheer:',
  '• today / day — The grand state of our daily affairs',
  '• week — The weekly budget & your Weekend Movie Fund!',
  '• month — The royal coffers (salary, rent, savings)',
  '• gym — Today\'s anatomical sculpting split (strut like a gazelle!)',
  '• meals — Daily sustenance checklist (breakfast to dinner)',
  '• groceries / buy — Weekly provisions & restock reminder',
  '• breakfast / lunch / dinner — PG culinary inspirations',
  '• 120 auto  (or: gave 300 to rahul for lunch) — Confess an expenditure',
  '• what did i spend today  ·  can i afford a movie for 400 — Ask your mother',
  '• how am i doing  ·  good night — The day reviewed, mercilessly',
  '• where did my money go · debt left · grocery list · gym tomorrow · how was my week — Ask me anything',
  '• mood 4  ·  win: got the call  ·  struggle: no sleep  ·  note: … — Your journal',
  '• teach money paisa kitna bacha  ·  unknowns  ·  intents — Teach me new words',
  '• water 500  (or: glass) — Imbibe potable crystalline libations',
  '• walk  (or: steps 3000 / steps set 6000) — Grand perambulations',
  '• ate 3 eggs p20 — Record your protein intake',
  '• task buy soap tomorrow  (or: task pay rent !) — An obligation',
  '• done soap  ·  tasks — Vanquish your to-dos',
  '• quests  ·  quest done 9  ·  5am — Your 30 budget-paced Side Quests',
  '• savings — Behold your burgeoning untouchable vault',
  '• salary 25160  ·  debt 2000 — Royal allocations',
  '• undo — Erase a tragic fiscal misstep',
].join('\n')

// first match wins: rides, outings, cooked/ordered food, then raw groceries (so "chicken biryani" is Outside Food)
const CATEGORY_WORDS: Array<[ExpenseCategory, RegExp]> = [
  ['Rides', /\b(auto|ola|uber|rapido|metro|bus|cab|bike|petrol|ride|taxi|train)\b/],
  ['Movies/Dates', /\b(movie|movies|cinema|pvr|date|gift|party|show|concert|drinks|pub)\b/],
  ['Outside Food', /\b(chai|tea|coffee|snack|snacks|lunch|dinner|breakfast|biryani|food|swiggy|zomato|restaurant|ordered|juice|dosa|idli|meal|mess|cafe|starbucks|ccd|kfc|mcd|mcdonalds|dominos|pizza|burger|maggi|momos|samosa|thali|canteen)\b/],
  ['Groceries', /\b(veg|veggies|vegetables?|grocery|groceries|eggs?|tray|milk|fruits?|apples?|bananas?|oranges?|guavas?|papaya|grapes|mangoe?s?|pomegranates?|watermelon|kiwis?|pears?|rice|atta|dal|paneer|chicken|fish|curd|bread|oats|peanuts?|almonds?|cashews?|nuts|seeds|raisins|soya|kirana|bigbasket|blinkit|zepto|instamart|dmart)\b/],
]
const TAGS: Record<string, ExpenseCategory> = {
  groceries: 'Groceries', grocery: 'Groceries', food: 'Outside Food', outside: 'Outside Food',
  movies: 'Movies/Dates', movie: 'Movies/Dates', date: 'Movies/Dates', dates: 'Movies/Dates',
  rides: 'Rides', ride: 'Rides', personal: 'Personal', emergency: 'Emergency',
}

export const guessCategory = (text: string): ExpenseCategory => {
  const t = text.toLowerCase()
  for (const [cat, re] of CATEGORY_WORDS) if (re.test(t)) return cat
  return 'Personal'
}

export function slotFor(hour: number): MealSlot {
  if (hour < 7) return 'Pre-Workout'
  if (hour < 11) return 'Breakfast'
  if (hour < 16) return 'Lunch'
  if (hour < 19) return 'Evening Snack'
  return 'Dinner'
}

const taskCategory = (t: string): TaskCategory => {
  if (/\b(buy|get|restock|pick|order|grocer\w*|soap|detergent)\b/i.test(t)) return 'errands'
  if (/\b(pay|recharge|rent|bill|emi|transfer|salary)\b/i.test(t)) return 'finance'
  if (/\b(code|work|project|resume|interview|report|deploy|study|course|office)\b/i.test(t)) return 'dev'
  if (/\b(call|date|gift|birthday|mom|dad|friend|party)\b/i.test(t)) return 'personal'
  return 'today'
}

function progressBar(current: number, target: number, length = 8): string {
  if (target <= 0) return '░'.repeat(length)
  const ratio = Math.min(1, Math.max(0, current / target))
  const filled = Math.round(ratio * length)
  return '█'.repeat(filled) + '░'.repeat(length - filled)
}

/**
 * What Moira remembers between messages. Kept in its own MongoDB document (not in the app's data), so it
 * survives free Render going to sleep and the web app's sync never overwrites it.
 */
export interface BotMemory {
  /** recent line numbers per reply group, so she doesn't repeat herself */
  picks: Record<string, number[]>
  morning: { count: number; at: number }
  /** recent chat, oldest first, so Gemini can follow the conversation */
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  /** Gemini calls today, for the daily cap */
  ai?: { day: string; count: number }
  /** phrases taught from chat ("teach money paisa left"), added to the brain's training */
  learned?: Array<{ phrase: string; intent: string }>
  /** recent messages nobody understood, so you can teach them */
  unknown?: string[]
  /** cash in hand you told her about ("i have 400 in wallet"); spending logged after `at` comes off it */
  wallet?: { amount: number; at: string; base?: number }
}
/** A question that wants judgement, not a number from the books. */
export function isAdvice(input: string): boolean {
  const t = input.toLowerCase().replace(/\s+/g, ' ')
  if (/\bside\s*quests?\b/.test(t)) return false
  return /\b(should (i|we)|shall (i|we)|do you think|what do you think|your (opinion|advice|suggestion)|is it (better|worth|ok|okay|good|fine|smart|wise)|better to|worth it|recommend|suggest\w*|advice|advise|which (one|is better|should)|or should|or just|or only|instead of|help me (decide|plan|choose|budget)|plan my|how (many|much) .*\b(need|should|buy|get|enough|last)\b|is \d+ enough|will (it|that|this) (last|be enough)|(be|is|are) enough|enough (till|until|for|to last)|last (me )?(till|until))\b/.test(t)
}

/** Asks for something made up for you, an explanation, or pushback on the last answer. */
export function isOpenEnded(input: string): boolean {
  const t = input.toLowerCase().replace(/\s+/g, ' ').trim()
  if (/\bside\s*quests?\b/.test(t)) return false
  if (/^(teach|intents|unknowns|help|menu|tasks|today|week|month|gym|meals|groceries|savings|quests?)\b/.test(t) && t.split(' ').length <= 2) return false
  return /\b(give me|suggest\w*|recommend\w*|routine|schedule|recipe|recipes|ideas?|tips?|plan (my|for|a|the)|make (me )?(a|an|my)|create|design|how (to|do i|can i|should i|do you)|explain|why|motivat\w*|inspire|teach me|tell me (about|how|why|something|a)|what (should|can|could|do) (i|we) (eat|cook|make|do|have|buy)|what to (eat|cook|make|do)|i said|i meant|i asked|not what i|that'?s (wrong|not)|thats (wrong|not)|you('re| are) wrong|wrong answer|not that|no,? i (said|meant|asked|want)|instead|again but|try again|other options?|something else|anything else|more options?)\b/.test(t)
}

export const emptyMemory = (): BotMemory => ({ picks: {}, morning: { count: 0, at: 0 } })

// runCommand is synchronous and messages are handled one at a time, so a module-level "current memory" is safe
let mem: BotMemory = emptyMemory()

/** Random line, avoiding the last few used in the same group. */
function pickNoRepeat(key: string, arr: string[]): string {
  if (arr.length <= 1) return arr[0] ?? ''
  const recent = mem.picks[key] ?? []
  const avoid = new Set(recent.slice(-Math.min(3, arr.length - 1)))
  const options = arr.map((_, i) => i).filter((i) => !avoid.has(i))
  const next = options[Math.floor(Math.random() * options.length)]
  mem.picks[key] = [...recent, next].slice(-5)
  return arr[next]
}

/** Whole-word / whole-phrase match, so "folder" doesn't trigger "fold" or "machine" trigger "shine". */
const hasWord = (text: string, ...words: string[]): boolean =>
  words.some((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(text))

/** Words that mean the message is about steps/protein, not money ("i walked 5000 steps"). */
const NOT_MONEY = /\b(steps?|paces|protein)\b/i

/** Auto tasks first, then yours: the order the "tasks" list shows and "done 2" counts in. */
export const openTasks = (s: AppState, fv: ReturnType<typeof computeFinance>, now: Date) =>
  [...deriveAutoTasks(s, fv, now), ...s.tasks].filter((t) => !t.done)

const spendToday = (s: AppState, date: string): number =>
  s.expenses.filter((e) => e.date === date).reduce((acc, e) => acc + e.amount, 0)

/** Today's allowance and what's left, before or after salary. */
export function moneyToday(s: AppState, today: string) {
  const fv = computeFinance(s, today)
  const spent = spendToday(s, today)
  if (fv.pending) {
    const limit = Math.round(fv.plan.pocket / fv.cycle.totalDays)
    return { fv, spent, limit, left: limit - spent, week: null as number | null }
  }
  // after salary, "spent today" means what counts against today's limit (groceries come out of their own money)
  return { fv, spent: fv.todaySpend, limit: Math.round(fv.dailyLimit), left: fv.todayLeft, week: fv.weekLeft }
}

/**
 * Before salary there is no money to budget, so Moira says you're broke instead of quoting a planned
 * "₹189 a day" that doesn't exist yet.
 */
function brokeQuote(name: string): string {
  return pickNoRepeat('broke', [
    `"Poverty is a state of mind, ${name}, and I simply refuse to grant it residency in mine."`,
    `We are not "broke", ${name}. We are merely on an aggressive, unrequested sabbatical from commerce.`,
    `One may lack currency, darling, yet still possess an abundance of taste, which is far harder to acquire.`,
    `If we cannot afford a proper dinner, we shall dine on posture, hauteur, and whatever complimentary crackers are left in the lobby.`,
    `Money comes and goes, bébé, like unreliable backup dancers. The true star of the show remains standing regardless.`,
    `How much money? Darling, we are between engagements. The coffers are resting.`,
    `The purse is not empty, ${name}. It is merely... minimalist.`,
  ])
}

/** "💸 No salary until Sun, 7 Dec (12 days). Spent today ₹40 · ₹1,200 since the last payday." */
export function brokeStatus(s: AppState, today: string): string {
  const fv = computeFinance(s, today)
  const c = fv.cycle
  const spent = spendToday(s, today)
  const since = s.expenses.filter((e) => e.date >= c.start && e.date <= today).reduce((a, e) => a + e.amount, 0)
  const when = fv.waitingFirst
    ? `No salary until ${fmtDate(c.nextPayday, { weekday: 'short', day: 'numeric', month: 'short' })} (${c.daysToPayday} day${c.daysToPayday === 1 ? '' : 's'})`
    : `Salary day was ${fmtDate(c.start, { day: 'numeric', month: 'short' })}; send "salary <amount>" once it's credited`
  const w = walletLeft(s)
  const cash = w ? `\n👛 Cash in hand: ${fmt(w.left)}${fv.waitingFirst && c.daysToPayday > 0 ? ` (≈ ${fmt(Math.max(0, w.left) / c.daysToPayday)}/day till payday)` : ''}` : ''
  return `💸 ${when}. Spent today ${fmt(spent)}${since > spent ? ` · ${fmt(since)} since the last payday` : ''}.${cash}`
}

// ---------------------------------------------------------------- cash in hand and money you owe

/** Cash left: what you said you had, minus what you've logged since (borrowing and repaying adjust the base). */
// everything spent from your own pocket so far; cash left = what you said − (this now − this when you said it)
const pocketSpent = (s: AppState) => s.expenses.filter((e) => e.fundedBy !== 'savings').reduce((a, e) => a + e.amount, 0)
export function walletLeft(s: AppState): { left: number; amount: number; at: string } | null {
  const w = mem.wallet
  if (!w) return null
  return { left: w.amount - Math.max(0, pocketSpent(s) - (w.base ?? 0)), amount: w.amount, at: w.at }
}
export function setWallet(amount: number, now: Date, s: AppState) {
  mem.wallet = { amount: Math.round(amount), at: now.toISOString(), base: pocketSpent(s) }
}
const adjustWallet = (delta: number) => {
  if (mem.wallet) mem.wallet = { ...mem.wallet, amount: mem.wallet.amount + Math.round(delta) }
}

/** Borrowed money: it adds to what you owe (and to your cash), with a reminder to repay by payday. */
export function borrow(s: AppState, amount: number, from: string, today: string, now: Date): AppState {
  const fv = computeFinance(s, today)
  let next = A.patchState({ finance: { ...s.finance, debtTotal: s.finance.debtTotal + Math.round(amount) } })(s)
  next = A.addTask({ title: `repay ${fmt(amount)} to ${from}`, category: 'finance', priority: 'high', due: fv.cycle.nextPayday > today ? fv.cycle.nextPayday : today })(next)
  adjustWallet(amount)
  void now
  return next
}

/** Paying someone back: a debt payment (not new spending), and the matching "repay" reminder is ticked. */
export function repay(s: AppState, amount: number, to: string, today: string): AppState {
  let next = A.logDebtPayment(amount, today, to ? `repaid ${to}` : 'repaid')(s)
  const task = s.tasks.find((t) => !t.done && /^repay\b/i.test(t.title) && (!to || t.title.toLowerCase().includes(to)))
    ?? s.tasks.find((t) => !t.done && /^repay\b/i.test(t.title) && t.title.includes(fmt(amount)))
  if (task) next = A.toggleTask(task.id)(next)
  adjustWallet(-amount)
  return next
}

/** "from my frnd" → "friend", "from rahul" → "rahul" */
function lenderOf(norm: string): string {
  const m = /\bfrom\s+(?:my\s+|a\s+|the\s+)?([a-z]+)/.exec(norm) ?? /\b([a-z]+)\s+(?:gave|lent|sent)\s+me\b/.exec(norm) ?? /\b(?:to|owe)\s+(?:my\s+)?([a-z]+)/.exec(norm)
  const w = m?.[1] ?? ''
  if (!w || /^(him|her|them|someone|somebody|debt|loan|it|yesterday|today)$/.test(w)) return 'friend'
  return /^(frnd|frnds|friend|friends|dost|bro|bhai)$/.test(w) ? 'friend' : w
}

const partOfDay = (h: number) => (h < 5 ? 'late' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 22 ? 'evening' : 'late')
const clock = (now: Date) => now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })

/**
 * One short line about how your day is actually going (money first, then water, walk, protein),
 * so chatty replies talk about you instead of being random. Empty when there's nothing worth saying.
 */
function nudge(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const h = now.getHours()
  const m = moneyToday(s, today)
  const st = dayStats(s, today)
  const walked = !!s.dayLogs[today]?.habits?.walk

  // before salary there's no allowance to be "over"; only nag if money is going out at all
  if (m.fv.pending) {
    if (h >= 12 && m.spent > 0) {
      return pickNoRepeat('n_broke', [
        `${fmt(m.spent)} spent today, and not a rupee of salary in sight. Bold, ${name}. Reckless, but bold.`,
        `We are broke and yet ${fmt(m.spent)} has left the building today. Explain yourself, bébé.`,
      ])
    }
  } else if (m.left < 0) {
    return pickNoRepeat('n_over', [
      `And you're ${fmt(-m.left)} over today's ${fmt(m.limit)} already. Agita, ${name}. Pure agita.`,
      `We are ${fmt(-m.left)} past today's limit, darling. The purse is closed.`,
      `${fmt(-m.left)} over budget today. I've seen more restraint at a Rose family open bar.`,
    ])
  }
  // water: expect a steady climb from 7am to 9pm
  const expected = st.waterTarget * Math.min(1, Math.max(0, (h - 7) / 14))
  if (h >= 11 && st.waterMl < expected - 500) {
    return pickNoRepeat('n_water', [
      `Only ${litres(st.waterMl)} of water by ${clock(now)}? You'll shrivel like a forgotten raisin, ${name}.`,
      `${litres(st.waterMl)} of ${litres(st.waterTarget)} water. Drink, ${name}, before you become jerky.`,
      `Your water is at ${litres(st.waterMl)}. A desiccated apricot has more moisture.`,
    ])
  }
  if (h >= 17 && !walked && st.steps < st.stepTarget) {
    return pickNoRepeat('n_walk', [
      `And the 60-minute walk, ${name}? Still waiting. ${num(st.steps)} steps is not a performance.`,
      `${num(st.steps)} of ${num(st.stepTarget)} steps. The evening promenade awaits, darling.`,
    ])
  }
  if (h >= 20 && st.proteinG < s.targets.proteinG * 0.6) {
    return pickNoRepeat('n_protein', [
      `Protein at ${st.proteinG} of ${s.targets.proteinG} g. Eggs, ${name}. Eggs are not optional.`,
      `${st.proteinG} g protein today. Muscles are not built on optimism, darling.`,
    ])
  }
  if (h >= 12 && !m.fv.pending && m.left > 0) {
    return pickNoRepeat('n_good', [
      `${fmt(m.left)} of today's ${fmt(m.limit)} still intact. I'm almost proud, ${name}.`,
      `You've spent ${fmt(m.spent)} today and kept ${fmt(m.left)}. Restraint suits you.`,
      `${fmt(m.left)} left today. Guard it like my wig collection.`,
    ])
  }
  return ''
}

/**
 * Plain-text facts about the user's day, handed to Gemini so it answers from real numbers only.
 * Everything Moira-with-Gemini is allowed to say about money comes from here.
 */
export function factsFor(s: AppState, now: Date): string {
  const today = toISO(now)
  const m = moneyToday(s, today)
  const fv = m.fv
  const st = dayStats(s, today)
  const walked = !!s.dayLogs[today]?.habits?.walk
  const todays = s.expenses.filter((e) => e.date === today)
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map((d) => {
    const total = spendToday(s, d)
    return `${fmtDate(d, { weekday: 'short', day: 'numeric' })} ${fmt(total)}`
  })
  const open = openTasks(s, fv, now).slice(0, 8)
  return [
    `Name: ${userName(s)}`,
    `Now: ${fmtDate(today, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${clock(now)} (India time)`,
    fv.pending
      ? `Salary: NOT received yet. The user is broke until payday (${brokeStatus(s, today).replace(/^💸 /, '')}). There is NO daily allowance or budget until then; never quote one. Treat any spending as dipping into nothing, and tease them about being broke.`
      : `Salary: received. Pocket pool left ${fmt(fv.remaining)} for ${fv.cycle.daysLeft} more day(s) until payday.`,
    fv.pending ? '' : `Today: limit ${fmt(m.limit)}, spent ${fmt(m.spent)}, ${m.left >= 0 ? `left ${fmt(m.left)}` : `OVER by ${fmt(-m.left)}`}`,
    fv.pending ? '' : `This week left: ${fmt(fv.weekLeft)} · Weekend/outings fund left: ${fmt(fv.lifestyle.left)} · Groceries left: ${fmt(fv.groceries.left)} · Emergency buffer: ${fmt(fv.buffer.left)}`,
    `Today's expenses: ${todays.length ? todays.map((e) => `${fmt(e.amount)} ${e.title} (${e.category})`).join('; ') : 'none'}`,
    `Spending, last 7 days: ${week.join(', ')}`,
    `Water ${litres(st.waterMl)} of ${litres(st.waterTarget)} · Steps ${num(st.steps)} of ${num(st.stepTarget)} · 60-min walk ${walked ? 'done' : 'not done'} · Protein ${st.proteinG} of ${s.targets.proteinG} g`,
    `Debt left: ${fmt(fv.debt.remaining)} · Rent ${fv.pending ? 'n/a' : s.paid[`${fv.cycle.key}:rent`] ? 'paid' : 'not paid'} this cycle`,
    (() => { const p = s.tasks.filter((t) => !t.done && /^repay\b/i.test(t.title)).map((t) => t.title); return p.length ? `Borrowed from people (part of the debt): ${p.join('; ')}` : '' })(),
    (() => { const w = walletLeft(s); return w ? `Cash in hand: ${fmt(w.left)}${fv.pending ? ` for ${fv.cycle.daysToPayday} days until salary (about ${fmt(Math.max(0, w.left) / Math.max(1, fv.cycle.daysToPayday))}/day)` : ''}` : 'Cash in hand: not told' })(),
    `Open tasks: ${open.length ? open.map((t, i) => `${i + 1}. ${t.title}`).join('; ') : 'none'}`,
    (() => {
      const qs = questStats(s, today)
      const rec = pickRecommendedQuest(s, today, now.getDay() === 0 || now.getDay() === 6)
      return `Side Quests: ${qs.doneCount}/${qs.total} done${rec ? ` · Next budget-fit quest: #${rec.quest.number} ${rec.quest.title} (${rec.budget.reason})` : ''}`
    })(),
  ].filter(Boolean).join('\n')
}

/** "₹120 auto · ₹20 chai" list of one day's expenses. */
function dayExpenses(s: AppState, date: string, label: string, name: string): string {
  const list = s.expenses.filter((e) => e.date === date)
  if (!list.length) return `Not a single rupee spent ${label}, ${name}. Either a miracle or you forgot to tell me.`
  const total = list.reduce((a, e) => a + e.amount, 0)
  const lines = list.slice(-8).map((e) => `• ${fmt(e.amount)} ${e.title}`)
  return [`🧾 ${label[0].toUpperCase() + label.slice(1)}: ${fmt(total)} across ${list.length}`, ...lines, list.length > 8 ? `…and ${list.length - 8} more.` : ''].filter(Boolean).join('\n')
}

/** Words that carry no meaning in an expense title: "gave 300 to rahul for lunch" → "rahul lunch". */
const FILLER = new Set(['i', 'just', 'to', 'for', 'on', 'at', 'the', 'a', 'an', 'my', 'of', 'rs', 'rs.', 'rupees', 'inr', '₹', 'today', 'spent', 'spend', 'paid', 'pay', 'gave', 'give', 'bought', 'buy', 'ordered', 'order', 'cost', 'costs', 'was', 'it', 'done', 'got', 'did'])
const MONEY_VERB = /\b(gave|give|spent|spend|paid|pay|bought|buy|ordered|cost|costs)\b|₹|\brs\.?\s*\d|\brupees\b/i
const QUESTION = /\?\s*$|^[^?]*\s[^?]*\s[^?]*\s[^?]*\s[^?]*\s[^?]*\s[^?]*\s[^?]*\?|^(can|could|should|shall|will|would|how|what|why|is|am|do|did)\b/i

/** "auto 40 chai 20" → "auto 40, chai 20": a word-then-price pattern repeated without commas. */
function splitPairs(text: string): string {
  if (/[,;&+]|\band\b/i.test(text)) return text
  const toks = text.split(' ')
  const priceAt = toks.map((t, i) => (parseAmount(t) !== null && !UNITS.has((toks[i + 1] ?? '').toLowerCase()) ? i : -1)).filter((i) => i >= 0)
  if (priceAt.length < 2) return text
  // words first ("auto 40 chai 20"): cut after each price; prices first ("40 auto 20 chai"): cut before each price
  const wordsFirst = priceAt[0] > 0
  if (wordsFirst && priceAt.at(-1) !== toks.length - 1) return text
  if (priceAt.some((p, k) => k > 0 && p - priceAt[k - 1] < 2)) return text
  return toks.map((t, i) => (wordsFirst ? (priceAt.includes(i) && i < toks.length - 1 ? `${t},` : t) : (priceAt.includes(i) && i > 0 ? `, ${t}` : t))).join(' ').replace(/ ,/g, ',')
}

function moiraScoldOverspend(name: string, over: number): string {
  const quotes = [
    `😱 Over by ${fmt(over)}! You fussy little fucker, ${name}! Never let the bastards get you down.`,
    `😱 Ruined today's plan by ${fmt(over)}! You fussy little fucker, ${name}! Fold in the cheese tomorrow.`,
    `😱 Exceeded by ${fmt(over)}, ${name}! Stop acting like a disgruntled pelican!`,
    `😱 Over by ${fmt(over)}, ${name}! You're giving me agita, but never let the bastards get you down!`,
    `😱 Over by ${fmt(over)}! Pish-posh on your spreadsheet, ${name}. Tomorrow we tighten our belts!`,
    `😱 Over by ${fmt(over)}, ${name}! I am suddenly overwhelmed by a wave of apathy!`,
  ]
  return pickNoRepeat('overspend', quotes)
}

function moiraPraiseThrift(name: string, left: number, limit: number, weekendPot: number): string {
  const quotes = [
    `💰 Left: ${fmt(left)} of ${fmt(limit)}. Surviving on photosynthesis, ${name}? How delightfully monastic.`,
    `💰 Left: ${fmt(left)}. You are blind to reality, ${name}, and for that I am most proud.`,
    `💰 Left: ${fmt(left)}. Johnny would weep. Weekend fund sits at ${fmt(weekendPot)} — guard it for the cinema nonsense.`,
    `💰 Left: ${fmt(left)}. Look at you, my little financial ascetic. Don't blow it tonight.`,
  ]
  return pickNoRepeat('thrift', quotes)
}

function moiraExpenseReaction(name: string, amount: number): string {
  if (amount >= 1200) {
    return pickNoRepeat('exp_high', [
      `Are we financing a local production of Cabaret, ${name}? Stop acting like a disgruntled pelican!`,
      `Vanished into the ether! You're giving me agita, ${name}. What you did was impulsive, capricious, and wrong.`,
      `I am incapable of dealing with this level of mediocrity, darling.`,
    ])
  }
  if (amount >= 400) {
    return pickNoRepeat('exp_med', [
      `It’s a rare gift to strip vanity of its charm, ${name}, yet here you are.`,
      `Fold in the cheese tomorrow, Bébé. You're bleeding us dry.`,
      `Have I been let go? Because this is borderline offensive, ${name}.`,
    ])
  }
  return pickNoRepeat('exp_low', [
    `Try not to make poverty a lifestyle, ${name}.`,
    `Stop pettifogging over pennies and earn some real money, ${name}.`,
    `Fine, noted. Don't look at me like that, ${name}.`,
  ])
}

function summary(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const fv = computeFinance(s, today)
  const st = dayStats(s, today)
  const auto = deriveAutoTasks(s, fv, now)
  const open = [...auto, ...s.tasks].filter((t) => !t.done)
  const dateStr = fmtDate(today, { weekday: 'short', day: 'numeric', month: 'short' })

  const lines = [`🎭 ${name} — ${dateStr}`]
  if (fv.pending) {
    lines.push(brokeQuote(name), brokeStatus(s, today))
  } else {
    const left = fv.todayLeft
    const weekendPot = Math.max(0, fv.lifestyle.left)
    lines.push(left < 0 ? moiraScoldOverspend(name, -left) : moiraPraiseThrift(name, left, fv.dailyLimit, weekendPot))
    if (fv.inRecovery) {
      lines.push(`🔴 Still not recovered: ${fmt(fv.recoveryDeficit)} from next week (~${fv.recoveryDays}d to recover)`)
    }
    lines.push(`💰 Pool: ${fmt(fv.remaining)} (${fv.cycle.daysLeft}d left)`)
  }

  lines.push(`💧 Water: ${litres(st.waterMl)} / ${litres(st.waterTarget)}`)
  lines.push(`🚶 Steps: ${num(st.steps)} / ${num(st.stepTarget)}`)
  lines.push(`🥩 Protein: ${st.proteinG} / ${s.targets.proteinG}g`)

  if (open.length) {
    lines.push(`🎭 Chores: ${open.slice(0, 2).map((t) => t.title).join('; ')}${open.length > 2 ? '…' : ''}`)
  }
  return lines.join('\n')
}

function weekSummary(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const fv = computeFinance(s, today)
  if (fv.pending) return `${name}, Bébé, how can we review the week when your salary has not yet graced our books? Send "salary 25160".`

  const lines = [
    `🥂 Moira's Weekly Financial Soirée for ${name} 🥂`,
    '"Never let the bastards get you down, but do watch the weekend budget, darling!"',
    '',
    `• Safe Weekly Pace: ${fmt(fv.weekPace)}`,
    `• Left for this week: ${fmt(Math.max(0, fv.weekLeft))}`,
    `• Weekend Outing / Movie Fund: ${fmt(Math.max(0, fv.lifestyle.left))} (protect this for that ₹1.5k cinema extravagance, ${name}!)`,
    `• Groceries & Sustenance Left: ${fmt(Math.max(0, fv.groceries.left))}`,
    `• Emergency Buffer: ${fmt(Math.max(0, fv.buffer.left))}`,
    '',
    fv.weekLeft >= 0
      ? `✨ A magnificent display of maternal restraint, ${name}! Your weekend self will weep with gratitude!`
      : `⚠️ Alack! A slight indulgence this week, ${name} — let us practice theatrical thrift over the coming days!`
  ]
  return lines.join('\n')
}

function monthSummary(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const fv = computeFinance(s, today)
  const a = fv.alloc
  const lines = [
    `🏰 The Grand Monthly Vault of Affairs — ${name} 🏰`,
    '"I may be impoverished, Bébé, but I shall never be unkempt!"',
    '',
    `• Monthly Inflow: ${fmt(a.salary)}`,
    `• PG Sanctum Rent: ${fmt(a.rent)} (shelter is non-negotiable)`,
    `• Fixed Commitments (Gym/Bills): ${fmt(a.fixed)}`,
    `• Debt Obligation: ${fmt(a.debt)} (Remaining: ${fmt(fv.debt.remaining)})`,
    `• Sacred Savings (untouchable!): ${fmt(a.savings)}`,
    `• Pocket Discretionary Pool: ${fmt(fv.poolTotal)} (Remaining: ${fmt(fv.remaining)})`,
    '',
    `⏳ ${fv.cycle.daysLeft} days until the next payday curtain rises.`
  ]
  return lines.join('\n')
}

function gymSplit(s: AppState, now: Date, isTomorrow = false): string {
  const name = userName(s)
  const d = isTomorrow ? addDays(toISO(now), 1) : toISO(now)
  const targetDate = new Date(d)
  const dayIndex = targetDate.getDay()
  const keyMap: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  const key = keyMap[dayIndex]
  const focus = DAY_FOCUS[key]

  const gymQuotes = [
    `Off to the dungeon, ${name}? We want Renaissance statue, not Baltic dockworker. Don't slouch!`,
    `Tread lightly, ${name}. Nothing ruins an entrance like hobbling in like a newborn foal on marble.`,
    `Sculpt those deltoids, darling. Slouching is for defeated tax auditors—neither of which you are.`,
    `Pop in your pods and block out the grunting balatrons, ${name}.`,
  ]

  if (key === 'sun') {
    return `🏛️ ${isTomorrow ? 'Tomorrow' : 'Today'}: Active Recovery + Weekly Review — ${name}\nRest today, ${name}. Languish in bed and don't bother me.`
  }

  const plan = s.gymPlan?.[key] ?? DEFAULT_GYM_PLAN[key] ?? []
  const exercises = plan.map((ex, i) => `${i + 1}. ${ex.name} — ${ex.sets} sets × ${ex.reps}`).join('\n')

  return [
    `🏛️ ${isTomorrow ? 'Tomorrow' : 'Today'}'s Routine: ${focus} — ${name}`,
    pickNoRepeat('gym', gymQuotes),
    ``,
    `Exercises:`,
    exercises || '• Rest and stretch',
    ``,
    `Did you walk your 60 minutes, or are you lounging like a frippet? 🚶`,
  ].join('\n')
}

function dailyMealChecklist(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const logged = s.meals.filter((m) => m.date === today)
  const findSlot = (slot: string) => logged.find((m) => m.slot?.toLowerCase() === slot.toLowerCase())

  const b = findSlot('breakfast')
  const l = findSlot('lunch')
  const sn = findSlot('snack') || findSlot('evening snack')
  const d = findSlot('dinner')

  const st = dayStats(s, today)
  const target = s.targets.proteinG

  return [
    `📋 ${name}'s Daily Sustenance Checklist:`,
    `${b ? '✅' : '[ ]'} Breakfast: ${b ? `${b.title} (${b.protein}g)` : '3 Boiled Eggs + Chai (18g · ₹25)'}`,
    `${l ? '✅' : '[ ]'} Lunch: ${l ? `${l.title} (${l.protein}g)` : 'Rice + Dal + Curd + 1 Egg (22g · ₹55)'}`,
    `${sn ? '✅' : '[ ]'} Snack: ${sn ? `${sn.title} (${sn.protein}g)` : 'Peanut Butter Toast / Sprouts (15g · ₹20)'}`,
    `${d ? '✅' : '[ ]'} Dinner: ${d ? `${d.title} (${d.protein}g)` : 'Roti + Paneer / Eggs + Veggies (30g · ₹65)'}`,
    ``,
    `🥩 Protein Tally: ${st.proteinG} / ${target}g (${Math.max(0, target - st.proteinG)}g remaining)`,
    `"Eat properly, ${name}. I will not have you looking like a Victorian orphan!"`,
  ].join('\n')
}

function weeklyGroceryList(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const cycle = getCycle(today, s.finance.paydayDay)
  const diffDays = Math.max(0, Math.floor((now.getTime() - new Date(cycle.start).getTime()) / (1000 * 60 * 60 * 24)))
  const weekIdx = Math.floor(diffDays / 7) % GROCERY_WEEKS.length
  const gw = GROCERY_WEEKS[weekIdx]

  return [
    `🛒 ${gw.title} Provisions — ${gw.focus} (for ${name}):`,
    ...gw.items.map((it) => `• [ ] ${it.name} (${it.qty})`),
    ``,
    `Target: ~₹${gw.target}. Restock your staples, ${name}! Don't wait until the larder is desolate.`,
  ].join('\n')
}

function mealSuggestions(s: AppState, now: Date, slot?: string): string {
  const name = userName(s)
  const chosenSlot = slot ? slot[0].toUpperCase() + slot.slice(1) : slotFor(now.getHours())
  // breakfast should be breakfast food, not chicken curry; other slots can be anything
  const pool = /^breakfast|^pre/i.test(chosenSlot)
    ? CRISIS_MEALS.filter((m) => /\b(eggs?|oats|banana|bananas|bread|toast|poha|upma|bhurji|sprouts|peanut|milk|curd)\b/i.test(m.title))
    : CRISIS_MEALS
  const meals = pool.length >= 2 ? pool : CRISIS_MEALS
  // rotate through the cheap meals by day and slot instead of always showing the same two
  const start = (now.getDate() * 2 + chosenSlot.length) % meals.length
  const samples = [meals[start], meals[(start + 1) % meals.length]]

  const lines = [
    `🍳 ${chosenSlot} — ${name}`,
    `"What does burning do?! Just fold in the cheese, darling! I will not have you looking like a Victorian orphan."`,
    ...samples.map((m, i) => `${i + 1}. ${m.title} (₹${m.cost} · ${m.protein}g protein)`),
    `Eat properly, ${name}. You may as well tie a leash around a raw chicken cutlet.`,
  ]
  return lines.join('\n')
}

/** Groceries come out of the month's groceries money, not today's limit: say so after a grocery buy. */
function groceryLine(s: AppState, today: string, wasGrocery: boolean): string {
  if (!wasGrocery) return ''
  const fv = computeFinance(s, today)
  if (fv.pending) return ''
  return `🛒 Groceries left this month: ${fmt(Math.max(0, fv.groceries.left))} of ${fmt(fv.groceries.budget)} (doesn't count against today).`
}

function limitLine(s: AppState, now: Date): string {
  const name = userName(s)
  const today = toISO(now)
  const fv = computeFinance(s, today)
  if (fv.pending) return brokeStatus(s, today)
  if (fv.inRecovery) {
    const dayMsg = fv.todayLeft < 0
      ? `😱 Over by ${fmt(-fv.todayLeft)} today!`
      : `✨ Left today: ${fmt(fv.todayLeft)}.`
    return `${dayMsg}\n🔴 Week: ${fv.weekLeft < 0 ? `−${fmt(-fv.weekLeft)}` : fmt(fv.weekLeft)} · Still not recovered: ${fmt(fv.recoveryDeficit)} from next week (~${fv.recoveryDays}d)`
  }
  return fv.todayLeft < 0
    ? `😱 Over by ${fmt(-fv.todayLeft)}! You fussy little fucker, ${name}! Never let the bastards get you down. (Week left: ${fmt(fv.weekLeft)})`
    : `✨ Left today: ${fmt(fv.todayLeft)} · Week: ${fmt(fv.weekLeft)} · Weekend Fund: ${fmt(Math.max(0, fv.lifestyle.left))}`
}

/**
 * Handle one chat message. Pass `memory` (loaded from the database) to keep Moira's memory across server
 * restarts; the updated copy comes back on the result. Without it, memory lasts only while the server runs.
 */
export function runCommand(state: AppState, input: string, now: Date = new Date(), memory?: BotMemory): BotResult & { memory: BotMemory } {
  if (memory) mem = structuredClone({ ...emptyMemory(), ...memory })
  let r = handle(state, input, now)
  // advice and judgement calls ("should i buy a full tray or a few", "how many eggs do i need till payday",
  // "is it worth it") are Gemini's: it does the maths from the facts. The rule reply stays as the fallback,
  // and Gemini works from the untouched state, so nothing the rules did here sticks when it answers.
  if (isAdvice(input)) r = { ...r, unsure: true }
  // open-ended asks (routines, plans, recipes, tips, "how to", "why") and pushback ("i said breakfast", "that's wrong")
  // need a real answer from the chat, not a canned list. Unless the rules confidently logged something, Gemini answers.
  else if (isOpenEnded(input) && !(r.changed && !r.unsure)) r = { ...r, unsure: true }
  // remember what nobody understood, so it can be taught later ("unknowns")
  if (r.fallback && input.trim()) mem.unknown = [...(mem.unknown ?? []).filter((u) => u !== input.trim()), input.trim().slice(0, 120)].slice(-20)
  return { ...r, memory: mem }
}

function handle(state: AppState, input: string, now: Date): BotResult {
  const text = input.trim().replace(/^[@/!]+\s*/, '').replace(/\s+/g, ' ')
  const lower = text.toLowerCase()
  const today = toISO(now)
  const name = userName(state)
  const noChange = (reply: string): BotResult => ({ state, reply, changed: false })
  const done = (next: AppState, reply: string): BotResult => ({ state: next, reply, changed: true })
  if (!text) return noChange(HELP)

  const [cmdRaw, ...restTokens] = text.split(' ')
  const cmd = cmdRaw.toLowerCase().replace(/[:,.]$/, '')
  const rest = restTokens.join(' ')

  if (['help', '?', 'menu', 'start', '/start', '/help'].includes(cmd)) return noChange(HELP)

  // ---- teaching the brain from chat
  if (cmd === 'intents') return noChange(`🧠 Things I understand: ${INTENTS.join(', ')}.\nTeach me a new way to say one: "teach money paisa kitna bacha"`)
  if (cmd === 'unknowns') {
    const u = mem.unknown ?? []
    return noChange(u.length ? `🤷 Recently I didn't understand:\n${u.slice(-10).map((x, i) => `${i + 1}. ${x}`).join('\n')}\nTeach one: "teach <${INTENTS.slice(0, 3).join('|')}|…> <phrase>"` : `I have understood everything you said, ${name}. Remarkable, for both of us.`)
  }
  if (cmd === 'teach') {
    const [intent, ...phrase] = restTokens
    const key = intent?.toLowerCase()
    if (!key || !INTENTS.includes(key) || !phrase.length) return noChange(`Teach me like this: "teach money paisa kitna bacha". Send "intents" for the list.`)
    const p = phrase.join(' ').slice(0, 120)
    mem.learned = [...(mem.learned ?? []).filter((l) => l.phrase !== p), { phrase: p, intent: key }].slice(-200)
    mem.unknown = (mem.unknown ?? []).filter((u) => u.toLowerCase() !== p.toLowerCase())
    return noChange(`🧠 Learned: "${p}" means ${key}. I am, as ever, a quick study.`)
  }

  // ---- several kinds of thing in one message: "drank 500ml and walked 2000 steps", "spent 200 on lunch and walked 4000 steps"
  // each part goes through on its own; parts of one kind stay together ("ate 2 rotis and dal" is one meal)
  {
    const kindOf = (p: string): string | null => {
      const n = normalise(p)
      if (parseStepsFix(n)) return 'steps'
      if (parseWaterFix(n)) return 'water'
      if (/^(i\s+)?(just\s+)?(ate|had|eaten|khaya|eat)\b|^(for\s+)?(breakfast|lunch|dinner|snack)\b.*\b(had|ate)\b/.test(n) && !/\d{2,}\s*(rs|₹)?$/.test(n)) return 'meal'
      // a price needs something it was paid for ("its 4000" is the end of a correction, not ₹4,000)
      const hasThing = n.split(/\s+/).some((w) => /^[a-z]{3,}$/.test(w) && !['its', 'not', 'only', 'actually', 'was', 'the', 'for', 'and'].includes(w))
      if (/\b(spent|paid|bought|gave|ordered)\b|₹|\brs\b|\d\s*rs\b/.test(n) || (hasThing && /(^|\s)\d{2,}[\d,]*(\s|$)/.test(n))) return 'money'
      return null
    }
    // corrections are one thought: "not 6065 steps, its 4000"
    const isCorrection = /\b(not|actually|wrong|instead|galat|mistake)\b/i.test(text)
    const pieces = isCorrection ? [] : text.split(/\s*(?:,|;|\band\b|\balso\b|\bthen\b|\bplus\b|&|\+)\s*/i).map((p) => p.trim()).filter(Boolean)
    if (pieces.length >= 2) {
      const chunks: Array<{ kind: string | null; text: string }> = []
      for (const p of pieces) {
        const k = kindOf(p)
        const last = chunks.at(-1)
        // "dal" after "ate 2 rotis", "chai 20" after "auto 40": same kind or no kind of its own joins the previous part
        if (last && (k === null || k === last.kind)) last.text += (k === 'money' && last.kind === 'money' ? ', ' : ' and ') + p
        else chunks.push({ kind: k, text: p })
      }
      if (chunks.length >= 2 && new Set(chunks.map((c) => c.kind)).size === chunks.length && chunks.every((c) => c.kind)) {
        let cur = state
        const replies: string[] = []
        let ok = true
        for (const c of chunks) {
          const r = handle(cur, c.text, now)
          if (!r.changed) { ok = false; break }
          cur = r.state
          replies.push(r.reply.split('\n')[0])
        }
        if (ok) {
          const tail = computeFinance(cur, today).pending || chunks.some((c) => c.kind === 'money') ? `\n${limitLine(cur, now)}` : ''
          return done(cur, `✨ Got all ${chunks.length}, ${name}:\n${replies.join('\n')}${tail}`)
        }
      }
    }
  }

  // ---- journal: "mood 4", "energy 2", "win: got the call", "struggle: no sleep", "note: ...", "tomorrow: gym early"
  const moodM = /^(mood|energy)\s+([1-5])\b\s*(.*)$/i.exec(text)
  if (moodM) {
    const field = moodM[1].toLowerCase() as 'mood' | 'energy'
    const v = Number(moodM[2])
    let next = A.saveJournal(today, { [field]: v })(state)
    if (moodM[3]) next = A.saveJournal(today, { notes: [state.journal[today]?.notes, moodM[3]].filter(Boolean).join('\n') })(next)
    const say = v >= 4 ? 'Radiant. I shall bask in it.' : v === 3 ? 'Perfectly adequate, darling.' : 'Oh, bébé. Tomorrow we rise, in good lighting.'
    return done(next, `📓 ${field === 'mood' ? 'Mood' : 'Energy'} ${v}/5 saved. ${say}`)
  }
  const jM = /^(win|wins|struggle|struggles|note|notes|journal|tomorrow)\s*[:\-]\s*(.+)$/i.exec(text) ?? (/^journal\s+(.+)$/i.exec(text) ? ['', 'note', text.slice(8)] : null)
  if (jM) {
    const k = jM[1].toLowerCase()
    const field = k.startsWith('win') ? 'wins' : k.startsWith('strug') ? 'struggles' : k === 'tomorrow' ? 'tomorrow' : 'notes'
    const prev = state.journal[today]?.[field] ?? ''
    const next = A.saveJournal(today, { [field]: [prev, jM[2].trim()].filter(Boolean).join('\n') })(state)
    const say = field === 'wins' ? 'Applause! Brava!' : field === 'struggles' ? 'Noted with love. We endure.' : field === 'tomorrow' ? 'The plan is set. Do not betray it.' : 'Inscribed in the memoirs.'
    return done(next, `📓 Added to today's ${field}. ${say}`)
  }

  // ---- Moira Conversational Easter Eggs & Greetings
  // the whole message must be a greeting: "500 gm paneer" or "task morning run" are not
  const isMorning =
    !/\d/.test(lower) &&
    /^(?:(?:good|top of the)\s+)?(?:morning|mrng|morrow|gm|bon matin)(?:\s+(?:mom|ma|moira|darling|bebe|bébé))?[\s!.🌅☀️]*$/iu.test(lower)
  if (isMorning) {
    // greetings hours apart are a new morning, not spam
    if (now.getTime() - mem.morning.at > 6 * 3600_000) mem.morning.count = 0
    mem.morning.at = now.getTime()
    mem.morning.count++
    if (mem.morning.count >= 3) {
      return noChange(
        pickNoRepeat('morning_spam', [
          `${name} you fusssssssyyyyy little fuckerrrrrrrrrrr go away!`,
          `What do you want now?! You've said morning ${mem.morning.count} times!`,
          `Are you stuck on a loop, ${name}?! Stop shouting greetings and tell me what you spent!`,
        ])
      )
    }
    const morningQuotes = [
      `${name} you fusssssssyyyyy little fuckerrrrrrrrrrr go away!`,
      `What do you want now?!`,
      `Bébé, good mrng. Stop barking at me and tell me what you spent.`,
      `Morning, ${name}. Did we wake up in a worse tax bracket? That sweater looks like a cry for help. 🌅`,
      `Bon matin, ${name}. Keep your voice down, my eyes are still adjusting to the glare of poverty. ☀️`,
      `Top of the morning. Tell me you brewed something potable, I refuse to face you unmedicated. ☕`,
      `Bébé, good mrng. Stop acting like a disgruntled pelican and tell me what you bought.`,
    ]
    const h = now.getHours()
    if (h >= 12) {
      return noChange(pickNoRepeat('morning_late', [
        `Morning? It's ${clock(now)}, ${name}. Half the day has already been squandered.`,
        `"Good morning" at ${clock(now)}? Even I have been awake since the croissants, darling.`,
      ]))
    }
    // the first greeting of the day also tells you the plan
    const m = moneyToday(state, today)
    const plan = mem.morning.count !== 1 ? ''
      : m.fv.pending ? `\n${brokeStatus(state, today)} 💧 Water, at least, is free.`
      : `\n💰 Today: ${fmt(Math.max(0, m.left))} to spend${m.week !== null ? ` · ${fmt(Math.max(0, m.week))} left this week` : ''}. 💧 Start with a glass of water.`
    return noChange(pickNoRepeat('morning', morningQuotes) + plan)
  }
  mem.morning.count = 0

  // what kind of message this is, decided once (typos fixed first: "remov 1000 stpes")
  const norm = normalise(lower)
  const strictQuestion = (text.includes('?') && text.split(/\s+/).length > 8) || !isRequest(norm) && /\?\s*$|^(how|what|when|why|which|can|could|should|shall|will|would|is|am|are|do|does)\b/i.test(norm)
  const moneyMark = /₹|\brs\.?\s*\d|\d\s*rs\b|\brupees\b|\b(spent|paid|bought|gave|cost|costs)\b/i.test(norm)
  // plans and wishes are never logged: "thinking of ordering pizza 300", "tomorrow i will buy groceries 500"
  const isPlan = /\b(want to|wanna|wish|thinking|planning|plan to|i will|i'll|ill buy|gonna|going to|might|maybe|should i|if i|tomorrow i|next week|later i|need to buy|have to buy|i need|need some|lend me)\b/.test(norm)
  const stepsLine = (before: number, after: ReturnType<typeof dayStats>) =>
    `${num(before)} → ${num(after.steps)} / ${num(after.stepTarget)}.${after.steps >= after.stepTarget ? ' Target reached. Brava!' : ` ${num(after.stepTarget - after.steps)} to go, ${name}.`}`

  // ---- the 60-min walk in words: "walk done", "did my walk", "gym walk done ✅", "walked to gym and back"
  if (!strictQuestion && !/\d/.test(norm) && (
    /\b(did|done|finished|completed|complete|hogaya|ho gaya|ho gya|kar liya|over)\b.*\bwalk\b|\bwalk(ed)?\b.*\b(done|finished|completed|complete|hogaya|ho gaya|ho gya|kar liya|over)\b|\bwalk(ed)?\b.*✅/.test(norm) ||
    /\bwalked (to|till) (the )?gym\b/.test(norm))) {
    if (state.dayLogs[today]?.habits?.walk) return noChange(`Your 60-min walk is already recorded, ${name}. Go collapse in deshabille.`)
    const before = dayStats(state, today).steps
    const next = A.toggleHabit(today, 'walk')(state)
    return done(next, `🚶 60-min walk done (+5,500). Steps: ${stepsLine(before, dayStats(next, today))}`)
  }
  if (!strictQuestion && !/\d/.test(norm) && /\b(went for|go for|had) (a |my )?walk\b|\bwalking (done|over)\b/.test(norm)) {
    return { ...noChange(`A walk! Was it the 60-min gym walk, ${name}? Send "walk" for that, or "walked 3000 steps" for anything else.`), unsure: true }
  }

  // ---- steps and water in plain words, including corrections ("remove 1000 steps", "water is 1.5l actually")
  // plans and reminders ("task walk 5000 steps", "remind me to drink water", "going to drink more water") are not logged
  const isTaskLike = /^(task|todo|remind|add task|add todo|note)\b|\bremind me\b/.test(norm)
  if (!strictQuestion && !isPlan && !isTaskLike && !(moneyMark && !/\b(steps?|water)\b/.test(norm))) {
    const sf = parseStepsFix(norm)
    if (sf) {
      const before = dayStats(state, today)
      const credit = before.stepCredit
      if (sf.kind === 'undo') {
        return { ...noChange(`I don't keep each step entry, ${name}, only the total: ${num(before.steps)}. Tell me the right one, like "steps are 5000" or "remove 1000 steps".`), unsure: true }
      }
      const next =
        sf.kind === 'add' ? A.addSteps(today, sf.n!)(state)
        : sf.kind === 'clear' ? A.clearSteps(today, state.habits.filter((h) => h.stepCredit).map((h) => h.id))(state)
        : A.setExtraSteps(today, Math.max(0, (sf.kind === 'set' ? sf.n! : before.steps - sf.n!) - credit))(state)
      const after = dayStats(next, today)
      const wanted = sf.kind === 'set' ? sf.n! : sf.kind === 'sub' ? Math.max(0, before.steps - sf.n!) : after.steps
      const verb = sf.kind === 'add' ? `+${sf.approx ? '~' : ''}${num(sf.n!)}` : sf.kind === 'sub' ? `−${num(sf.n!)}` : sf.kind === 'set' ? 'corrected' : 'reset'
      const walkNote = wanted < after.steps ? `\n(The 60-min walk alone counts ${num(credit)}; send "reset steps" to clear it too.)` : ''
      const approxNote = sf.approx ? `\n(Estimated from distance/time at ~1,300 a km. Send "steps are 5000" if your phone says otherwise.)` : ''
      return done(next, `🚶 Steps ${verb}: ${stepsLine(before.steps, after)}${walkNote}${approxNote}`)
    }
    const wf = parseWaterFix(norm)
    if (wf) {
      const before = dayStats(state, today)
      if (wf.kind === 'undo' && !(state.dayLogs[today]?.water ?? []).length) return noChange(`There is no water to undo today, ${name}. Drink some first.`)
      const next =
        wf.kind === 'add' ? A.addWater(today, wf.n!, 'Water')(state)
        : wf.kind === 'undo' ? A.removeLastWater(today)(state)
        : wf.kind === 'clear' ? A.clearWater(today)(state)
        : A.setWaterTotal(today, Math.max(0, wf.kind === 'set' ? wf.n! : before.waterMl - wf.n!))(state)
      const after = dayStats(next, today)
      const verb = wf.kind === 'add' ? `+${num(wf.n!)} mL` : wf.kind === 'sub' ? `−${num(wf.n!)} mL` : wf.kind === 'undo' ? 'last entry undone' : wf.kind === 'set' ? 'corrected' : 'reset'
      const approxNote = wf.approx ? ` (I counted a glass, 250 mL. Send "water 500" for the real amount.)` : ''
      return done(next, `💧 Water ${verb}: ${litres(before.waterMl)} → ${litres(after.waterMl)} / ${litres(after.waterTarget)}.${after.waterMl >= after.waterTarget ? ' Dewy and triumphant.' : ` ${litres(after.waterTarget - after.waterMl)} to go, ${name}.`}${approxNote}`)
    }
  }

  // ---- undo a meal: "undo meal", "remove last meal", "delete breakfast"
  const mealUndo = /^(?:pls |please )?(undo|remove|delete|cancel|erase)\s+(?:the\s+|my\s+|last\s+|today'?s\s+)*(meal|food|breakfast|lunch|dinner|snack|evening snack|pre-workout)(\s+entry)?$/.exec(norm)
  if (mealUndo) {
    const slot = mealUndo[2]
    const todays = state.meals.filter((m) => m.date === today)
    const target = (['meal', 'food'].includes(slot) ? todays : todays.filter((m) => m.slot.toLowerCase() === slot)).at(-1)
    if (!target) return noChange(`No ${['meal', 'food'].includes(slot) ? 'meal' : slot} logged today to undo, ${name}.`)
    const next = A.deleteMeal(target.id)(state)
    return done(next, `🍽️ Removed ${target.slot}: ${target.title}${target.protein ? ` (${target.protein}g)` : ''}${target.cost ? ` and its ${fmt(target.cost)}` : ''}. Protein today: ${dayStats(next, today).proteinG} / ${next.targets.proteinG} g.`)
  }

  // ---- protein on its own: "protein 20", "add 20g protein", "20g protein"
  const proteinOnly = /^(?:add\s+|log\s+|plus\s+|\+)?(?:protein\s+(\d{1,3})\s*g?|(\d{1,3})\s*(?:g|gm|grams?)?\s+(?:of\s+)?protein)$/.exec(norm)
  if (proteinOnly && !strictQuestion) {
    const g = Number(proteinOnly[1] ?? proteinOnly[2])
    const next = A.addMeal({ date: today, slot: slotFor(now.getHours()), title: 'protein', appliances: [], cost: 0, protein: g })(state)
    return done(next, `🥩 +${g} g protein. Today: ${dayStats(next, today).proteinG} / ${next.targets.proteinG} g.`)
  }

  // ---- fix or remove one expense by name: "that rapido was 107 not 117", "remove rapido", "delete the uber expense"
  {
    const recent = [...state.expenses].filter((e) => e.date >= addDays(today, -7) && (e.source === 'manual' || e.source === 'meal')).reverse()
    const byName = (q: string, amount?: number) => {
      const ws = q.split(/\s+/).filter((w) => w.length >= 3 && !['the', 'that', 'this', 'my', 'expense', 'entry', 'one', 'last', 'amount', 'for', 'was', 'not'].includes(w))
      if (!ws.length) return undefined
      const hits = recent.filter((e) => ws.some((w) => e.title.toLowerCase().split(/\s+/).some((t) => t === w || nearly(t, w))))
      return (amount ? hits.find((e) => e.amount === amount) : undefined) ?? hits[0]
    }
    const del = /^(?:pls |please )?(?:remove|delete|cancel|erase|undo)\s+(?:the\s+|that\s+|my\s+)?(.+?)(?:\s+(?:expense|entry|one))?$/.exec(norm)
    if (del && !/^(last|all|everything|expenses?|today|it)$/.test(del[1]) && !/\b(steps?|water|meals?|protein|tasks?|walk|breakfast|lunch|dinner)\b/.test(del[1])) {
      const amt = del[1].split(/\s+/).map((w) => parseAmount(w)).find((x) => x !== null) ?? undefined
      const e = byName(del[1], amt)
      if (e) {
        const next = A.deleteExpense(e.id)(state)
        return done(next, `🧾 Removed ${fmt(e.amount)} ${e.title} (${fmtDate(e.date, { day: 'numeric', month: 'short' })}).\n${limitLine(next, now)}`)
      }
      // "remove chai" with no chai this week: say so instead of a random quip
      if (del[1].split(/\s+/).length <= 3 && !/\d/.test(del[1])) {
        return { ...noChange(`I can't find "${del[1]}" in this week's expenses, ${name}. Send "what did i spend" to see them.`), unsure: true }
      }
    }
    // "rapido was 107 not 117", "that uber is 120", "change rapido to 107", "make uber 120", "fixed: uber 120 not 112"
    const edit = /^(?:that\s+|the\s+|my\s+)?(?:(?:change|fix|fixed|correct|correction|make|set|update)\s*:?\s+(?:the\s+|my\s+)?)?([a-z][a-z ]*?)\s+(?:was|is|should be|=|to|actually|cost|costs)?\s*(?:₹|rs\.?\s*)?(\d[\d,]*)(?:\s*(?:rs|₹))?(?:\s+(?:not|instead of)\s+(?:₹|rs\.?\s*)?(\d[\d,]*))?(?:\s+(?:only|actually))?$/.exec(norm)
    const editWords = /^(?:that\s+|the\s+|my\s+)?(change|fix|fixed|correct|correction|make|set|update)\b|\b(was|should be|actually|instead of)\b|\bnot\s+(?:₹|rs\.?\s*)?\d/.test(norm)
    if (edit && (edit[3] || editWords || /\bis\b/.test(norm)) && !/\b(steps?|water|protein|salary|debt|mood|energy|paces)\b/.test(norm)) {
      const newAmt = parseAmount(edit[2])
      const oldAmt = edit[3] ? parseAmount(edit[3]) ?? undefined : undefined
      const e = byName(edit[1], oldAmt)
      if (e && newAmt && newAmt !== e.amount) {
        const next = A.patchState({ expenses: state.expenses.map((x) => (x.id === e.id ? { ...x, amount: Math.round(newAmt) } : x)) })(state)
        return done(next, `🧾 Fixed: ${e.title} ${fmt(e.amount)} → ${fmt(newAmt)}.\n${limitLine(next, now)}`)
      }
      if (e && newAmt === e.amount) return noChange(`${e.title} is already ${fmt(e.amount)}, ${name}.`)
      // clearly a correction, but of nothing we have: never log it as a new expense
      if (editWords) return { ...noChange(`I can't find "${edit[1].trim()}" in this week's expenses to fix, ${name}. If it's new, send it like "${edit[1].trim()} ${edit[2]}".`), unsure: true }
    }
  }

  if (['today', 'day', 'status', 'balance', 'bal', 'left', 'summary', '/today'].includes(cmd) && restTokens.length <= 1) return noChange(summary(state, now))
  if (['week', 'weekly', '/week'].includes(cmd)) return noChange(weekSummary(state, now))
  if (['month', 'monthly', '/month'].includes(cmd)) return noChange(monthSummary(state, now))
  if (['gym', 'workout', 'exercise', 'split'].includes(cmd) || lower.includes('gym list') || lower.includes('workout list') || lower.includes('gym plan')) {
    const isTomorrow = lower.includes('tomorrow') || restTokens.includes('tomorrow')
    return noChange(gymSplit(state, now, isTomorrow))
  }
  if (['meals', 'meal', 'food', 'eating', 'diet', 'menu'].includes(cmd) && !restTokens.length) {
    return noChange(dailyMealChecklist(state, now))
  }
  if (['breakfast', 'lunch', 'dinner', 'snack', 'cook'].includes(cmd) && !restTokens.length) {
    return noChange(mealSuggestions(state, now, cmd))
  }
  // "buy" alone is the list; "buy milk" is a reminder (below)
  if (['groceries', 'grocery', 'shopping', 'weekly buy', 'provisions'].includes(cmd) || (cmd === 'buy' && !restTokens.length) || lower.includes('what to buy') || lower.includes('weekly groceries')) {
    return noChange(weeklyGroceryList(state, now))
  }
  if (cmd === 'savings' || cmd === 'vault') {
    const fv = computeFinance(state, today)
    return noChange([
      `🏰 The Sacred Vault of Moira — for ${name} 🏰`,
      `• Untouchable Savings Floor: ${fmt(fv.savings.floorNow)}`,
      `• Debt Cleared: ${fmt(fv.debt.paidSoFar)} / ${fmt(fv.debt.total)} (Owed: ${fmt(fv.debt.remaining)})`,
      `• Emergency Stash: ${fmt(fv.buffer.left)}`,
      '',
      `"One does not pilfer from the vault, ${name}. It is our fortress against penury!"`
    ].join('\n'))
  }

  // ---- 30 Side Quests: "quests", "which side quest...", "quest done 9", "5am" ----
  const qDoneMatch = lower.match(/\b(?:quest\s+done|done\s+(?:side\s*)?quest|finish(?:ed)?\s+(?:side\s*)?quest|complet(?:ed|e)\s+(?:side\s*)?quest|side\s*quest\s+done)\s+#?(\d{1,2})\b/) ??
    lower.match(/\b(?:side\s*quest|quest)\s+#?(\d{1,2})\s+(?:done|completed|complete)\b/)
  if (qDoneMatch) {
    const numId = Number(qDoneMatch[1])
    const q = SIDE_QUESTS.find((x) => x.number === numId)
    if (!q) return noChange(`Side quests are numbered 1 to 30, ${name}.`)
    if (state.sideQuests?.[q.id]?.done) {
      return noChange(`🧭 Side Quest #${q.number} ("${q.title}") is already marked done, ${name}!`)
    }
    const next = A.toggleSideQuest(q.id, today)(state)
    const st = questStats(next, today)
    return done(next, `🧭 Quest #${q.number} done: "${q.title}"!\nProgress: ${st.doneCount} / ${st.total} (${st.leftCount} left).`)
  }

  if (/^(?:5\s*am|woke(?:\s+up)?\s+(?:at\s+)?5(?:\s*am)?)\b/.test(lower)) {
    const prev = state.sideQuests?.sq11
    if (prev?.lastStreakOn === today) {
      return noChange(`🌅 Your 5 AM wake-up for today is already logged (${prev.streakDays ?? 0}/30 days), ${name}.`)
    }
    const next = A.log5amWake(today)(state)
    const streak = next.sideQuests?.sq11?.streakDays ?? 1
    return done(
      next,
      `🌅 Logged 5 AM wake-up! Quest #11 streak: ${streak} / 30 days.${streak >= 30 ? ' 🎉 30-day challenge complete!' : ''}`,
    )
  }

  if (/^(?:soaked?\s+seeds?|seeds?\s+(?:soaked?|done))\b/.test(lower)) {
    if (state.dayLogs[today]?.habits?.seeds) {
      return noChange(`🌱 Seeds are already marked soaked for tonight, ${name}!`)
    }
    const next = A.toggleHabit(today, 'seeds')(state)
    return done(next, `🌱 Seeds soaked & noted for tomorrow morning, ${name}!`)
  }

  if (['quests', 'quest', 'sidequests', 'sidequest'].includes(cmd) || /\b(?:side\s*quests?|sidequests?|my quests)\b/.test(lower)) {
    const st = questStats(state, today)
    const isWeekend = now.getDay() === 0 || now.getDay() === 6
    const rec = pickRecommendedQuest(state, today, isWeekend)
    const ready = SIDE_QUESTS.filter((q) => !state.sideQuests?.[q.id]?.done)
      .map((q) => ({ q, b: evaluateQuestBudget(q, st.fv) }))
      .filter((x) => x.b.fitsNow)
      .slice(0, 5)
    return noChange([
      `🧭 30 Side Quests — ${st.doneCount} / ${st.total} done`,
      st.fv.pending
        ? `💸 Waiting for salary — sticking to ₹0 quests for now (${st.freeRemaining} free left).`
        : `💸 Outing budget right now: ${fmt(st.availableBudget)} (${st.affordableCount} quests fit your budget).`,
      ...(rec ? ['', `⭐ Best next quest: #${rec.quest.number} ${rec.quest.title} (${rec.budget.reason})`, `💡 ${rec.quest.tip}`] : ['🎉 All 30 side quests complete!']),
      ...(ready.length ? ['', 'Ready right now:', ...ready.map(({ q, b }) => `• #${q.number} ${q.title} (${b.reason})`)] : []),
      '',
      'Send "quest done 9" when you finish one, or "5am" for #11.',
    ].join('\n'))
  }

  if (/\b(steps?|water|meals?|protein|tasks?|walk|breakfast|lunch|dinner)\b/.test(norm) && !/\b(expenses?|spend|spent|money|₹)\b/.test(norm)) {
    // "undo steps", "clear water" must never wipe expenses; if we got here we didn't understand it
  } else if (
    cmd === 'undo' ||
    ['clear', 'reset'].includes(cmd) ||
    lower.includes('clear expenses') ||
    lower.includes('clear all') ||
    lower.includes('remove them') ||
    lower.includes('clear 0 amount') ||
    lower.includes('reset today')
  ) {
    const clearAll =
      ['clear', 'reset'].includes(cmd) ||
      lower.includes('clear') ||
      lower.includes('remove them') ||
      lower.includes('all')
    if (clearAll) {
      const todays = state.expenses.filter((e) => e.date === today)
      if (!todays.length) return noChange(`The ledger is already spotless, ${name}. Zero expenses recorded today!`)
      let next = state
      for (const e of todays) {
        next = A.deleteExpense(e.id)(next)
      }
      return done(next, `✨ Expunged all ${todays.length} entries from today's ledger, ${name}! Spent amount reset to ₹0.\n${limitLine(next, now)}`)
    }
    // only things you log by hand or by chat; grocery checkouts and crisis entries are undone in the app
    // newest by time; ties (same millisecond) go to the one added last
    const last = state.expenses
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.source === 'manual' || e.source === 'meal')
      .sort((a, b) => b.e.createdAt.localeCompare(a.e.createdAt) || b.i - a.i)[0]?.e
    if (!last) return noChange('There is nothing to undo, darling. The slate is pristine!')
    const next = A.deleteExpense(last.id)(state)
    return done(next, `Expunged ${fmt(last.amount)} (${last.title}) from the record, ${name}!\n${limitLine(next, now)}`)
  }

  // ---- water / steps commands (the plain-word parser above already took anything with a number)
  if (cmd === 'glass' && !restTokens.length) {
    const next = A.addWater(today, 250, 'Glass')(state)
    const st = dayStats(next, today)
    return done(next, `💧 +250 mL. Guzzle it, ${name}. We can't afford luxury anti-aging creams right now. (${litres(st.waterMl)} / ${litres(st.waterTarget)})`)
  }
  if (['water', 'w'].includes(cmd) && !restTokens.length) {
    const st = dayStats(state, today)
    return noChange(`💧 Water: ${litres(st.waterMl)} / ${litres(st.waterTarget)}\nGuzzle more, ${name}! No offspring of mine shall walk the earth looking like a desiccated apricot!`)
  }
  if (cmd === 'w' && parseAmount(restTokens[0] ?? '') !== null) {
    const raw = parseAmount(restTokens[0])!
    const ml = raw <= 10 ? raw * 1000 : raw
    const next = A.addWater(today, ml, 'Water')(state)
    const st = dayStats(next, today)
    return done(next, `💧 +${num(ml)} mL logged. Total: ${litres(st.waterMl)} / ${litres(st.waterTarget)}. Try not to look like a sun-dried apricot, ${name}.`)
  }
  if (['steps', 'step'].includes(cmd) && !/\d/.test(rest)) return noChange(`How many paces did you march, ${name}? Confess! (Or "steps are 5000" to correct.)`)
  if (cmd === 'walk' && !restTokens.length) {
    const already = !!(state.dayLogs[today]?.habits ?? {}).walk
    const next = already ? state : A.toggleHabit(today, 'walk')(state)
    const st = dayStats(next, today)
    const walkQuotes = [
      `🚶 60-min walk logged (+5,500). Total: ${num(st.steps)} paces. A pilgrimage of penance, ${name}! Don't slouch.`,
      `🚶 60-min walk done (+5,500). Shield your face on the return, ${name}, lest you look like a boiled langoustine!`,
    ]
    return already
      ? noChange(`Your 60-min walk is already recorded, ${name}. Go collapse in deshabille.`)
      : done(next, pick(walkQuotes))
  }

  // ---- meals: "ate 3 eggs p20", "i had 2 rotis and dal", "drank a protein shake", "breakfast: oats with milk",
  // "for lunch i had chicken rice", "had chicken biryani 250", "2 eggs", "whey 1 scoop", "chai and biscuit"
  const SLOT_WORDS: Record<string, MealSlot> = { breakfast: 'Breakfast', brunch: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Evening Snack', snacks: 'Evening Snack', 'evening snack': 'Evening Snack', 'pre workout': 'Pre-Workout', 'post workout': 'Evening Snack' }
  const slotLead = /^(?:for\s+|in\s+|at\s+)?(breakfast|brunch|lunch|dinner|evening snack|snacks?|pre workout|post workout)\s*[:\-]?\s*(?:i\s+)?(?:had|ate|was|khaya)?\s*(.+)$/.exec(norm)
  const mealM = /^(?:i\s+|i'?ve\s+|ive\s+)?(?:just\s+)?(?:ate|eat|had|have had|have eaten|eaten|drank|drink|khaya|khaye)(?:\s+(.*))?$/.exec(norm)
  // a price is a plain number of 10+ that isn't a quantity ("biryani 250", not "200g paneer", "2 eggs" or "1 scoop")
  const hasPrice = (s: string) => moneyMark || s.split(/\s+/).some((w, i, all) => { const n = parseAmount(w); return n !== null && n >= 10 && !/\d(g|gm|ml)$/.test(w) && !UNITS.has(all[i + 1] ?? '') })
  const knownFoodOnly = (s: string) => estimateProtein(s) > 0 && unknownFoods(s).length === 0
  const slotMeal = !!slotLead && !hasPrice(slotLead[2]) && (knownFoodOnly(slotLead[2]) || /^(?:for\s+|in\s+|at\s+)?\w+\s*[:\-]?\s*(?:i\s+)?(?:had|ate|khaya)\b/.test(norm))
  const bareFood = !mealM && !slotLead && !strictQuestion && !isPlan && !hasPrice(norm) && knownFoodOnly(norm) && !/\b(buy|get|order|task|remind)\b/.test(norm)
  if ((mealM && !isPlan) || slotMeal || bareFood) {
    const body = (slotMeal ? slotLead![2] : mealM ? (mealM[1] ?? '') : norm).trim()
    if (!body) return noChange(`What did you feed yourself, ${name}? And please tell me there was actual protein involved!`)
    let protein = 0
    let cost = 0
    const words: string[] = []
    const toks = body.split(' ')
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i]
      const p = /^p(\d{1,3})$/i.exec(w) ?? (/^protein$/i.test(toks[i + 1] ?? '') ? /^(\d{1,3})g?$/i.exec(w) : null)
      const price = parseAmount(w)
      const c = /^(?:₹|rs\.?)(\d+)$/i.exec(w) ?? (price !== null && price >= 10 && !/\d(g|gm|ml)$/.test(w) && !UNITS.has((toks[i + 1] ?? '').toLowerCase()) ? [w, String(price)] : null)
      if (p) { protein = Number(p[1]); if (/^protein$/i.test(toks[i + 1] ?? '')) i++ }
      else if (c) cost = Number(c[1])
      else if (/^(rs\.?|₹|rupees)$/i.test(w)) continue
      else words.push(w)
    }
    // no "p20" given: estimate from what was eaten, so "ate two eggs" doesn't count as 0 g
    const estimated = !protein
    if (estimated) protein = estimateProtein(words.join(' '))
    const title = mealTitle(words) || words.join(' ') || 'meal'
    const slot = slotMeal ? SLOT_WORDS[slotLead![1]] : slotFor(now.getHours())
    const next = A.addMeal({ date: today, slot, title, appliances: [], cost, protein })(state)
    const st = dayStats(next, today)
    // a food we don't know ("biryani", "maggi"): Gemini can estimate it better, if it's on
    const unsure = estimated && (protein === 0 || unknownFoods(words.join(' ')).length > 0)
    const fix = unsure ? `\nNot sure of the protein, darling. Add it like "ate ${title.split(',')[0]} p8".` : ''
    const reply = `🍽️ ${slot}: ${title}${protein ? ` · ${estimated ? '~' : ''}${protein}g protein` : ''}${cost ? ` · ${fmt(cost)} Outside Food` : ''}\nProtein tally: ${st.proteinG} / ${next.targets.proteinG} g. Sustenance for my favorite offspring, ${name}!${fix}`
    return { ...done(next, reply), unsure }
  }

  // ---- tasks: "task call mom tomorrow", "remind me to pay electricity bill", "add task buy milk", "buy milk"
  const remindM = /^(?:pls |please )?(?:remind me (?:to |about |that )?|add (?:a )?(?:task|todo|reminder)(?: to)? |add to (?:my )?(?:list|tasks) |note to self:? |todo:? |task:? )(.+)$/i.exec(text)
  const buyTask = cmd === 'buy' && restTokens.length > 0 && !/\d/.test(rest) && !isPlan
  // "add" alone is too common ("add 500 steps", "add 20g protein") to mean a task unless nothing else took it
  if (remindM || buyTask || ['task', 'todo', 'remind'].includes(cmd) || (cmd === 'add' && !/\d/.test(rest))) {
    let due: string | undefined
    let priority: Priority = 'routine'
    const words: string[] = []
    // "remind me tomorrow to call landlord" → "call landlord" (due tomorrow)
    const src = (remindM ? remindM[1].split(' ') : buyTask ? text.split(' ') : restTokens).filter((w, i, all) => !(w.toLowerCase() === 'to' && i > 0 && /^(tomorrow|tmrw|tmr|today)$/i.test(all[i - 1])))
    for (const w of src) {
      const lw = w.toLowerCase()
      if (lw === 'tomorrow' || lw === 'tmrw' || lw === 'tmr') due = addDays(today, 1)
      else if (lw === 'today') due = today
      else if (w === '!' || lw === 'urgent' || lw === 'high') priority = 'high'
      else words.push(w)
    }
    const title = words.join(' ').trim()
    if (!title) return noChange(`What sordid obligation must we record, ${name}? Name the chore, darling!`)
    const category = taskCategory(title)
    const next = A.addTask({ title, category, priority, due: due ?? today })(state)
    return done(next, `📜 Enscribed in the registry for ${name}: "${title}" (due ${due && due !== today ? fmtDate(due) : 'today'}${priority === 'high' ? ', urgent!' : ''}) — "I’m positively bedeviled with meetings, et cetera, but we shall conquer this obligation!"`)
  }
  // ---- kitchen ran out: "eggs finished", "milk ran out", "out of oats", "eggs are out of stock", "atta khatam"
  {
    const oos = /^(?:no\s+)?(.+?)\s+(?:finished|khatam|khatam ho gaya|over|ran out|run out|is out|are out|is out of stock|are out of stock|out of stock|empty|nahi hai)(?: in (?:the )?kitchen| at home)?[.!]*$|^(?:out of|no more|ran out of|run out of)\s+(.+?)[.!]*$|^no\s+(.+?)\s+(?:left|at home|in (?:the )?kitchen|in (?:the )?fridge)[.!]*$/.exec(norm)
    const what = oos ? (oos[1] ?? oos[2] ?? oos[3]).replace(/^(the|my|all)\s+/, '') : ''
    const fvT = computeFinance(state, today)
    const isTask = what && openTasks(state, fvT, now).some((t) => t.title.toLowerCase().includes(what))
    if (oos && !isTask && !/\d/.test(norm)) {
      const items = GROCERY_WEEKS.flatMap((w) => w.items)
      const words = what.split(/[\s,&]+|\band\b/).map((w) => w.trim()).filter((w) => w.length >= 3)
      const hits = [...new Map(items.filter((i) => words.some((w) => i.name.toLowerCase().split(/[^a-z]+/).some((n) => n === w || n === w.replace(/s$/, '') || nearly(n, w)))).map((i) => [i.name, i])).values()]
      if (hits.length) {
        let next = state
        for (const i of hits) next = A.setOutOfStock(i.id, true)(next)
        return done(next, `🧺 Marked out of stock: ${hits.map((i) => i.name).join(', ')}. It's on the restock list, ${name}. Send "what ran out" to see it.`)
      }
      // not on the grocery plan ("out of oats"): a reminder to buy it instead
      if (words.length && words.length <= 3 && !/\b(money|cash|time|patience|battery|data|balance|budget)\b/.test(what)) {
        const next = A.addTask({ title: `buy ${what}`, category: 'errands', priority: 'routine', due: today })(state)
        return done(next, `🧺 ${what[0].toUpperCase() + what.slice(1)} isn't on my grocery plan, so I added a reminder: "buy ${what}".`)
      }
    }
  }

  // "done soap", "soap done", "finished buying soap", "bought the soap ✅"
  const doneTail = /^(.+?)\s+(?:done|finished|completed|complete|hogaya|ho gaya|ho gya|✅)\s*[.!✅]*$/.exec(text)
  if (['done', 'finished', 'complete', 'completed', 'tick', 'bought', 'did'].includes(cmd) && !(cmd === 'bought' && /\d/.test(rest)) || (doneTail && !/\d/.test(text))) {
    // "done sir", "done ma ✅", "done bro": the polite bits are not a task name
    const q = (doneTail && !['done', 'finished', 'complete', 'completed', 'tick'].includes(cmd) ? doneTail[1] : rest)
      .toLowerCase().replace(/[^\p{L}\p{N}#\s]/gu, ' ').split(/\s+/).filter((w) => w && !POLITE.has(w)).join(' ')
    // same list, same order as the "tasks" reply, so "done 2" means item 2 there
    const fv = computeFinance(state, today)
    const open = openTasks(state, fv, now)
    // "done the walk": the walk habit, not a task
    if (/\bwalk(ed|ing)?\b/.test(q) && !open.some((x) => x.title.toLowerCase().includes(q))) {
      if (state.dayLogs[today]?.habits?.walk) return noChange(`Your 60-min walk is already recorded, ${name}.`)
      const next = A.toggleHabit(today, 'walk')(state)
      const st = dayStats(next, today)
      return done(next, `🚶 60-min walk done (+5,500). Steps: ${num(st.steps)} / ${num(st.stepTarget)}. Brava, ${name}.`)
    }
    // bare "done" / "done sir": which one is a judgement call (Gemini sees the chat), else show the list
    if (!q) {
      return {
        ...noChange(open.length
          ? `Which chore was vanquished, ${name}? Send "done 1" for the first:\n${open.slice(0, 5).map((t, i) => `${i + 1}. ${t.title}`).join('\n')}`
          : `Which chore was vanquished, ${name}? There are none open. Tell your mother!`),
        unsure: open.length > 0,
      }
    }
    const n = /^#?(\d{1,2})$/.exec(q)
    // by words: your own tasks first, so "done recharge" ticks your task rather than marking the bills paid
    // the whole phrase, or every real word of it, with typos ("buying soap" → "buy soap", "electrcity bill")
    const qWords = q.split(/\s+/).filter((w) => w.length >= 3)
    const byWords = (x: (typeof open)[number]) => {
      const tw = x.title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
      return x.title.toLowerCase().includes(q) || (qWords.length > 0 && qWords.every((w) => tw.some((t) => t === w || nearly(t, w) || (w.length >= 4 && t.startsWith(w.slice(0, -3))))))
    }
    const t = n ? open[Number(n[1]) - 1] : (open.find((x) => !x.id.startsWith('auto:') && byWords(x)) ?? open.find(byWords))
    if (!t) {
      return {
        ...noChange(n
          ? `There is no obligation number ${n[1]}, ${name}. Send "tasks" to see the list.`
          : `I can't find a chore called "${q}", ${name}. Send "tasks" for the list, then "done 2".`),
        unsure: !n,
      }
    }
    const next = t.id.startsWith('auto:')
      ? A.completeAutoTask(t.id, fv.debt.installmentLeft, today)(state)
      : A.toggleTask(t.id)(state)
    return done(next, `✨ Vanquished! "${t.title}" is struck from existence! Cinderella could never, ${name}!`)
  }
  if (['tasks', 'list', 'todos'].includes(cmd)) {
    const fv = computeFinance(state, today)
    const open = openTasks(state, fv, now)
    return noChange(open.length ? `🎭 Sordid Obligations Awaiting Execution (${open.length}):\n${open.slice(0, 10).map((t, i) => `${i + 1}. ${t.title}${t.priority === 'high' ? ' ⚡' : ''}`).join('\n')}` : `✨ The stage is clear, ${name}! Not a single chore remains! 🥂`)
  }

  // ---- money events: "salary 25160", "got salary 25160", "salary credited 25,160", "i got 25160 salary"
  const salaryM = !strictQuestion && !isPlan && /\b(salary|paycheck)\b/.test(norm) && /\b(got|credited|received|came|aaya|aayi|aa gaya|aa gayi|landed)\b/.test(norm)
  // "salary day is 8th" is not a salary arriving
  if (salaryM || (cmd === 'salary' && (!restTokens.length || /\d{3,}/.test(rest)))) {
    const n = norm.split(/\s+/).map((w) => parseAmount(w)).find((x) => x !== null && x >= 1000) ?? null
    if (n === null) return noChange(`Confess the grand total, ${name}! What did they replenish our coffers with?`)
    const fv = computeFinance(state, today)
    const next = A.receiveSalary(fv.cycle.key, n, today)(state)
    mem.wallet = undefined // salary starts a fresh month; the pocket pool replaces the cash count
    const a = computeFinance(next, today).alloc
    const perDay = a.pocket / fv.cycle.totalDays
    return done(
      next,
      `🎉 Oh, the bounty! ${fmt(n)} has descended into our coffers, ${name}!\nSanctum Rent: ${fmt(a.rent)} · Commitments: ${fmt(a.fixed)} · Debt: ${fmt(a.debt)} · Sacred Savings: ${fmt(a.savings)}\nPocket Discretionary Pool: ${fmt(a.pocket)} (≈ ${fmt(perDay)}/day · ${fmt(perDay * 7)}/week)\nOur dynasty will rise again!`,
    )
  }
  if (cmd === 'debt') {
    const n = parseAmount(restTokens[0] ?? '')
    if (n === null) return noChange(`How much of the debt did you pay down, ${name}? Confess the figure!`)
    const next = A.logDebtPayment(n, today)(state)
    if (next === state) return noChange(`The shackles are already gone, ${name}! We owe not a single pence to anyone! 🥂`)
    return done(next, `⚔️ ${fmt(n)} paid down! Still remaining in the shadows: ${fmt(computeFinance(next, today).debt.remaining)}`)
  }

  const firstMoney = norm.replace(/\?/g, ' ').split(/\s+/).map((w) => parseAmount(w)).find((x) => x !== null && x >= 10) ?? null
  const debtLine = (s: AppState) => { const d = computeFinance(s, today).debt; return `⚔️ You now owe ${fmt(d.remaining)} in all.` }

  // ---- paying someone back: "paid back 500 to ravi", "returned 500 to rahul", "repaid 500", "gave back 500"
  if (!strictQuestion && firstMoney && /\b(paid back|pay back|payed back|returned|return|repaid|repay|gave back|give back|cleared|settled)\b/.test(norm) && !/\b(will|tomorrow|going to|need to|have to|should)\b/.test(norm)) {
    const to = /\bto\s+(?:my\s+)?([a-z]+)/.exec(norm)?.[1]
    const who = to && !/^(him|her|them|friend|frnd)$/.test(to) ? to : ''
    const next = repay(state, firstMoney, who, today)
    if (next === state) return noChange(`There's no debt left to pay back, ${name}. Did you mean to log it as spending? Send "spent ${firstMoney} ..."`)
    const cashNow = walletLeft(next)
    const cashLine = cashNow ? `\n👛 Cash in hand: ${fmt(cashNow.left)}${cashNow.left < 0 ? ` — that's more than the cash I knew about. Send "i have 300 in wallet" with the real figure.` : ''}` : ''
    return done(next, `🤝 Paid back ${fmt(firstMoney)}${who ? ` to ${who}` : ''}. ${debtLine(next)}${cashLine}`)
  }

  // ---- borrowing adds to debt: "I took 500 from my frnd", "borrowed 500 from rahul", "rahul gave me 500", "add 500 to debt", "i owe ravi 500"
  const borrowWords = /\b(borrowed|borrow|took|taken|lent me|gave me|sent me|udhaar|udhar|loan|owe|add(ed)? .*\bto (my )?debt|debt \+|\+\s*\d+ debt)\b|\bdebt\s*\+/.test(norm)
  const notALoan = /\b(atm|bank|account|station|office|shop|market|savings|steps?|auto|cab|uber|rapido|bus|metro|bought|spent|ate|had)\b/.test(norm)
  if (!strictQuestion && firstMoney && borrowWords && !notALoan && !isPlan && !/\bhow much\b/.test(norm)) {
    const from = lenderOf(norm)
    const next = borrow(state, firstMoney, from, today, now)
    return done(next, `📝 Added ${fmt(firstMoney)} you owe ${from} to your debt. ${debtLine(next)}\nI set a reminder to repay ${from} by payday. Send "paid back ${firstMoney} to ${from}" when you do.${walletLeft(next) ? `\n👛 Cash in hand: ${fmt(walletLeft(next)!.left)}` : ''}`)
  }

  // ---- cash in hand: "i have 400 in wallet", "wallet 400", "cash left 400", "400 left in my wallet", "only 400 cash"
  // ...and "i have 400 left for until pay day", "only 400 left till salary", "400 bacha hai month end tak"
  const walletSay = (/\b(wallet|purse|in hand|cash|pocket|on me)\b/.test(norm) && /\b(have|got|left|remaining|bacha|bache|only|hai|is|wallet|cash)\b/.test(norm)) ||
    /^(i\s+)?(have|got|only have|have only|am left with)\s+(only\s+)?(₹|rs\.?\s*)?\d[\d,]*\s*(rs|₹|rupees)?\s*(left|remaining|more)?\b/.test(norm) ||
    /\d\s*(rs|₹|rupees)?\s+(left|remaining|bacha|bache)\b.*\b(till|until|for|before|tak)\b.*\b(pay ?day|payday|salary|month|end)\b/.test(norm)
  if (!strictQuestion && firstMoney && walletSay && !/\b(spent|paid|bought|gave|took|borrowed|withdrew|withdraw)\b/.test(norm) && !isPlan) {
    setWallet(firstMoney, now, state)
    const fv = computeFinance(state, today)
    const days = fv.cycle.daysToPayday
    return noChange(`👛 Noted: ${fmt(firstMoney)} cash in hand${fv.pending && days > 0 ? ` for ${days} days till payday. That's about ${fmt(firstMoney / days)} a day, ${name}` : ''}. I'll take what you spend off it.`)
  }
  if (/\b(how much|what'?s|kitna|kitne)\b.*\b(cash|wallet|in hand)\b|\b(cash|wallet) (left|status)\b/.test(norm)) {
    const w = walletLeft(state)
    if (!w) return noChange(`You haven't told me your cash, ${name}. Send "i have 400 in wallet" and I'll keep count.`)
    return noChange(`👛 Cash in hand: ${fmt(w.left)} (you said ${fmt(w.amount)} on ${fmtDate(w.at.slice(0, 10), { day: 'numeric', month: 'short' })}, minus what you've logged since).`)
  }

  // ---- money questions: "what did I spend today", "can I afford a movie for 400", "how am I doing"
  const isQuestion = QUESTION.test(lower)
  // "wht is that 40 ?", "what was 40 for", "40 for what" → which expense was that amount
  {
    const words = lower.replace(/\?/g, ' ').split(/\s+/).filter(Boolean)
    const amt = words.map((w) => parseAmount(w)).find((n) => n !== null)
    const filler = new Set(['what', 'wht', 'wat', 'whats', "what's", 'is', 'was', 'were', 'that', 'this', 'the', 'for', 'on', 'spent', 'rs', 'rs.', 'rupees', '₹', 'which', 'one', 'expense'])
    const onlyFiller = words.every((w) => filler.has(w) || parseAmount(w) !== null)
    if (amt && onlyFiller && words.some((w) => ['what', 'wht', 'wat', 'whats', "what's", 'which'].includes(w))) {
      const match = [...state.expenses].reverse().find((e) => e.amount === amt && e.date >= addDays(today, -7))
      if (!match) return noChange(`I see no ${fmt(amt)} in the last week, ${name}. A phantom expense? How very gothic.`)
      const when = match.date === today
        ? `today at ${new Date(match.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}`
        : fmtDate(match.date, { weekday: 'short', day: 'numeric', month: 'short' })
      return noChange(`🧾 ${fmt(match.amount)} was "${match.title}" (${match.category}), ${when}.\nSend "undo" if it was a mistake.`)
    }
  }
  const spentQ = /\b(what|how much)\b.*\b(did i|have i|i)\s+(spend|spent)\b|\b(my )?(spending|expenses)\b|^spent (today|yesterday)\??$/i
  if (spentQ.test(lower) && !/\b(week|month)\b/.test(lower)) {
    const yday = /\byesterday\b/.test(lower)
    return noChange(dayExpenses(state, yday ? addDays(today, -1) : today, yday ? 'yesterday' : 'today', name))
  }
  // plans with a price get the same verdict, never a log: "i want to buy headphones 1500"
  const affordTalk = /\bafford\b/.test(lower) || (isQuestion && /^(can|could|should|shall) i (spend|buy|get|order|go|have)\b/.test(lower)) ||
    (isPlan && /\d/.test(lower) && (moneyMark || /\b(buy\w*|order\w*|spend\w*|get|getting|purchas\w*|book\w*|pay\w*|afford)\b/.test(norm)) && !NOT_MONEY.test(lower))
  if (affordTalk && !/\b(debt|owe|borrow\w*|took|loan|pay back|repay|udhaar|udhar)\b/.test(norm)) {
    const m = moneyToday(state, today)
    const amtTok = text.replace(/\?/g, ' ').split(' ').find((t) => parseAmount(t) !== null && parseAmount(t)! >= 10)
    const want = amtTok ? parseAmount(amtTok)! : null
    const isOuting = /\b(movie|movies|cinema|date|party|pub|drinks|concert|outing|weekend)\b/.test(lower)
    const fun = m.fv.pending ? null : Math.max(0, m.fv.lifestyle.left)
    const w = walletLeft(state)
    // before salary, the only money is the cash in hand (if you told me): judge against that
    if (m.fv.pending && w) {
      const days = Math.max(1, m.fv.cycle.daysToPayday)
      if (want === null) return { ...noChange(`You have ${fmt(w.left)} cash for ${days} days (≈ ${fmt(w.left / days)}/day), ${name}. Tell me the price and I'll rule on it.`), unsure: true }
      const after = w.left - want
      return noChange(after < 0
        ? `No, darling. ${fmt(want)} is more than the ${fmt(w.left)} cash you have, and payday is ${days} days away.`
        : `${fmt(want)} leaves ${fmt(after)} cash for ${days} days, about ${fmt(after / days)} a day. ${after / days >= 30 ? `Doable, ${name}. Food first.` : `Tight, ${name}. Only if it's food or truly needed.`}\nI haven't logged it. Tell me when you've actually bought it.`)
    }
    // "should i get ? or should i skip the full tray": a judgement call with no price is Gemini's (it sees the chat)
    if (want === null && (text.split(/\s+/).length > 6 || /\b(or|skip|instead|better)\b/.test(norm))) {
      return { ...noChange(`Tell me the price, ${name}, and I'll rule on it.\n${brokeStatus(state, today)}`), unsure: true }
    }
    if (m.fv.pending) {
      return noChange(`Afford it? With what, darling? ${want ? `${fmt(want)} is a fantasy until payday.` : 'We are a woman of means without the means.'}\n${brokeStatus(state, today)}${w ? '' : `\nTell me your cash ("i have 400 left till payday") and I'll judge against it.`}`)
    }
    if (want === null) {
      return noChange(`You have ${fmt(Math.max(0, m.left))} left today${m.week !== null ? ` and ${fmt(Math.max(0, m.week))} this week` : ''}${isOuting && fun !== null ? `; the weekend fund holds ${fmt(fun)}` : ''}. Tell me the price, ${name}, and I'll rule on it.`)
    }
    if (isOuting && fun !== null) {
      return noChange(want <= fun
        ? `Yes. ${fmt(want)} from the weekend fund leaves ${fmt(fun - want)}. Go, ${name}, but wear something worthy of being seen in. 🎬`
        : `No, darling. The weekend fund has ${fmt(fun)}, you want ${fmt(want)}. Find a cheaper show or a richer friend.`)
    }
    if (want <= m.left) {
      return noChange(`Yes, ${name}. ${fmt(want)} leaves ${fmt(m.left - want)} of today's ${fmt(m.limit)}. Spend it as though someone is watching. I am.`)
    }
    if (m.week !== null && want <= m.week) {
      return noChange(`Today only has ${fmt(Math.max(0, m.left))}. It fits this week's ${fmt(m.week)}, but the coming days get tighter by ${fmt(want - Math.max(0, m.left))}. Is it worth it, ${name}?`)
    }
    return noChange(`Absolutely not. ${fmt(want)} against ${fmt(Math.max(0, m.left))} left today${m.week !== null ? ` and ${fmt(Math.max(0, m.week))} this week` : ''}. Put it back, ${name}.`)
  }
  // "how much money do I have (left)?" in any wording: always the rules, so the numbers are exact
  if (/\b(how much|what'?s|what is|show)\b.*\b(money|cash|balance)\b|\bmoney (do i have|left)\b|\bam i broke\b/.test(lower)) {
    const fv = computeFinance(state, today)
    if (fv.pending) return noChange(`${brokeQuote(name)}\n${brokeStatus(state, today)}`)
    const m = moneyToday(state, today)
    return noChange(`💰 ${m.left >= 0 ? `${fmt(m.left)} left today` : `${fmt(-m.left)} over today`} · ${fmt(Math.max(0, fv.weekLeft))} this week · ${fmt(fv.remaining)} in the pool for ${fv.cycle.daysLeft} days.\n${m.left < 0 ? `The purse is closed, ${name}.` : `Spend it like someone is watching, ${name}. I am.`}`)
  }
  if (/\b(how am i doing|how'?s my day|how is my day|how did i do|am i (doing )?(ok|okay|good|fine))\b/.test(lower)) {
    const m = moneyToday(state, today)
    const st = dayStats(state, today)
    const verdict = m.fv.pending
      ? `No salary yet, ${fmt(m.spent)} spent today.`
      : m.left < 0 ? `Over budget by ${fmt(-m.left)}.` : `${fmt(m.spent)} spent, ${fmt(m.left)} left.`
    return noChange(`📋 ${verdict} 💧 ${litres(st.waterMl)}/${litres(st.waterTarget)} · 🚶 ${num(st.steps)}/${num(st.stepTarget)} · 🥩 ${st.proteinG}/${state.targets.proteinG} g\n${nudge(state, now) || `A respectable showing, ${name}. Don't let it go to your head.`}`)
  }

  // ---- expense: "spent 120 auto" | "120 auto" | "chai 20" | "gave 300 to rahul for lunch"
  const isExpenseWord = ['spent', 'spend', 'paid', 'pay', 'exp', 'expense', 'bought', 'buy', 'gave', 'ordered'].includes(cmd)
  const firstAmount = parseAmount(cmdRaw)
  const tokens = isExpenseWord ? restTokens : text.split(' ')
  // which number is the price. Not a quantity ("500 gm paneer 120", "6 eggs 48"), a time ("class at 5", "meeting at 3 pm"),
  // an age or a duration ("25 years old", "10 hours"), or a small count with no ₹ ("bought 2 shirts", "watched 2 movies")
  const explicitRupees = (i: number) => /₹|rs|inr|rupees|\/-/i.test(tokens[i]) || /^(₹|rs\.?|inr|rupees|\/-)$/i.test(tokens[i + 1] ?? '') || /^(₹|rs\.?|inr)$/i.test(tokens[i - 1] ?? '')
  const isPriceAt = (t: string, i: number) => {
    const n = parseAmount(t)
    if (n === null) return false
    const next = (tokens[i + 1] ?? '').toLowerCase()
    const prev = (tokens[i - 1] ?? '').toLowerCase()
    if (UNITS.has(next)) return false
    if (/^(at|by|around|till|until|age|aged|before|after)$/.test(prev) && !explicitRupees(i)) return false
    if (/^(am|pm|o'?clock|years?|yrs?|yr|old|hours?|hrs?|days?|weeks?|months?|th|st|nd|rd|%|times|people|persons|kids|members|guys|friends|stars?)$/.test(next)) return false
    return n >= 10 || explicitRupees(i)
  }
  const amountIdx = tokens.findIndex(isPriceAt)
  // not spending at all: who you are, asking for something, salary talk
  // ...or a correction of an old one ("uber 120 not 112"), which is never a new expense
  // "i have 400 left" is what you've got, never what you spent
  const notSpending = /\b(i am|i'm|im|age|years old|give me|lend me|send me|salary|paycheck)\b|\bnot\s+(₹|rs\.?\s*)?\d|^(i\s+)?(have|got|only have)\s+(only\s+)?(₹|rs\.?\s*)?\d|\b\d+\s*(left|remaining)\b/.test(lower)
  // short messages with a price are expenses; longer ones need a money word ("spent", "gave", "₹")
  const looksLikeExpense =
    amountIdx >= 0 && (isExpenseWord || tokens.length <= 5 || MONEY_VERB.test(lower)) &&
    !NOT_MONEY.test(lower) && !isQuestion && !notSpending && !isPlan
  void firstAmount
  // rent and bills are already set aside from salary: mark them paid instead of spending pocket money twice
  // "rent paid", "bills paid", "paid the rent", "rent diya"
  const rentDone = !isQuestion && /\b(rent|bills?)\b/i.test(lower) && /\b(paid|done|diya|bhar diya|cleared|transferred|sent)\b/i.test(lower)
  if ((isExpenseWord || looksLikeExpense || rentDone) && /\b(rent|bills?)\b/i.test(lower)) {
    const fv = computeFinance(state, today)
    if (fv.pending) {
      // before salary, rent isn't pocket spending either: it comes out of the salary when it lands
      return noChange(`${/\brent\b/i.test(lower) ? 'Rent comes' : 'Bills come'} out of the salary, ${name}, not the pocket pool, so I haven't logged it as spending. Once salary lands, send "salary <amount>" and then "paid rent".\n${brokeStatus(state, today)}`)
    }
    {
      const isRent = /\brent\b/i.test(lower)
      const key = `${fv.cycle.key}:${isRent ? 'rent' : 'fixed'}`
      if (state.paid[key]) return noChange(`${isRent ? 'Rent' : 'The bills'} already marked paid this cycle, ${name}. Paying twice is not generosity, it is madness.`)
      return done(
        A.setPaid(key, true)(state),
        `✅ ${isRent ? `PG rent (${fmt(state.finance.rent)})` : `Bills (${fmt(state.finance.fixed)})`} marked paid — it came from the money set aside at salary, not your pocket pool, ${name}.\n${limitLine(state, now)}`,
      )
    }
  }
  // several things in one message: "eggs tray 210, apples 120 and banana 60" → one expense each
  if (!isQuestion && !NOT_MONEY.test(lower) && !notSpending && !isPlan) {
    const parts = splitPairs(isExpenseWord ? rest : text).split(/\s*(?:,|;|\+|&|\band\b)\s*/i).map((p) => p.trim()).filter(Boolean)
    if (parts.length >= 2) {
      const items = parts.map((p) => {
        const toks = p.split(' ').filter((w) => !FILLER.has(w.toLowerCase()))
        const priced = toks.map((t, i) => (parseAmount(t) !== null && !UNITS.has((toks[i + 1] ?? '').toLowerCase()) ? i : -1)).filter((i) => i >= 0)
        if (priced.length !== 1) return null
        const title = toks.filter((_, i) => i !== priced[0]).join(' ').trim()
        return title ? { amount: parseAmount(toks[priced[0]])!, title } : null
      })
      if (items.every(Boolean)) {
        let next = state
        const lines: string[] = []
        for (const it of items as Array<{ amount: number; title: string }>) {
          const category = guessCategory(it.title)
          next = A.addExpense({ amount: it.amount, title: it.title, category, date: today })(next)
          lines.push(`• ${fmt(it.amount)} ${it.title} (${category})`)
        }
        const total = (items as Array<{ amount: number }>).reduce((a, it) => a + it.amount, 0)
        const g = groceryLine(next, today, (items as Array<{ title: string }>).some((it) => guessCategory(it.title) === 'Groceries'))
        return done(next, `✨ Logged ${items.length} things, ${fmt(total)} in all:\n${lines.join('\n')}\n${moiraExpenseReaction(name, total)}${g ? `\n${g}` : ''}\n${limitLine(next, now)}`)
      }
    }
  }
  if (looksLikeExpense && amountIdx >= 0) {
    const amount = parseAmount(tokens[amountIdx])!
    const words = tokens.filter((_, i) => i !== amountIdx)
    const tag = words.find((w) => w.startsWith('#'))?.slice(1).toLowerCase()
    const title = words.filter((w) => !w.startsWith('#') && !FILLER.has(w.toLowerCase())).join(' ').trim()
    const category = (tag && TAGS[tag]) || guessCategory(lower)
    const next = A.addExpense({ amount, title: title || category, category, date: today })(state)
    const reaction = moiraExpenseReaction(name, amount)
    const g = groceryLine(next, today, category === 'Groceries')
    return done(next, `✨ Logged ${fmt(amount)} for ${category}${title ? ` (${title})` : ''}. ${reaction}${g ? `\n${g}` : ''}\n${limitLine(next, now)}`)
  }
  if (isExpenseWord) return { ...noChange(`How much lucre was surrendered, ${name}? Tell me the damage, darling!`), fallback: true }

  // ---- feelings: "i'm so tired", "feeling great today" get warmth, not statistics (and no AI call)
  const SAD = /\b(sad|low|down|tired|exhausted|stressed|anxious|lonely|depressed|upset|angry|frustrated|awful|terrible|sick|worried|crying|hopeless|overwhelmed|miserable)\b/
  const HAPPY = /\b(happy|great|amazing|awesome|excited|proud|fantastic|wonderful|relaxed|grateful|good mood|on top of the world)\b/
  const SERIOUS = /\b(suicid\w*|kill myself|end it all|self harm|hurt myself|want to die|no reason to live)\b/
  if (SERIOUS.test(lower)) {
    return noChange(`${name}, I'm setting the theatre aside for this. You matter far more than any budget. Please talk to someone right now: Tele-MANAS 14416 (free, 24×7, India), or someone you trust. I'm here too.`)
  }
  const aboutMe = /\b(i|i'?m|im|me|feeling|feel)\b/.test(lower) && !isQuestion
  if (aboutMe && text.split(' ').length <= 12 && (SAD.test(lower) || HAPPY.test(lower))) {
    const sad = SAD.test(lower)
    const line = sad
      ? pickNoRepeat('feel_sad', [
          `Oh, bébé. Even I have days when the wig won't sit right. Water, a little food, and early to bed.`,
          `Come here, darling. A Rose may wilt, but a Rose never stays wilted.`,
          `It's all right to fall apart a little, ${name}. Just do it somewhere with good lighting, and then we rise.`,
        ])
      : pickNoRepeat('feel_happy', [
          `Magnificent! Bottle this feeling, ${name}, we may need it in a lean month.`,
          `There's my star. When one of us shines, all of us shine!`,
          `Look at you, glowing like opening night. Brava, darling.`,
        ])
    return noChange(`${line}\n📓 Send "mood ${sad ? 2 : 4}" to put it in your journal.`)
  }

  // ---- food ideas for a named meal ("give me a breakfast routine", "dinner ideas"): that meal's ideas, Gemini refines
  const slotAsk = /\b(breakfast|brunch|lunch|dinner|snacks?|pre ?workout)\b/.exec(lower)
  if (slotAsk && /\b(routine|ideas?|suggest\w*|recipe|options?|what (should|can|to)|eat for|plan|menu|give me|cook|make|high protein|cheap|under|budget)\b/.test(lower)) {
    const slot = slotAsk[1].startsWith('brunch') ? 'breakfast' : slotAsk[1].startsWith('snack') ? 'snack' : slotAsk[1].replace(/\s/g, '')
    return { ...noChange(mealSuggestions(state, now, slot === 'preworkout' ? 'breakfast' : slot)), unsure: true }
  }

  // ---- Moira's own brain: questions about money and life, matched against trained example phrases
  const brain = classify(text, train(mem.learned))
  if (brain.intent && brain.score >= CONFIDENT) {
    const reply = answer(brain.intent, text, { s: state, now, name, pick: pickNoRepeat, broke: () => brokeStatus(state, today) })
    // "i finished the steps", "took 500 from a friend": they are reporting something, not asking for a status
    const reporting = /\d|\b(ate|had|drank|walked|did|finished|completed|took|borrowed|lent|got|received|remove|reduce|delete|minus|wrong|actually|missed|skipped|forgot|didnt|didn't|not|never|only)\b/.test(lower)
    if (reply) return reporting && !isQuestion ? { ...noChange(reply), unsure: true } : noChange(reply)
  }

  // ---- conversation: only reached when the message was not a command or an expense
  // a long sentence that only tripped a keyword ("I went to a party and...") wasn't really understood
  const longText = text.split(' ').length > 6
  const chat = (reply: string): BotResult => ({ ...noChange(reply), fallback: longText })
  if (hasWord(lower, 'did you sleep') || hasWord(lower, 'did u slept') || hasWord(lower, 'slept last night') || hasWord(lower, 'sleep last night')) {
    return chat(`Sleep? In this establishment, ${name}?! I was kept awake by the tragic acoustics and Johnny's fitful tossing. What do you want?`)
  }
  if (hasWord(lower, 'rude')) {
    return chat(`Rude? I am not rude, ${name}, I am an artist starved of glamour. Now what did you want?`)
  }
  if (hasWord(lower, "didn't blow") || hasWord(lower, "didnt blow") || hasWord(lower, "haven't spent") || hasWord(lower, "havent spent")) {
    return chat(`You didn't blow our money? Well, miracles never cease. Tell me what's left or confess your damage, ${name}.`)
  }
  if (['what', 'why', 'huh', 'what?', 'why?'].includes(cmd) && text.length <= 10) {
    return chat(`What do you mean "what", ${name}? Use your words, darling! Did we spend money or not?`)
  }
  if (['fine', 'ok', 'okay', 'k', 'sure', 'alright'].includes(cmd) && text.length <= 10) {
    return chat(`Good. Now hydrate and let me languish in peace, or tell me what you bought.`)
  }
  if (hasWord(lower, 'are you an ai') || hasWord(lower, 'are you ai') || hasWord(lower, 'are you a bot') || hasWord(lower, 'are you bot') || hasWord(lower, 'who are you')) {
    return chat(`An AI? A bot?! How dare you, ${name}! I am Moira Rose, award-winning actress of stage and screen, reduced to overseeing your dismal purse strings. Now log your pennies!`)
  }
  if (['hi', 'hii', 'hello', 'hey', 'heyy', 'hola', 'yo'].includes(cmd) && restTokens.length <= 2) {
    const greet: Record<string, string[]> = {
      morning: [
        `Oh, it's you. Morning, ${name}. I haven't even finished my face.`,
        `${name}! Before noon? Either you need money or advice. Possibly both.`,
      ],
      afternoon: [
        `What do you want, ${name}? "I'm trying very hard not to connect with people right now."`,
        `Afternoon, ${name}. I was mid-rehearsal. This had better be about money.`,
      ],
      evening: [
        `Evening, ${name}. Report: what has the day cost us?`,
        `Ah, the prodigal returns at dusk. Speak, ${name}.`,
      ],
      late: [
        `It's ${clock(now)}, ${name}. Decent people are asleep. Indecent people are spending. Which are you?`,
        `Why are you awake, ${name}? Nothing good is purchased this late.`,
      ],
    }
    const part = partOfDay(now.getHours())
    const n = nudge(state, now)
    return chat(pickNoRepeat(`hi_${part}`, greet[part]) + (n ? `\n${n}` : ''))
  }
  if (['bye', 'goodbye', 'cya', 'adios'].includes(cmd)) {
    return chat(`Goodbye, ${name}. Try not to squander our coins on frivolous balatrons.`)
  }
  if (['gn', 'goodnight', 'night', 'sleep', 'bonne nuit'].includes(cmd) || lower.startsWith('good night') || lower.startsWith('bonne nuit')) {
    const nightQuotes = [
      `Good night, ${name}. Stop spiraling over trivialities, your worry lines are giving me agita. 🌙`,
      `Bonne nuit, ${name}. Put away that rectangle and don't wander off with local strays. 🛌`,
      `Good night, ${name}. Extinguish the lights and wake me only if our fortune returns. 😴`,
    ]
    // close the day with its numbers and a verdict
    const m = moneyToday(state, today)
    const st = dayStats(state, today)
    // before salary, the money win is spending nothing
    const moneyOk = m.fv.pending ? m.spent === 0 : m.left >= 0
    const moneyNote = m.fv.pending
      ? (m.spent === 0 ? 'nothing spent while broke' : `${fmt(m.spent)} spent while broke`)
      : m.left < 0 ? `${fmt(-m.left)} over` : `${fmt(m.spent)} spent, ${fmt(m.left)} kept`
    const wins = [moneyOk, st.waterMl >= st.waterTarget, st.steps >= st.stepTarget || !!state.dayLogs[today]?.habits?.walk].filter(Boolean).length
    const verdict = wins === 3
      ? `A flawless day. I shall tell no one, lest it go to your head.`
      : wins === 2 ? `Two out of three. Respectable, not legendary.`
      : wins === 1 ? `One out of three, ${name}. Tomorrow we do better.`
      : `A catastrophe in three acts. Sleep it off.`
    return chat(`${pickNoRepeat('night', nightQuotes)}\n📋 ${moneyNote} · 💧 ${litres(st.waterMl)}/${litres(st.waterTarget)} · 🚶 ${num(st.steps)}/${num(st.stepTarget)}\n${verdict}`)
  }
  if (['thanks', 'thank you', 'ty', 'thx'].includes(cmd)) {
    return chat(`You're welcome, ${name}. Don't expect applause for the bare minimum.`)
  }
  if (hasWord(lower, 'water') && /\b(how much|status|left)\b/.test(lower)) {
    const st = dayStats(state, today)
    return chat(`💧 Water: ${litres(st.waterMl)} / ${litres(st.waterTarget)}. Drink up, ${name}.`)
  }
  if (hasWord(lower, 'budget') || hasWord(lower, 'how much') || hasWord(lower, 'can i spend') || hasWord(lower, 'allowance')) {
    const fv = computeFinance(state, today)
    const spentToday = spendToday(state, today)
    void spentToday
    if (fv.pending) return chat(`${brokeQuote(name)}\n${brokeStatus(state, today)}`)
    const leftToday = fv.todayLeft
    return chat(
      leftToday < 0
        ? `😱 Over budget by ${fmt(-leftToday)}, ${name}! Stop spending!`
        : `💰 Today's limit: ${fmt(fv.dailyLimit)}. Left today: ${fmt(leftToday)}. Try not to blow it on nonsense.`
    )
  }
  if (hasWord(lower, 'how are you') || ['sup', 'wassup', 'whats up'].includes(cmd)) {
    return chat(`I’m bedeviled with meetings and suffering from your financial choices, ${name}. What do you need?`)
  }
  if (hasWord(lower, 'pish') || hasWord(lower, 'posh')) {
    return chat(`"Pish posh, ${name}! You can't put a price on style, my dear! When one of us shines, all of us shine!" 💅`)
  }
  if (hasWord(lower, 'mediocrity') || hasWord(lower, 'allergic')) {
    return chat(`"I am allergic to mediocrity, ${name}! Darling, I am incapable of doing anything with subtlety!" 👑`)
  }
  if (hasWord(lower, 'rsvp') || hasWord(lower, 'party')) {
    return chat(`"I would be pleased to RSVP as pending, ${name}. I would never throw a party without a theme—that's just barbaric!" 🍸`)
  }
  if (hasWord(lower, 'style') || hasWord(lower, 'fashion') || hasWord(lower, 'sweater') || hasWord(lower, 'dress')) {
    return chat(`"You can't put a price on style, my dear ${name}! I do not merely walk through life, I perform it!" 👠✨`)
  }
  if (hasWord(lower, 'subtlety') || hasWord(lower, 'subtle')) {
    return chat(`"Darling, I am incapable of doing anything with subtlety! One must champagne oneself and say: I am ready for this!" 🍾`)
  }
  if (hasWord(lower, 'champagne')) {
    return chat(`"One must champagne oneself, ${name}, and say: I am ready for this!" 🥂`)
  }
  if (hasWord(lower, 'shine')) {
    return chat(`"When one of us shines, all of us shine, ${name}!" ✨`)
  }
  if (hasWord(lower, 'perform')) {
    return chat(`"I do not merely walk through life, ${name}. I perform it!" 🎭`)
  }
  if (hasWord(lower, 'crow') || hasWord(lower, 'crows')) {
    return chat(`"The crows don't just have eyes, ${name}. They have... wings." 🦅 A cinematic triumph! Now drink some water, darling.`)
  }
  if (hasWord(lower, 'wine') || hasWord(lower, 'fruit wine') || hasWord(lower, 'herb')) {
    return chat(`"The herb-a-flinge... fruit wine! This wine is awful. Give me another glass!" 🍷 Cheers, ${name}!`)
  }
  if (hasWord(lower, 'pelican')) {
    return chat(`"${name}, stop acting like a disgruntled pelican!" — I believe that is my line, darling! 🎭`)
  }
  if (hasWord(lower, 'gossip')) {
    return chat(`"Gossip is the devil's telephone, ${name}. Best to just hang up." ...Though do tell me what happened! ☎️`)
  }
  if (hasWord(lower, 'turtle')) {
    return chat(`"Turtles do not pets make, ${name}. The poor things are riddled with a myriad of diseases. You may as well tie a leash around a raw chicken cutlet." 🐢`)
  }
  if (hasWord(lower, 'shoes') || hasWord(lower, 'skate')) {
    return chat(`"I don’t skate through life, ${name}. I walk through life in really nice shoes." 👠`)
  }
  if (hasWord(lower, 'cheese') || hasWord(lower, 'fold')) {
    return chat(`"What does 'fold in the cheese' mean, ${name}?! YOU FOLD IT IN! I cannot show you everything! Well, can you show me one thing?!" 🧀`)
  }
  if (hasWord(lower, 'condom')) {
    return chat(`"I'm sorry I'm not a condom, ${name}!" 🎭`)
  }
  if (hasWord(lower, 'apathy')) {
    return chat(`"I am suddenly overwhelmed by a wave of apathy, ${name}." 💅`)
  }
  if (hasWord(lower, 'towel')) {
    return chat(`"I have asked you thrice now for a towel so that I may wash this town off my body, ${name}!" 🧖‍♀️`)
  }
  if (hasWord(lower, 'thumb')) {
    return chat(`"I’m not going to sit here and take this from someone who looks like a thumb, ${name}!" 🎭`)
  }

  const chatFallbacks = [
    `Pish posh, ${name}! I am allergic to mediocrity. Did you blow our money, or are you just here to distract me?`,
    `Stop acting like a disgruntled pelican, ${name}. What did you buy?`,
    `I would be pleased to RSVP as pending to whatever nonsense you're babbling about, ${name}.`,
    `You fussy little fucker, ${name}. Drink some water and tell me if you've ruined our budget today.`,
    `You're giving me agita, ${name}. Speak plainly or let me languish in peace.`,
    `Gossip is the devil's telephone, ${name}. Did you spend lucre, or are you just testing my patience?`,
    `I am suddenly overwhelmed by a wave of apathy, ${name}. Log an expense or go away.`,
    `You are dripping with ennui, ${name}. Perambulate or confess your damage!`,
    `Darling, I am incapable of doing anything with subtlety. Tell me what you need before I have an apoplexy.`,
    `Look at you, ${name}. A walking cry for help. Drink some water and fold in the cheese.`,
  ]
  // when she doesn't understand, she at least talks about your day
  const n = nudge(state, now)
  // a short message with a number ("2 samosas", "took 500") is a report we missed: worth asking Gemini
  return { ...noChange(pickNoRepeat('fallbacks', chatFallbacks) + (n ? `\n${n}` : '')), fallback: true, unsure: /\d/.test(text) }
}
