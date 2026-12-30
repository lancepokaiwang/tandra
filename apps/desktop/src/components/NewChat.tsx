import type { ReactNode } from 'react'
import type { Subscription } from '../api'
import { useTexts } from '../i18n'
import { useMenu } from './Menu'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

/** Asks with which AI the new chat should be. */
export function NewChatButton(props: {
  disabled: boolean
  onChat: (tool: Subscription) => void
  className?: string
  children: ReactNode
}) {
  const t = useTexts()
  const openMenu = useMenu()
  return (
    <button
      className={props.className}
      aria-label={t.newChat}
      title={t.newChat}
      aria-haspopup="menu"
      disabled={props.disabled}
      onClick={(e) =>
        openMenu(e, TOOLS.map((tool) => ({ label: t.newChatWith(t.programs[tool]), icon: tool, run: () => props.onChat(tool) })))
      }
    >
      {props.children}
    </button>
  )
}
