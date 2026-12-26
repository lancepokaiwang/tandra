import { createContext, useContext, useEffect, useState } from 'react'
import { listOpeners, type Opener } from './api'
import type { IconName } from './components/Icon'
import type { Texts } from './i18n'

/** The names are the same in every language. Those without one are described. */
export const OPENER_NAMES: Record<Opener, string> = {
  vscode: 'VS Code',
  vscode_insiders: 'VS Code Insiders',
  vscodium: 'VSCodium',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  antigravity: 'Antigravity',
  zed: 'Zed',
  sublime: 'Sublime Text',
  notepad_plus_plus: 'Notepad++',
  visual_studio: 'Visual Studio',
  intellij: 'IntelliJ IDEA',
  pycharm: 'PyCharm',
  webstorm: 'WebStorm',
  phpstorm: 'PhpStorm',
  goland: 'GoLand',
  clion: 'CLion',
  rider: 'Rider',
  rustrover: 'RustRover',
  android_studio: 'Android Studio',
  xcode: 'Xcode',
  git_bash: 'Git Bash',
}

export const openerName = (opener: Opener, t: Texts) => (opener === 'terminal' ? t.openTerminal : (OPENER_NAMES[opener] ?? opener))

export const openerIcon = (opener: Opener): IconName => {
  if (opener === 'vscode' || opener === 'antigravity') return opener
  return FOR_FOLDERS.includes(opener) ? 'shell' : 'external'
}

/** Those that open a folder only. */
export const FOR_FOLDERS: Opener[] = ['git_bash', 'terminal']

/**
 * The programs that are installed. VS Code is always offered, and says so if it
 * is missing. Those that this version has no name for are left out. A
 * terminal is part of every system.
 */
export function useFoundOpeners(): Opener[] {
  const [found, setFound] = useState<Opener[]>([])
  useEffect(() => {
    listOpeners().then(setFound, () => {})
  }, [])
  return ['vscode', ...found.filter((one) => one !== 'vscode' && one in OPENER_NAMES), 'terminal']
}

export const OpenersContext = createContext<Opener[]>(['vscode'])
export const useOpeners = () => useContext(OpenersContext)
