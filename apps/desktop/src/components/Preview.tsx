import { memo, type ReactNode, useMemo } from 'react'
import { type FileChange, type Preview, readDiff, readFile } from '../api'
import { parseDiff } from '../diff'
import { useLoaded } from '../hooks'
import { highlight } from '../highlight'
import { describeError, useTexts } from '../i18n'
import { fileIcon, Icon } from './Icon'

/** More rows than this make the window slow. */
const MAX_DIFF_LINES = 5000

export function FileView(props: { projectId: number; path: string; refresh: number }) {
  const { value, error } = useLoaded(props.path, props.refresh, () =>
    readFile(props.projectId, props.path),
  )
  return (
    <Frame title={props.path} error={error}>
      {value && <FileContent preview={value} name={props.path} />}
    </Frame>
  )
}

export function DiffView(props: { projectId: number; change: FileChange; refresh: number }) {
  const { path, old_path } = props.change
  const { value, error } = useLoaded(`${old_path ?? ''}\0${path}`, props.refresh, () =>
    readDiff(props.projectId, props.change),
  )
  return (
    <Frame title={old_path ? `${old_path} → ${path}` : path} error={error}>
      {value && <DiffContent text={value.text} truncated={value.truncated} />}
    </Frame>
  )
}

function Frame(props: { title: string; error: unknown; children: ReactNode }) {
  const t = useTexts()
  return (
    <>
      <h3 title={props.title}>
        <Icon name={fileIcon(props.title)} />
        {props.title}
      </h3>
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
