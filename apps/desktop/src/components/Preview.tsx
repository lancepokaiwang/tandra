import { memo, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { type FileChange, openLink, type Preview, readDiff, readFile } from '../api'
import { parseDiff } from '../diff'
import { useLoaded } from '../hooks'
import { highlight } from '../highlight'
import { describeError, useTexts } from '../i18n'
import { insideProject, isExternal, renderMarkdown, resolveLink } from '../markdown'
import { fileIcon, Icon } from './Icon'

/** More rows than this make the window slow. */
const MAX_DIFF_LINES = 5000

/** Files that look different from their text. */
const RENDERED = /\.(md|markdown|svg)$/i

export function FileView(props: {
  projectId: number
  path: string
  refresh: number
  /** Whether the folder of the project is missing. Then nothing is read. */
  missing: boolean
  /** Whether to start with the preview, where there is one. */
  preview?: boolean
  /** Opens another file, for links. */
  onOpen: (path: string) => void
}) {
  const t = useTexts()
  const [rendered, setRendered] = useState(props.preview ?? false)
  const { value, error } = useLoaded(
    props.path,
    props.refresh,
    () => readFile(props.projectId, props.path),
    0,
    props.missing,
  )
  return (
    <Frame
      title={props.path}
      error={error}
      waiting={props.missing && !value}
      action={
        value?.kind === 'text' &&
        RENDERED.test(props.path) && (
          <button onClick={() => setRendered(!rendered)}>
            <Icon name={rendered ? 'code' : 'image'} size={14} />
            {rendered ? t.source : t.preview}
          </button>
        )
      }
    >
      {value && rendered && value.kind === 'text' ? (
        <Rendered {...props} text={value.text} truncated={value.truncated} />
      ) : (
        value && <FileContent preview={value} name={props.path} />
      )}
    </Frame>
  )
}

export function DiffView(props: {
  projectId: number
  change: FileChange
  refresh: number
  missing: boolean
}) {
  const { path, old_path } = props.change
  const { value, error } = useLoaded(
    `${old_path ?? ''}\0${path}`,
    props.refresh,
    () => readDiff(props.projectId, props.change),
    0,
    props.missing,
  )
  return (
    <Frame
      title={old_path ? `${old_path} → ${path}` : path}
      error={error}
      waiting={props.missing && !value}
    >
      {value && <DiffContent text={value.text} truncated={value.truncated} />}
    </Frame>
  )
}

function Frame(props: {
  title: string
  error: unknown
  /** Whether there is nothing to show until the folder is back. */
  waiting: boolean
  action?: ReactNode
  children: ReactNode
}) {
  const t = useTexts()
  return (
    <>
      <h3 title={props.title}>
        <Icon name={fileIcon(props.title)} />
        <span className="name">{props.title}</span>
        {props.action}
      </h3>
      {props.waiting && props.error === undefined && <p className="hint">{t.missingFolder}</p>}
      {props.error !== undefined && (
        <p role="alert" className="error">
          {describeError(props.error, t)}
        </p>
      )}
      {props.children}
    </>
  )
}

function FileContent({ preview, name }: { preview: Preview; name: string }) {
  const t = useTexts()
  switch (preview.kind) {
    case 'text':
      return (
        <>
          {preview.truncated && <p className="notice">{t.truncated}</p>}
          <TextContent text={preview.text} path={name} />
        </>
      )
    case 'image':
      return (
        <div className="image">
          <img src={preview.data_url} alt={name} />
        </div>
      )
    case 'binary':
      return <p className="hint">{t.binary(formatSize(preview.size))}</p>
    case 'too_large':
      return <p className="hint">{t.tooLarge(formatSize(preview.size))}</p>
  }
}

function Rendered(props: {
  projectId: number
  missing: boolean
  path: string
  text: string
  truncated: boolean
  onOpen: (path: string) => void
}) {
  const { projectId, path, text } = props
  const t = useTexts()
  if (/\.svg$/i.test(path)) {
    return (
      <div className="image">
        <img src={`data:image/svg+xml,${encodeURIComponent(text)}`} alt={path} />
      </div>
    )
  }
  return (
    <>
      {props.truncated && <p className="notice">{t.truncated}</p>}
      <MarkdownPage
        projectId={projectId}
        missing={props.missing}
        path={path}
        text={text}
        onOpen={props.onOpen}
      />
    </>
  )
}

/** Markdown with links that open files of the project, or the browser. */
export function MarkdownPage(props: {
  projectId: number
  missing: boolean
  /** The file that the text is from. Links in it start there. */
  path: string
  /** The folder of the project, if links may have the full path. */
  root?: string
  text: string
  onOpen: (path: string) => void
}) {
  const { projectId, missing, path, root, text } = props
  const follow = (e: MouseEvent) => {
    let link = (e.target as Element).closest('a')?.getAttribute('href')
    if (!link) return
    // The window itself must never leave Tandra.
    e.preventDefault()
    if (link.startsWith('#')) {
      const id = decodeURIComponent(link.slice(1))
      const heading = [...e.currentTarget.querySelectorAll('[id]')].find((h) => h.id === id)
      heading?.scrollIntoView({ block: 'start' })
      return
    }
    if (root !== undefined) link = insideProject(root, link)
    if (isExternal(link)) openLink(link).catch(() => {})
    else props.onOpen(resolveLink(path, link))
  }
  return (
    <article
      className="markdown"
      tabIndex={0}
      onClick={follow}
      onAuxClick={(e) => e.button === 1 && follow(e)}
    >
      <Markdown projectId={projectId} missing={missing} path={path} text={text} />
    </article>
  )
}

type MarkdownProps = { projectId: number; missing: boolean; path: string; text: string }

const Markdown = memo((props: MarkdownProps) => {
  const { projectId, missing, path, text } = props
  const element = useRef<HTMLDivElement>(null)
  const html = useMemo(() => ({ __html: renderMarkdown(text) }), [text])
  useEffect(() => {
    if (missing) return
    for (const image of element.current!.querySelectorAll<HTMLImageElement>('img[data-source]')) {
      readFile(projectId, resolveLink(path, image.dataset.source!)).then(
        (file) => {
          if (file.kind === 'image') image.src = file.data_url
          if (file.kind === 'text' && /\.svg/i.test(image.dataset.source!))
            image.src = `data:image/svg+xml,${encodeURIComponent(file.text)}`
        },
        // The description stays.
        () => {},
      )
    }
  }, [projectId, missing, path, html])
  return <div ref={element} dangerouslySetInnerHTML={html} />
})

const TextContent = memo(({ text, path }: { text: string; path: string }) => {
  const count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  const numbers = Array.from({ length: count }, (_, i) => i + 1).join('\n')
  const html = highlight(path, text)
  return (
    <div className="code text" tabIndex={0}>
      <pre aria-hidden="true">{numbers}</pre>
      {html === null ? <pre>{text}</pre> : <pre dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  )
})

const DiffContent = memo(({ text, truncated }: { text: string; truncated: boolean }) => {
  const t = useTexts()
  const lines = useMemo(() => {
    const all = parseDiff(text)
    // The file names are already in the title.
    return all.filter((l) => l.kind !== 'meta' || !/^(diff|index|---|\+\+\+) /.test(l.text))
  }, [text])
  if (lines.length === 0) return <p className="hint">{t.noChanges}</p>
  return (
    <>
      {(truncated || lines.length > MAX_DIFF_LINES) && <p className="notice">{t.truncated}</p>}
      <div className="code" tabIndex={0}>
        <table>
          <tbody>
            {lines.slice(0, MAX_DIFF_LINES).map((line, i) => (
              <tr key={i} className={line.kind}>
                <td>{line.oldNo}</td>
                <td>{line.newNo}</td>
                <td>{line.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
})

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
