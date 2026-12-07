import type { AppState, ISODate, SideQuestProgress } from '../types'
import { computeFinance, type FinanceView } from './finance'

export type QuestCategory = 'reflection' | 'discipline' | 'solo-life' | 'social' | 'adventure'
export type QuestBudgetTier = 'free' | 'low' | 'save'

export interface SideQuestDef {
  id: string
  number: number
  title: string
  category: QuestCategory
  estCost: number
  /** Suggested timing: weekday/anytime vs weekend outing vs 30-day streak. */
  timing: 'anytime' | 'weekend' | '30-day'
  tip: string
}

export const SIDE_QUESTS: SideQuestDef[] = [
  { id: 'sq1', number: 1, title: 'Eat at a restaurant alone—no phone', category: 'solo-life', estCost: 250, timing: 'weekend', tip: 'Pick a simple local darshini or South Indian meal under ₹250; keep phone in pocket.' },
  { id: 'sq2', number: 2, title: 'Watch a movie by yourself', category: 'solo-life', estCost: 250, timing: 'weekend', tip: 'Morning show on a weekday/weekend is ~₹150–₹250; funded from Weekend Fund.' },
  { id: 'sq3', number: 3, title: 'Sit in a café for an hour and simply observe', category: 'solo-life', estCost: 150, timing: 'weekend', tip: 'Order one filter coffee or chai (₹40–₹150), bring a notebook, no scrolling.' },
  { id: 'sq4', number: 4, title: 'Explore a new city alone', category: 'adventure', estCost: 1200, timing: 'weekend', tip: 'Day trip by train/KSRTC (e.g. Mysuru or Shivanasamudra) once Weekend Fund + buffer allow.' },
  { id: 'sq5', number: 5, title: 'Join an event where you know no one', category: 'social', estCost: 0, timing: 'weekend', tip: 'Free Bengaluru tech/book/running meetup on Meetup or Luma (₹0).' },
  { id: 'sq6', number: 6, title: 'Spend one full day without texting or calling anyone', category: 'discipline', estCost: 0, timing: 'weekend', tip: 'Pick a Sunday, let close folks know the night before, and enjoy quiet focus.' },
  { id: 'sq7', number: 7, title: 'Write down your biggest fears—and face one', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'List 3 fears in your Journal tonight, pick the smallest actionable one, and do it.' },
  { id: 'sq8', number: 8, title: 'Keep your phone off for an entire day', category: 'discipline', estCost: 0, timing: 'weekend', tip: 'Do on a Sunday after gym/walk; read, cook, and walk without notifications.' },
  { id: 'sq9', number: 9, title: 'Sit in complete silence for 30 minutes', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'Zero music, zero phone, just sit or breathe for 30 min before bed or after waking.' },
  { id: 'sq10', number: 10, title: 'Write honestly about your mistakes and their lessons', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'Use the Journal tab — zero blame, just what happened and what changes next.' },
  { id: 'sq11', number: 11, title: 'Wake up at 5 AM for 30 days', category: 'discipline', estCost: 0, timing: '30-day', tip: 'Track your 30-day streak here or send "5am" to Moira each morning.' },
  { id: 'sq12', number: 12, title: 'Train alone consistently', category: 'discipline', estCost: 0, timing: 'anytime', tip: 'Hit your 6-day gym split solo for 2+ straight weeks without skipping.' },
  { id: 'sq13', number: 13, title: 'Challenge yourself with a solo run, hike, or long walk', category: 'adventure', estCost: 100, timing: 'weekend', tip: 'Cubbon Park 10 km loop (₹0) or Turahalli / Nandi hike via bus (~₹100).' },
  { id: 'sq14', number: 14, title: 'Cook every meal yourself for one day', category: 'discipline', estCost: 120, timing: 'weekend', tip: 'Egg Boiler + Kettle + Pan day using your weekly grocery stock—saves money too.' },
  { id: 'sq15', number: 15, title: 'Finish a book somewhere quiet', category: 'solo-life', estCost: 0, timing: 'weekend', tip: 'Grab a book or PDF and sit at Cubbon Park, Lalbagh, or State Central Library (₹0).' },
  { id: 'sq16', number: 16, title: 'Write down what you want your life to stand for', category: 'reflection', estCost: 0, timing: 'anytime', tip: '3–5 non-negotiable values and principles in your Journal.' },
  { id: 'sq17', number: 17, title: 'Identify the habits keeping you stuck', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'Write the top 3 time/money leaks and one concrete replacement for each.' },
  { id: 'sq18', number: 18, title: 'Spend an entire day alone in nature', category: 'adventure', estCost: 150, timing: 'weekend', tip: 'Lalbagh / Bannerghatta / Nandi foothills via BMTC bus + home-packed eggs & bananas.' },
  { id: 'sq19', number: 19, title: 'Take a long drive without a destination', category: 'adventure', estCost: 500, timing: 'weekend', tip: 'Save for when Lifestyle Flex has ₹500+ spare (fuel/rental/metro-hop explore).' },
  { id: 'sq20', number: 20, title: 'Ask yourself uncomfortable questions about your future', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'Where will I be in 3 years if nothing changes? Write the honest answer.' },
  { id: 'sq21', number: 21, title: 'Start a conversation with someone you don’t know', category: 'social', estCost: 0, timing: 'anytime', tip: 'Say hi to someone at the gym, tea stall, or meetup—zero cost, high confidence.' },
  { id: 'sq22', number: 22, title: 'Go somewhere that makes you feel slightly out of place', category: 'social', estCost: 0, timing: 'weekend', tip: 'Art gallery, Toastmasters guest visit, dance/improv jam, or upscale bookstore (₹0).' },
  { id: 'sq23', number: 23, title: 'Learn a new hobby on your own', category: 'discipline', estCost: 0, timing: 'anytime', tip: 'Pick a zero-cost skill (sketching, chess, guitar/coding/calisthenics) and log 3 sessions.' },
  { id: 'sq24', number: 24, title: 'Attend a networking event alone', category: 'social', estCost: 0, timing: 'weekend', tip: 'Free Bengaluru developer/startup meetup—introduce yourself to 3 people.' },
  { id: 'sq25', number: 25, title: 'Join a class where you’re completely inexperienced', category: 'social', estCost: 200, timing: 'weekend', tip: 'Free or ~₹200 drop-in trial class (yoga, boxing, pottery, salsa, Toastmasters).' },
  { id: 'sq26', number: 26, title: 'Write down the life you truly want—without being realistic', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'No censoring: dream career, body, travel, freedom—then reverse-engineer step 1.' },
  { id: 'sq27', number: 27, title: 'Reflect on how your childhood shaped who you are', category: 'reflection', estCost: 0, timing: 'anytime', tip: '20 minutes of quiet journaling—what patterns still run your choices today?' },
  { id: 'sq28', number: 28, title: 'Build your own five-year plan', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'Map health, debt-free date, savings, skills, and career milestones year by year.' },
  { id: 'sq29', number: 29, title: 'Spend one day without entertainment', category: 'discipline', estCost: 0, timing: 'weekend', tip: 'No Reels, YouTube, Netflix, or gaming for 24 hours—notice how much gets done.' },
  { id: 'sq30', number: 30, title: 'Sit alone and ask: “Am I becoming someone I’m proud of?”', category: 'reflection', estCost: 0, timing: 'anytime', tip: 'End-of-month check-in; best saved after knocking out several quests above.' },
]

export interface QuestBudgetStatus {
  tier: QuestBudgetTier
  fitsNow: boolean
  reason: string
  /** Available discretionary outing budget right now. */
  available: number
}

/** Discretionary room that won't touch rent, bills, debt, savings, or groceries. */
export function availableQuestBudget(fv: FinanceView): number {
  if (fv.pending) return 0
  return Math.max(0, Math.floor(Math.min(fv.lifestyle.left, fv.weekLeft, fv.remaining)))
}

export function evaluateQuestBudget(q: SideQuestDef, fv: FinanceView): QuestBudgetStatus {
  const available = availableQuestBudget(fv)
  if (q.estCost === 0) {
    return { tier: 'free', fitsNow: true, reason: '₹0 · Free anytime', available }
  }
  if (fv.pending) {
    return { tier: 'save', fitsNow: false, reason: `Needs ~₹${q.estCost} · wait for salary`, available: 0 }
  }
  if (available >= q.estCost) {
    return { tier: 'low', fitsNow: true, reason: `~₹${q.estCost} · Fits Weekend Fund`, available }
  }
  return {
    tier: 'save',
    fitsNow: false,
    reason: `Needs ~₹${q.estCost} (₹${available} flex left)`,
    available,
  }
}

export function isQuestDone(progress: SideQuestProgress | undefined): boolean {
  return Boolean(progress?.done)
}

export function questStats(state: AppState, today: ISODate) {
  const fv = computeFinance(state, today)
  const map = state.sideQuests ?? {}
  const doneCount = SIDE_QUESTS.filter((q) => isQuestDone(map[q.id])).length
  const freeRemaining = SIDE_QUESTS.filter((q) => !isQuestDone(map[q.id]) && q.estCost === 0).length
  const affordableNow = SIDE_QUESTS.filter((q) => !isQuestDone(map[q.id]) && evaluateQuestBudget(q, fv).fitsNow)
  return {
    total: SIDE_QUESTS.length,
    doneCount,
    leftCount: SIDE_QUESTS.length - doneCount,
    freeRemaining,
    affordableCount: affordableNow.length,
    availableBudget: availableQuestBudget(fv),
    fv,
  }
}

/**
 * Pick the smartest next Side Quest for `today` given the user's real budget:
 * - On weekdays or when money is tight, prioritize ₹0 quests (excluding #30 until later).
 * - On weekends when Lifestyle Flex has room, mix in affordable outings (movie, café, solo meal, nature).
 */
export function pickRecommendedQuest(
  state: AppState,
  today: ISODate,
  isWeekend = false,
): { quest: SideQuestDef; budget: QuestBudgetStatus } | null {
  const fv = computeFinance(state, today)
  const map = state.sideQuests ?? {}
  const open = SIDE_QUESTS.filter((q) => !isQuestDone(map[q.id]))
  if (!open.length) return null

  const candidates = open.map((quest) => ({ quest, budget: evaluateQuestBudget(quest, fv) }))
  const fits = candidates.filter((c) => c.budget.fitsNow)
  if (!fits.length) return candidates[0]

  // Save #30 ("Am I becoming someone I'm proud of?") for near the end if other quests remain
  const pool = fits.length > 1 ? fits.filter((c) => c.quest.id !== 'sq30') : fits

  if (isWeekend) {
    const paidOuting = pool.find((c) => c.quest.estCost > 0 && c.quest.timing === 'weekend')
    if (paidOuting) return paidOuting
    const freeWeekend = pool.find((c) => c.quest.timing === 'weekend')
    if (freeWeekend) return freeWeekend
  }

  // Deterministic daily rotation among free / anytime quests so it feels fresh without flickering
  const anytimeFree = pool.filter((c) => c.quest.estCost === 0)
  if (anytimeFree.length) {
    const dayNum = Number(today.replace(/-/g, '')) || 1
    return anytimeFree[dayNum % anytimeFree.length]
  }
  return pool[0]
}
