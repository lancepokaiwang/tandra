import { useState } from 'react'
import { type Agent, createTask, listTasks, type Project } from '../api'
import { useLoaded } from '../hooks'
import { useTexts } from '../i18n'
import { AGENTS, ChecklistField, Dialog, Form, linesOf } from './Dialogs'

/** Lets the user write a task by hand. Without a `project`, they choose one. */
export function NewTaskDialog(props: {
  projects: Project[]
  project?: number
  onCreated: (project: number, task: number) => void
  onClose: () => void
}) {
  const t = useTexts()
  const [project, setProject] = useState(props.project ?? props.projects[0]?.id ?? 0)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [checklist, setChecklist] = useState('')
  const [assignee, setAssignee] = useState<Agent | ''>('')
  const [parent, setParent] = useState('')
  const [after, setAfter] = useState<number[]>([])
  const tasks = useLoaded(`${project}`, 0, () => listTasks(project))
  const open = tasks.value?.filter((task) => task.status !== 'done') ?? []
  const create = async () => {
    const id = await createTask(project, {
      title: title.trim(),
      description: description.trim(),
      assignee: assignee || null,
      parentId: parent ? Number(parent) : null,
      after,
      checklist: linesOf(checklist),
    })
    props.onCreated(project, id)
  }
  return (
    <Dialog form title={t.newTask} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={t.create} ready={!!title.trim() && project !== 0} onSubmit={create}>
          {props.project === undefined && (
            <label className="field">
              {t.project}
              <select
                value={project}
                onChange={(e) => {
                  setProject(Number(e.target.value))
                  // They belong to the other project.
                  setParent('')
                  setAfter([])
                }}
              >
                {props.projects.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            {t.taskTitle}
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            {t.taskText}
            <textarea rows={5} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <ChecklistField value={checklist} onChange={setChecklist} />
          <div className="fields">
            <label className="field">
              {t.taskAgent}
              <select value={assignee} onChange={(e) => setAssignee(e.target.value as Agent | '')}>
                <option value="">{t.unassigned}</option>
                {AGENTS.map((one) => (
                  <option key={one} value={one}>
                    {t.agents[one]}
                  </option>
                ))}
              </select>
            </label>
            {open.length > 0 && (
              <label className="field">
                {t.partOf}
                <select value={parent} onChange={(e) => setParent(e.target.value)}>
                  <option value="">{t.noWhole}</option>
                  {open.map((task) => (
                    <option key={task.id} value={task.id}>
                      #{task.id} {task.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {open.length > 0 && (
            <fieldset className="field earlier-tasks">
              <legend>{t.comesAfter}</legend>
              {open.map(({ id, title }) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={after.includes(id)}
                    onChange={(e) => setAfter(e.target.checked ? [...after, id] : after.filter((one) => one !== id))}
                  />
                  #{id} {title}
                </label>
              ))}
            </fieldset>
          )}
        </Form>
      )}
    </Dialog>
  )
}
