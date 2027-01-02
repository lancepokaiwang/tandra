import { type MouseEvent, useCallback, useRef } from 'react'
import { findFiles, listDir, openOutside, type Project, showInFileManager, type Subscription } from './api'
import type { ChatState } from './chats'
import { fileIcon } from './components/Icon'
import { type MenuItem, useMenu } from './components/Menu'
import { useTexts } from './i18n'
import { namesFile } from './markdown'

/** More of them in a menu help nobody. */
const MOST = 20

/** The files that the steps of a chat name, the last one first. */
export function usedFiles({ items, helpers }: Pick<ChatState, 'items' | 'helpers'>): string[] {
  const all = [...items, ...helpers.flatMap((one) => one.inside.items)]
  const lines = all.flatMap((item) => (item.kind === 'tool' ? item.title.split('\n') : item.kind === 'picture' ? [item.path] : []))
  const names = lines.map((line) => line.replace(/^[\w.-]+ · /, '').trim()).filter(namesFile)
  return [...new Set(names.reverse())].slice(0, 500)
}

/** Opens a file that an agent has named. If it can be more than one, the user chooses. */
export function useNamedFile(
  project: Project,
  tool: Subscription,
  chat: ChatState,
  onOpen: (path: string) => void,
  onError: (error: unknown) => void,
) {
  const openMenu = useMenu()
  const t = useTexts()
  const work = async (path: string, event: MouseEvent, full: boolean) => {
    // React forgets it after the click.
    const link = (event.target as Element).closest('a') ?? event.currentTarget
    const at = { ...event, currentTarget: link, clientX: event.clientX, clientY: event.clientY } as MouseEvent
    at.preventDefault = at.stopPropagation = () => {}
    const open = (file: string) => (/^(\/|[a-z]:)/i.test(file) ? openOutside(file) : onOpen(file))
    try {
      const found = await findFiles(project.id, path, { used: usedFiles(chat), tool, conversation: chat.conversation })
      if (found.length === 0) {
        const isFolder = await listDir(project.id, path).then(() => true, () => false)
        if (isFolder) await showInFileManager(project.id, path)
        else onError({ code: 'no_such_file', detail: path })
        return
      }
      // Not the one that the agent has named in full, so the user has to see that.
      if (found.length === 1 && (!full || found[0] === path)) return await open(found[0]!)
      const items: MenuItem[] = found.slice(0, MOST).map((file) => ({ label: file, icon: fileIcon(file), run: () => open(file) }))
      const rest = found.length - MOST
      openMenu(at, rest > 0 ? [...items, { label: t.moreFiles(rest), icon: 'search', disabled: true, run: () => {} }] : items)
    } catch (error) {
      onError(error)
    }
  }
  // A new function would draw every message again with each word of the agent.
  const latest = useRef(work)
  latest.current = work
  return useCallback((path: string, event: MouseEvent, full: boolean) => void latest.current(path, event, full), [])
}
