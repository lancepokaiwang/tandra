import {
  type KeyboardEvent,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { Answer, Ask, Project, Subscription, Task } from '../api'
import { type Chats, type Helper, type Item, isWorking, type Offer, START } from '../chats'
import { describeError, useTexts } from '../i18n'
import { Activity, HelperBar } from './Helpers'
import { Icon } from './Icon'
import { useMenu } from './Menu'
import { MarkdownPage } from './Preview'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

/** Older ones are drawn when they are asked for. */
const STEP = 100

/** Tandra ended the chat with its run. A sign-in would not change that. */
const endedByDispatch = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && String(error.code).startsWith('dispatch_')

export function ChatView(props: {
  project: Project
  chats: Chats
  /** Names the chat in `chats`. */
  id: string
  tool: Subscription
  resume: string | null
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
}) {
  const { chats, id, tool, resume } = props
  /** The agent works in the folder. Writing a draft goes on without it. */
  const missing = !props.project.exists
  const t = useTexts()
  const openMenu = useMenu()
  const chat = useSyncExternalStore(chats.subscribe, () => chats.state(id)) ?? START
  const [count, setCount] = useState(STEP)
  const [looksAt, setLooksAt] = useState<string | null>(null)
  const helper = chat.helpers.find((one) => one.id === looksAt)
  const show = useCallback((next: string | null) => {
    atEnd.current = true
    setCount(STEP)
    setLooksAt(next)
  }, [])
  const items = helper ? helper.inside.items : chat.items
  const text = chat.draft
  const list = useRef<HTMLDivElement>(null)
  const flow = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const lastTop = useRef(0)
  /** Whether the end is in sight, which then stays in sight. */
  const atEnd = useRef(true)

  useEffect(() => chats.open(id, tool, resume), [chats, id, tool, resume])
  const quiet = useRef(props.quiet)
  useEffect(() => {
    if (props.visible && !resume && !quiet.current) input.current?.focus()
    quiet.current = false
  }, [props.visible, resume])
  // Also when a text gets its final height later, or the panel its size.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (atEnd.current) list.current!.scrollTop = list.current!.scrollHeight
    })
    observer.observe(list.current!)
    observer.observe(flow.current!)
    return () => observer.disconnect()
  }, [])

  const send = () => {
    if (!text.trim() || chat.busy || chat.closed || missing) return
    show(null)
    chats.send(id, text)
  }
  const keys = (e: KeyboardEvent) => {
    // Enter also accepts a word of an input method, and must not send then.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    send()
  }
  const hidden = Math.max(0, items.length - count)
  const name = t.programs[tool]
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
        aria-label={t.chatWith(name)}
        tabIndex={0}
        onScroll={({ currentTarget: e }) => {
          const near = e.scrollHeight - e.scrollTop - e.clientHeight < 40
          // Text that arrives also moves the end away. Only the user goes up.
          if (near) atEnd.current = true
          else if (e.scrollTop < lastTop.current) atEnd.current = false
          lastTop.current = e.scrollTop
        }}
      >
        <div className="flow" ref={flow}>
          {hidden > 0 && (
            <button className="earlier" onClick={() => setCount(count + STEP)}>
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
          {items.slice(hidden).map((item) => (
            <Message
              key={item.id}
              item={item}
              project={props.project}
              onOpenFile={props.onOpenFile}
              helper={chat.helpers.find((one) => one.tool === item.id && one !== helper)?.id}
              onLook={show}
              open={helper?.kind === 'task'}
            />
          ))}
          {chat.asks.map((ask) => (
            <Question
              key={ask.id}
              ask={ask}
              helper={chat.helpers.find((one) => one.id === ask.helper)}
              onAnswer={(answer) => chats.answer(id, ask.id, answer)}
            />
          ))}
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
      <Activity chat={chat} name={name} shown={helper?.id ?? null} onShow={show} />
      <div className="composer">
        <textarea
          ref={input}
          rows={Math.min(8, text.split('\n').length)}
          aria-label={t.message}
          placeholder={t.messageHint(name)}
          value={text}
          disabled={chat.closed}
          onFocus={() => !missing && chats.prepare(id)}
          onChange={(e) => {
            chats.write(id, e.target.value)
            props.onUse()
          }}
          onKeyDown={keys}
        />
        {chat.busy ? (
          <button aria-label={t.stop} title={t.stop} onClick={() => chats.interrupt(id)}>
            <Icon name="stop" />
          </button>
        ) : (
          <button
            className="primary"
            aria-label={t.send}
            title={t.send}
            disabled={!text.trim() || chat.closed || missing}
            onClick={send}
          >
            <Icon name="send" />
          </button>
        )}
      </div>
      <div className="choices">
        {chat.settings.map(({ id: setting, kind, value, options }) => (
          <label key={setting}>
            {t.settingKinds[kind]}
            <select value={value} onChange={(e) => chats.set(id, setting, e.target.value)}>
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {(kind !== 'model' && t.settingValues[option.value]) || option.name}
                </option>
              ))}
            </select>
          </label>
        ))}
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
      </div>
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
  /** The helper that this step has started. */
  helper: string | undefined
  onLook: (helper: string) => void
  /** Shows all of a step at once. */
  open: boolean
}

const Message = memo((props: MessageProps) => {
  const { item, project } = props
  const t = useTexts()
  // Drawing Markdown again for each piece must not hold up the typing.
  const text = useDeferredValue(item.kind === 'text' ? item.text : '')
  if (item.kind === 'tool') {
    const { helper } = props
    const step = (
      <details className={`step ${item.state}`} open={props.open}>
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
  if (item.role === 'user') return <p className="said">{item.text}</p>
  const page = (
    <MarkdownPage
      projectId={project.id}
      missing={!project.exists}
      path=""
      root={project.path}
      text={text}
      onOpen={props.onOpenFile}
    />
  )
  if (item.role === 'agent') return page
  return (
    <details className="step">
      <summary>{t.thoughts}</summary>
      {page}
    </details>
  )
})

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

function Question(props: { ask: Ask; helper?: Helper; onAnswer: (answer: Answer) => void }) {
  const { ask, helper, onAnswer } = props
  const t = useTexts()
  const [chosen, setChosen] = useState<Record<string, string[]>>({})
  const [own, setOwn] = useState<Record<string, string>>({})
  const [done, setDone] = useState(false)
  const answer = (choice: Answer['choice'], answers: Answer['answers'] = {}) => {
    setDone(true)
    onAnswer({ choice, answers })
  }
  const answers = Object.fromEntries(
    ask.questions.map(({ id }) => {
      const text = own[id]?.trim()
      return [id, [...(chosen[id] ?? []), ...(text ? [text] : [])]]
    }),
  )
  const complete = ask.questions.every(({ id }) => answers[id]!.length > 0)
  const toggle = (id: string, option: string, several: boolean) => {
    const now = chosen[id] ?? []
    const rest = now.filter((other) => other !== option)
    const next = rest.length < now.length ? rest : several ? [...now, option] : [option]
    setChosen({ ...chosen, [id]: next })
  }
  return (
    <div className="ask" role="group" aria-label={t.askTitles[ask.title]}>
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
            onChange={(e) => setOwn({ ...own, [id]: e.target.value })}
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
      </footer>
    </div>
  )
}
