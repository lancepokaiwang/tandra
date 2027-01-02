import { useState } from 'react'
import { listToolSchedules, openLink, type Project, type Subscription } from '../api'
import { CLOUD_SCHEDULES } from '../cloud'
import { useLoaded } from '../hooks'
import { describeError, type Texts, timeAgo, useTexts } from '../i18n'
import { EVERY_DAY, nextRun, type Rule, type Schedule, type Schedules } from '../schedules'
import { ConfirmDialog, Dialog, Form } from './Dialogs'
import { Empty } from './Empty'
import { Icon } from './Icon'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

export const moment = (iso: string, t: Texts) =>
  new Date(iso).toLocaleString(t.locale, { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' })

export function describe(rule: Rule, t: Texts): string {
  if (rule.kind === 'once') return t.ruleOnce
  if (rule.kind === 'hourly') return t.ruleHourly(rule.every)
  if (rule.kind === 'minutes') return t.ruleMinutes(rule.every)
  return rule.days.length === 7 ? t.ruleDaily(rule.time) : t.ruleWeekly(rule.days.map((day) => t.weekdays[day]).join('、'), rule.time)
}

/** The simple ones in words, and the others as they are. */
function describeForeign(rule: string, t: Texts): string {
  const parts = Object.fromEntries(rule.replace(/^RRULE:/, '').split(';').map((part) => part.split('=')))
  const plain = Object.keys(parts).every((key) => key === 'FREQ' || key === 'INTERVAL')
  return plain && parts.FREQ === 'HOURLY' ? t.ruleHourly(Number(parts.INTERVAL ?? 1)) : rule
}

/** All that runs by itself: what Tandra starts, and what the tools have planned on their own. */
export function SchedulesPage(props: {
  schedules: Schedules
  projects: Project[]
  refresh: number
  onRun: (schedule: Schedule) => void
  /** Shows the conversation that it is for. */
  onOpen: (schedule: Schedule) => void
}) {
  const t = useTexts()
  const { schedules, projects } = props
  const [edited, setEdited] = useState<Schedule | 'new'>()
  const [doomed, setDoomed] = useState<Schedule>()
  const [linkError, setLinkError] = useState<unknown>()
  const foreign = useLoaded('schedules', Math.floor(props.refresh / 5), listToolSchedules)
  return (
    <section className="schedules">
      <header>
        <div>
          <h2>{t.schedules}</h2>
          <p>{t.schedulesHint}</p>
        </div>
        <button className="primary" disabled={projects.length === 0} onClick={() => setEdited('new')}>
          <Icon name="plus" size={14} />
          {t.newSchedule}
        </button>
      </header>
      {schedules.all.length === 0 && <Empty icon="clock" text={t.noSchedules} />}
      <ul>
        {schedules.all.map((one) => {
          const project = projects.find((p) => p.id === one.project)
          return (
            <li key={one.id} className={one.on ? 'schedule' : 'schedule off'}>
              <Icon name={one.tool} size={20} />
              <div>
                <strong>{one.title}</strong>
                <p>
                  {describe(one.rule, t)} · {project ? (project.general ? t.generalChats : project.name) : t.missingFolder}
                </p>
                <small>
                  {one.next && t.nextTime(moment(one.next, t))}
                  {one.last && ` · ${t.lastTime(timeAgo(one.last, t))}`}
                  {one.missed && <span className="missed"> · {t.missedTime(moment(one.missed, t))}</span>}
                </small>
              </div>
              {one.chat && (
                <button
                  className="chat-link"
                  disabled={!project?.exists}
                  aria-label={t.openItsChat(one.chatTitle ?? one.title)}
                  title={t.openItsChat(one.chatTitle ?? one.title)}
                  onClick={() => props.onOpen(one)}
                >
                  <Icon name="chat" size={14} />
                  <span>{one.chatTitle ?? t.toChat}</span>
                </button>
              )}
              <button disabled={!project?.exists} onClick={() => props.onRun(one)}>
                {t.runNow}
              </button>
              <button className="ghost" aria-label={t.editSchedule(one.title)} title={t.editSchedule(one.title)} onClick={() => setEdited(one)}>
                <Icon name="edit" size={14} />
              </button>
              <button className="ghost" aria-label={t.deleteSchedule(one.title)} title={t.deleteSchedule(one.title)} onClick={() => setDoomed(one)}>
                <Icon name="clear" size={14} />
              </button>
              <input
                className="switch"
                type="checkbox"
                aria-label={t.scheduleOn(one.title)}
                checked={one.on}
                // Nothing would be left to run.
                disabled={!one.on && nextRun(one.rule, new Date()) === null}
                onChange={(e) => schedules.save({ ...one, on: e.target.checked })}
              />
            </li>
          )
        })}
      </ul>
      <h3>{t.toolSchedules}</h3>
      <p className="hint">{t.toolSchedulesHint}</p>
      {foreign.error !== undefined && (
        <p role="alert" className="error">
          {describeError(foreign.error, t)}
        </p>
      )}
      {foreign.value?.length === 0 && <p className="empty">{t.noToolSchedules}</p>}
      <ul>
        {foreign.value?.map((one, i) => (
          <li key={i} className={one.active === false ? 'schedule off' : 'schedule'}>
            <Icon name={one.tool} size={20} />
            <div>
              <strong>{one.name}</strong>
              <p>
                {t.programs[one.tool]}
                {one.rule && ` · ${describeForeign(one.rule, t)}`}
              </p>
            </div>
            {one.active !== null && <span className="kind">{one.active ? t.scheduleActive : t.schedulePaused}</span>}
          </li>
        ))}
      </ul>
      <section aria-label={t.cloudSchedules}>
        <h3>{t.cloudSchedules}</h3>
        <p className="hint">{t.cloudSchedulesHint}</p>
        <button onClick={() => openLink(CLOUD_SCHEDULES).catch(setLinkError)}>
          <Icon name="external" size={13} />
          {t.openWeb}
        </button>
        {linkError !== undefined && (
          <p role="alert" className="error">
            {describeError(linkError, t)}
          </p>
        )}
      </section>
      {edited && (
        <ScheduleDialog
          schedule={edited === 'new' ? undefined : edited}
          projects={projects}
          onSave={schedules.save}
          onClose={() => setEdited(undefined)}
        />
      )}
      {doomed && (
        <ConfirmDialog
          title={t.deleteScheduleTitle}
          what={doomed.title}
          texts={[t.deleteScheduleText]}
          act={t.delete}
          onAct={() => schedules.remove(doomed.id)}
          onClose={() => setDoomed(undefined)}
        />
      )}
    </section>
  )
}

const MAX_HOURS = 168

/** Lets the user write what they want, and makes it a number that is allowed when they leave. */
function NumberInput(props: { min: number; max: number; value: number; onChange: (value: number) => void }) {
  const { min, max, value, onChange } = props
  const [text, setText] = useState(String(value))
  return (
    <input
      type="number"
      min={min}
      max={max}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        onChange(Number(e.target.value))
      }}
      onBlur={() => {
        const allowed = Math.min(max, Math.max(min, Math.round(value) || min))
        setText(String(allowed))
        onChange(allowed)
      }}
    />
  )
}

export function ScheduleDialog(props: {
  schedule: Schedule | undefined
  /** The conversation for a new one. */
  place?: { project: number; tool: Subscription; chat: string; chatTitle?: string }
  projects: Project[]
  onSave: (schedule: Schedule) => void
  onClose: () => void
}) {
  const t = useTexts()
  const { schedule: old, projects, place } = props
  /** It cannot move to another project or tool. */
  const chat = old?.chat ?? place?.chat
  const [title, setTitle] = useState(old?.title ?? '')
  const [prompt, setPrompt] = useState(old?.prompt ?? '')
  const [project, setProject] = useState(old?.project ?? place?.project ?? projects[0]!.id)
  const [tool, setTool] = useState<Subscription>(old?.tool ?? place?.tool ?? 'claude')
  const [kind, setKind] = useState<Rule['kind']>(old?.rule.kind ?? 'weekly')
  const [at, setAt] = useState(old?.rule.kind === 'once' ? old.rule.at : '')
  const [every, setEvery] = useState(old?.rule.kind === 'hourly' ? old.rule.every : 1)
  const [minutes, setMinutes] = useState(old?.rule.kind === 'minutes' ? old.rule.every : 30)
  const [days, setDays] = useState(old?.rule.kind === 'weekly' ? old.rule.days : EVERY_DAY)
  const [time, setTime] = useState(old?.rule.kind === 'weekly' ? old.rule.time : '09:00')
  const rule: Rule =
    kind === 'once' ? { kind, at }
    : kind === 'hourly' ? { kind, every }
    : kind === 'minutes' ? { kind, every: minutes }
    : { kind, days: days.toSorted(), time }
  const next = (kind !== 'once' || at) && (kind !== 'weekly' || time) ? nextRun(rule, new Date()) : null
  const coming = next !== null && !Number.isNaN(next.getTime())
  const same = JSON.stringify(rule) === JSON.stringify(old?.rule)
  /** Was switched off because nothing was left to run. Another time is a new start. */
  const over = !!old && !old.on && nextRun(old.rule, new Date()) === null
  const on = !old || old.on || (over && !same)
  const counts = kind === 'hourly' ? Number.isInteger(every) && every >= 1 && every <= MAX_HOURS : kind !== 'minutes' || minutes >= 5
  const ready = counts && !!title.trim() && !!prompt.trim() && (coming || (!on && same))
  const save = () =>
    props.onSave({
      id: old?.id ?? crypto.randomUUID(),
      last: old?.last ?? null,
      title: title.trim(),
      prompt: prompt.trim(),
      project,
      tool,
      ...(chat !== undefined && { chat, chatTitle: old?.chatTitle ?? place?.chatTitle }),
      rule,
      on,
      next: null,
      missed: null,
    })
  return (
    <Dialog form title={old ? t.editSchedule(old.title) : chat === undefined ? t.newSchedule : t.forThisChat} onClose={props.onClose}>
      {(close) => (
        <Form close={close} act={t.save} ready={ready} onSubmit={save}>
          <label className="field">
            {t.taskTitle}
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            {t.schedulePrompt}
            <textarea rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          {chat === undefined && <div className="fields">
            <label className="field">
              {t.scheduleTool}
              <select value={tool} onChange={(e) => setTool(e.target.value as Subscription)}>
                {TOOLS.map((one) => (
                  <option key={one} value={one}>
                    {t.programs[one]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t.schedulePlace}
              <select value={project} onChange={(e) => setProject(Number(e.target.value))}>
                {projects.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.general ? t.generalChats : one.name}
                  </option>
                ))}
              </select>
            </label>
          </div>}
          <div className="fields">
            <label className="field">
              {t.scheduleRepeat}
              <select value={kind} onChange={(e) => setKind(e.target.value as Rule['kind'])}>
                <option value="weekly">{t.repeatWeekly}</option>
                <option value="hourly">{t.repeatHourly}</option>
                <option value="minutes">{t.repeatMinutes}</option>
                <option value="once">{t.repeatOnce}</option>
              </select>
            </label>
            {kind === 'once' && (
              <label className="field">
                {t.scheduleTime}
                <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
              </label>
            )}
            {kind === 'hourly' && (
              <label className="field">
                {t.everyHours}
                <NumberInput min={1} max={MAX_HOURS} value={every} onChange={setEvery} />
              </label>
            )}
            {kind === 'minutes' && (
              <label className="field">
                {t.everyMinutes}
                <NumberInput min={5} max={1440} value={minutes} onChange={setMinutes} />
              </label>
            )}
            {kind === 'weekly' && (
              <label className="field">
                {t.scheduleTime}
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
            )}
          </div>
          {kind === 'weekly' && (
            <div className="weekdays" role="group" aria-label={t.scheduleDays}>
              {EVERY_DAY.map((day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={days.includes(day)}
                  onClick={() => setDays(days.includes(day) ? days.filter((one) => one !== day) : [...days, day])}
                >
                  {t.weekdays[day]}
                </button>
              ))}
            </div>
          )}
          <small>{next && coming ? t.nextTime(moment(next.toISOString(), t)) : t.noNextTime}</small>
        </Form>
      )}
    </Dialog>
  )
}
