import { autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState } from '@codemirror/state'
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { useEffect, useRef, useState } from 'react'
import { nameOf } from '../attachments'
import { useTexts } from '../i18n'
import { Icon } from './Icon'

/** A change that did not come from the user. */
const Outside = Annotation.define<boolean>()

/** An editor for one text file. Lines end with `\n` here, whatever the file has. */
export function TextEditor(props: {
  path: string
  text: string
  onChange: (text: string) => void
  onSave: () => void
  /** How lines end in the file. */
  ending: string
}) {
  const { path, text } = props
  const t = useTexts()
  const holder = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const [wrap, setWrap] = useState(false)
  const [where, setWhere] = useState({ line: 1, column: 1, selected: 0 })
  const [language, setLanguage] = useState('')
  const wrapping = useRef(new Compartment())
  /** The words of the editor itself, which change with the language. */
  const wording = useRef(new Compartment())
  const words = [EditorState.phrases.of(t.editorPhrases), EditorView.contentAttributes.of({ 'aria-label': t.editorText(nameOf(path)) })]
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    const speaks = new Compartment()
    const editor = new EditorView({
      parent: holder.current!,
      state: EditorState.create({
        doc: latest.current.text,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentUnit.of(indentOf(latest.current.text)),
          indentOnInput(),
          syntaxHighlighting(classHighlighter),
          bracketMatching(),
          closeBrackets(),
          autocompletion(),
          // Words of the file, also where the language has nothing to offer.
          EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          wording.current.of(words),
          speaks.of([]),
          wrapping.current.of([]),
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => (latest.current.onSave(), true) },
            { key: 'Alt-z', preventDefault: true, run: () => (setWrap((on) => !on), true) },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...completionKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((one) => one.annotation(Outside))) {
              latest.current.onChange(update.state.doc.toString())
            }
            if (!update.docChanged && !update.selectionSet) return
            const { main, ranges } = update.state.selection
            const line = update.state.doc.lineAt(main.head)
            const selected = ranges.reduce((sum, range) => sum + range.to - range.from, 0)
            setWhere({ line: line.number, column: main.head - line.from + 1, selected })
          }),
        ],
      }),
    })
    view.current = editor
    let over = false
    const found = LanguageDescription.matchFilename(languages, nameOf(path))
    setLanguage(found?.name ?? '')
    found?.load().then(
      (support) => !over && editor.dispatch({ effects: speaks.reconfigure(support) }),
      // It stays plain text.
      () => {},
    )
    return () => {
      over = true
      editor.destroy()
    }
  }, [path])

  // Without a new editor, which would forget the cursor and what can be undone.
  useEffect(() => {
    view.current!.dispatch({ effects: wording.current.reconfigure(words) })
  }, [t])

  // Only the part that is different, so that the cursor and the view stay.
  useEffect(() => {
    const editor = view.current!
    const old = editor.state.doc.toString()
    if (old === text) return
    const most = Math.min(old.length, text.length)
    let from = 0
    while (from < most && old[from] === text[from]) from++
    let end = 0
    while (end < most - from && old[old.length - 1 - end] === text[text.length - 1 - end]) end++
    editor.dispatch({
      changes: { from, to: old.length - end, insert: text.slice(from, text.length - end) },
      annotations: Outside.of(true),
    })
  }, [text, path])

  useEffect(() => {
    view.current!.dispatch({ effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []) })
  }, [wrap, path])

  return (
    <div className="text-editor">
      {/* The menu key and a right click give the menu of the tab. */}
      <div className="editor-holder" ref={holder} />
      <footer className="editor-status">
        <span>{t.cursorAt(where.line, where.column)}</span>
        {where.selected > 0 && <span>{t.selectedCount(where.selected)}</span>}
        <button className="ghost" aria-pressed={wrap} title={`${t.wrapLines} (Alt+Z)`} onClick={() => setWrap(!wrap)}>
          <Icon name="wrap" size={13} />
          {t.wrapLines}
        </button>
        <span>{props.ending === '\r\n' ? 'CRLF' : 'LF'}</span>
        {language && <span>{language}</span>}
      </footer>
    </div>
  )
}

/** What the file uses already: a tab, or the smallest number of spaces. */
export function indentOf(text: string): string {
  let least = 0
  for (const [, space] of text.slice(0, 50_000).matchAll(/^(\t| +)\S/gm)) {
    if (space === '\t') return '\t'
    const count = space!.length
    // One alone is the middle of a comment.
    if (count > 1 && (least === 0 || count < least)) least = count
  }
  return ' '.repeat(Math.min(least || 2, 8))
}
