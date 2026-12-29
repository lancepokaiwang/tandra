import { Component, type ReactNode } from 'react'
import { useTexts } from '../i18n'

type Props = {
  children: ReactNode
  hidden?: boolean
  /** Lies above the others, like the dialogs that it stands for. Closes them. */
  onClose?: () => void
  /** What the part has said about itself no longer counts while it is broken. */
  onTurn?: (broken: boolean) => void
}

/** Keeps an error inside of the part that has it, because the chats beside it go on. */
export class Broken extends Component<Props, { error?: { reason: unknown } }> {
  state: { error?: { reason: unknown } } = {}

  static getDerivedStateFromError = (reason: unknown) => ({ error: { reason } })

  componentDidCatch() {
    this.props.onTurn?.(true)
  }

  render() {
    const { error } = this.state
    const { children, hidden, onClose, onTurn } = this.props
    if (!error) return children
    const again = () => {
      this.setState({ error: undefined })
      onTurn?.(false)
    }
    const close = onClose && (() => {
      onClose()
      again()
    })
    return <Notice reason={error.reason} hidden={hidden} onRetry={again} onClose={close} />
  }
}

function Notice(props: { reason: unknown; hidden?: boolean; onRetry: () => void; onClose?: () => void }) {
  const t = useTexts()
  return (
    <div className={props.onClose ? 'broken above' : 'broken'} role="alert" hidden={props.hidden}>
      <p>{t.broken}</p>
      <pre>{props.reason instanceof Error ? props.reason.message : String(props.reason)}</pre>
      <footer>
        <button onClick={props.onRetry}>{t.retry}</button>
        {props.onClose && <button onClick={props.onClose}>{t.dismiss}</button>}
      </footer>
    </div>
  )
}
