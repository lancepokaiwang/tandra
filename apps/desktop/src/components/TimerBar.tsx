import { useState } from 'react'
import type { ChatState } from '../chats'
import { useTexts } from '../i18n'
import { type Schedule, useAllSchedules } from '../schedules'
import { isOver } from '../timers'
import { Icon } from './Icon'
import { describe, moment } from './SchedulesPage'

/** What will be sent to this conversation later, and how to end that. */
export function TimerBar({ chat, name }: { chat: ChatState; name: string }) {
  const t = useTexts()
  const schedules = useAllSchedules()
  const [open, setOpen] = useState(false)
  const ours = schedules?.all.filter((one) => one.chat === chat.conversation && (one.on || one.missed)) ?? []
  const own = chat.ownTimers.filter((one) => !isOver(one, new Date()))
  const count = ours.length + own.length
  if (chat.conversation === null || count === 0) return null
  const next = ours.flatMap((one) => one.next ?? []).sort()[0]
  const when = (one: Schedule) =>
    [one.rule.kind !== 'once' && describe(one.rule, t), one.next && t.nextTime(moment(one.next, t))].filter(Boolean).join(' · ')
  return (
    <div className="timers" role="group" aria-label={t.timers}>
      {count > 1 && (
        <div className="goal-bar">
          <Icon name="clock" size={14} />
          <strong>{t.timerCount(count)}</strong>
          {next && <span>{t.nextTime(moment(next, t))}</span>}
          <button aria-expanded={open} aria-label={open ? t.timersHide : t.timersShow} onClick={() => setOpen(!open)}>
            <span className="arrow">
              <Icon name="chevron" size={13} />
            </span>
          </button>
        </div>
      )}
      {(open || count === 1) && (
        <>
          {ours.map((one) => (
            <div key={one.id} className="goal-bar">
              <Icon name="clock" size={14} />
              <strong className="name" title={one.prompt}>
                {one.title}
              </strong>
              <span>{when(one)}</span>
              {one.missed && <small className="missed">{t.missedTime(moment(one.missed, t))}</small>}
              <button aria-label={t.timerCancel(one.title)} onClick={() => schedules!.remove(one.id)}>
                {t.timerCancelShort}
              </button>
            </div>
          ))}
          {own.map((one) => (
            <div key={one.id} className="goal-bar">
              <Icon name="clock" size={14} />
              <strong className="name" title={one.message}>
                {one.message}
              </strong>
              <span>{one.cron}</span>
              <small>{t.ownTimer(name)}</small>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
