import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { readText, write } from './keeping'
import { setWindowTheme, type Subscription } from './api'
import type { Chosen } from './chats'
import { fitAccent, isColor } from './colors'
import type { Language } from './i18n'
import { OUTPUT_KINDS, type OutputKind } from './output'
import { type Quiet, readQuiet } from './quiet'
import { type Entry, PLACES, type PlaceSetting, readShown, readTree, TABS, type TabSetting } from './sidebar'
import { DEFAULT_SOUNDS, type SoundId, type SoundKind, soundsOf, VOLUME } from './sound'

export type ConversationOrder = 'time' | 'tool'

export const PALETTES = ['indigo', 'terracotta', 'steel', 'violet', 'forest', 'rose', 'ocean', 'graphite', 'coffee'] as const
export const DENSITIES = ['loose', 'normal', 'compact'] as const
export const CORNERS = ['sharp', 'normal', 'round'] as const
export const TEXT_SIZES = ['small', 'normal', 'large', 'huge'] as const
export type Palette = (typeof PALETTES)[number]

export type Settings = {
  language: 'system' | Language
  theme: 'system' | 'light' | 'dark'
  palette: Palette
  /** The colour of the user, as `#rrggbb`, instead of the one of the palette. */
  accent: string | null
  /** How much space there is around everything. */
  density: (typeof DENSITIES)[number]
  corners: (typeof CORNERS)[number]
  /** The size of all texts but those in terminals. */
  textSize: (typeof TEXT_SIZES)[number]
  fontSize: number
  motion: boolean
  /** Whether the list of projects stays wide. Otherwise it is only wide under the mouse. */
  sidebarPinned: boolean
  /** Whether projects show the list of files, changes and tasks. */
  browse: boolean
  /** The width of that list in pixels. */
  browseWidth: number
  conversationOrder: ConversationOrder
  autoUpdate: boolean
  /** What new chats with each tool start with. */
  chatDefaults: Partial<Record<Subscription, Chosen>>
  /** The mode of each conversation in which the user chose another one than auto. The newest is last. */
  chatModes: Record<string, string>
  /** Whether agents may plan messages for later without asking. */
  selfSchedule: boolean
  /** Whether Claude Code finds a title for each new conversation. */
  autoTitle: boolean
  /** The names that the user has given to conversations, by the tool and the id. The newest is last. */
  names: Record<string, string>
  /** When the user has put a conversation into the archive, in milliseconds. */
  archived: Record<string, number>
  /** The user has read that a fork works in the same folder. */
  knowsForks: boolean
  /** The tour was offered after the first steps. */
  knowsTour: boolean
  /** Whether the system shows a message when a chat needs the user or is done. */
  notify: boolean
  sound: boolean
  /** From 0 to 100. For speakers, and in earlier versions for everything. */
  volume: number
  headphoneVolume: number
  /** What the user says that a device is, by its id. The newest is last. */
  outputs: Record<string, OutputKind>
  /** Until when neither the sound nor the system says anything. */
  quiet: Quiet
  /** What is played at each moment. */
  sounds: Record<SoundKind, SoundId>
  /** The program that opened a project last. */
  opener: string
  /** The order of what the sidebar shows above the projects. */
  places: PlaceSetting[]
  /** The order of the lists of a project. */
  tabs: TabSetting[]
  /** Whether all of them show their names, not only their icons. */
  tabNames: boolean
  /** Whether the sidebar shows what is left of each subscription. */
  usageRings: boolean
  /** The projects in the order of the user, some of them in folders. It can lack new ones. */
  projectTree: Entry[]
  /** The order and the size of what the overview shows. */
  widgets: Widget[]
}

export const WIDGETS = ['waiting', 'in_progress', 'todo', 'pulls', 'usage', 'projects', 'activity'] as const
/** `w` counts twelfths of the width, and `h` rows. */
export type Widget = { id: (typeof WIDGETS)[number]; w: number; h: number }
export const WIDGET_SIZE = { w: { min: 3, max: 12 }, h: { min: 3, max: 24 } }
export const DEFAULT_WIDGETS: Widget[] = [
  { id: 'waiting', w: 4, h: 6 },
  { id: 'in_progress', w: 4, h: 6 },
  { id: 'todo', w: 4, h: 6 },
  { id: 'usage', w: 12, h: 5 },
  { id: 'pulls', w: 12, h: 4 },
  { id: 'projects', w: 8, h: 8 },
  { id: 'activity', w: 4, h: 8 },
]

export const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18, 20]

export const BROWSE_WIDTH = { min: 200, normal: 290, max: 900 }
/** What stays next to that list for the open file or chat. */
export const PREVIEW_MIN = 260

const KEY = 'tandra.settings'
const DEFAULTS: Settings = {
  language: 'system',
  theme: 'system',
  palette: 'indigo',
  accent: null,
  density: 'normal',
  corners: 'normal',
  textSize: 'normal',
  fontSize: 13,
  motion: true,
  sidebarPinned: false,
  browse: true,
  browseWidth: BROWSE_WIDTH.normal,
  conversationOrder: 'time',
  autoUpdate: true,
  chatDefaults: {},
  chatModes: {},
  selfSchedule: false,
  autoTitle: true,
  names: {},
  archived: {},
  knowsForks: false,
  knowsTour: false,
  notify: true,
  sound: true,
  volume: VOLUME,
  headphoneVolume: VOLUME,
  outputs: {},
  quiet: null,
  sounds: DEFAULT_SOUNDS,
  opener: 'vscode',
  places: readShown(PLACES, undefined),
  tabs: readShown(TABS, undefined),
  tabNames: false,
  usageRings: true,
  projectTree: [],
  widgets: DEFAULT_WIDGETS,
}

function readChosen(saved: unknown): Settings['chatDefaults'] {
  const all: Settings['chatDefaults'] = {}
  for (const tool of ['claude', 'codex', 'antigravity'] as const) {
    const { model, effort } = (saved as Record<string, Record<string, unknown> | null> | null)?.[tool] ?? {}
    all[tool] = {
      ...(typeof model === 'string' && { model }),
      ...(typeof effort === 'string' && { effort }),
    }
  }
  return all
}

function readAll<T extends string | number>(saved: unknown, type: 'string' | 'number'): Record<string, T> {
  const all = Object.entries(saved ?? {})
  return Object.fromEntries(all.filter((one): one is [string, T] => typeof one[1] === type))
}

const MOST_MODES = 500

/** Auto is what they start with anyway. Only the newest stay, so that the settings do not grow for ever. */
export function withMode(modes: Settings['chatModes'], conversation: string, mode: string): Settings['chatModes'] {
  const others = Object.entries(modes).filter(([id]) => id !== conversation)
  const all = mode === 'auto' ? others : [...others, [conversation, mode] as const]
  return Object.fromEntries(all.slice(-MOST_MODES))
}

type Named = { tool: Subscription; id: string }
const nameKey = ({ tool, id }: Named) => `${tool} ${id}`

/** The most of each that are kept. */
const MOST = 2000

function withOne<T>(all: Record<string, T>, one: Named, value: T | undefined): Record<string, T> {
  const others = Object.entries(all).filter(([key]) => key !== nameKey(one))
  return Object.fromEntries((value === undefined ? others : [...others, [nameKey(one), value] as const]).slice(-MOST))
}

/** What the user calls a conversation. */
export const nameIn = (names: Settings['names'], one: Named): string | undefined => names[nameKey(one)]
/** Without a name, the title of the tool counts again. */
export const withName = (names: Settings['names'], one: Named, name: string) => withOne(names, one, name || undefined)
export const withArchived = (archived: Settings['archived'], one: Named, on: boolean) =>
  withOne(archived, one, on ? Date.now() : undefined)
/** One in which something has happened since is back. */
export const isArchived = (archived: Settings['archived'], one: Named & { at: number }) =>
  one.at <= (archived[nameKey(one)] ?? -Infinity)

/** Each one exactly once, also those that a later version has added. */
function readWidgets(saved: unknown): Widget[] {
  const all: Widget[] = []
  for (const one of Array.isArray(saved) ? saved : []) {
    const known = DEFAULT_WIDGETS.find(({ id }) => id === one?.id)
    if (!known || all.some(({ id }) => id === known.id)) continue
    const size = (side: 'w' | 'h') => {
      const { min, max } = WIDGET_SIZE[side]
      return Number.isFinite(one[side]) ? Math.round(Math.max(min, Math.min(one[side], max))) : known[side]
    }
    all.push({ id: known.id, w: size('w'), h: size('h') })
  }
  return [...all, ...DEFAULT_WIDGETS.filter(({ id }) => !all.some((one) => one.id === id))]
}

/** Takes over only what is valid, because the file can come from any version. */
export function readSettings(): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {}
  try {
    saved = JSON.parse(readText(KEY) ?? '{}') ?? {}
  } catch {
    // Broken settings are the same as none.
  }
  const choose = <T>(value: unknown, allowed: readonly T[], fallback: T) =>
    allowed.includes(value as T) ? (value as T) : fallback
  const loudness = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(value, 100)) : fallback
  const volume = loudness(saved.volume, DEFAULTS.volume)
  const sounds = saved.sounds as Record<string, unknown> | null | undefined
  return {
    language: choose(saved.language, ['system', 'zh-TW', 'en'], DEFAULTS.language),
    theme: choose(saved.theme, ['system', 'light', 'dark'], DEFAULTS.theme),
    palette: choose(saved.palette, PALETTES, DEFAULTS.palette),
    accent: isColor(saved.accent) ? saved.accent : null,
    density: choose(saved.density, DENSITIES, DEFAULTS.density),
    corners: choose(saved.corners, CORNERS, DEFAULTS.corners),
    textSize: choose(saved.textSize, TEXT_SIZES, DEFAULTS.textSize),
    fontSize: choose(saved.fontSize, FONT_SIZES, DEFAULTS.fontSize),
    motion: choose(saved.motion, [true, false], DEFAULTS.motion),
    sidebarPinned: choose(saved.sidebarPinned, [true, false], DEFAULTS.sidebarPinned),
    browse: choose(saved.browse, [true, false], DEFAULTS.browse),
    browseWidth:
      typeof saved.browseWidth === 'number' && Number.isFinite(saved.browseWidth)
        ? Math.max(BROWSE_WIDTH.min, Math.min(saved.browseWidth, BROWSE_WIDTH.max))
        : DEFAULTS.browseWidth,
    conversationOrder: choose(saved.conversationOrder, ['time', 'tool'], DEFAULTS.conversationOrder),
    autoUpdate: choose(saved.autoUpdate, [true, false], DEFAULTS.autoUpdate),
    chatDefaults: readChosen(saved.chatDefaults),
    chatModes: readAll(saved.chatModes, 'string'),
    selfSchedule: choose(saved.selfSchedule, [true, false], DEFAULTS.selfSchedule),
    autoTitle: choose(saved.autoTitle, [true, false], DEFAULTS.autoTitle),
    names: readAll(saved.names, 'string'),
    archived: readAll(saved.archived, 'number'),
    knowsForks: choose(saved.knowsForks, [true, false], DEFAULTS.knowsForks),
    knowsTour: choose(saved.knowsTour, [true, false], DEFAULTS.knowsTour),
    notify: choose(saved.notify, [true, false], DEFAULTS.notify),
    sound: choose(saved.sound, [true, false], DEFAULTS.sound),
    volume,
    // Until the user changes it, it is as loud as before there were two.
    headphoneVolume: loudness(saved.headphoneVolume, volume),
    outputs: Object.fromEntries(
      Object.entries(readAll<OutputKind>(saved.outputs, 'string')).filter(([, kind]) => OUTPUT_KINDS.includes(kind)),
    ),
    quiet: readQuiet(saved.quiet),
    sounds: {
      waiting: choose(sounds?.waiting, soundsOf('waiting'), DEFAULTS.sounds.waiting),
      done: choose(sounds?.done, soundsOf('done'), DEFAULTS.sounds.done),
      failed: choose(sounds?.failed, soundsOf('failed'), DEFAULTS.sounds.failed),
    },
    opener: typeof saved.opener === 'string' ? saved.opener : DEFAULTS.opener,
    places: readShown(PLACES, saved.places),
    tabs: readShown(TABS, saved.tabs),
    tabNames: choose(saved.tabNames, [true, false], DEFAULTS.tabNames),
    usageRings: choose(saved.usageRings, [true, false], DEFAULTS.usageRings),
    projectTree: readTree(saved.projectTree),
    widgets: readWidgets(saved.widgets),
  }
}

/** A function gets what is saved now, for a part that grows. */
export type ChangeSettings = (change: Partial<Settings> | ((now: Settings) => Partial<Settings>)) => void

/** Before anything is drawn, because components measure themselves then. */
function withSizes(settings: Settings): Settings {
  const { density, corners, textSize } = settings
  Object.assign(document.documentElement.dataset, { density, corners, text: textSize })
  return settings
}

/** A little longer than in the styles. */
const GLIDE_MS = 320

export function useSettingsStore(): [Settings, ChangeSettings] {
  const [settings, setSettings] = useState(() => withSizes(readSettings()))
  const { theme, palette, accent, motion } = settings
  const before = useRef('')
  // The colours glide to the next theme.
  useLayoutEffect(() => {
    const root = document.documentElement
    const now = `${theme} ${palette}`
    // The accent follows the pointer in the colour field, so it must not wait.
    const glides = motion && before.current !== '' && before.current !== now
    before.current = now
    if (glides) root.dataset.gliding = ''
    root.dataset.theme = theme
    root.dataset.palette = palette
    if (accent) root.dataset.accent = 'own'
    else delete root.dataset.accent
    root.style.setProperty('--own-light', accent && fitAccent(accent, 'light'))
    root.style.setProperty('--own-dark', accent && fitAccent(accent, 'dark'))
    if (!glides) return
    const end = () => delete root.dataset.gliding
    const timer = setTimeout(end, GLIDE_MS)
    return () => {
      clearTimeout(timer)
      end()
    }
  }, [theme, palette, accent])
  useEffect(() => {
    setWindowTheme(theme === 'system' ? null : theme).catch(() => {})
  }, [theme])
  useEffect(() => {
    document.documentElement.dataset.motion = motion ? 'on' : 'off'
  }, [motion])
  // Another window may have changed them, for example turned updates off.
  useEffect(() => {
    const again = () => setSettings(withSizes(readSettings()))
    window.addEventListener('storage', again)
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener('storage', again)
      window.removeEventListener('focus', again)
    }
  }, [])
  const change: ChangeSettings = (part) => {
    const now = readSettings()
    const next = { ...now, ...(typeof part === 'function' ? part(now) : part) }
    write(KEY, next)
    setSettings(withSizes(next))
  }
  return [settings, change]
}

export const SettingsContext = createContext<Settings>(DEFAULTS)
export const useSettings = () => useContext(SettingsContext)

/** Whether the window is dark now, also when it follows the system. */
export function useDark(): boolean {
  const { theme } = useSettings()
  const [system, setSystem] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystem(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return theme === 'system' ? system : theme === 'dark'
}
