import { createContext, type ReactNode, useContext, useState } from 'react'
import { deleteTask, type Task, updateTask } from '../api'
import { useTexts } from '../i18n'
import { ConfirmDialog, STATUSES, TaskDialog } from './Dialogs'
import type { MenuItem } from './Menu'

type Actions = { edit: (task: Task) => void; remove: (task: Task) => void; items: (task: Task) => MenuItem[] }

const ActionsContext = createContext<Actions>({ edit: () => {}, remove: () => {}, items: () => [] })
/** What the user can do with a task by hand. */
export const useTaskActions = () => useContext(ActionsContext)

export function TaskActionsProvider(props: {
  /** A task was changed, or deleted. */
  onChange: (deleted?: number) => void
  children: ReactNode
}) {
  const t = useTexts()
  const [asked, setAsked] = useState<{ act: 'edit' | 'delete'; task: Task }>()
  const { onChange } = props
  const edit = (task: Task) => setAsked({ act: 'edit', task })
  const remove = (task: Task) => setAsked({ act: 'delete', task })
  const items = (task: Task): MenuItem[] => [
    { label: t.editTask, icon: 'edit', run: () => edit(task) },
    ...STATUSES.filter((status) => status !== task.status).map(
      (status): MenuItem => ({
        label: t.setStatus(t.statuses[status]),
        icon: status === 'done' ? 'check' : 'task',
        run: async () => {
          await updateTask(task, { status })
          onChange()
        },
      }),
    ),
    { label: t.deleteItem, icon: 'clear', run: () => remove(task) },
  ]
  return (
    <ActionsContext value={{ edit, remove, items }}>
      {props.children}
      {asked?.act === 'edit' && (
        <TaskDialog
          task={asked.task}
          onSave={async (change) => {
            if (Object.keys(change).length > 0) await updateTask(asked.task, change)
            onChange()
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
      {asked?.act === 'delete' && (
        <ConfirmDialog
          title={t.deleteTaskTitle}
          what={`#${asked.task.id} ${asked.task.title}`}
          texts={[t.deleteTaskText]}
          act={t.delete}
          onAct={async () => {
            await deleteTask(asked.task)
            onChange(asked.task.id)
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
    </ActionsContext>
  )
}
