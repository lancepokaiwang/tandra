import { useEffect, useState } from 'react'
import { copyText } from '../api'
import { useTexts } from '../i18n'
import { Icon } from './Icon'

/** Copies a text, and shows for a moment that it has. */
export function CopyButton(props: { className: string; label: string; text: () => string }) {
  const t = useTexts()
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), 1600)
    return () => clearTimeout(timer)
  }, [done])
  return (
    <button
      className={`ghost ${props.className}`}
      aria-label={props.label}
      title={done ? t.copied : props.label}
      onClick={() => copyText(props.text()).then(() => setDone(true), () => {})}
    >
      <Icon name={done ? 'check' : 'copy'} size={13} />
      <span className="unseen" role="status">
        {done && t.copied}
      </span>
    </button>
  )
}
