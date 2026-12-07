import { useState } from 'react'
import { CheckCircle2, Circle, Compass, Flame, Sparkles, Sun, Wallet } from 'lucide-react'
import { Badge, Btn, Card, Chip, PageHeader, Progress, Stat, inputCls } from '../components/ui'
import { log5amWake, saveSideQuestNote, toggleSideQuest } from '../lib/actions'
import { fmtDate } from '../lib/date'
import {
  SIDE_QUESTS, evaluateQuestBudget, isQuestDone, pickRecommendedQuest, questStats,
  type QuestCategory, type SideQuestDef,
} from '../lib/quests'
import { useApp } from '../lib/store'
import { cn, fmt } from '../lib/util'

type Filter = 'all' | 'fits' | 'free' | 'save' | 'done'

const CAT_LABEL: Record<QuestCategory, string> = {
  'solo-life': 'Solo life',
  reflection: 'Reflection',
  discipline: 'Discipline',
  social: 'Social',
  adventure: 'Adventure',
}

function expenseCategoryFor(q: SideQuestDef) {
  if (q.id === 'sq2') return 'Movies/Dates'
  if (q.id === 'sq1' || q.id === 'sq3') return 'Outside Food'
  if (q.id === 'sq14') return 'Groceries'
  if (q.id === 'sq4' || q.id === 'sq18' || q.id === 'sq19') return 'Rides'
  return 'Personal'
}

export function Quests() {
  const { state, today, fv, update, toast, openExpense } = useApp()
  const [filter, setFilter] = useState<Filter>('all')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')

  const stats = questStats(state, today)
  const dayOfWeek = new Date().getDay()
  const rec = pickRecommendedQuest(state, today, dayOfWeek === 0 || dayOfWeek === 6)
  const pct = (stats.doneCount / stats.total) * 100
  const map = state.sideQuests ?? {}

  const items = SIDE_QUESTS.map((q) => {
    const prog = map[q.id]
    const done = isQuestDone(prog)
    const budget = evaluateQuestBudget(q, fv)
    return { q, prog, done, budget }
  }).filter(({ done, budget }) => {
    if (filter === 'done') return done
    if (filter === 'free') return !done && budget.tier === 'free'
    if (filter === 'fits') return !done && budget.fitsNow
    if (filter === 'save') return !done && !budget.fitsNow
    return true
  })

  const openEditor = (q: SideQuestDef) => {
    setEditingId(editingId === q.id ? null : q.id)
    setNoteDraft(map[q.id]?.note ?? '')
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="30 Side Quests"
        sub="Budget-paced solo challenges — finish all 30 without breaking your monthly pool"
        quote="Every ₹0 quest can be done this week; paid outings wait cleanly for Weekend Fund room."
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <Stat label="Progress" value={`${stats.doneCount} / ${stats.total}`} sub={`${stats.leftCount} remaining`} tone={stats.doneCount === 30 ? 'ok' : 'info'} />
          <Progress value={pct} tone={stats.doneCount === 30 ? 'ok' : 'info'} className="mt-3" />
        </Card>
        <Card>
          <Stat
            label="Outing Budget Now"
            value={fmt(stats.availableBudget)}
            sub={fv.pending ? 'Waiting for salary — stick to ₹0 quests' : 'Safe Weekend Flex available'}
            tone={stats.availableBudget > 0 ? 'ok' : 'warn'}
          />
        </Card>
        <Card>
          <Stat label="Ready Right Now" value={stats.affordableCount} sub={`${stats.freeRemaining} are ₹0 free quests`} />
        </Card>
        <Card>
          <Stat
            label="5 AM Streak (#11)"
            value={`${map.sq11?.streakDays ?? 0} / 30`}
            sub={map.sq11?.lastStreakOn === today ? 'Logged today ✅' : 'Tap +1 day when you wake at 5 AM'}
            tone={(map.sq11?.streakDays ?? 0) >= 30 ? 'ok' : 'neutral'}
          />
        </Card>
      </div>

      {rec && (
        <Card
          title="Best Next Quest for Your Budget"
          icon={<Sparkles size={16} />}
          subtitle={rec.budget.reason}
          action={
            <div className="flex gap-2">
              {rec.quest.estCost > 0 && (
                <Btn
                  size="sm"
                  variant="outline"
                  onClick={() => openExpense({ title: rec.quest.title, amount: rec.quest.estCost, category: expenseCategoryFor(rec.quest) })}
                >
                  <Wallet size={13} /> Log ~{fmt(rec.quest.estCost)}
                </Btn>
              )}
              <Btn
                size="sm"
                variant="primary"
                onClick={() => {
                  update(toggleSideQuest(rec.quest.id, today))
                  toast(`Quest #${rec.quest.number} completed!`, 'ok')
                }}
              >
                <CheckCircle2 size={14} /> Mark Done
              </Btn>
            </div>
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info">#{rec.quest.number}</Badge>
            <span className="font-medium text-slate-900">{rec.quest.title}</span>
            <Badge tone={rec.budget.tier === 'free' ? 'ok' : rec.budget.fitsNow ? 'info' : 'warn'}>
              {rec.budget.reason}
            </Badge>
          </div>
          <p className="mt-2 text-xs text-slate-600">{rec.quest.tip}</p>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Chip active={filter === 'all'} onClick={() => setFilter('all')}>All ({SIDE_QUESTS.length})</Chip>
        <Chip active={filter === 'fits'} onClick={() => setFilter('fits')}>Fits Budget Now ({stats.affordableCount})</Chip>
        <Chip active={filter === 'free'} onClick={() => setFilter('free')}>₹0 Free ({stats.freeRemaining})</Chip>
        <Chip active={filter === 'save'} onClick={() => setFilter('save')}>Save for Later</Chip>
        <Chip active={filter === 'done'} onClick={() => setFilter('done')}>Done ({stats.doneCount})</Chip>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {items.map(({ q, prog, done, budget }) => {
          const is5am = q.id === 'sq11'
          const streak = prog?.streakDays ?? 0
          const logged5amToday = prog?.lastStreakOn === today
          const isEditing = editingId === q.id

          return (
            <Card key={q.id} className={cn(done && 'border-emerald-200 bg-emerald-50/35')}>
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => {
                    update(toggleSideQuest(q.id, today))
                    toast(done ? `Re-opened #${q.number}` : `Quest #${q.number} done!`, done ? 'info' : 'ok')
                  }}
                  aria-label={`Toggle quest ${q.number}`}
                  className={cn('mt-0.5 shrink-0 transition-colors', done ? 'text-emerald-600' : 'text-slate-300 hover:text-slate-600')}
                >
                  {done ? <CheckCircle2 size={22} /> : <Circle size={22} />}
                </button>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="tnum text-xs font-semibold text-slate-400">#{q.number}</span>
                    <span className={cn('text-[15px] font-semibold leading-snug', done ? 'text-slate-500 line-through' : 'text-slate-900')}>
                      {q.title}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Badge tone="neutral">{CAT_LABEL[q.category]}</Badge>
                    <Badge tone={done ? 'ok' : budget.tier === 'free' ? 'ok' : budget.fitsNow ? 'info' : 'warn'}>
                      {done && prog?.doneOn ? `Done ${fmtDate(prog.doneOn)}` : budget.reason}
                    </Badge>
                    {q.timing === 'weekend' && !done && <Badge tone="neutral">Weekend</Badge>}
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-slate-600">{q.tip}</p>

                  {is5am && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-slate-50 px-3 py-2">
                      <Flame size={14} className="text-amber-600" />
                      <span className="tnum text-xs font-semibold text-slate-700">{streak} / 30 days</span>
                      <Progress value={(streak / 30) * 100} tone={streak >= 30 ? 'ok' : 'warn'} className="max-w-[120px]" h="h-1.5" />
                      <Btn
                        size="sm"
                        variant={logged5amToday ? 'outline' : 'primary'}
                        disabled={logged5amToday || streak >= 30}
                        onClick={() => {
                          update(log5amWake(today))
                          toast(`5 AM day ${streak + 1}/30 logged!`, 'ok')
                        }}
                      >
                        <Sun size={12} /> {logged5amToday ? 'Logged today' : '+1 Day (5 AM)'}
                      </Btn>
                    </div>
                  )}

                  {prog?.note && !isEditing && (
                    <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700">
                      “{prog.note}”
                    </div>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEditor(q)}
                      className="text-xs font-medium text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline"
                    >
                      {isEditing ? 'Close note' : prog?.note ? 'Edit reflection' : 'Add reflection'}
                    </button>
                    {!done && q.estCost > 0 && (
                      <button
                        type="button"
                        onClick={() => openExpense({ title: q.title, amount: q.estCost, category: expenseCategoryFor(q) })}
                        className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline"
                      >
                        <Compass size={11} /> Log ~{fmt(q.estCost)} expense
                      </button>
                    )}
                  </div>

                  {isEditing && (
                    <div className="mt-2 flex gap-2">
                      <input
                        className={inputCls}
                        placeholder="What happened / lesson learned?"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                      />
                      <Btn
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          update(saveSideQuestNote(q.id, noteDraft.trim()))
                          setEditingId(null)
                          toast('Reflection saved', 'ok')
                        }}
                      >
                        Save
                      </Btn>
                    </div>
                  )}
                </div>
              </div>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
