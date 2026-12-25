import { FitAddon } from '@xterm/addon-fit'
import { type ITheme, Terminal as Xterm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef, useState } from 'react'
import { openTerminal, type Program, type Terminal } from '../api'
import { describeError, useTexts } from '../i18n'

const PROGRAMS: Program[] = ['claude', 'codex', 'antigravity', 'shell']

type Tab = { key: number; program: Program; ended: boolean }

export function Terminals({ projectId, active }: { projectId: number; active: boolean }) {
  const t = useTexts()
  const [tabs, setTabs] = useState<Tab[]>([])
  const [current, setCurrent] = useState(0)
  const nextKey = useRef(1)

  const start = (program: Program) => {
    const key = nextKey.current++
    setTabs((all) => [...all, { key, program, ended: false }])
    setCurrent(key)
  }
  const close = (key: number) => {
    const index = tabs.findIndex((tab) => tab.key === key)
    const rest = tabs.filter((tab) => tab.key !== key)
    setTabs(rest)
    if (key === current) setCurrent((rest[index] ?? rest.at(-1))?.key ?? 0)
  }
  const end = (key: number) =>
    setTabs((all) => all.map((tab) => (tab.key === key ? { ...tab, ended: true } : tab)))
  // Two terminals of the same kind get a number.
  const name = (tab: Tab) => {
    const same = tabs.filter((other) => other.program === tab.program)
    const label = t.programs[tab.program]
    return same.length > 1 ? `${label} ${same.indexOf(tab) + 1}` : label
  }

  return (
    <div className="terminals" role="region" aria-label={t.terminals}>
      <div className="terminal-bar">
        <div className="tabs">
          {tabs.map((tab) => (
            <span key={tab.key} className={tab.ended ? 'tab ended' : 'tab'}>
              <button aria-pressed={tab.key === current} onClick={() => setCurrent(tab.key)}>
                {name(tab)}
              </button>
              <button
                className="close"
                aria-label={t.closeTerminal(name(tab))}
                onClick={() => close(tab.key)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <div className="start">
          {PROGRAMS.map((program) => (
            <button key={program} onClick={() => start(program)}>
              + {t.programs[program]}
            </button>
          ))}
        </div>
      </div>
      {tabs.length === 0 && <p className="hint">{t.noTerminals}</p>}
      {tabs.map((tab) => (
        <Screen
          key={tab.key}
          projectId={projectId}
          program={tab.program}
          visible={active && tab.key === current}
          onEnd={() => end(tab.key)}
        />
      ))}
    </div>
  )
}

function Screen(props: {
  projectId: number
  program: Program
  visible: boolean
  onEnd: () => void
}) {
  const t = useTexts()
  const element = useRef<HTMLDivElement>(null)
  const screen = useRef<Xterm>(null)
  const [error, setError] = useState<unknown>()
  // The program outlives many renders, so it reads these when it ends.
  const latest = useRef({ t, onEnd: props.onEnd })
  latest.current = { t, onEnd: props.onEnd }

  useEffect(() => {
    const holder = element.current!
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const xterm = new Xterm({
      fontFamily: '"Cascadia Mono", Consolas, Menlo, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      scrollback: 10_000,
      theme: dark.matches ? DARK : LIGHT,
    })
    const fit = new FitAddon()
    xterm.loadAddon(fit)
    xterm.open(holder)
    xterm.attachCustomKeyEventHandler((e) => !isClipboardKey(e, xterm.hasSelection()))
    fit.fit()
    xterm.focus()
    screen.current = xterm

    const recolor = () => {
      xterm.options.theme = dark.matches ? DARK : LIGHT
    }
    dark.addEventListener('change', recolor)

    let terminal: Terminal | undefined
    let closed = false
    openTerminal(
      props.projectId,
      props.program,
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
    ).then(
      (opened) => {
        if (closed) return opened.close()
        terminal = opened
        // The size may have changed while the program started.
        opened.resize(xterm.cols, xterm.rows)
      },
      (e) => {
        if (closed) return
        setError(e)
        latest.current.onEnd()
      },
    )
    xterm.onData((data) => terminal?.write(data))
    xterm.onResize(({ cols, rows }) => terminal?.resize(cols, rows))

    const observer = new ResizeObserver(() => {
      // A hidden terminal has no size, and keeps the one it had.
      if (holder.offsetParent !== null) fit.fit()
    })
    observer.observe(holder)
    return () => {
      closed = true
      observer.disconnect()
      dark.removeEventListener('change', recolor)
      terminal?.close()
      xterm.dispose()
    }
  }, [props.projectId, props.program])

  useEffect(() => {
    if (props.visible) screen.current?.focus()
  }, [props.visible])

  return (
    <div className="screen" hidden={!props.visible}>
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      <div ref={element} className="xterm-holder" />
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

const DARK: ITheme = {
  background: '#151917',
  foreground: '#dfe5e1',
  cursor: '#e8a33d',
  selectionBackground: '#3d5a51',
}

const LIGHT: ITheme = {
  background: '#fbfbf9',
  foreground: '#26302c',
  cursor: '#a8620c',
  selectionBackground: '#c5dbd3',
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
