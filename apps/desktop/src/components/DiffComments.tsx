import { type RefObject, useState, useSyncExternalStore } from 'react'
import { type Comment, useComments } from '../comments'
import { useTexts } from '../i18n'
import { Icon } from './Icon'
import { useMenu } from './Menu'

const TOOLS = ['claude', 'codex', 'antigravity'] as const


export function CommentText({ comment, moved }: { comment: Comment; moved?: boolean }) {
  const t = useTexts()
  const shared = useComments()
  return (
    <div className="comment">
      {moved && (
        <small>
          {t.commentMoved(comment.line)} {comment.code.trim() && <code>{comment.code.trim()}</code>}
        </small>
      )}
      <p>{comment.text}</p>
      <button className="ghost" aria-label={t.commentRemove} title={t.commentRemove} onClick={() => shared?.comments.remove(comment.id)}>
        <Icon name="close" size={12} />
      </button>
    </div>
  )
}

/** `written` keeps the text if the form has to move. */
export function CommentForm(props: { written: RefObject<string>; onAdd: (text: string) => void; onClose: () => void }) {
  const { written, onAdd, onClose } = props
  const t = useTexts()
  const [text, setText] = useState(written.current)
  const add = () => {
    if (text.trim()) onAdd(text.trim())
  }
  return (
    <div className="comment">
      <textarea
        autoFocus
        rows={2}
        aria-label={t.commentText}
        value={text}
        onChange={(e) => {
          written.current = e.target.value
          setText(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape' && !text.trim()) onClose()
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) add()
        }}
      />
      <button onClick={onClose}>{t.cancel}</button>
      <button className="primary" disabled={!text.trim()} onClick={add}>
        {t.commentAdd}
      </button>
    </div>
  )
}

const NONE: Comment[] = []

/** The comments of all files, on their way to an AI. */
export function CommentsBar({ missing }: { missing: boolean }) {
  const t = useTexts()
  const openMenu = useMenu()
  const shared = useComments()
  const all = useSyncExternalStore(shared?.comments.subscribe ?? (() => () => {}), shared?.comments.all ?? (() => NONE))
  if (!shared) return null
  if (all.length === 0) return <p className="notice">{t.commentsHint}</p>
  return (
    <div className="comments-bar">
      <strong>{t.comments(all.length)}</strong>
      <button onClick={() => shared.comments.clear()}>{t.commentsClear}</button>
      <button
        className="primary"
        aria-haspopup="menu"
        disabled={missing}
        onClick={(e) =>
          openMenu(e, [
            ...shared.readers().map(({ key, label, tool }) => ({ label, icon: tool, run: () => shared.onSend(key) })),
            ...TOOLS.map((tool) => ({ label: t.newChatWith(t.programs[tool]), icon: tool, run: () => shared.onSend(tool) })),
          ])
        }
      >
        {t.commentsSend}
      </button>
    </div>
  )
}
