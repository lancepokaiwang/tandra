import { memo, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  type FileChange,
  openLink,
  openOutside,
  type Preview,
  readDiff,
  readFile,
  readOldPicture,
  readPicture,
} from '../api'
import { isPicture } from '../attachments'
import { parseDiff } from '../diff'
import type { Drafts } from '../drafts'
import { useLoaded } from '../hooks'
import { highlight } from '../highlight'
import { describeError, useTexts } from '../i18n'
import { insideProject, isExternal, localPath, renderMarkdown, resolveLink } from '../markdown'
import { CopyButton } from './CopyButton'
import { fileIcon, Icon } from './Icon'
import { TextEditor } from './TextEditor'

/** More rows than this make the window slow. */
const MAX_DIFF_LINES = 5000

/** Files that look different from their text. */
const RENDERED = /\.(md|markdown|svg)$/i

type Loaded = { preview: Preview; at: number }

export function FileView(props: {
  projectId: number
  path: string
  refresh: number
  /** Whether the folder of the project is missing. Then nothing is read. */
  missing: boolean
  /** Whether to start with the preview, where there is one. */
  preview?: boolean
  drafts: Drafts
  /** Opens another file, for links. */
  onOpen: (path: string) => void
  /** The user has changed something, so the tab must not make room for another one. */
  onUse: () => void
  /** A menu with other programs for this file. */
  onOpenIn: (event: MouseEvent) => void
}) {
  const t = useTexts()
  const { projectId, path, drafts } = props
  const [rendered, setRendered] = useState(props.preview ?? false)
  /** Counts what was saved here, after which the file is read again at once. */
  const [saved, setSaved] = useState(0)
  const { value, error } = useLoaded(
    path,
    props.refresh,
    async (): Promise<Loaded> => {
      const at = performance.now()
      return { preview: await readFile(projectId, path), at }
    },
    saved,
    props.missing,
  )
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(path))
  // What was read before the file was saved is old.
  const file = value && value.at >= (draft?.since ?? 0) ? value.preview : undefined
  const theirs = file?.kind === 'text' ? file.text : undefined
  const dirty = draft !== undefined && draft.text !== draft.before
  const conflict = dirty && theirs !== undefined && theirs !== draft.before && theirs !== draft.text
  // Nothing of the user is lost: it is saved, or the file has the same text now.
  const settled = draft !== undefined && !draft.saving && theirs !== undefined && (!dirty || theirs === draft.text)
  useEffect(() => {
    if (settled) drafts.drop(path)
  }, [settled, drafts, path])
  const shown: Preview | undefined =
    draft && !settled && (file === undefined || file.kind === 'text')
      ? { kind: 'text', text: draft.text, truncated: false, editable: true }
      : value?.preview
  const save = () => {
    if (!dirty || conflict || props.missing) return
    drafts.save(path).then(() => setSaved((n) => n + 1))
  }
  return (
    <Frame
      title={path}
      error={error ?? draft?.error}
      waiting={props.missing && !shown}
      action={
        <>
          {dirty && (
            <button className="primary" disabled={conflict || draft.saving || props.missing} title="Ctrl+S" onClick={save}>
              <Icon name="save" size={14} />
              {t.save}
            </button>
          )}
          {shown?.kind === 'text' && !shown.editable && !shown.truncated && <small>{t.readOnly}</small>}
          {shown?.kind === 'text' && RENDERED.test(path) && (
            <button onClick={() => setRendered(!rendered)}>
              <Icon name={rendered ? 'code' : 'image'} size={14} />
              {rendered ? t.source : t.preview}
            </button>
          )}
          <button
            className="ghost"
            aria-label={t.openThisFile}
            title={t.openThisFile}
            aria-haspopup="menu"
            onClick={props.onOpenIn}
          >
            <Icon name="external" size={14} />
          </button>
        </>
      }
    >
      {conflict && (
        <div className="notice conflict" role="alert">
          <span>{t.changedOutside}</span>
          <button onClick={() => drafts.drop(path)}>{t.takeTheirs}</button>
          <button
            onClick={() => {
              drafts.rebase(path, theirs)
              drafts.save(path).then(() => setSaved((n) => n + 1))
            }}
          >
            {t.keepMine}
          </button>
        </div>
      )}
      {dirty && error !== undefined && <p className="notice">{t.goneOutside}</p>}
      {shown && rendered && shown.kind === 'text' ? (
        <Rendered {...props} text={shown.text} truncated={shown.truncated} />
      ) : (
        shown && (
          <FileContent
            preview={shown}
            name={path}
            onSave={save}
            onChange={(text) => {
              if (shown.kind !== 'text') return
              drafts.edit(path, text, shown.text)
              props.onUse()
            }}
          />
        )
      )}
    </Frame>
  )
}

type DiffProps = Parameters<typeof TextDiff>[0]

export const DiffView = (props: DiffProps) =>
  isPicture(props.change.path) ? <PictureDiff {...props} /> : <TextDiff {...props} />

/** A picture before and after the change. */
function PictureDiff({ projectId, change, refresh, missing }: DiffProps) {
  const t = useTexts()
  const { kind, path } = change
  const { value, error } = useLoaded(
    path,
    refresh,
    async () => ({
      before: kind === 'added' || kind === 'untracked' ? null : await readOldPicture(projectId, change),
      after: kind === 'deleted' ? null : await readFile(projectId, path),
    }),
    0,
    missing,
  )
  const both = !!value?.before && !!value.after
  const side = (preview: Preview | null, title: string) =>
    preview && (
      <figure>
        {(both || kind === 'deleted') && <figcaption>{title}</figcaption>}
        <FileContent preview={preview} name={path} />
      </figure>
    )
  return (
    <Frame title={path} error={error} waiting={missing && !value}>
      {value && (
        <div className={both ? 'pictures both' : 'pictures'}>
          {side(value.before, t.pictureBefore)}
          {side(value.after, t.pictureAfter)}
        </div>
      )}
    </Frame>
  )
}

function TextDiff(props: {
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

function FileContent(props: {
  preview: Preview
  name: string
  onChange?: (text: string) => void
  onSave?: () => void
}) {
  const t = useTexts()
  const { preview, name, onChange, onSave } = props
  switch (preview.kind) {
    case 'text':
      if (preview.editable && onChange && onSave) {
        const ending = preview.text.includes('\r\n') ? '\r\n' : '\n'
        return (
          <TextEditor
            path={name}
            text={preview.text.replace(/\r\n?/g, '\n')}
            ending={ending}
            onChange={(text) => onChange(text.replaceAll('\n', ending))}
            onSave={onSave}
          />
        )
      }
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
  /** A file outside of the project could not be opened. */
  onError?: (error: unknown) => void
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
    const far = outside(root, link)
    if (far !== null) openOutside(far).catch(props.onError ?? (() => {}))
    else if (isExternal(link)) openLink(link).catch(() => {})
    else props.onOpen(resolveLink(path, link))
  }
  return (
    <article
      className="markdown"
      tabIndex={0}
      onClick={follow}
      onAuxClick={(e) => e.button === 1 && follow(e)}
    >
      <Markdown projectId={projectId} missing={missing} path={path} root={root} text={text} />
    </article>
  )
}

type MarkdownProps = { projectId: number; missing: boolean; path: string; root?: string; text: string }

/** The path of a file that is not in the project. In a file of it, `/` is the project itself. */
function outside(root: string | undefined, link: string): string | null {
  const path = localPath(link)
  return path?.startsWith('/') && !root?.startsWith('/') ? null : path
}

const Markdown = memo((props: MarkdownProps) => {
  const { projectId, missing, path, root, text } = props
  const element = useRef<HTMLDivElement>(null)
  // Agents write the names of files without a link.
  const html = useMemo(() => ({ __html: renderMarkdown(text, root !== undefined) }), [text, root])
  useEffect(() => {
    if (missing) return
    for (const image of element.current!.querySelectorAll<HTMLImageElement>('img[data-source]')) {
      const source = root === undefined ? image.dataset.source! : insideProject(root, image.dataset.source!)
      const far = outside(root, source)
      const reading = far === null ? readFile(projectId, resolveLink(path, source)) : readPicture(far)
      reading.then(
        (file) => {
          if (file.kind === 'image') image.src = file.data_url
          if (file.kind === 'text' && /\.svg/i.test(source))
            image.src = `data:image/svg+xml,${encodeURIComponent(file.text)}`
        },
        // The description stays.
        () => {},
      )
    }
  }, [projectId, missing, path, root, html])
  /** The corners of the code. They are new ones whenever the text has changed. */
  const [corners, setCorners] = useState<Element[]>([])
  useLayoutEffect(() => {
    const found = [...element.current!.querySelectorAll('.copy-code')]
    // Most messages have no code, and need not be drawn twice.
    setCorners((old) => (old.length + found.length === 0 ? old : found))
  }, [html])
  const t = useTexts()
  return (
    <>
      <div ref={element} dangerouslySetInnerHTML={html} />
      {corners.map((corner, i) =>
        createPortal(
          <CopyButton
            className=""
            label={t.copyCode}
            // The last line has an end of its own, which would run a command in a terminal.
            text={() => corner.parentElement?.querySelector('pre')?.textContent?.replace(/\n$/, '') ?? ''}
          />,
          corner,
          `${i}`,
        ),
      )}
    </>
  )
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
