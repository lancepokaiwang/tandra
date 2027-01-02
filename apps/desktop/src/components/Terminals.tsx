import type { Local } from '../agents'
import { FitAddon } from '@xterm/addon-fit'
import { type ITheme, Terminal as Xterm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { type Conversation, copyText, openCloud, openTerminal, pasteText, type Program, type Terminal } from '../api'
import { type CloudJob, sessionFinder } from '../cloud'
import { isNew, useSlider } from '../hooks'
import { ConfirmDialog } from './Dialogs'
import { describeError, useTexts } from '../i18n'
import { type Palette, useDark, useSettings } from '../settings'
import { Icon } from './Icon'
import { useMenu } from './Menu'
import { closesTab, nextTab, tabIds } from './tablist'

/** They are used in chats, but some things only work in a terminal. */
const TOOLS: Program[] = ['claude', 'codex', 'antigravity']

/** Something to do with the chats of Claude in the cloud. */
export type CloudRequest = {
  job: CloudJob
  repo: string
  /** Gets the id of the new chat when the terminal shows it. */
  onSession: (id: string) => void
  /** The program did not start, or ended with an error before that. */
  onFail: () => void
}

type Tab = { key: number; program: Program; resume?: string; cloud?: CloudRequest; ended: boolean; blocked?: boolean }

export function Terminals(props: {
  projectId: number
  /** Without the folder of the project, nothing new can start. */
  missing: boolean
  active: boolean
  /** Closed, there is only a bar, and the programs go on. */
  open: boolean
  onToggle: (open: boolean) => void
  /** The program that needs an answer, which should come to the front. A new object for each request. */
  attend?: { tool: Program }
  /** Gets the program in front, or null if none can be seen. */
  onFront?: (program: Program | null) => void
  /** A conversation to go on with, chosen outside of this panel. */
  resume: { conversation: Conversation } | undefined
  /** A new object for each request. */
  cloud?: CloudRequest
  /** Gets the number of programs that run now. */
  onLive: (count: number) => void
  /** Gets the conversations that go on here: the tool and the id. */
  onConversations: (keys: string[]) => void
  /** Gets the programs that need an answer. */
  onBlocked: (programs: Local[]) => void
}) {
  const { projectId, active, onLive, open, onToggle } = props
  const t = useTexts()
  const slider = useSlider<HTMLDivElement>()
  const openMenu = useMenu()
  const [tabs, setTabs] = useState<Tab[]>([])
  const [current, setCurrent] = useState(0)
  const latest = useRef({ tabs, current })
  latest.current = { tabs, current }
  const nextKey = useRef(1)
  const panel = useRef<HTMLDivElement>(null)
  /** Counts how often the user wants to go into the terminal in front. */
  const [entered, setEntered] = useState(0)
  const hint = useId()
  /** Moves between the terminal, which gets all other keys, and its tab. */
  const leaveOrEnter = (e: ReactKeyboardEvent) => {
    const inside = (e.target as Element).closest('.screen') !== null
    if (!isWayOut(e.nativeEvent) || inside !== (e.key === 'ArrowUp')) return
    e.preventDefault()
    if (inside) panel.current!.querySelector<HTMLElement>('[data-current] [role=tab]')?.focus()
    else setEntered(entered + 1)
  }

  const start = (program: Program, resume?: string, cloud?: CloudRequest) => {
    const key = nextKey.current++
    setTabs((all) => [...all, { key, program, resume, cloud, ended: false }])
    setCurrent(key)
    onToggle(true)
  }
  /** The button that had the focus may be gone. */
  const closed = useRef(false)
  useEffect(() => {
    if (!closed.current) return
    closed.current = false
    if (document.activeElement !== document.body) return
    // Without the folder of the project, nothing can be started here.
    const next = panel.current!.querySelector<HTMLElement>('[data-current] [role=tab], .launcher:enabled')
    ;(next ?? panel.current!.querySelector<HTMLElement>('.launch'))?.focus()
  }, [tabs])
  const list = `terminals-${projectId}`
  /** Whether the next one that comes to the front leaves the focus on its tab. */
  const onTab = useRef(false)
  // Runs after the effects of the screens, which take the focus.
  useEffect(() => {
    if (!onTab.current) return
    onTab.current = false
    panel.current!.querySelector<HTMLElement>('[data-current] [role=tab]')?.focus()
  }, [current])
  const keys = (e: ReactKeyboardEvent) => {
    const now = tabs.findIndex((tab) => tab.key === current)
    if (closesTab(e) && tabs[now]) {
      e.preventDefault()
      ask(tabs[now], true)
      return
    }
    const next = nextTab(e, now, tabs.length)
    if (next === undefined || next === now) return
    onTab.current = true
    setCurrent(tabs[next]!.key)
  }
  const programs = useRef(new Map<number, Terminal>())
  /** The one that the user wants to close although something runs in it. */
  const [busy, setBusy] = useState<{ tab: Tab; stay: boolean }>()
  /** With `stay`, the focus stays on the tabs. */
  const ask = async (tab: Tab, stay = false) => {
    // One that does not answer has nothing to lose.
    const runs = !tab.ended && (await programs.current.get(tab.key)?.isBusy().catch(() => false))
    if (runs) setBusy({ tab, stay })
    else close(tab.key, stay)
  }
  const close = (key: number, stay = false) => {
    programs.current.delete(key)
    // Another one can have been opened while this one was asked.
    const { tabs, current } = latest.current
    const index = tabs.findIndex((tab) => tab.key === key)
    const rest = tabs.filter((tab) => tab.key !== key)
    setTabs((all) => all.filter((tab) => tab.key !== key))
    closed.current = true
    if (key !== current) return
    onTab.current = stay
    setCurrent((rest[index] ?? rest.at(-1))?.key ?? 0)
  }
  const end = (key: number) =>
    setTabs((all) => all.map((tab) => (tab.key === key ? { ...tab, ended: true } : tab)))
  // Two terminals of the same kind get a number.
  const name = (tab: Tab) => {
    const same = tabs.filter((other) => other.program === tab.program)
    const label = t.programs[tab.program]
    return same.length > 1 ? `${label} ${same.indexOf(tab) + 1}` : label
  }

  useEffect(() => {
    const tab = slider.current?.querySelector('[data-current]')
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, slider])

  const { resume } = props
  useEffect(() => {
    if (!resume || !isNew(resume)) return
    const { tool, id } = resume.conversation
    // Two programs in the same conversation would get in each other's way.
    const same = tabs.find((tab) => tab.program === tool && tab.resume === id && !tab.ended)
    if (same) {
      setCurrent(same.key)
      onToggle(true)
    } else start(tool, id)
    // Only a new request counts, not a change of the tabs.
  }, [resume])

  const { cloud } = props
  useEffect(() => {
    if (cloud && isNew(cloud)) start('claude', undefined, cloud)
    // Only a new request counts.
  }, [cloud])

  const { attend, onFront } = props
  useEffect(() => {
    const waiting = attend && tabs.find((tab) => tab.blocked && !tab.ended && (tab.program === attend.tool || tab.program === 'shell'))
    if (!waiting) return
    setCurrent(waiting.key)
    onToggle(true)
    setEntered((n) => n + 1)
    // Only a new request counts, not a change of the tabs.
  }, [attend])
  const front = (open && tabs.find((tab) => tab.key === current && !tab.ended)?.program) || null
  useEffect(() => onFront?.(front), [front, onFront])

  const running = tabs.filter((tab) => !tab.ended).length
  useEffect(() => onLive(running), [onLive, running])
  const block = (key: number, blocked: boolean) =>
    setTabs((all) => all.map((tab) => (tab.key === key ? { ...tab, blocked } : tab)))
  const { onBlocked } = props
  useEffect(() => {
    const blocked = tabs.flatMap(({ program, resume, ended, blocked }): Local[] =>
      // Only Codex says so, also when it was started by hand in a shell.
      blocked && !ended ? [{ tool: program === 'shell' ? 'codex' : program, id: resume ?? null, state: 'blocked' }] : [],
    )
    onBlocked(blocked)
  }, [onBlocked, tabs])
  const { onConversations } = props
  useEffect(() => {
    const going = tabs.filter((tab) => tab.resume && !tab.ended)
    onConversations(going.map((tab) => `${tab.program} ${tab.resume}`))
  }, [onConversations, tabs])

  const more = (
    <button
      className="more"
      aria-label={t.toolsInTerminal}
      title={t.toolsInTerminal}
      aria-haspopup="menu"
      disabled={props.missing}
      onClick={(e) =>
        openMenu(
          e,
          TOOLS.map((program) => ({
            label: t.inTerminal(t.programs[program]),
            icon: program,
            run: () => start(program),
          })),
        )
      }
    >
      {open && tabs.length === 0 && t.toolsInTerminal}
      <Icon name="down" size={13} />
    </button>
  )

  const toggle = (
    <button
      className="ghost toggle"
      aria-label={open ? t.closeTerminals : t.openTerminals}
      title={open ? t.closeTerminals : t.openTerminals}
      aria-expanded={open}
      onClick={() => onToggle(!open)}
    >
      <Icon name="chevron" size={14} />
    </button>
  )
  const shell = (
    <button className="shell" title={t.programs.shell} disabled={props.missing} onClick={() => start('shell')}>
      <Icon name="plus" size={12} />
      <span className="name">{t.programs.shell}</span>
    </button>
  )

  return (
    <div
      className={open ? 'terminals panel' : 'terminals panel shut'}
      role="region"
      aria-label={t.terminals}
      ref={panel}
      onKeyDown={leaveOrEnter}
    >
      {!open ? (
        <div className="terminal-bar">
          {toggle}
          {/* The button beside it says the same to a screen reader. */}
          <span className="title" aria-hidden="true" onClick={() => onToggle(true)}>
            <Icon name="shell" size={14} />
            {t.terminals}
            {running > 0 && <span className="live">{t.runningCount(running)}</span>}
          </span>
          <div className="start" role="group" aria-label={t.startTool}>
            {shell}
            {more}
          </div>
        </div>
      ) : tabs.length === 0 ? (
        <div className="launch" tabIndex={-1}>
          {toggle}
          <p>{t.noTerminals}</p>
          <div className="launchers">
            <button className="launcher shell" disabled={props.missing} onClick={() => start('shell')}>
              <span className="tool">
                <Icon name="shell" size={22} />
              </span>
              {t.programs.shell}
            </button>
          </div>
          {more}
        </div>
      ) : (
        <div className="terminal-bar">
          {toggle}
          <div className="tabs slide" ref={slider} role="tablist" aria-label={t.terminals} onKeyDown={keys}>
            {tabs.map((tab) => (
              <span
                key={tab.key}
                role="presentation"
                className={`tab ${tab.program} ${tab.ended ? 'ended' : ''}`}
                data-current={tab.key === current ? '' : undefined}
              >
                <button
                  role="tab"
                  id={tabIds(list, tab.key).tab}
                  aria-selected={tab.key === current}
                  aria-controls={tabIds(list, tab.key).panel}
                  aria-keyshortcuts="Delete"
                  tabIndex={tab.key === current ? 0 : -1}
                  onClick={() => {
                    setCurrent(tab.key)
                    setEntered(entered + 1)
                  }}
                >
                  <Icon name={tab.program} size={14} />
                  {name(tab)}
                </button>
                <button
                  className="close"
                  tabIndex={-1}
                  aria-label={t.closeTerminal(name(tab))}
                  onClick={() => ask(tab)}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
          <small className="way-out" id={hint} title={t.terminalKeys}>
            {t.terminalKeys}
          </small>
          <div className="start" role="group" aria-label={t.startTool}>
            {shell}
            {more}
          </div>
        </div>
      )}
      {tabs.map((tab) => (
        <Screen
          key={tab.key}
          ids={tabIds(list, tab.key)}
          start={(...rest) => {
            const terminal = tab.cloud
              ? openInCloud(projectId, tab.cloud, ...rest)
              : openTerminal(projectId, tab.program, tab.resume, ...rest)
            programs.current.set(tab.key, terminal)
            return terminal
          }}
          visible={active && open && tab.key === current}
          entered={entered}
          hint={hint}
          onEnd={() => end(tab.key)}
          onBlock={(blocked) => block(tab.key, blocked)}
        />
      ))}
      {busy && (
        <ConfirmDialog
          title={t.closeTerminalTitle}
          texts={[t.closeTerminalText(name(busy.tab))]}
          act={t.stopAndClose}
          onAct={() => close(busy.tab.key, busy.stay)}
          onClose={() => setBusy(undefined)}
        />
      )}
    </div>
  )
}

/** Looks for the new chat in what the terminal shows. */
function openInCloud(
  projectId: number,
  { job, repo, onSession, onFail }: CloudRequest,
  size: Size,
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Terminal {
  const find = job.act === 'send' ? sessionFinder(job.text, size.cols) : undefined
  let known: string | undefined
  let closed = false
  const look = (bytes: Uint8Array) => {
    onOutput(bytes)
    const session = find?.(bytes)
    if (closed || !session || session === known) return
    known = session
    onSession(session)
  }
  const fail = () => {
    if (!closed && !known) onFail()
  }
  const terminal = openCloud(projectId, repo, job, size, look, (code) => {
    if (code !== 0) fail()
    onExit(code)
  })
  terminal.opened.catch(fail)
  return {
    ...terminal,
    close() {
      closed = true
      terminal.close()
    },
  }
}

type Size = { cols: number; rows: number }

export function Screen(props: {
  /** Of its tab and of itself, if it has a tab. */
  ids?: { tab: string; panel: string }
  /** Starts the program, once. */
  start: (size: Size, onOutput: (bytes: Uint8Array) => void, onExit: (code: number | null) => void) => Terminal
  visible: boolean
  /** Without a menu, which would be behind a dialog. The right button copies or pastes then. */
  plain?: boolean
  /** Changes when the user wants to go into the one that is visible. */
  entered: number
  /** The id of the text that says how to get out. */
  hint?: string
  onEnd: () => void
  /** The program needs an answer, or not any more. */
  onBlock?: (blocked: boolean) => void
}) {
  const t = useTexts()
  const element = useRef<HTMLDivElement>(null)
  const screen = useRef<Xterm>(null)
  const resize = useRef(() => {})
  const { fontSize, palette } = useSettings()
  const dark = useDark()
  const openMenu = useMenu()
  const [error, setError] = useState<unknown>()
  // The program outlives many renders, so it reads these when it ends.
  const latest = useRef({ t, onEnd: props.onEnd, onBlock: props.onBlock })
  latest.current = { t, onEnd: props.onEnd, onBlock: props.onBlock }

  useEffect(() => {
    const holder = element.current!
    const xterm = new Xterm({
      fontFamily: '"Cascadia Mono", Consolas, Menlo, "DejaVu Sans Mono", monospace',
      fontSize,
      scrollback: 10_000,
      theme: terminalTheme(palette, dark),
    })
    const fit = new FitAddon()
    xterm.loadAddon(fit)
    xterm.open(holder)
    xterm.attachCustomKeyEventHandler((e) => !isClipboardKey(e, xterm.hasSelection()) && !isWayOut(e))
    if (props.hint) {
      xterm.textarea?.setAttribute('aria-describedby', props.hint)
      xterm.textarea?.setAttribute('aria-keyshortcuts', 'Control+Shift+ArrowUp')
    }
    fit.fit()
    xterm.focus()
    screen.current = xterm

    let closed = false
    const terminal = props.start(
      { cols: xterm.cols, rows: xterm.rows },
      (bytes) => {
        if (!closed) xterm.write(bytes)
      },
      (code) => {
        if (closed) return
        // The last program may have hidden the cursor or changed the colors.
        xterm.write(`\x1b[0m\r\n${latest.current.t.terminalEnded(code)}\r\n`)
        latest.current.onEnd()
      },
    )
    terminal.opened.catch((e) => {
      if (closed) return
      setError(e)
      latest.current.onEnd()
    })
    xterm.onData((data) => terminal.write(data))
    // Codex says like this what it does: `state=blocked:app=codex:kind=permission`.
    xterm.parser.registerOscHandler(7501, (data) => {
      const state = /^state=(\w+)/.exec(data)?.[1]
      if (state && !closed) latest.current.onBlock?.(state === 'blocked')
      return true
    })
    xterm.onResize(({ cols, rows }) => terminal.resize(cols, rows))
    // With nothing selected, the next Ctrl+C interrupts the program again.
    const deselect = () => setTimeout(() => xterm.clearSelection())
    holder.addEventListener('copy', deselect)

    resize.current = () => {
      // A hidden terminal has no size, and keeps the one it had.
      if (holder.offsetParent !== null) fit.fit()
    }
    // Panels that slide change the size many times, and the program would draw
    // itself again for each.
    let settled: ReturnType<typeof setTimeout>
    const observer = new ResizeObserver(() => {
      clearTimeout(settled)
      settled = setTimeout(() => resize.current(), 60)
    })
    observer.observe(holder)
    return () => {
      closed = true
      clearTimeout(settled)
      observer.disconnect()
      terminal.close()
      xterm.dispose()
    }
    // The other values change a running terminal below, without a new one.
  }, [])

  useEffect(() => {
    const { options } = screen.current!
    options.theme = terminalTheme(palette, dark)
    options.fontSize = fontSize
    resize.current()
  }, [dark, fontSize, palette])

  const menu = (e: React.MouseEvent) => {
    const xterm = screen.current!
    const act = (run: () => unknown) => async () => {
      await run()
      xterm.focus()
    }
    const copy = async () => {
      await copyText(xterm.getSelection())
      xterm.clearSelection()
    }
    // Reading fails if the clipboard is empty or holds a picture.
    const paste = async () => xterm.paste(await pasteText().catch(() => ''))
    if (props.plain) {
      e.preventDefault()
      act(xterm.hasSelection() ? copy : paste)()
      return
    }
    openMenu(e, [
      { label: t.copy, icon: 'copy', disabled: !xterm.hasSelection(), run: act(copy) },
      { label: t.paste, icon: 'paste', run: act(paste) },
      { label: t.clear, icon: 'clear', run: act(() => xterm.clear()) },
    ])
  }

  useEffect(() => {
    if (props.visible) screen.current?.focus()
  }, [props.visible, props.entered])

  return (
    <div
      className="screen"
      hidden={!props.visible}
      {...(props.ids && { role: 'tabpanel', id: props.ids.panel, 'aria-labelledby': props.ids.tab })}
    >
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      <div ref={element} className="xterm-holder" onContextMenu={menu} />
    </div>
  )
}

/**
 * On Windows and Linux the terminal would send Ctrl+C and Ctrl+V to the
 * program. Leave paste to the browser, and copy too while text is selected.
 */
function isClipboardKey(e: KeyboardEvent, hasSelection: boolean): boolean {
  if (/Mac/.test(navigator.userAgent) || !e.ctrlKey || e.altKey) return false
  return e.code === 'KeyV' || (e.code === 'KeyC' && hasSelection)
}

/** The only keys that no program in the terminal gets, because Tab is one of its own. */
const isWayOut = (e: KeyboardEvent) =>
  e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')

const LIGHT_ANSI: ITheme = {
  black: '#26302c',
  red: '#b3261e',
  green: '#1f7a45',
  yellow: '#8a5a00',
  blue: '#1f5fae',
  magenta: '#8b3a9b',
  cyan: '#0f7280',
  white: '#5d6863',
  brightBlack: '#6f7a75',
  brightRed: '#c9382f',
  brightGreen: '#2a8a52',
  brightYellow: '#9a6700',
  brightBlue: '#2f72c4',
  brightMagenta: '#9d4bae',
  brightCyan: '#1a8292',
  brightWhite: '#3c4743',
}

const TERMINAL_THEMES: Record<Palette, { dark: ITheme; light: ITheme }> = {
  indigo: {
    dark: { background: '#13161c', foreground: '#e2e6ee', cursor: '#818cf8', selectionBackground: '#343c63' },
    light: { background: '#ffffff', foreground: '#1f2430', cursor: '#4f46e5', selectionBackground: '#dfe3fc', ...LIGHT_ANSI },
  },
  terracotta: {
    dark: { background: '#181513', foreground: '#e7e2dc', cursor: '#f09a60', selectionBackground: '#4d3324' },
    light: { background: '#ffffff', foreground: '#28231f', cursor: '#a34916', selectionBackground: '#f4dfd0', ...LIGHT_ANSI },
  },
  steel: {
    dark: { background: '#0f141b', foreground: '#e2e8ee', cursor: '#60a5fa', selectionBackground: '#26446a' },
    light: { background: '#ffffff', foreground: '#1f2328', cursor: '#225cdb', selectionBackground: '#cfe6ff', ...LIGHT_ANSI },
  },
  violet: {
    dark: { background: '#15141c', foreground: '#e6e4ed', cursor: '#a78bfa', selectionBackground: '#3d335c' },
    light: { background: '#ffffff', foreground: '#211e29', cursor: '#6343e8', selectionBackground: '#e2dcff', ...LIGHT_ANSI },
  },
  forest: {
    dark: { background: '#141a18', foreground: '#dfe5e1', cursor: '#e8a33d', selectionBackground: '#3d5a51' },
    light: { background: '#ffffff', foreground: '#26302c', cursor: '#a8620c', selectionBackground: '#c5dbd3', ...LIGHT_ANSI },
  },
  rose: {
    dark: { background: '#191315', foreground: '#ece2e5', cursor: '#f78bab', selectionBackground: '#54303d' },
    light: { background: '#ffffff', foreground: '#2a1f23', cursor: '#ba2456', selectionBackground: '#f8d6e0', ...LIGHT_ANSI },
  },
  ocean: {
    dark: { background: '#0f181b', foreground: '#dce9ec', cursor: '#5cc8da', selectionBackground: '#1d4a55' },
    light: { background: '#ffffff', foreground: '#18292e', cursor: '#0b6675', selectionBackground: '#c4e8ee', ...LIGHT_ANSI },
  },
  graphite: {
    dark: { background: '#151515', foreground: '#e6e6e6', cursor: '#d6d6d6', selectionBackground: '#444444' },
    light: { background: '#ffffff', foreground: '#222222', cursor: '#3a3a3a', selectionBackground: '#dadada', ...LIGHT_ANSI },
  },
  coffee: {
    dark: { background: '#181410', foreground: '#e8dfd4', cursor: '#d9ab76', selectionBackground: '#4e3c28' },
    light: { background: '#ffffff', foreground: '#2e251d', cursor: '#855019', selectionBackground: '#ecdcc4', ...LIGHT_ANSI },
  },
}

function terminalTheme(palette: Palette, dark: boolean): ITheme {
  return dark ? TERMINAL_THEMES[palette].dark : TERMINAL_THEMES[palette].light
}
