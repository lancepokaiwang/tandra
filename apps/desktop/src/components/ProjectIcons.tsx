import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { choosePicture, keepDrawing, type Project, type ProjectIcon, readIcon, setIcon } from '../api'
import { Avatar } from './Icon'

type Icons = {
  icons: Record<number, ProjectIcon | null>
  /** Lets the user choose a picture. */
  choose: (project: Project) => Promise<void>
  /** Takes an SVG document. */
  draw: (project: Project, svg: string) => Promise<void>
  /** Goes back to the one that the project has itself. */
  reset: (project: Project) => Promise<void>
}
const IconsContext = createContext<Icons>({ icons: {}, choose: async () => {}, draw: async () => {}, reset: async () => {} })
export const useProjectIcons = () => useContext(IconsContext)

export function ProjectIconsProvider(props: { projects: Project[]; children: ReactNode }) {
  const [icons, setIcons] = useState<Icons['icons']>({})
  /** Asked once for each folder. */
  const asked = useRef(new Set<string>())
  const keep = (id: number, icon: ProjectIcon | null) => setIcons((all) => ({ ...all, [id]: icon }))
  useEffect(() => {
    for (const { id, path, exists } of props.projects) {
      const key = `${id} ${path}`
      if (!exists || asked.current.has(key)) continue
      asked.current.add(key)
      // Without a picture there is still the letter.
      readIcon(id).then((icon) => keep(id, icon), () => {})
    }
  }, [props.projects])
  const choose = async ({ id }: Project) => {
    const path = await choosePicture()
    if (path) keep(id, await setIcon(id, path))
  }
  const draw = async ({ id }: Project, svg: string) => keep(id, await keepDrawing(id, svg))
  const reset = async ({ id }: Project) => keep(id, await setIcon(id, null))
  return <IconsContext value={{ icons, choose, draw, reset }}>{props.children}</IconsContext>
}

export function ProjectAvatar({ project, number }: { project: Project; number?: number }) {
  return <Avatar name={project.name} number={number} icon={useProjectIcons().icons[project.id]?.url} />
}
