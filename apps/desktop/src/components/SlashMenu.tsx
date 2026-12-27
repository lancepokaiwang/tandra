import { useEffect, useRef } from 'react'
import type { Command } from '../api'
import { useTexts } from '../i18n'

/** What can be called with a slash. The focus stays in the text. */
export function SlashMenu(props: {
  id: string
  /** `null` until the tool has said what there is. */
  commands: Command[] | null
  chosen: number
  onPick: (command: Command) => void
}) {
  const { id, commands, chosen } = props
  const t = useTexts()
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen])
  if (!commands) {
    return (
      <div className="mentions">
        <small role="status">{t.commandsLoading}</small>
      </div>
    )
  }
  const firstSkill = commands.findIndex((command) => command.skill)
  return (
    <div className="mentions slash">
      <ul role="listbox" id={id} aria-label={t.slashCommands} ref={list}>
        {commands.flatMap((command, i) => {
          const { name, hint, skill } = command
          const about = (!skill && t.commandHelp[name]) || command.description
          const heading = i === firstSkill ? t.skills : i === 0 ? t.slashCommands : undefined
          return [
            heading && (
              <li key={`group ${heading}`} role="presentation" className="heading">
                {heading}
              </li>
            ),
            <li
              key={`${skill} ${name}`}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === chosen}
              title={about ?? undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.onPick(command)}
            >
              <span className="name">/{name}</span>
              {hint && <code>{hint}</code>}
              {about && <small>{about}</small>}
            </li>,
          ]
        })}
      </ul>
    </div>
  )
}
