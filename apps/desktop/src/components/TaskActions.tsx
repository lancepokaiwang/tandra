import { createContext, type ReactNode, useContext, useState } from 'react'
import { deleteTask, type Project, type Task, updateTask } from '../api'
import { useTexts } from '../i18n'
import { ConfirmDialog, STATUSES, TaskDialog } from './Dialogs'
import type { MenuItem } from './Menu'
import { NewTaskDialog } from './NewTask'

/** Without a project, the user chooses one. `then` gets the number of the new task. */
type Add = (project?: number, then?: (id: number) => void) => void
type Actions = { add: Add; edit: (task: Task) => void; remove: (task: Task) => void; items: (task: Task) => MenuItem[] }

const ActionsContext = createContext<Actions>({ add: () => {}, edit: () => {}, remove: () => {}, items: () => [] })
/** What the user can do with a task by hand. */
export const useTaskActions = () => useContext(ActionsContext)

export function TaskActionsProvider(props: {
  /** Where a new task can belong. */
  projects: Project[]
  /** A task was changed, deleted or made. */
  onChange: (id: number, deleted?: boolean) => void
  children: ReactNode
}) {
  const t = useTexts()
  const [asked, setAsked] = useState<{ act: 'edit' | 'delete'; task: Task }>()
  const [adding, setAdding] = useState<{ project?: number; then?: (id: number) => void }>()
  const { onChange } = props
  const add: Add = (project, then) => setAdding({ project, then })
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
          onChange(task.id)
        },
      }),
    ),
    { label: t.deleteItem, icon: 'clear', run: () => remove(task) },
  ]
  return (
    <ActionsContext value={{ add, edit, remove, items }}>
      {props.children}
      {asked?.act === 'edit' && (
        <TaskDialog
          task={asked.task}
          onSave={async (change) => {
            if (Object.keys(change).length > 0) await updateTask(asked.task, change)
            onChange(asked.task.id)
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
            onChange(asked.task.id, true)
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
      {adding && (
        <NewTaskDialog
          projects={props.projects}
          project={adding.project}
          onCreated={(_, id) => {
            onChange(id)
            adding.then?.(id)
          }}
          onClose={() => setAdding(undefined)}
        />
      )}
    </ActionsContext>
  )
}
