import { useState } from 'react'
import antigravity from '../assets/antigravity.svg'
import claude from '../assets/claude.svg'
import codex from '../assets/codex.svg'
import vscode from '../assets/vscode.svg'

const PATHS = {
  attach: 'M19 11.500l-7.300 7.300a4.500 4.500 0 0 1-6.400-6.400l8-8a3 3 0 0 1 4.300 4.300l-7.900 7.900a1.500 1.500 0 0 1-2.200-2.200L14.500 7.500',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  pin: 'M9 4h6l-1 6 3.500 3.500h-11L10 10zM12 13.500V20',
  edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2',
  jump: 'M12 4v11M7 10l5 5 5-5M6 20h12',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  wrap: 'M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M15 15.500L12.500 18l2.500 2.500M4 18h5',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  search: 'M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13M15.500 15.500L20 20',
  steps: 'M4 7h16M4 12h11M4 17h7',
  overview: 'M4 5h7v6H4zM13 5h7v3h-7zM13 10h7v9h-7zM4 13h7v6H4z',
  receipt: 'M6 3l2 1.500L10 3l2 1.500L14 3l2 1.500L18 3v18l-2-1.500L14 21l-2-1.500L10 21l-2-1.500L6 21zM9 9h6M9 13h6',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  folderOpen: 'M3 17V7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1M3 17l2.5-7H22l-2.6 7.6a2 2 0 0 1-1.9 1.4H5a2 2 0 0 1-2-2z',
  file: 'M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5',
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  branch: 'M7 4v11M7 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 4a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 9c0 4-5 3-9 6.500',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  cloud: 'M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.6 4.25 4.25 0 0 0 7 18z',
  chat: 'M4 5h16v11H10l-4 4v-4H4z',
  stop: 'M7 7h10v10H7z',
  send: 'M12 19V5M6 11l6-6 6 6',
  beside: 'M4 5h16v14H4zM12 5v14',
  chevron: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  paste: 'M9 4h6v3H9zM9 5H5v15h14V5h-4M9 12h6M9 16h4',
  clear: 'M4 7h16M10 11v5M14 11v5M6 7l1 13h10l1-13M9 7V4h6v3',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM9 14.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  check: 'M5 13l4 4L19 7',
  alert: 'M12 4l9 16H3zM12 10v4M12 17v.1',
  task: 'M4 6l1.500 1.500L8 5M4 13l1.500 1.500L8 12M4 20l1.500 1.500L8 19M12 6h8M12 13h8M12 20h8',
  panel: 'M4 5h16v14H4zM9.500 5v14',
  // The list of a project. Not like `panel`, which is for the whole window.
  browse:
    'M4 6.500v11M11.500 9.800h5M11.500 14.200h3.500M10.500 5h7a2.500 2.500 0 0 1 2.500 2.500v9a2.500 2.500 0 0 1-2.500 2.500h-7A2.500 2.500 0 0 1 8 16.500v-9A2.500 2.500 0 0 1 10.500 5z',
  // Like the source control of VS Code.
  source:
    'M7 3.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM7 15.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM17 6.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM7 8.500v7M17 11.500c0 3-2 3.500-5 3.500-2.500 0-4 .3-5 .5',
  commit: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM2.500 12H8M16 12h5.500',
  pull: 'M7 4a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM7 9v6M7 15a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM17 15a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM17 15V9.500a3 3 0 0 0-3-3h-2M14.500 4L12 6.500 14.500 9',
  half: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 4v16M14.500 7v10M17 9v6',
  help: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM9.700 9.800a2.400 2.400 0 1 1 3.500 2.100c-.8.400-1.200.900-1.200 1.700M12 16.300v.01',
  globe: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM4 12h16M12 4c3 2.500 3 13.500 0 16M12 4c-3 2.500-3 13.500 0 16',
  spark: 'M12 3.500l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  headphones: 'M4 15v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1z',
  moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z',
  sound: 'M5 10v4h3l4 4V6l-4 4zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11',
  palette: 'M12 4a8 8 0 1 0 0 16c1.500 0 2-1 1.500-2.200-.6-1.500.3-2.800 1.900-2.800H17a3 3 0 0 0 3-3c0-4.500-3.600-8-8-8zM8 12h.01M10 8h.01M14.500 8h.01',
  spacing: 'M4 4h16M4 20h16M12 7v10M9.500 9.500L12 7l2.500 2.500M9.500 14.500L12 17l2.500-2.500',
  corner: 'M5 20V11a6 6 0 0 1 6-6h9',
  letter: 'M4 18l5-12 5 12M5.700 14h6.600M15.500 18l2.500-6 2.500 6M16.300 16h3.400',
  github: 'M9 20v-3c-3 .8-4-1.300-5-2M15 20v-3.500c0-1-.3-1.600-.8-2 2.800-.3 4.800-1.600 4.800-5.200a4 4 0 0 0-1.100-2.900 3.700 3.700 0 0 0-.1-2.900s-1-.3-3.200 1.200a11 11 0 0 0-5.700 0C6.700 3.200 5.700 3.500 5.700 3.500a3.700 3.700 0 0 0-.1 2.900 4 4 0 0 0-1.100 2.900c0 3.600 2 4.900 4.800 5.200-.4.4-.7 1-.8 1.700',
  decision: 'M12 3l2.600 5.600 6 .7-4.500 4.100 1.200 6L12 16.400 6.700 19.400l1.200-6L3.400 9.300l6-.7z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  // Plain shapes of our own, not the logos of the tools.
  shell: 'M4 6l6 6-6 6M12 18h8',
}

/** The logos of other products, as they are. */
const LOGOS = { antigravity, claude, codex, vscode }

export type IconName = keyof typeof PATHS | keyof typeof LOGOS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  if (name in LOGOS) {
    return <img className="logo" src={LOGOS[name as keyof typeof LOGOS]} alt="" width={size} height={size} />
  }
  return (
    <svg
      className={`icon icon-${name}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <path d={PATHS[name as keyof typeof PATHS]} />
    </svg>
  )
}

export function fileIcon(path: string): IconName {
  if (/\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i.test(path)) return 'image'
  if (/\.(rs|[cm]?[jt]sx?|py|go|java|kt|c|h|cpp|cs|rb|php|swift|sh|ps1|sql|css|html|vue|json|toml|ya?ml)$/i.test(path))
    return 'code'
  return 'file'
}

/** A color for a name, which stays the same. */
export function hueOf(name: string) {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) % 360
  return hash
}

/**
 * The first letter of a project, in a color that stays the same. A number is
 * for projects that share their name.
 */
export function Avatar({ name, number, icon }: { name: string; number?: number; icon?: string }) {
  /** One that cannot be drawn. */
  const [broken, setBroken] = useState<string>()
  const pictured = icon !== undefined && icon !== broken
  return (
    <span className={pictured ? 'avatar pictured' : 'avatar'} style={{ '--hue': hueOf(name) } as React.CSSProperties} aria-hidden="true">
      {pictured ? <img src={icon} alt="" draggable={false} onError={() => setBroken(icon)} /> : [...name][0]?.toUpperCase()}
      {number !== undefined && <span className="number">{number}</span>}
    </span>
  )
}
