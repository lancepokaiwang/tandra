import { type ClipboardEvent, type KeyboardEvent, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chooseFiles, type Command, keepPicture, listFiles, onFilesDropped, type Project } from '../api'
import { nameOf, split } from '../attachments'
import { type Chats, type ChatState, isHeld } from '../chats'
import { useTexts } from '../i18n'
import { complete, mentionAt, search, withFolders } from '../mentions'
import { findCommands, slashAt, withOurs } from '../slash'
import { spoken } from '../timers'
import { Attachments } from './Attachments'
import { fileIcon, Icon } from './Icon'
import { SlashMenu } from './SlashMenu'
import { Suggestions } from './Suggestions'
import { TypingWith } from './TypingWith'

/** Where the user writes a message, with its files and those that wait. */
export function Composer(props: {
  chats: Chats
  id: string
  chat: ChatState
  project: Project
  /** Of the tool. */
  name: string
  visible: boolean
  input: RefObject<HTMLTextAreaElement | null>
  /** Something was written, so the tab must not make room for another one. */
  onUse: () => void
  onSent: () => void
  /** The user wants to plan a message with a form. */
  onSchedule: () => void
  onOpenFile: (path: string) => void
}) {
  const { chats, id, chat, project, name, input } = props
  /** The agent works in the folder. Writing a draft goes on without it. */
  const missing = !project.exists
  const t = useTexts()
  const text = chat.draft
  const listId = useId()
  const box = useRef<HTMLDivElement>(null)
  const report = (error: unknown) => chats.report(id, error)

  const [cursor, setCursor] = useState(0)
  const [focused, setFocused] = useState(false)
  /** The place of an @ that the user does not want to complete. */
  const [dismissed, setDismissed] = useState<number>()
  const [chosen, setChosen] = useState(0)
  const [paths, setPaths] = useState<string[]>()
  const mention = missing ? null : mentionAt(text, cursor)
  const start = mention?.start
  const open = start !== undefined && start !== dismissed
  // Files come and go, so they are read again for each @.
  useEffect(() => {
    if (!open) return
    let over = false
    listFiles(project.id).then(
      (files) => !over && setPaths(withFolders(files)),
      (error) => !over && report(error),
    )
    return () => {
      over = true
    }
  }, [open, start, project.id])
  /** The user does not want to complete the command. */
  const [plain, setPlain] = useState(false)
  const slash = missing || plain ? null : slashAt(text, cursor)
  const commands = useMemo(
    () => (slash === null ? [] : chat.commands && findCommands(withOurs(chat.commands), slash)),
    [chat.commands, slash],
  )
  /** Without one that fits, it is a text like any other. */
  const calls = slash !== null && commands?.length !== 0
  const [called, setCalled] = useState(0)
  useEffect(() => setCalled(0), [slash])
  const call = ({ name }: Command) => {
    const start = `/${name} `
    chats.write(id, start + text.slice(cursor).trimStart())
    goal.current = start.length
    setCursor(start.length)
    input.current?.focus()
    props.onUse()
  }
  const query = mention?.query
  const found = useMemo(() => (open && paths ? search(paths, query ?? '') : []), [open, paths, query])
  useEffect(() => setChosen(0), [query, open])
  const options = useRef<HTMLUListElement>(null)
  useEffect(() => {
    options.current?.children[chosen]?.scrollIntoView({ block: 'nearest' })
  }, [chosen])

  /** Where the cursor goes once the new text is there. */
  const goal = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (goal.current === undefined) return
    input.current?.setSelectionRange(goal.current, goal.current)
    goal.current = undefined
  })
  const pick = (path: string) => {
    const next = complete(text, start!, cursor, path)
    chats.write(id, next.text)
    goal.current = next.cursor
    setCursor(next.cursor)
    input.current?.focus()
    props.onUse()
  }

  // As high as the text, also where a long line wraps. The styles set the limit.
  const width = useWidth(input)
  useLayoutEffect(() => {
    const field = input.current
    // What is hidden has no height, and gets it when it is shown.
    if (!field || !props.visible) return
    field.style.height = 'auto'
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`
  }, [text, width, props.visible])

  const attach = (files: string[]) => {
    if (files.length === 0) return
    chats.attach(id, files)
    props.onUse()
    input.current?.focus()
  }
  // The window tells of files that are dropped anywhere in it.
  const drop = useRef(attach)
  drop.current = attach
  const droppable = props.visible && !chat.closed
  useEffect(() => {
    if (!droppable) return
    return onFilesDropped((files, x, y) => {
      const area = box.current?.closest('.chat')?.getBoundingClientRect()
      if (area && x >= area.left && x <= area.right && y >= area.top && y <= area.bottom) drop.current(files)
    })
  }, [droppable])

  const paste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files]
    // Office programs add a picture of the text that was copied.
    if (files.length === 0 || e.clipboardData.types.includes('text/plain')) return
    e.preventDefault()
    const pictures = files.filter((file) => file.type.startsWith('image/'))
    if (pictures.length < files.length) report(t.pasteOnlyPictures)
    Promise.all(pictures.map(async (file) => keepPicture(await toPng(file)))).then(attach, report)
  }

  const empty = !text.trim() && chat.files.length === 0
  const blocked = empty || chat.closed || missing
  const send = () => {
    if (blocked) return
    if (text.trim() === '/schedule') return props.onSchedule()
    if (!chat.busy) props.onSent()
    chats.submit(id)
  }
  const keys = (e: KeyboardEvent) => {
    // Enter also accepts a word of an input method, and must not send then.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (open && e.key === 'Escape') {
      e.preventDefault()
      return setDismissed(start)
    }
    if (calls && e.key === 'Escape') {
      e.preventDefault()
      return setPlain(true)
    }
    if (calls && commands) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
      if (step) {
        e.preventDefault()
        return setCalled((called + step + commands.length) % commands.length)
      }
      const command = commands[called] ?? commands[0]!
      // One that is there already needs no completion.
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && command.name !== slash)) {
        e.preventDefault()
        return call(command)
      }
    }
    if (open && found.length > 0) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
      if (step) {
        e.preventDefault()
        return setChosen((chosen + step + found.length) % found.length)
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        return pick(found[chosen] ?? found[0]!)
      }
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    send()
  }
  return (
    <div className="composing" ref={box}>
      <Queue chats={chats} id={id} chat={chat} missing={missing} onEdit={() => input.current?.focus()} />
      {calls && focused && <SlashMenu id={listId} commands={commands} chosen={called} onPick={call} />}
      {open && paths && (
        <div className="mentions">
          <small>{found.length > 0 ? t.filesFound : t.noFilesFound}</small>
          <ul role="listbox" id={listId} aria-label={t.filesFound} ref={options}>
            {found.map((path, i) => (
              <li
                key={path}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === chosen}
                // The focus stays in the text.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(path)}
              >
                <Icon name={path.endsWith('/') ? 'folder' : fileIcon(path)} size={14} />
                <span className="name">{nameOf(path)}</span>
                <small>{path.slice(0, path.lastIndexOf('/', path.length - 2) + 1)}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Attachments
        files={chat.files}
        root={project.path}
        onOpen={props.onOpenFile}
        onError={report}
        onRemove={(file) => chats.detach(id, file)}
      />
      <Suggestions
        chat={chat}
        onPick={(picked) => {
          chats.write(id, picked)
          goal.current = picked.length
          input.current?.focus()
          props.onUse()
        }}
      />
      <div className="composer">
        <button
          className="ghost"
          aria-label={t.attach}
          title={t.attach}
          disabled={chat.closed}
          onClick={() => chooseFiles().then(attach, report)}
        >
          <Icon name="attach" />
        </button>
        <textarea
          ref={input}
          rows={1}
          aria-label={t.message}
          aria-autocomplete="list"
          aria-controls={(open && paths) || (calls && commands) ? listId : undefined}
          aria-activedescendant={
            calls && commands ? `${listId}-${called}` : open && found.length > 0 ? `${listId}-${chosen}` : undefined
          }
          placeholder={t.messageHint(name)}
          value={text}
          disabled={chat.closed}
          onFocus={() => {
            setFocused(true)
            if (!missing) chats.prepare(id)
          }}
          onChange={(e) => {
            chats.write(id, e.target.value)
            setCursor(e.target.selectionStart)
            setDismissed(undefined)
            setPlain(false)
            props.onUse()
          }}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          onBlur={() => {
            setFocused(false)
            setDismissed(start)
          }}
          onPaste={paste}
          onKeyDown={keys}
        />
        <TypingWith active={focused} />
        {chat.busy && (
          <button aria-label={t.stop} title={t.stop} onClick={() => chats.interrupt(id)}>
            <Icon name="stop" />
          </button>
        )}
        {(!chat.busy || !empty) && (
          <button
            className="primary"
            aria-label={chat.busy ? t.queueAdd : t.send}
            title={chat.busy ? `${t.queueAdd}\n${t.queueHint}` : t.send}
            disabled={blocked}
            onClick={send}
          >
            <Icon name={chat.busy ? 'clock' : 'send'} />
          </button>
        )}
      </div>
    </div>
  )
}

function useWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(() => setWidth(element.current?.offsetWidth ?? 0))
    observer.observe(element.current!)
    return () => observer.disconnect()
  }, [element])
  return width
}

function Queue(props: { chats: Chats; id: string; chat: ChatState; missing: boolean; onEdit: () => void }) {
  const { chats, id, chat } = props
  const t = useTexts()
  if (chat.queue.length === 0) return null
  const held = isHeld(chat)
  return (
    <section className="queue" aria-label={t.queue}>
      <header>
        <small>{held ? t.queueHeld : t.queueHint}</small>
        {held && (
          <button disabled={chat.closed || props.missing} onClick={() => chats.push(id, chat.queue[0]!.id)}>
            <Icon name="send" size={13} />
            {t.queueNext}
          </button>
        )}
      </header>
      <ol>
        {chat.queue.map((one) => {
          const { text, files } = split(spoken(one.text))
          const pushed = chat.pushed === one.id
          return (
            <li key={one.id}>
              <Icon name="clock" size={13} />
              <span className="name" title={spoken(one.text)}>
                {text.trim() || files.map(nameOf).join(', ')}
              </span>
              {files.length > 0 && text.trim() && <small>+{files.length}</small>}
              {pushed ? (
                <small>{t.queuePushing}</small>
              ) : (
                <>
                  {!held && (
                    <button
                      title={t.queuePushHint}
                      disabled={chat.closed || chat.pushed !== null || props.missing}
                      onClick={() => chats.push(id, one.id)}
                    >
                      {t.queuePush}
                    </button>
                  )}
                  <button
                    className="ghost"
                    aria-label={t.queueEdit}
                    title={t.queueEdit}
                    onClick={() => {
                      chats.unqueue(id, one.id, true)
                      props.onEdit()
                    }}
                  >
                    <Icon name="edit" size={13} />
                  </button>
                  <button
                    className="ghost"
                    aria-label={t.queueRemove}
                    title={t.queueRemove}
                    onClick={() => chats.unqueue(id, one.id)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** The backend keeps PNG only. */
async function toPng(file: Blob): Promise<Blob> {
  if (file.type === 'image/png') return file
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('PNG'))), 'image/png'),
  )
}
