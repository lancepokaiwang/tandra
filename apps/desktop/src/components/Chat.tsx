import {
  type MouseEvent,
  memo,
  type ReactNode,
  type SyntheticEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { type Answer, type Ask, type Plan, type Project, type Subscription, type Task } from '../api'
import { split } from '../attachments'
import { canPersist, type Chats, type ChatState, type From, type Helper, isPersistent, type Item, isWorking, needsUser, type Offer, PERSISTENT, START, titleOf } from '../chats'
import { describeError, useTexts } from '../i18n'
import { fromPlan, useAllSchedules } from '../schedules'
import { beginOf, groupSteps } from '../steps'
import { spoken, timerIn } from '../timers'
import { Attachments } from './Attachments'
import { AsideCard, Capacity, MadePicture, RestartDialog, ServerStatus, TodoBar } from './ChatExtras'
import { Composer } from './Composer'
import { Activity, HelperBar } from './Helpers'
import { CopyButton } from './CopyButton'
import { GoalBar } from './GoalBar'
import { Icon } from './Icon'
import { useMenu } from './Menu'
import { useNamedFile } from '../named'
import { MarkdownPage } from './Preview'
import { describe, moment, ScheduleDialog } from './SchedulesPage'
import { TimerBar } from './TimerBar'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

/** Antigravity ends a goal with this, for programs and not for people. */
const REACHED = /\s*<!-- GOAL_COMPLETE -->\s*$/

/** Older ones are drawn when they are asked for. */
const STEP = 100
/** How long the page can glide on after the user has touched it. */
const SCROLL_MS = 600

/** Tandra ended the chat with its run. A sign-in would not change that. */
const endedByDispatch = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && String(error.code).startsWith('dispatch_')

/** `before` is the last thing that stays, or `null` if nothing does. */
export type Restart = { before: string | null; draft: string; files: string[]; hint?: string }

/** The lists are read every second, and a long chat is not drawn again for that. */
export const ChatView = memo(function ChatView(props: {
  project: Project
  chats: Chats
  /** Names the chat in `chats`. */
  id: string
  tool: Subscription
  resume: string | null
  /** What a new one begins with. */
  from?: From
  mode?: string
  visible: boolean
  /** Did not come from the user, so it does not take the focus when it opens. */
  quiet?: boolean
  onOpenFile: (path: string) => void
  /** Something was written, so the tab must not make room for another one. */
  onUse: () => void
  /** Another agent should go on. */
  onPassOn: (to: Subscription) => void
  /** The handoff that is meant, or none. */
  onChoose: (task?: Task) => void
  /** Begins another chat with all before a message, which comes back to the draft. */
  onRestart: (start: Restart) => void
}) {
  const { chats, id, tool, resume } = props
  /** The agent works in the folder. Writing a draft goes on without it. */
  const missing = !props.project.exists
  const t = useTexts()
  const openMenu = useMenu()
  const chat = useSyncExternalStore(chats.subscribe, () => chats.state(id)) ?? START
  const [count, setCount] = useState(STEP)
  const [looksAt, setLooksAt] = useState<string | null>(null)
  const lastTop = useRef(0)
  /** Whether the end is in sight, which then stays in sight. */
  const atEnd = useRef(true)
  const [away, setAway] = useState(false)
  /** Where the list begins while the user reads, so that new messages take nothing away. */
  const [begin, setBegin] = useState<number | null>(null)
  const pin = (end: boolean) => {
    atEnd.current = end
    setBegin(end ? null : Math.max(0, items.length - count))
    setAway(!end)
  }
  /** Until when a scroll can come from the user. */
  const byUser = useRef(0)
  const helper = chat.helpers.find((one) => one.id === looksAt)
  const show = useCallback((next: string | null) => {
    atEnd.current = true
    setAway(false)
    setBegin(null)
    setCount(STEP)
    setLooksAt(next)
  }, [])
  const items = helper ? helper.inside.items : chat.items
  /** The steps that the user has opened. They stay open when they are put together. */
  const [unfolded] = useState(() => new Set<string>())
  const list = useRef<HTMLDivElement>(null)
  const flow = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  const { from, mode } = props
  useEffect(() => chats.open(id, tool, resume, mode, from), [chats, id, tool, resume])
  const quiet = useRef(props.quiet)
  useEffect(() => {
    if (props.visible && !resume && !quiet.current) input.current?.focus()
    quiet.current = false
  }, [props.visible, resume])
  const toEnd = () => {
    list.current!.scrollTop = list.current!.scrollHeight
    lastTop.current = list.current!.scrollTop
  }
  // Also when a text gets its final height later, or the panel its size.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (atEnd.current) toEnd()
    })
    observer.observe(list.current!)
    observer.observe(flow.current!)
    return () => observer.disconnect()
  }, [])
  // The scroll bar can be let go of anywhere.
  useEffect(() => {
    const release = () => {
      if (byUser.current === Infinity) byUser.current = Date.now() + SCROLL_MS
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [])
  const touched = () => {
    byUser.current = Date.now() + SCROLL_MS
  }

  const report = useCallback((error: unknown) => chats.report(id, error), [chats, id])
  const openNamed = useNamedFile(props.project, tool, chat, props.onOpenFile, report)
  const [restarting, setRestarting] = useState<string>()
  /** The files that the agent has changed since the message that the user takes back. */
  const [changed, setChanged] = useState<{ start: Restart; restore: string; files: string[] }>()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])
  const mayRestart = !helper && !missing && !isWorking(chat) && restarting === undefined
  const restart = async (item: Item) => {
    const anchor = chat.anchors[item.id]
    if (!anchor || item.kind !== 'text') return
    const { text, files } = split(spoken(item.text))
    const start: Restart = { before: anchor.before, draft: text, files }
    const { restore } = anchor
    if (restore === null || chat.closed) return props.onRestart(start)
    setRestarting(item.id)
    const all = await chats.restore(id, restore, true)
    // The chat, or this view of it, is closed.
    if (!mounted.current) return
    setRestarting(undefined)
    if (!all) return
    if (all.files.length > 0) setChanged({ start, restore, files: all.files })
    else props.onRestart(all.error === null ? start : { ...start, hint: t.restoreNone })
  }
  const why = (error: unknown) => t.restoreFailed(typeof error === 'string' ? error : error === null ? '' : describeError(error, t))
  /** Gives the reason if it did not work. The user has to know of all files that change. */
  const bringBack = async ({ start, restore, files }: NonNullable<typeof changed>) => {
    const now = await chats.restore(id, restore, true)
    if (!now || now.error !== null) return why(now?.error ?? null)
    if (now.files.length !== files.length || now.files.some((file) => !files.includes(file))) {
      setChanged({ start, restore, files: now.files })
      return t.restoreChanged
    }
    const all = await chats.restore(id, restore, false)
    return all?.done ? null : why(all?.error ?? null)
  }
  /** For the messages, which are not drawn again for each new one. */
  const latest = useRef(restart)
  latest.current = restart
  const restartFrom = useCallback((item: Item) => void latest.current(item), [])
  const last = Math.max(0, items.length - count)
  const cut = begin === null ? last : Math.min(begin, last)
  const hidden = helper?.kind === 'task' ? cut : beginOf(items, chat.helpers, cut)
  const visible = items.slice(hidden)
  // The output of a task is one step, which is all there is to see.
  const parts = helper?.kind === 'task' ? visible : groupSteps(visible, chat.helpers)
  /** The question that was answered from here, until it is gone. */
  const replied = useRef<string>(undefined)
  const reply = async (ask: string, answer: Answer) => {
    if (list.current?.contains(document.activeElement)) replied.current = ask
    const arrived = await chats.answer(id, ask, answer)
    if (!arrived && replied.current === ask) {
      replied.current = undefined
      focusLost(ask)
    }
    return arrived
  }
  /** A button that is off or gone loses the focus, and the keys would do nothing. */
  const focusLost = (ask?: string) => {
    const now = document.activeElement as HTMLButtonElement | null
    if (!props.visible || (now && now !== document.body && !now.disabled)) return
    const all = [...(flow.current?.querySelectorAll<HTMLElement>('[data-ask]') ?? [])]
    // The question as a whole, because a second Enter must not answer it.
    const next = ask === undefined ? all[0] : all.find((one) => one.dataset.ask === ask)
    if (next) next.focus()
    else input.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (replied.current === undefined || chat.asks.some((ask) => ask.id === replied.current)) return
    replied.current = undefined
    focusLost()
  }, [chat.asks])
  const name = t.programs[tool]
  const schedules = useAllSchedules()
  const [scheduling, setScheduling] = useState(false)
  const plan = () => {
    if (chat.conversation === null) return chats.report(id, { code: 'schedule_early', detail: '' })
    chats.write(id, '')
    setScheduling(true)
  }
  return (
    <div className={`chat ${tool} ${isWorking(chat) ? 'at-work' : ''}`}>
      {helper && <HelperBar
          chats={chats}
          id={id}
          helper={helper}
          visible={props.visible}
          onBack={() => {
            show(null)
            list.current?.focus()
          }}
        />}
      <div
        className="messages"
        ref={list}
        role="log"
        // Word by word, it would never end. `ChatNews` says what counts.
        aria-live="off"
        aria-label={t.chatWith(name)}
        tabIndex={0}
        onScroll={({ currentTarget: e }) => {
          const near = e.scrollHeight - e.scrollTop - e.clientHeight < 40
          const up = e.scrollTop < lastTop.current
          lastTop.current = e.scrollTop
          // Text that arrives, changes its height or is hidden for a while also
          // moves the end away. Only the user goes up.
          if (up && Date.now() < byUser.current) {
            if (atEnd.current) pin(false)
          } else if (near) {
            if (!atEnd.current) pin(true)
          } else if (atEnd.current) toEnd()
        }}
        onWheel={touched}
        onTouchMove={touched}
        onKeyDown={touched}
        onPointerDown={() => (byUser.current = Infinity)}
      >
        <div className="flow" ref={flow}>
          {hidden > 0 && (
            <button className="earlier" onClick={() => {
              // The list can begin earlier than the count says.
              setCount(items.length - hidden + STEP)
              if (begin !== null) setBegin(Math.max(0, hidden - STEP))
            }}>
              {t.showEarlier(hidden)}
            </button>
          )}
          {helper && items.length === 0 && <p className="empty">{t.helperEmpty}</p>}
          {!helper && items.length === 0 && !chat.closed && chat.error === undefined && (
            <div className="blank">
              <Icon name={tool} size={36} />
              <p>{chat.ready ? t.chatStart(name) : t.chatOpening(name)}</p>
            </div>
          )}
          {parts.map((part) => {
            const one = (item: Item) => <Message
              key={item.id}
              item={item}
              project={props.project}
              onOpenFile={props.onOpenFile}
              onOpenNamed={openNamed}
              onError={report}
              helper={chat.helpers.find((one) => one.tool === item.id && one !== helper)?.id}
              onLook={show}
              open={helper?.kind === 'task'}
              unfolded={unfolded}
              onRestart={mayRestart && chat.anchors[item.id] ? restartFrom : undefined}
            />
            return 'steps' in part ? <StepGroup key={part.id} steps={part.steps} unfolded={unfolded} draw={one} /> : one(part)
          })}
          {chat.asks.map((ask) => (
            <Question
              key={ask.id}
              ask={ask}
              helper={chat.helpers.find((one) => one.id === ask.helper)}
              explains={tool === 'claude'}
              onAnswer={(answer) => reply(ask.id, answer)}
            />
          ))}
          {chat.plans.length > 0 && <MayPlan chats={chats} id={id} plans={chat.plans} name={name} />}
          {chat.offer && <WhichTask offer={chat.offer} missing={missing} onChoose={props.onChoose} />}
          {chat.undelivered !== null && (
            <div className="ask" role="group" aria-label={t.undelivered}>
              <h4>{t.undelivered}</h4>
              <pre>{chat.undelivered}</pre>
              <footer>
                <button className="primary" disabled={chat.busy || chat.closed || missing} onClick={() => chats.deliver(id)}>
                  {t.deliver}
                </button>
              </footer>
            </div>
          )}
          {restarting !== undefined && (
            <p role="status" className="hint">
              {t.restarting}
            </p>
          )}
          {chat.hint !== null && (
            <p role="status" className="hint">
              {chat.hint}
            </p>
          )}
          {chat.slow !== null && (
            <div className="slow">
              <p role="status">{t.slowStart(name)}</p>
              {chat.slow && (
                <details>
                  <summary>{t.slowErrors}</summary>
                  <pre>{chat.slow}</pre>
                </details>
              )}
            </div>
          )}
          {chat.error !== undefined && (
            <p role="alert" className="error">
              {typeof chat.error === 'string' ? chat.error : describeError(chat.error, t)}
            </p>
          )}
          {(chat.closed || (chat.error !== undefined && !chat.ready)) && (
            <div className="ended">
              {!endedByDispatch(chat.error) && <p>{t.chatHelp(name)}</p>}
              <button disabled={missing} onClick={() => chats.reopen(id)}>
                <Icon name="refresh" size={14} />
                {t.chatAgain}
              </button>
            </div>
          )}
        </div>
      </div>
      {away && (
        <div className="to-end">
          <button
            aria-label={t.toEnd}
            title={t.toEnd}
            onClick={() => {
              pin(true)
              toEnd()
            }}
          >
            <Icon name="jump" />
          </button>
        </div>
      )}
      <ChatNews chat={chat} name={name} />
      <Activity chat={chat} name={name} shown={helper?.id ?? null} onShow={show} />
      <GoalBar chats={chats} id={id} chat={chat} />
      <TimerBar chat={chat} name={name} />
      <TodoBar chats={chats} id={id} chat={chat} />
      <AsideCard
        chats={chats}
        id={id}
        chat={chat}
        projectId={props.project.id}
        root={props.project.path}
        missing={missing}
        onOpen={openNamed}
      />
      <Composer
        chats={chats}
        id={id}
        chat={chat}
        project={props.project}
        name={name}
        visible={props.visible}
        input={input}
        onUse={props.onUse}
        onSent={() => show(null)}
        onSchedule={plan}
        onOpenFile={props.onOpenFile}
      />
      <div className="choices">
        {chat.settings.map(({ id: setting, kind, value, options }) => (
          <label key={setting}>
            {t.settingKinds[kind]}
            <select
              value={value}
              disabled={kind === 'effort' && isPersistent(chat)}
              onChange={(e) => chats.set(id, setting, e.target.value)}
            >
              {options.filter((option) => option.value === value || kind !== 'effort' || option.value !== PERSISTENT).map((option) => (
                <option key={option.value} value={option.value}>
                  {(kind !== 'model' && t.settingValues[option.value]) || option.name}
                </option>
              ))}
            </select>
          </label>
        ))}
        {canPersist(chat) && (
          <button
            className="persist"
            aria-pressed={isPersistent(chat)}
            title={t.persistentHint}
            disabled={chat.closed}
            onClick={() => chats.persist(id, !isPersistent(chat))}
          >
            <span aria-hidden="true">∞</span> {t.persistent}
          </button>
        )}
        <button
          aria-haspopup="menu"
          title={t.passOnHint}
          disabled={chat.busy || chat.closed || missing || chat.items.length === 0}
          onClick={(e) =>
            openMenu(
              e,
              TOOLS.map((to) => ({ label: t.programs[to], icon: to, run: () => props.onPassOn(to) })),
            )
          }
        >
          <Icon name="arrow" size={13} />
          {t.passOn}
        </button>
        <Capacity chats={chats} id={id} chat={chat} />
        <ServerStatus chats={chats} id={id} chat={chat} />
      </div>
      {changed && (
        <RestartDialog
          files={changed.files.map((file) => insideRoot(props.project.path, file))}
          working={isWorking(chat)}
          onRestore={() => bringBack(changed)}
          onRestart={() => props.onRestart(changed.start)}
          onClose={() => setChanged(undefined)}
        />
      )}
      {scheduling && schedules && chat.conversation !== null && (
        <ScheduleDialog
          schedule={undefined}
          place={{ project: props.project.id, tool, chat: chat.conversation, chatTitle: titleOf(chat) }}
          projects={[props.project]}
          onSave={schedules.save}
          onClose={() => setScheduling(false)}
        />
      )}
    </div>
  )
})

/** Says once that a turn is over or needs the user, for those who do not see it. */
function ChatNews({ chat, name }: { chat: ChatState; name: string }) {
  const t = useTexts()
  const now = needsUser(chat) ? 'waiting' : isWorking(chat) ? 'busy' : chat.failure !== undefined ? 'failed' : 'done'
  /** What was there from the start is no news. */
  const [worked, setWorked] = useState(false)
  if (now === 'busy' && !worked) setWorked(true)
  return (
    <p className="unseen" role="status" data-testid="chat-news">
      {now === 'waiting' || (worked && now !== 'busy') ? t.noticeKinds[now as 'waiting' | 'done' | 'failed'](name) : ''}
    </p>
  )
}

/** Without the folder of the project, which all have in common. */
const insideRoot = (root: string, file: string) =>
  file.toLowerCase().startsWith(root.toLowerCase()) ? file.slice(root.length).replace(/^[\\/]/, '') : file

/** Asks once. After a yes, agents plan without this. */
function MayPlan({ chats, id, plans, name }: { chats: Chats; id: string; plans: Plan[]; name: string }) {
  const t = useTexts()
  const title = t.mayPlan(name)
  const when = (plan: Plan) => {
    const rule = fromPlan(plan, { project: 0, tool: 'claude', chat: '' }, new Date())?.rule
    if (!rule) return ''
    return rule.kind === 'once' ? moment(rule.at, t) : describe(rule, t)
  }
  return (
    <div className="ask" role="group" aria-label={title}>
      <h4>{title}</h4>
      {plans.map((plan) => (
        <pre key={plan.id}>
          {when(plan)}
          {'\n'}
          {plan.message}
        </pre>
      ))}
      <p>{t.mayPlanHint}</p>
      <footer>
        <button onClick={() => chats.refusePlans(id)}>{t.mayPlanNo}</button>
        <button className="primary" onClick={() => chats.allowPlans(id)}>
          {t.mayPlanYes}
        </button>
      </footer>
    </div>
  )
}

function WhichTask(props: { offer: Offer; missing: boolean; onChoose: (task?: Task) => void }) {
  const { offer, onChoose } = props
  const t = useTexts()
  const title = t.whichTask(t.programs[offer.to])
  return (
    <div className="ask which-task" role="group" aria-label={title}>
      <h4>{title}</h4>
      <p>{t.whichTaskHint}</p>
      {offer.tasks.map((task) => (
        <button key={task.id} disabled={props.missing} onClick={() => onChoose(task)}>
          #{task.id} {task.title}
          <small>{task.latest_handoff?.next}</small>
        </button>
      ))}
      <footer>
        <button onClick={() => onChoose()}>{t.cancel}</button>
      </footer>
    </div>
  )
}

type MessageProps = {
  item: Item
  project: Project
  onOpenFile: (path: string) => void
  /** For what an agent has written, which is not always the whole path. */
  onOpenNamed: (path: string, event: MouseEvent, full: boolean) => void
  onError: (error: unknown) => void
  /** The helper that this step has started. */
  helper: string | undefined
  onLook: (helper: string) => void
  /** Shows all of a step at once. */
  open: boolean
  unfolded: Set<string>
  /** Only for a message that can be taken back now. */
  onRestart?: (item: Item) => void
}

const Message = memo((props: MessageProps) => {
  const { item, project, unfolded } = props
  const t = useTexts()
  const keep = (e: SyntheticEvent<HTMLDetailsElement>) => {
    if (e.currentTarget.open) unfolded.add(item.id)
    else unfolded.delete(item.id)
  }
  // Drawing Markdown again for each piece must not hold up the typing.
  const text = useDeferredValue(item.kind === 'text' ? item.text.replace(REACHED, '') : '')
  if (item.kind === 'tool') {
    const { helper } = props
    const step = (
      <details className={`step ${item.state}`} open={props.open || unfolded.has(item.id)} onToggle={keep}>
        <summary>
          <Icon name={item.state === 'failed' || item.state === 'stopped' ? 'close' : item.state === 'done' ? 'check' : 'code'} size={13} />
          <span className="name">{item.title}</span>
          <small>{t.toolStates[item.state]}</small>
        </summary>
        {item.title.includes('\n') && <pre>{item.title}</pre>}
        {item.detail && <Changes text={item.detail} />}
        {item.output && <pre>{item.output}</pre>}
      </details>
    )
    if (!helper) return step
    return (
      <div className="started">
        {step}
        <button onClick={() => props.onLook(helper)}>{t.helperLook}</button>
      </div>
    )
  }
  if (item.kind === 'picture') return <MadePicture path={item.path} onError={props.onError} />
  if (item.role === 'user') {
    const { text, files } = split(spoken(item.text))
    return (
      <div className="mine">
        {timerIn(item.text) && (
          <small className="timed">
            <Icon name="clock" size={12} />
            {t.timers}
          </small>
        )}
        <Attachments files={files} root={project.path} onOpen={props.onOpenFile} onError={props.onError} />
        {text && <p className="said">{text}</p>}
        <div className="own-tools">
          <CopyMessage text={text || item.text} />
          {props.onRestart && (
            <button className="copy-message restart" aria-label={t.restart} title={`${t.restart}\n${t.restartHint}`} onClick={() => props.onRestart!(item)}>
              <Icon name="back" size={13} />
            </button>
          )}
        </div>
      </div>
    )
  }
  const page = (
    <MarkdownPage
      projectId={project.id}
      missing={!project.exists}
      path=""
      root={project.path}
      text={text}
      onOpen={props.onOpenNamed}
      onError={props.onError}
    />
  )
  if (item.role === 'agent') {
    return (
      <div className="theirs">
        {page}
        <CopyMessage text={item.text} />
      </div>
    )
  }
  return (
    <details className="step" open={unfolded.has(item.id)} onToggle={keep}>
      <summary>{t.thoughts}</summary>
      {page}
    </details>
  )
})

/** What the agent does on the way. The user can look, but need not. */
function StepGroup({ steps, unfolded, draw }: { steps: Item[]; unfolded: Set<string>; draw: (item: Item) => ReactNode }) {
  const t = useTexts()
  // One of them was open before there were several.
  const [open, setOpen] = useState(() => steps.some((step) => unfolded.has(step.id)))
  const tools = steps.filter((step) => step.kind === 'tool')
  const now = tools.findLast((step) => step.state === 'running')
  const failed = tools.filter((step) => step.state === 'failed').length
  return (
    <div className="steps">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="arrow">
          <Icon name="chevron" size={13} />
        </span>
        {now ? <span className="spinner" /> : <Icon name="steps" size={13} />}
        {t.steps(steps.length)}
        {failed > 0 && <span className="warn">{t.stepsFailed(failed)}</span>}
        {now && <span className="name">{now.title.split('\n')[0]}</span>}
      </button>
      {open && <div>{steps.map(draw)}</div>}
    </div>
  )
}

function CopyMessage({ text }: { text: string }) {
  const t = useTexts()
  return <CopyButton className="copy-message" label={t.copyMessage} text={() => text} />
}

/** Lines that begin with a sign are colored, like in a diff. */
const Changes = ({ text }: { text: string }) => (
  <pre>
    {text.split('\n').map((line, i) => (
      <span key={i} className={line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : undefined}>
        {line}
        {'\n'}
      </span>
    ))}
  </pre>
)

/** `explains` says that the tool can be told why not. */
function Question(props: { ask: Ask; helper?: Helper; explains: boolean; onAnswer: (answer: Answer) => Promise<boolean> }) {
  const { ask, helper, onAnswer } = props
  const t = useTexts()
  const [chosen, setChosen] = useState<Record<string, string[]>>({})
  const [own, setOwn] = useState<Record<string, string>>({})
  const [done, setDone] = useState(false)
  /** What the user writes to a refusal. Missing until they want to. */
  const [reason, setReason] = useState<string>()
  const explain = ask.questions.length === 0 && props.explains && ask.choices.includes('deny')
  const answer = (choice: Answer['choice'], answers: Answer['answers'] = {}, reason?: string) => {
    setDone(true)
    // If it did not arrive, the user can try again.
    onAnswer({ choice, answers, ...(reason && { reason }) }).then((arrived) => arrived || setDone(false))
  }
  const answers = Object.fromEntries(
    ask.questions.map(({ id }) => {
      const text = own[id]?.trim()
      return [id, [...(chosen[id] ?? []), ...(text ? [text] : [])]]
    }),
  )
  const complete = ask.questions.every(({ id }) => answers[id]!.length > 0)
  /** With one answer, the option and the own words replace each other. */
  const write = (id: string, text: string, several: boolean) => {
    setOwn({ ...own, [id]: text })
    if (!several && text.trim()) setChosen({ ...chosen, [id]: [] })
  }
  const toggle = (id: string, option: string, several: boolean) => {
    const now = chosen[id] ?? []
    const rest = now.filter((other) => other !== option)
    const next = rest.length < now.length ? rest : several ? [...now, option] : [option]
    setChosen({ ...chosen, [id]: next })
    if (!several && next.length > 0) setOwn({ ...own, [id]: '' })
  }
  return (
    <div className="ask" role="group" aria-label={t.askTitles[ask.title]} data-ask={ask.id} tabIndex={-1}>
      <h4>{t.askTitles[ask.title]}</h4>
      {ask.helper && (
        <small>
          {t.helperKinds[helper?.kind ?? 'agent']} · {helper?.title ?? ask.helper}
        </small>
      )}
      {ask.detail && <Changes text={ask.detail} />}
      {ask.questions.map(({ id, text, options, several, secret }) => (
        <fieldset key={id}>
          <legend>{text}</legend>
          {options.map(({ label, description }) => (
            <button
              key={label}
              title={description ?? undefined}
              aria-pressed={!!chosen[id]?.includes(label)}
              onClick={() => toggle(id, label, several)}
            >
              {label}
              {description && <small>{description}</small>}
            </button>
          ))}
          <input
            type={secret ? 'password' : 'text'}
            autoComplete="off"
            aria-label={t.ownAnswer}
            placeholder={t.ownAnswer}
            value={own[id] ?? ''}
            onChange={(e) => write(id, e.target.value, several)}
            onKeyDown={(e) => {
              // Enter also ends the choice of a character.
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
              if (complete && !done) answer('allow', answers)
            }}
          />
        </fieldset>
      ))}
      {ask.choices.includes('allow_always') && (
        <div className="always">
          {t.alwaysMeans}
          <ul>
            {ask.always.map(({ what, place }, i) => (
              <li key={i}>
                <code>{t.grants[what] ?? what.replace(/^addDirectories: /, t.useFolder)}</code> {t.places[place] ?? place}
              </li>
            ))}
          </ul>
        </div>
      )}
      <footer>
        {ask.questions.length > 0 ? (
          <>
            <button className="primary" disabled={done || !complete} onClick={() => answer('allow', answers)}>
              {t.answer}
            </button>
            <button disabled={done} onClick={() => answer('deny')}>
              {t.skip}
            </button>
          </>
        ) : (
          ask.choices.map((choice) => (
            <button
              key={choice}
              className={choice === 'allow' ? 'primary' : undefined}
              disabled={done}
              onClick={() => answer(choice)}
            >
              {t.choices[choice]}
            </button>
          ))
        )}
        {explain && (
          <button disabled={done} aria-expanded={reason !== undefined} onClick={() => setReason(reason === undefined ? '' : undefined)}>
            {t.denyAndSay}
          </button>
        )}
      </footer>
      {explain && reason !== undefined && (
        <form
          className="why-not"
          onSubmit={(e) => {
            e.preventDefault()
            if (reason.trim() && !done) answer('deny', {}, reason.trim())
          }}
        >
          <input
            autoFocus
            autoComplete="off"
            aria-label={t.denyReason}
            placeholder={t.denyReason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button disabled={done || !reason.trim()}>{t.denySend}</button>
        </form>
      )}
    </div>
  )
}
