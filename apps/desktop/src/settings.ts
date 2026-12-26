import { createContext, useContext, useEffect, useState } from 'react'
import { setWindowTheme, type Subscription } from './api'
import type { Chosen } from './chats'
import type { Language } from './i18n'

export type ConversationOrder = 'time' | 'tool'

export const PALETTES = ['indigo', 'terracotta', 'steel', 'violet', 'forest'] as const
export type Palette = (typeof PALETTES)[number]

export type Settings = {
  language: 'system' | Language
  theme: 'system' | 'light' | 'dark'
  palette: Palette
  fontSize: number
  motion: boolean
  /** Whether the list of projects shows names, or only icons. */
  sidebar: boolean
  /** Whether projects show the list of files, changes and tasks. */
  browse: boolean
  /** The width of that list in pixels. */
  browseWidth: number
  conversationOrder: ConversationOrder
  autoUpdate: boolean
  /** What new chats with each tool start with. */
  chatDefaults: Partial<Record<Subscription, Chosen>>
}

export const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18, 20]

export const BROWSE_WIDTH = { min: 200, normal: 290, max: 900 }
/** What stays next to that list for the open file or chat. */
export const PREVIEW_MIN = 260

const KEY = 'tandra.settings'
const DEFAULTS: Settings = {
  language: 'system',
  theme: 'system',
  palette: 'indigo',
  fontSize: 13,
  motion: true,
  sidebar: true,
  browse: true,
  browseWidth: BROWSE_WIDTH.normal,
  conversationOrder: 'time',
  autoUpdate: true,
  chatDefaults: {},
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

/** Takes over only what is valid, because the file can come from any version. */
function read(): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {}
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}
  } catch {
    // Broken settings are the same as none.
  }
  const choose = <T>(value: unknown, allowed: readonly T[], fallback: T) =>
    allowed.includes(value as T) ? (value as T) : fallback
  return {
    language: choose(saved.language, ['system', 'zh-TW', 'en'], DEFAULTS.language),
    theme: choose(saved.theme, ['system', 'light', 'dark'], DEFAULTS.theme),
    palette: choose(saved.palette, PALETTES, DEFAULTS.palette),
    fontSize: choose(saved.fontSize, FONT_SIZES, DEFAULTS.fontSize),
    motion: choose(saved.motion, [true, false], DEFAULTS.motion),
    sidebar: choose(saved.sidebar, [true, false], DEFAULTS.sidebar),
    browse: choose(saved.browse, [true, false], DEFAULTS.browse),
    browseWidth:
      typeof saved.browseWidth === 'number' && Number.isFinite(saved.browseWidth)
        ? Math.max(BROWSE_WIDTH.min, Math.min(saved.browseWidth, BROWSE_WIDTH.max))
        : DEFAULTS.browseWidth,
    conversationOrder: choose(saved.conversationOrder, ['time', 'tool'], DEFAULTS.conversationOrder),
    autoUpdate: choose(saved.autoUpdate, [true, false], DEFAULTS.autoUpdate),
    chatDefaults: readChosen(saved.chatDefaults),
  }
}

export function useSettingsStore(): [Settings, (change: Partial<Settings>) => void] {
  const [settings, setSettings] = useState(read)
  const { theme, palette, motion } = settings
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    setWindowTheme(theme === 'system' ? null : theme).catch(() => {})
  }, [theme])
  useEffect(() => {
    document.documentElement.dataset.palette = palette
  }, [palette])
  useEffect(() => {
    document.documentElement.dataset.motion = motion ? 'on' : 'off'
  }, [motion])
  // Another window may have changed them, for example turned updates off.
  useEffect(() => {
    const again = () => setSettings(read())
    window.addEventListener('storage', again)
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener('storage', again)
      window.removeEventListener('focus', again)
    }
  }, [])
  const change = (part: Partial<Settings>) => {
    const next = { ...read(), ...part }
    localStorage.setItem(KEY, JSON.stringify(next))
    setSettings(next)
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
