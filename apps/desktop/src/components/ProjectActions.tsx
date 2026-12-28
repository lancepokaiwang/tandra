import { createContext, type ReactNode, useContext, useState } from 'react'
import type { Project } from '../api'
import { useTexts } from '../i18n'
import { ConfirmDialog, RenameDialog } from './Dialogs'
import { IconDesigner } from './IconDesigner'
import { useProjectIcons } from './ProjectIcons'
import { type MenuItem, usePathItems } from './Menu'

const ActionsContext = createContext<(project: Project) => MenuItem[]>(() => [])
/** The menu of a project. */
export const useProjectActions = () => useContext(ActionsContext)

export function ProjectActionsProvider(props: {
  /** How many chats and terminals run in each project. */
  live: Record<number, number>
  onRename: (project: Project, name: string) => Promise<void>
  onRemove: (project: Project) => Promise<void>
  children: ReactNode
}) {
  const t = useTexts()
  const pathItems = usePathItems()
  const pictures = useProjectIcons()
  const [asked, setAsked] = useState<{ act: 'rename' | 'remove' | 'design'; project: Project }>()
  const items = (project: Project): MenuItem[] => [
    ...pathItems(project),
    { label: t.rename, icon: 'edit', run: () => setAsked({ act: 'rename', project }) },
    ...(project.exists ? [{ label: t.chooseIcon, icon: 'image' as const, run: () => pictures.choose(project) }] : []),
    // Null says that there is none, and not that nobody has looked yet.
    ...(project.exists && pictures.icons[project.id] === null
      ? [{ label: t.designIcon, icon: 'spark' as const, run: () => setAsked({ act: 'design', project }) }]
      : []),
    ...(pictures.icons[project.id]?.own ? [{ label: t.resetIcon, icon: 'refresh' as const, run: () => pictures.reset(project) }] : []),
    { label: t.removeProject, icon: 'clear', run: () => setAsked({ act: 'remove', project }) },
  ]
  const close = () => setAsked(undefined)
  return (
    <ActionsContext value={items}>
      {props.children}
      {asked?.act === 'rename' && (
        <RenameDialog project={asked.project} onRename={(name) => props.onRename(asked.project, name)} onClose={close} />
      )}
      {asked?.act === 'design' && (
        <IconDesigner
          project={asked.project.id}
          name={asked.project.name}
          onPick={(svg) => pictures.draw(asked.project, svg)}
          onClose={close}
        />
      )}
      {asked?.act === 'remove' && (
        <ConfirmDialog
          title={t.removeTitle(asked.project.name)}
          what={asked.project.path}
          texts={[t.removeText, ...(props.live[asked.project.id] ? [t.removeLive] : [])]}
          act={t.remove}
          onAct={() => props.onRemove(asked.project)}
          onClose={close}
        />
      )}
    </ActionsContext>
  )
}
