import { Fragment, type KeyboardEvent, memo, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  type FileChange,
  openLink,
  openOutside,
  openPage,
  type Preview,
  readDiff,
  readFile,
  readOldPicture,
  readPicture,
} from '../api'
import { isPicture } from '../attachments'
import { type Comment, useComments } from '../comments'
import { type DiffLine, parseDiff } from '../diff'
import type { Drafts } from '../drafts'
import { useLoaded } from '../hooks'
import { highlight, highlightDiff } from '../highlight'
import { describeError, useTexts } from '../i18n'
import { insideProject, isExternal, localPath, renderMarkdown, resolveLink } from '../markdown'
import { CopyButton } from './CopyButton'
import { CommentForm, CommentsBar, CommentText } from './DiffComments'
import { fileIcon, Icon, type IconName } from './Icon'
import { TextEditor } from './TextEditor'

/** More rows than this make the window slow. */
const MAX_DIFF_LINES = 5000

/** Files that look different from their text. */
const RENDERED = /\.(md|markdown|svg|html?)$/i
const PAGE = /\.html?$/i
/** Nobody reads an address faster. */
const LOOK_MS = 700

/** An answer can link to a whole folder of them. */
const MOST_PICTURES = 8

type Loaded = { preview: Preview; at: number }

export function FileView(props: {
  projectId: number
  path: string
  refresh: number
  /** Whether the folder of the project is missing. Then nothing is read. */
  missing: boolean
  /**
   * With `preview` it starts as a page, where there is one. Without the word, a
   * file that is open stays as it is. A new object each time it is asked for.
   */
  request: { preview?: boolean }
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
  const [rendered, setRendered] = useState(props.request.preview ?? false)
  useEffect(() => {
    if (props.request.preview === false) setRendered(false)
  }, [props.request])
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
      {rendered && PAGE.test(path) ? (
        // Otherwise the error says that the file is gone.
        error === undefined && <PageView projectId={projectId} path={path} refresh={props.refresh + saved} missing={props.missing} unsaved={dirty} />
      ) : shown && rendered && shown.kind === 'text' ? (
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

type DiffProps = {
  projectId: number
  change: FileChange
  refresh: number
  missing: boolean
  /** Opens the changed file that comes before or after. Missing if there is no other. */
  onStep?: (by: Step) => void
  onEdit: () => void
}
export type Step = 1 | -1

/** A small button in the title. */
const Act = (props: { icon: IconName; label: string; off?: boolean; step?: Step; onClick: (e: MouseEvent) => void }) => (
  <button className="ghost" aria-label={props.label} title={props.label} disabled={props.off} data-step={props.step} onClick={props.onClick}>
    <Icon name={props.icon} size={14} />
  </button>
)

/** The ways from a change to the next one, and to its file. */
function FileActs({ change, missing, onStep, onEdit }: DiffProps) {
  const t = useTexts()
  return (
    <>
      <Act icon="back" label={t.previousFile} off={!onStep} step={-1} onClick={() => onStep!(-1)} />
      <Act icon="arrow" label={t.nextFile} off={!onStep} step={1} onClick={() => onStep!(1)} />
      <Act icon="edit" label={t.editFile} off={missing || change.kind === 'deleted'} onClick={onEdit} />
    </>
  )
}

export const DiffView = (props: DiffProps) =>
  isPicture(props.change.path) ? <PictureDiff {...props} /> : <TextDiff {...props} />

/** A picture before and after the change. */
function PictureDiff(props: DiffProps) {
  const { projectId, change, refresh, missing } = props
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
  return (
    <Frame title={path} error={error} waiting={missing && !value} action={<FileActs {...props} />}>
      {value && <Pictures name={path} deleted={kind === 'deleted'} {...value} />}
    </Frame>
  )
}

/** Those that there are, side by side. */
export function Pictures(props: { name: string; deleted: boolean; before?: Preview | null; after?: Preview | null }) {
  const t = useTexts()
  const { name, before, after } = props
  const both = !!before && !!after
  const side = (preview: Preview | null | undefined, title: string) =>
    preview && (
      <figure>
        {(both || props.deleted) && <figcaption>{title}</figcaption>}
        <FileContent preview={preview} name={name} />
      </figure>
    )
  return (
    <div className={both ? 'pictures both' : 'pictures'}>
      {side(before, t.pictureBefore)}
      {side(after, t.pictureAfter)}
    </div>
  )
}

/** The part that `by` leads to, counted from the last one or from what is seen now. After the end it starts again. */
function stepTo(rows: HTMLElement[], here: number | undefined, by: Step): number {
  const { top, bottom } = rows[0]!.closest('.code')!.getBoundingClientRect()
  const tops = rows.map((row) => row.getBoundingClientRect().top)
  let from = here
  if (from === undefined || from >= rows.length || tops[from]! < top - 1 || tops[from]! >= bottom) {
    // Going back leads to the start of the one that is only seen in part.
    from = by === 1 ? tops.findLastIndex((one) => one <= top + 1) : tops.findIndex((one) => one >= top - 1)
    if (from < 0) from = by === 1 ? -1 : rows.length
  }
  return (from + by + rows.length) % rows.length
}

function TextDiff(props: DiffProps) {
  const t = useTexts()
  /** The part of the change that the buttons have led to. */
  const [here, setHere] = useState<number>()
  const { path, old_path } = props.change
  const { value, error } = useLoaded(
    `${old_path ?? ''}\0${path}`,
    props.refresh,
    () => readDiff(props.projectId, props.change),
    0,
    props.missing,
  )
  // Lines of the file have a sign before them.
  const parts = useMemo(() => value?.text.match(/^@@ /gm)?.length ?? 0, [value?.text])
  const step = (by: Step) => (e: MouseEvent) => {
    const rows = [...e.currentTarget.closest('.content')!.querySelectorAll<HTMLElement>('tr.hunk')]
    if (rows.length === 0) return
    const next = stepTo(rows, here, by)
    setHere(next)
    rows[next]!.scrollIntoView({ block: 'start' })
  }
  return (
    <Frame
      title={old_path ? `${old_path} → ${path}` : path}
      error={error}
      waiting={props.missing && !value}
      action={
        <>
          <Act icon="up" label={t.previousHunk} off={parts < 2} onClick={step(-1)} />
          <Act icon="down" label={t.nextHunk} off={parts < 2} onClick={step(1)} />
          <FileActs {...props} />
        </>
      }
    >
      {value && <DiffContent path={path} text={value.text} truncated={value.truncated} here={here} />}
      {value && <CommentsBar missing={props.missing} />}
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

/**
 * A web page, with its scripts. It has no origin, so it can neither reach this
 * window nor what Tandra can do.
 */
function PageView(props: { projectId: number; path: string; refresh: number; missing: boolean; unsaved: boolean }) {
  const { projectId, path } = props
  const t = useTexts()
  const frame = useRef<HTMLIFrameElement>(null)
  /** An address that the page wants to open. Its scripts can ask for that too, so the user decides. */
  const [far, setFar] = useState<{ link: string; since: number }>()
  const { value } = useLoaded(path, props.refresh, () => openPage(projectId, path), 0, props.missing)
  useEffect(() => {
    const hear = ({ source, data }: MessageEvent) => {
      const link = (data as { tandraLink?: unknown } | null)?.tandraLink
      if (source === null || source !== frame.current?.contentWindow) return
      if (typeof link !== 'string' || link.length > 2000) return
      // What is shown is exactly what opens.
      const url = URL.canParse(link) ? new URL(link) : undefined
      if (!url || !/^https?:$/.test(url.protocol)) return
      // The first one stays, so that a page cannot exchange it below the mouse.
      setFar((old) => old ?? { link: url.href, since: performance.now() })
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])
  return (
    <>
      {props.unsaved && <p className="notice">{t.pageUnsaved}</p>}
      {far !== undefined && (
        <div className="notice far-link" role="status">
          <span>{t.pageLink(far.link)}</span>
          <button
            onClick={() => {
              // A click that was meant for the page, or for the bar before.
              if (performance.now() - far.since < LOOK_MS) return
              setFar(undefined)
              openLink(far.link).catch(() => {})
            }}
          >
            {t.pageLinkOpen}
          </button>
          <button onClick={() => setFar(undefined)}>{t.cancel}</button>
        </div>
      )}
      {value && <iframe key={value.version} ref={frame} className="page" title={path} src={value.url} sandbox="allow-scripts allow-forms" />}
    </>
  )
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
  /** `full` if the link had the whole path. */
  onOpen: (path: string, event: MouseEvent, full: boolean) => void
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
    const full = localPath(link) !== null
    if (root !== undefined) link = insideProject(root, link)
    const far = outside(root, link)
    if (far !== null) openOutside(far).catch(props.onError ?? (() => {}))
    else if (isExternal(link)) openLink(link).catch(() => {})
    else props.onOpen(resolveLink(path, link), e, full)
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
  /** An answer only names the pictures of the project, so they are shown below. */
  const [linked, setLinked] = useState<{ source: string; url: string }[]>([])
  const known = useRef(new Map<string, string>())
  useEffect(() => {
    if (missing || root === undefined) return
    const links = [...element.current!.querySelectorAll('a[href]')].map((link) => insideProject(root, link.getAttribute('href')!))
    const wanted = [...new Set(links)].filter((link) => !isExternal(link) && outside(root, link) === null && isPicture(link)).slice(0, MOST_PICTURES)
    let over = false
    const show = () => {
      const all = wanted.flatMap((source) => {
        const url = known.current.get(source)
        return url === undefined ? [] : [{ source, url }]
      })
      if (!over) setLinked((old) => (old.length + all.length === 0 ? old : all))
    }
    show()
    for (const source of wanted) {
      if (known.current.has(source)) continue
      readFile(projectId, resolveLink(path, source)).then(
        (file) => {
          if (file.kind !== 'image') return
          known.current.set(source, file.data_url)
          show()
        },
        // The link stays.
        () => {},
      )
    }
    return () => {
      over = true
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
      {linked.map(({ source, url }) => (
        <a key={source} href={source} className="made">
          <img src={url} alt={decodeURI(source)} />
        </a>
      ))}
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

const NO_COMMENTS: Comment[] = []
const silent = () => () => {}
const none = () => NO_COMMENTS

type Place = Pick<Comment, 'line' | 'old' | 'code'>
const placeOf = ({ newNo, oldNo, text }: DiffLine): Place | undefined =>
  newNo !== undefined ? { line: newNo, old: false, code: text } : oldNo !== undefined ? { line: oldNo, old: true, code: text } : undefined
/** The same number can stand for another line after the next change. */
const isAt = (a: Place, b: Place) => a.line === b.line && a.old === b.old && a.code === b.code
const keyAt = ({ line, old, code }: Place) => `${old} ${line} ${code}`

export const DiffContent = memo((props: { path: string; text: string; truncated: boolean; /** The part that is marked. */ here?: number }) => {
  const { path, text, truncated, here } = props
  const t = useTexts()
  const shared = useComments()
  const all = useSyncExternalStore(shared?.comments.subscribe ?? silent, shared?.comments.all ?? none)
  /** The line on which the user writes now. */
  const [writing, setWriting] = useState<Place>()
  /** What is written there, which outlives its line. */
  const written = useRef('')
  const lines = useMemo(() => {
    const all = parseDiff(text)
    // The file names are already in the title.
    return all.filter((l) => l.kind !== 'meta' || !/^(diff|index|---|\+\+\+) /.test(l.text)).slice(0, MAX_DIFF_LINES + 1)
  }, [text])
  const html = useMemo(() => highlightDiff(path, lines.slice(0, MAX_DIFF_LINES)), [path, lines])
  const marked = useMemo(() => lines.flatMap((line, i) => (line.kind === 'hunk' ? i : []))[here ?? -1], [lines, here])
  const ours = useMemo(() => all.filter((one) => one.path === path), [all, path])
  const shown = useMemo(() => new Set(lines.flatMap((line) => placeOf(line) ?? []).map(keyAt)), [lines])
  const begin = useCallback((place: Place) => {
    written.current = ''
    setWriting(place)
  }, [])
  const form = writing && shared && (
    <CommentForm
      written={written}
      onClose={() => setWriting(undefined)}
      onAdd={(text) => {
        shared.comments.add({ path, ...writing, text })
        setWriting(undefined)
      }}
    />
  )
  const lost = ours.filter((one) => !shown.has(keyAt(one)))
  /** The lines are many, so only the first one is reached with Tab. */
  const move = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step || !(e.target as Element).matches('td > button')) return
    e.preventDefault()
    const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>('td > button')]
    buttons[buttons.indexOf(e.target as HTMLElement) + step]?.focus()
  }
  if (lines.length === 0 && lost.length === 0 && !form) return <p className="hint">{t.noChanges}</p>
  const first = lines.findIndex((line) => placeOf(line))
  return (
    <>
      {lost.map((one) => (
        <CommentText key={one.id} comment={one} moved />
      ))}
      {writing && !shown.has(keyAt(writing)) && form}
      {(truncated || lines.length > MAX_DIFF_LINES) && <p className="notice">{t.truncated}</p>}
      <div className="code" tabIndex={0}>
        <table>
          <tbody onKeyDown={move}>
            {lines.slice(0, MAX_DIFF_LINES).map((line, i) => {
              const place = placeOf(line)
              const said = place && ours.length > 0 ? ours.filter((one) => isAt(one, place)) : []
              return (
                <Fragment key={i}>
                  <DiffRow line={line} html={html[i]} here={i === marked} first={i === first} onComment={shared ? begin : undefined} />
                  {said.map((one) => (
                    <tr key={one.id} className="commented">
                      <td colSpan={3}>
                        <CommentText comment={one} />
                      </td>
                    </tr>
                  ))}
                  {writing && place && isAt(writing, place) && (
                    <tr className="commented">
                      <td colSpan={3}>{form}</td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
})

const DiffRow = memo((props: { line: DiffLine; html: string | undefined; here: boolean; first: boolean; onComment?: (place: Place) => void }) => {
  const { line, html, here, first, onComment } = props
  const t = useTexts()
  const place = placeOf(line)
  const number = (no: number | undefined, own: boolean) => {
    if (!place || !own || !onComment) return no
    const label = place.old ? t.commentOnOld(place.line) : t.commentOn(place.line)
    return (
      <button aria-label={label} title={label} tabIndex={first ? 0 : -1} onClick={() => onComment(place)}>
        {no}
      </button>
    )
  }
  return (
    <tr className={here ? `${line.kind} here` : line.kind}>
      <td>{number(line.oldNo, line.newNo === undefined)}</td>
      <td>{number(line.newNo, line.newNo !== undefined)}</td>
      {html === undefined ? <td key="plain">{line.text}</td> : <td key="colored" dangerouslySetInnerHTML={{ __html: html }} />}
    </tr>
  )
})

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
