import { useEffect, useState } from 'react'
import { openOutside, readPicture } from '../api'
import { isPicture, nameOf } from '../attachments'
import { useTexts } from '../i18n'
import { insideProject } from '../markdown'
import { fileIcon, Icon } from './Icon'

/** The files of a message, or of one that is being written. */
export function Attachments(props: {
  files: string[]
  root: string
  /** For a file of the project. */
  onOpen: (path: string) => void
  onError: (error: unknown) => void
  onRemove?: (path: string) => void
}) {
  const t = useTexts()
  const { files, root, onRemove } = props
  if (files.length === 0) return null
  const open = (file: string) => {
    const inside = insideProject(root, encodeURI(file))
    // One outside keeps its full path.
    if (!/^(\/|[a-z]:)/i.test(inside)) props.onOpen(inside)
    else openOutside(file).catch(props.onError)
  }
  return (
    <ul className="attachments" aria-label={t.attached}>
      {files.map((file) => (
        <li key={file}>
          <button title={file} onClick={() => open(file)}>
            {isPicture(file) ? <Thumbnail path={file} /> : <Icon name={fileIcon(file)} size={14} />}
            <span className="name">{nameOf(file)}</span>
          </button>
          {onRemove && (
            <button className="close" aria-label={t.detach(nameOf(file))} onClick={() => onRemove(file)}>
              <Icon name="close" size={12} />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

function Thumbnail({ path }: { path: string }) {
  const [source, setSource] = useState<string>()
  useEffect(() => {
    let over = false
    readPicture(path).then(
      (picture) => !over && picture.kind === 'image' && setSource(picture.data_url),
      // The icon stays.
      () => {},
    )
    return () => {
      over = true
    }
  }, [path])
  return source ? <img src={source} alt="" /> : <Icon name="image" size={14} />
}
