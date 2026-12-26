import { useEffect, useState } from 'react'
import { type InputMethod, inputMethod } from '../api'
import { useTexts } from '../i18n'

/** The system does not say when it changes. */
const EVERY = 400
const SIGNS: Record<InputMethod, string> = { chinese: '中', japanese: 'あ', korean: '한', latin: '英' }

/** Shows what the user types with, as long as the text has the focus. */
export function TypingWith({ active }: { active: boolean }) {
  const t = useTexts()
  const [method, setMethod] = useState<InputMethod | null>(null)
  useEffect(() => {
    if (!active) return setMethod(null)
    let over = false
    let timer: ReturnType<typeof setTimeout>
    const ask = async () => {
      const now = document.hasFocus() ? await inputMethod().catch(() => null) : null
      if (over) return
      setMethod(now ?? null)
      timer = setTimeout(ask, EVERY)
    }
    ask()
    return () => {
      over = true
      clearTimeout(timer)
    }
  }, [active])
  if (!method) return null
  return (
    <span className={`typing-with ${method}`} role="img" aria-label={t.inputMethods[method]} title={t.inputMethods[method]}>
      {method === 'latin' ? t.latinSign : SIGNS[method]}
    </span>
  )
}
