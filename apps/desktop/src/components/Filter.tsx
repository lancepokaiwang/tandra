import type { ReactNode } from 'react'

/** Shortens the list below it. */
export function Filter(props: { label: string; value: string; onChange: (value: string) => void; onEnter?: () => void; children?: ReactNode }) {
  return (
    <div className="filter">
      <input
        type="search"
        aria-label={props.label}
        placeholder={props.label}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape' && props.value) props.onChange('')
          if (e.key === 'Enter') props.onEnter?.()
        }}
      />
      {props.children}
    </div>
  )
}
