import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { type Agent, chooseFolder, listTasks, type Project, type Subscription, type Task, type TaskChange } from '../api'
import { useLoaded } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { isBelow, isLater } from '../tasks'
import { Icon } from './Icon'
import { IconDesigner, LivingIcon } from './IconDesigner'

type Close = () => void

/** One that asks for something does not close by a click next to it, which could lose what was written. */
export function Dialog(props: { title: string; form?: boolean; /** Shows only its content, which has a look of its own. */ look?: string; /** It cannot be closed now. */ busy?: boolean; onClose: Close; children: (close: Close) => ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  // The browser gives the focus back only when the dialog itself closes.
  const close = () => dialog.current?.close()
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog
      ref={dialog}
      className={props.look ? `settings ${props.look}` : props.form ? 'settings confirm asking' : 'settings confirm'}
      aria-labelledby={props.look ? undefined : id}
      aria-label={props.look ? props.title : undefined}
      onClose={props.onClose}
      onCancel={(e) => props.busy && e.preventDefault()}
      onClick={(e) => !props.form && !props.busy && e.target === e.currentTarget && close()}
    >
      {props.look ? (
        props.children(close)
      ) : (
        <div className="settings-body">
          <h2 id={id}>{props.title}</h2>
          {props.children(close)}
        </div>
      )}
    </dialog>
  )
}

/** Runs something that can fail, and closes only if it did not. */
export function useAttempt() {
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const attempt = async (act: () => unknown, close: Close) => {
    setBusy(true)
    setError(undefined)
    try {
      if ((await act()) === false) setBusy(false)
      else close()
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }
  const t = useTexts()
  const problem = error !== undefined && (
    <p role="alert" className="error">
      {describeError(error, t)}
    </p>
  )
  return { attempt, busy, problem }
}

/** Asks before something is gone. */
export function ConfirmDialog(props: {
  title: string
  what?: ReactNode
  texts: string[]
  act: string
  onAct: () => unknown
  onClose: Close
}) {
  const t = useTexts()
  const { attempt, busy, problem } = useAttempt()
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      {(close) => (
        <div>
          {props.what && <p className="what-goes">{props.what}</p>}
          {props.texts.map((text) => (
            <p key={text}>{text}</p>
          ))}
          {problem}
          <footer>
            <button autoFocus onClick={close}>
              {t.cancel}
            </button>
            <button className="danger" disabled={busy} onClick={() => attempt(props.onAct, close)}>
              {props.act}
            </button>
          </footer>
        </div>
      )}
    </Dialog>
  )
}

/** Fields with one button to send them. */
export function Form(props: {
  close: Close
  act: string
  ready: boolean
  /** With `false` as the answer, the dialog stays. */
  onSubmit: () => unknown
  children: ReactNode
}) {
  const t = useTexts()
  const { attempt, busy, problem } = useAttempt()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (props.ready && !busy) attempt(props.onSubmit, props.close)
  }
  return (
    <form onSubmit={submit}>
      {props.children}
      {problem}
      <footer>
        <button type="button" onClick={props.close}>
          {t.cancel}
        </button>
        <button className="primary" type="submit" disabled={!props.ready || busy}>
          {props.act}
        </button>
      </footer>
    </form>
  )
}

export function RenameDialog(props: { project: Project; onRename: (name: string) => unknown; onClose: Close }) {
  const t = useTexts()
  const [name, setName] = useState(props.project.name)
  return (
    <Dialog form title={t.renameProject} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={t.save} ready={!!name.trim()} onSubmit={() => props.onRename(name.trim())}>
          <label className="field">
            {t.projectName}
            <input autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
            <small>{t.renameHint}</small>
          </label>
        </Form>
      )}
    </Dialog>
  )
}

export function FolderDialog(props: { title: string; name?: string; act: string; onName: (name: string) => unknown; onClose: Close }) {
  const t = useTexts()
  const [name, setName] = useState(props.name ?? '')
  return (
    <Dialog form title={props.title} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={props.act} ready={!!name.trim()} onSubmit={() => props.onName(name.trim())}>
          <label className="field">
            {t.folderName}
            <input autoFocus maxLength={60} value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
            <small>{t.folderHint}</small>
          </label>
        </Form>
      )}
    </Dialog>
  )
}

/** An empty name gives the title of the tool back. */
export function RenameChatDialog(props: { name: string; onRename: (name: string) => unknown; onClose: Close }) {
  const t = useTexts()
  const [name, setName] = useState(props.name)
  return (
    <Dialog form title={t.renameChatTitle} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={t.save} ready onSubmit={() => props.onRename(name.trim())}>
          <label className="field">
            {t.chatName}
            <input autoFocus maxLength={200} value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
            <small>{t.renameChatHint}</small>
          </label>
        </Form>
      )}
    </Dialog>
  )
}

/** Those that can chat and draw. */
export const AIS: Subscription[] = ['claude', 'codex', 'antigravity']
export const AGENTS: Agent[] = ['claude-code', 'codex', 'antigravity']
export const STATUSES: Task['status'][] = ['todo', 'in_progress', 'waiting', 'done']

/** One item per line, without empty lines. */
export const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean)

export function ChecklistField(props: { value: string; onChange: (value: string) => void }) {
  const t = useTexts()
  return (
    <label className="field">
      {t.checklist}
      <textarea rows={3} value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      <small>{t.checklistHint}</small>
    </label>
  )
}

/** The bigger task, or 0. */
export function ParentField(props: { tasks: Task[]; value: number; onChange: (parent: number) => void }) {
  const t = useTexts()
  if (props.tasks.length === 0) return null
  return (
    <label className="field">
      {t.partOf}
      <select value={props.value || ''} onChange={(e) => props.onChange(Number(e.target.value))}>
        <option value="">{t.noWhole}</option>
        {props.tasks.map((task) => (
          <option key={task.id} value={task.id}>
            #{task.id} {task.title}
          </option>
        ))}
      </select>
    </label>
  )
}

export function EarlierField(props: { tasks: Task[]; value: number[]; onChange: (after: number[]) => void }) {
  const t = useTexts()
  const { value } = props
  if (props.tasks.length === 0) return null
  return (
    <fieldset className="field earlier-tasks">
      <legend>{t.comesAfter}</legend>
      {props.tasks.map(({ id, title }) => (
        <label key={id}>
          <input
            type="checkbox"
            checked={value.includes(id)}
            onChange={(e) => props.onChange(e.target.checked ? [...value, id] : value.filter((one) => one !== id))}
          />
          #{id} {title}
        </label>
      ))}
    </fieldset>
  )
}

const inOrder = (ids: number[]) => ids.toSorted((a, b) => a - b)

export function TaskDialog(props: { task: Task; onSave: (change: TaskChange) => unknown; onClose: Close }) {
  const t = useTexts()
  const { task } = props
  const [title, setTitle] = useState(task.title)
  const [description, setDescription] = useState(task.description)
  const [status, setStatus] = useState(task.status)
  const [assignee, setAssignee] = useState(task.assignee)
  const [before] = useState(() => (task.checklist ?? []).map((item) => item.text).join('\n'))
  const [checklist, setChecklist] = useState(before)
  const [parent, setParent] = useState(task.parent_id ?? 0)
  const [after, setAfter] = useState(task.after ?? [])
  const loaded = useLoaded(`${task.project_id}`, 0, () => listTasks(task.project_id))
  const all = loaded.value ?? []
  // One that is done is only there if it was chosen before.
  const wholes = all.filter((one) => (one.status !== 'done' || one.id === task.parent_id) && !isBelow(one, task, all))
  const earlier = all.filter((one) => (one.status !== 'done' || task.after?.includes(one.id)) && !isLater(one, task, all))
  const order = inOrder(after)
  // Only what the user has changed, because an agent may have changed the rest.
  const change = (): TaskChange => ({
    ...(title.trim() !== task.title && { title: title.trim() }),
    ...(description !== task.description && { description }),
    ...(status !== task.status && { status }),
    ...(assignee !== task.assignee && { assignee }),
    ...(linesOf(checklist).join('\n') !== before && { checklist: linesOf(checklist), checklistBefore: linesOf(before) }),
    ...(parent !== (task.parent_id ?? 0) && { parentId: parent }),
    ...(order.join() !== inOrder(task.after ?? []).join() && { after: order }),
  })
  return (
    <Dialog form title={t.editTaskTitle} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={t.save} ready={!!title.trim()} onSubmit={() => props.onSave(change())}>
          <label className="field">
            {t.taskTitle}
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            {t.taskText}
            <textarea rows={8} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <ChecklistField value={checklist} onChange={setChecklist} />
          <div className="fields">
            <label className="field">
              {t.taskStatus}
              <select value={status} onChange={(e) => setStatus(e.target.value as Task['status'])}>
                {STATUSES.map((one) => (
                  <option key={one} value={one}>
                    {t.statuses[one]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t.taskAgent}
              <select value={assignee ?? ''} onChange={(e) => setAssignee((e.target.value || null) as Agent | null)}>
                <option value="">{t.unassigned}</option>
                {AGENTS.map((one) => (
                  <option key={one} value={one}>
                    {t.agents[one]}
                  </option>
                ))}
              </select>
            </label>
            <ParentField tasks={wholes} value={parent} onChange={setParent} />
          </div>
          <EarlierField tasks={earlier} value={after} onChange={setAfter} />
          {loaded.error !== undefined && (
            <p role="alert" className="error">
              {describeError(loaded.error, t)}
            </p>
          )}
        </Form>
      )}
    </Dialog>
  )
}

/** Whoever reads the task later has to know why. */
export function PauseDialog(props: { task: Task; onPause: (reason: string) => unknown; onClose: Close }) {
  const t = useTexts()
  const [reason, setReason] = useState('')
  return (
    <Dialog form title={t.pauseTitle} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={t.pause} ready={!!reason.trim()} onSubmit={() => props.onPause(reason.trim())}>
          <p className="what-goes">
            #{props.task.id} {props.task.title}
          </p>
          <label className="field">
            {t.reason}
            <input autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <p>{t.pauseHint}</p>
        </Form>
      )}
    </Dialog>
  )
}

export type NewProject = { parent: string; name: string; purpose: string; git: boolean; agent: Subscription | null; /** An SVG document. */ icon?: string }

export function NewProjectDialog(props: {
  /** Where the last project is. */
  parent: string
  onCreate: (project: NewProject) => unknown
  onClose: Close
}) {
  const t = useTexts()
  const [parent, setParent] = useState(props.parent)
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [git, setGit] = useState(true)
  const [agent, setAgent] = useState<Subscription | ''>('claude')
  const [icon, setIcon] = useState<string>()
  const [designing, setDesigning] = useState(false)
  const separator = parent.includes('\\') ? '\\' : '/'
  const path = `${parent.replace(/[\\/]$/, '')}${separator}${name.trim()}`
  return (
    <>
      <Dialog form title={t.newProject} onClose={props.onClose}>
        {(close) => (
          <Form
            close={close}
            act={t.create}
            ready={!!name.trim() && !!parent}
            onSubmit={() => props.onCreate({ parent, name: name.trim(), purpose: purpose.trim(), git, agent: agent || null, icon })}
          >
            <div className="new-icon">
              <LivingIcon name={name.trim()} svg={icon} />
              <button type="button" disabled={!name.trim()} title={name.trim() ? undefined : t.designNeedsName} onClick={() => setDesigning(true)}>
                <Icon name="spark" size={14} />
                {t.designIcon}
              </button>
              {icon && (
                <button type="button" className="link" onClick={() => setIcon(undefined)}>
                  {t.letterIcon}
                </button>
              )}
            </div>
            <label className="field">
              {t.projectName}
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              {t.projectPurpose}
              <textarea rows={3} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
              <small>{t.projectPurposeHint}</small>
            </label>
            <div className="field">
              <span id="new-project-place">{t.projectPlace}</span>
              <div className="chosen" role="group" aria-labelledby="new-project-place">
                <span className="path" title={parent}>
                  {parent}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    chooseFolder().then(
                      (folder) => folder && setParent(folder),
                      () => {},
                    )
                  }
                >
                  <Icon name="folder" size={14} />
                  {t.choosePlace}
                </button>
              </div>
              {name.trim() && parent && <small>{t.createdAt(path)}</small>}
            </div>
            <label className="field">
              {t.planWith}
              <select value={agent} onChange={(e) => setAgent(e.target.value as Subscription | '')}>
                {AIS.map((tool) => (
                  <option key={tool} value={tool}>
                    {t.programs[tool]}
                  </option>
                ))}
                <option value="">{t.planAlone}</option>
              </select>
              {agent && <small>{t.planHint}</small>}
            </label>
            <div className="setting">
              <span>
                <label htmlFor="new-project-git">{t.useGit}</label>
                <small>{t.useGitHint}</small>
              </span>
              <input
                id="new-project-git"
                className="switch"
                type="checkbox"
                checked={git}
                onChange={(e) => setGit(e.target.checked)}
              />
            </div>
          </Form>
        )}
      </Dialog>
      {designing && (
        <IconDesigner name={name.trim()} purpose={purpose.trim()} onPick={setIcon} onClose={() => setDesigning(false)} />
      )}
    </>
  )
}

/** Before the tabs of chats close whose AI still does something. */
export function LeaveChatDialog(props: { count: number; onStop: () => void; onBehind: () => void; onClose: Close }) {
  const t = useTexts()
  return (
    <Dialog title={t.leaveChatTitle(props.count)} onClose={props.onClose}>
      {(close) => {
        const after = (act: () => void) => () => {
          act()
          close()
        }
        return (
          <div>
            <p>{t.leaveChatText}</p>
            <footer>
              <button onClick={close}>{t.cancel}</button>
              <button className="danger" onClick={after(props.onStop)}>
                {t.stopAndClose}
              </button>
              <button className="primary" autoFocus onClick={after(props.onBehind)}>
                {t.goOnBehind}
              </button>
            </footer>
          </div>
        )
      }}
    </Dialog>
  )
}

/** Before a tab with changes closes. `onSave` says whether the file is saved. */
export function UnsavedDialog(props: {
  name: string
  onSave: () => Promise<boolean>
  onLeave: () => void
  onClose: Close
}) {
  const t = useTexts()
  return (
    <Dialog title={t.unsavedTitle} onClose={props.onClose}>
      {(close) => (
        <div>
          <p>{t.unsavedText(props.name)}</p>
          <footer>
            <button onClick={close}>{t.cancel}</button>
            <button
              onClick={() => {
                props.onLeave()
                close()
              }}
            >
              {t.dontSave}
            </button>
            <button
              className="primary"
              autoFocus
              onClick={async () => {
                // If it fails, the open file says why.
                if (await props.onSave()) props.onLeave()
                close()
              }}
            >
              {t.save}
            </button>
          </footer>
        </div>
      )}
    </Dialog>
  )
}
