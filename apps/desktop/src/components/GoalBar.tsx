import { type Chats, type ChatState, isPersistent } from '../chats'
import { useTexts } from '../i18n'
import { Icon } from './Icon'

/** What the agent works towards by itself, and how to end that. */
export function GoalBar({ chats, id, chat }: { chats: Chats; id: string; chat: ChatState }) {
  const t = useTexts()
  const { goal, resting } = chat
  if (chat.closed) return null
  const rests = () => (resting?.until ? t.restsUntil(timeOf(resting.until)) : t.rests)
  return (
    <>
      {isPersistent(chat) && (
        <div className="goal-bar" role="group" aria-label={t.persistent}>
          <span aria-hidden="true">∞</span>
          <strong>{t.persistent}</strong>
          <span role="status">{resting ? rests() : chat.busy ? t.works : t.persistentReady}</span>
          <small>{t.persistentCost}</small>
          <button onClick={() => chats.persist(id, false)}>{t.persistentEnd}</button>
        </div>
      )}
      {goal && (
        <div className="goal-bar" role="group" aria-label={t.goal}>
          <Icon name="task" size={14} />
          <strong className="name" title={goal.objective}>
            {goal.objective}
          </strong>
          <span role="status">
            {t.goalStates[goal.status]}
            {goal.seconds >= 60 && ` · ${t.minutes(Math.floor(goal.seconds / 60))}`}
          </span>
          {goal.status === 'active' && <button onClick={() => chats.goal(id, 'pause')}>{t.goalPause}</button>}
          {goal.status !== 'active' && goal.status !== 'complete' && (
            <button onClick={() => chats.goal(id, 'resume')}>{t.goalResume}</button>
          )}
          <button onClick={() => chats.goal(id, 'clear')}>{t.goalClear}</button>
        </div>
      )}
    </>
  )
}

/** With the day, if it is not today. */
function timeOf(at: number): string {
  const date = new Date(at)
  const time = { hour: 'numeric', minute: '2-digit' } as const
  if (date.toDateString() === new Date().toDateString()) return date.toLocaleTimeString([], time)
  return date.toLocaleString([], { month: 'numeric', day: 'numeric', ...time })
}
