import { useEffect, useState } from 'react'
import { checkItem, type CheckItem, type Task } from '../api'
import { describeError, useTexts } from '../i18n'
import { useTaskActions } from './TaskActions'

/** What has to be true before the task is done. The agents and the user tick it off. */
export function Checklist({ task }: { task: Task }) {
  const t = useTexts()
  const { changed } = useTaskActions()
  /** What the user has just set, until the tasks are read again. */
  const [set, setSet] = useState<Record<number, boolean>>({})
  const [error, setError] = useState<unknown>()
  useEffect(() => setSet({}), [task.checklist])
  const items = task.checklist ?? []
  if (items.length === 0) return null
  const tick = async (item: CheckItem, done: boolean) => {
    setSet((all) => ({ ...all, [item.id]: done }))
    setError(undefined)
    try {
      await checkItem(task, item.id, done)
      changed(task.id)
    } catch (e) {
      setSet(({ [item.id]: _, ...rest }) => rest)
      setError(e)
    }
  }
  const isDone = (item: CheckItem) => set[item.id] ?? item.done
  return (
    <section aria-label={t.checklist}>
      <h4>
        {t.checklist}
        <small>{t.doneOf(items.filter(isDone).length, items.length)}</small>
      </h4>
      <ul className="checklist">
        {items.map((item) => (
          <li key={item.id}>
            <label>
              <input type="checkbox" checked={isDone(item)} onChange={(e) => tick(item, e.target.checked)} />
              <span>{item.text}</span>
            </label>
          </li>
        ))}
      </ul>
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
    </section>
  )
}
