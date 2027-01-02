import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { copyText, type Opener, openIn, showInFileManager, type Project } from '../api'
import { type Texts, useTexts } from '../i18n'
import { FOR_FOLDERS, openerIcon, openerName, OpenersContext, useFoundOpeners, useOpeners } from '../openers'
import { Icon, type IconName } from './Icon'

export type MenuItem = { label: string; icon: IconName; run: () => unknown; disabled?: boolean }
type Opened = { x: number; y: number; items: MenuItem[]; back: Element | null }
type OpenMenu = (event: MouseEvent, items: MenuItem[]) => void

const MenuContext = createContext<OpenMenu>(() => {})
export const useMenu = () => useContext(MenuContext)

/** Shows one context menu for the whole window. */
export function MenuProvider(props: { onError: (error: unknown) => void; children: ReactNode }) {
  const [menu, setMenu] = useState<Opened>()
  const openers = useFoundOpeners()
  // Always the same, because every chat uses it.
  const open = useCallback<OpenMenu>((event, items) => {
    event.preventDefault()
    event.stopPropagation()
    let [x, y] = [event.clientX, event.clientY]
    // The menu key of the keyboard has no position.
    if (x === 0 && y === 0) {
      const box = event.currentTarget.getBoundingClientRect()
      ;[x, y] = [box.left + 12, box.bottom]
    }
    setMenu({ x, y, items, back: document.activeElement })
  }, [])
  const close = () => {
    if (menu?.back instanceof HTMLElement) menu.back.focus()
    setMenu(undefined)
  }
  const run = async (item: MenuItem) => {
    close()
    props.onError(undefined)
    try {
      await item.run()
    } catch (error) {
      props.onError(error)
    }
  }
  return (
    <MenuContext value={open}>
      <OpenersContext value={openers}>{props.children}</OpenersContext>
      {menu && <Menu key={`${menu.x},${menu.y}`} {...menu} onClose={close} onRun={run} />}
    </MenuContext>
  )
}

function Menu(props: Opened & { onClose: () => void; onRun: (item: MenuItem) => void }) {
  const element = useRef<HTMLDivElement>(null)
  const close = useRef(props.onClose)
  close.current = props.onClose

  useLayoutEffect(() => {
    const menu = element.current!
    menu.style.left = `${Math.max(4, Math.min(props.x, innerWidth - menu.offsetWidth - 4))}px`
    menu.style.top = `${Math.max(4, Math.min(props.y, innerHeight - menu.offsetHeight - 4))}px`
    menu.querySelector<HTMLElement>('button:enabled')?.focus()
  }, [props.x, props.y])

  useEffect(() => {
    const outside = (e: Event) => {
      if (!element.current?.contains(e.target as Node)) close.current()
    }
    const leave = () => close.current()
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', leave)
    window.addEventListener('resize', leave)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', leave)
      window.removeEventListener('resize', leave)
    }
  }, [])

  const keys = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step) {
      e.preventDefault()
      const items = [...element.current!.querySelectorAll<HTMLElement>('button:enabled')]
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + step + items.length) % items.length]?.focus()
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      props.onClose()
    }
  }

  return (
    <div ref={element} className="menu" role="menu" onKeyDown={keys}>
      {props.items.map((item) => (
        <button
          key={item.label}
          role="menuitem"
          disabled={item.disabled}
          onClick={() => props.onRun(item)}
        >
          <Icon name={item.icon} />
          {item.label}
        </button>
      ))}
    </div>
  )
}

function revealText(t: Texts) {
  const agent = navigator.userAgent
  if (/Mac|darwin/i.test(agent)) return t.reveal.mac
  return /Win/i.test(agent) ? t.reveal.windows : t.reveal.linux
}

/** The menu of a project, or of a file or folder in it. */
export function usePathItems() {
  const t = useTexts()
  const openers = useOpeners()
  /** `onOpener` gets the program that was used. */
  return (project: Project, path = '', there = true, isDir = false, onOpener?: (opener: Opener) => void): MenuItem[] => {
    const separator = project.path.includes('\\') ? '\\' : '/'
    const full = [project.path, ...path.split('/').filter(Boolean)].join(separator)
    return [
      // Nothing in a missing folder can be opened.
      ...(project.exists && there
        ? ([
            // For a folder this would open the whole project instead.
            ...(isDir
              ? []
              : openers
                  .filter((opener) => path === '' || !FOR_FOLDERS.includes(opener))
                  .map(
                    (opener): MenuItem => ({
                      label: t.openWith(openerName(opener, t)),
                      icon: openerIcon(opener),
                      run: () => {
                        onOpener?.(opener)
                        return openIn(opener, project.id, path)
                      },
                    }),
                  )),
            ...(isDir || path === ''
              ? []
              : ([
                  { label: t.openDefault, icon: 'external', run: () => openIn('default_app', project.id, path) },
                ] satisfies MenuItem[])),
            { label: revealText(t), icon: 'folder', run: () => showInFileManager(project.id, path) },
          ] satisfies MenuItem[])
        : []),
      { label: t.copyPath, icon: 'copy', run: () => copyText(full) },
      ...(path
        ? ([
            { label: t.copyRelativePath, icon: 'copy', run: () => copyText(path) },
          ] satisfies MenuItem[])
        : []),
    ]
  }
}
