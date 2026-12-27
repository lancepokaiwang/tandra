import { useState } from 'react'
import { deleteNote, listNotes, type Note, saveNote } from '../api'
import { useLoaded } from '../hooks'
import { describeError, timeAgo, useTexts } from '../i18n'
import { ConfirmDialog, Dialog, Form } from './Dialogs'
import { Icon } from './Icon'

/** They change seldom, so they are not read at every refresh. */
const EVERY = 5

/** What every agent should know about the project. The agents and the user write it. */
export function Notes(props: { projectId: number; refresh: number; open: boolean; onToggle: () => void }) {
  const t = useTexts()
  const [changes, setChanges] = useState(0)
  const { value, error } = useLoaded(`${props.projectId}`, Math.floor(props.refresh / EVERY), () => listNotes(props.projectId), changes)
  const [asked, setAsked] = useState<{ act: 'edit'; note?: Note } | { act: 'delete'; note: Note }>()
  const changed = () => setChanges((n) => n + 1)
  if (!value && error === undefined) return null
  return (
    <section className="task-group decisions notes" aria-label={t.notes}>
      <button className="ghost done-fold" aria-expanded={props.open} onClick={props.onToggle}>
        <Icon name="chevron" size={12} />
        {t.notes}
        {value && value.length > 0 && <span className="count">{value.length}</span>}
      </button>
      {props.open && (
        <>
          {error !== undefined && (
            <p role="alert" className="error">
              {describeError(error, t)}
            </p>
          )}
          {value?.length === 0 && <p className="empty">{t.noNotes}</p>}
          <ul>
            {value?.map((note) => (
              <li key={note.id}>
                <strong>{note.title}</strong>
                <p className="prose">{note.content}</p>
                <span className="note-foot">
                  <time dateTime={note.updated_at}>
                    {note.from ? t.agents[note.from] : t.byYou} · {timeAgo(note.updated_at, t)}
                  </time>
                  <button className="ghost" aria-label={t.editNamed(note.title)} title={t.editNamed(note.title)} onClick={() => setAsked({ act: 'edit', note })}>
                    <Icon name="edit" size={13} />
                  </button>
                  <button
                    className="ghost"
                    aria-label={t.deleteNamed(note.title)}
                    title={t.deleteNamed(note.title)}
                    onClick={() => setAsked({ act: 'delete', note })}
                  >
                    <Icon name="clear" size={13} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <button className="add-note" onClick={() => setAsked({ act: 'edit' })}>
            <Icon name="plus" size={13} />
            {t.addNote}
          </button>
        </>
      )}
      {asked?.act === 'edit' && (
        <NoteDialog projectId={props.projectId} note={asked.note} onSaved={changed} onClose={() => setAsked(undefined)} />
      )}
      {asked?.act === 'delete' && (
        <ConfirmDialog
          title={t.deleteNoteTitle}
          what={asked.note.title}
          texts={[t.deleteNoteText]}
          act={t.delete}
          onAct={async () => {
            await deleteNote(props.projectId, asked.note.id)
            changed()
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
    </section>
  )
}

function NoteDialog(props: { projectId: number; note?: Note; onSaved: () => void; onClose: () => void }) {
  const t = useTexts()
  const [title, setTitle] = useState(props.note?.title ?? '')
  const [content, setContent] = useState(props.note?.content ?? '')
  /** The note as the user has last seen it. */
  const [seen, setSeen] = useState(props.note)
  const [newer, setNewer] = useState<Note>()
  return (
    <Dialog form title={props.note ? t.editNote : t.addNote} onClose={props.onClose}>
      {(close) => (
        <Form
          close={close}
          act={t.save}
          ready={!!title.trim() && !!content.trim()}
          onSubmit={async () => {
            // An agent may have written into it since the dialog was opened.
            const now = seen && (await listNotes(props.projectId)).find((one) => one.id === seen.id)
            if (now && (now.title !== seen.title || now.content !== seen.content)) {
              setSeen(now)
              setNewer(now)
              return false
            }
            await saveNote(props.projectId, { id: props.note?.id ?? null, title: title.trim(), content: content.trim() })
            props.onSaved()
          }}
        >
          <label className="field">
            {t.taskTitle}
            <input autoFocus maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            {t.noteContent}
            <textarea rows={8} maxLength={4000} value={content} onChange={(e) => setContent(e.target.value)} />
          </label>
          {newer && (
            <div role="alert" className="newer-note">
              <p>{t.noteChanged}</p>
              <p className="prose">
                <b>{newer.title}</b>
                {'\n'}
                {newer.content}
              </p>
            </div>
          )}
        </Form>
      )}
    </Dialog>
  )
}
