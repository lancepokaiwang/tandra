import type { ReactNode } from 'react'

/** Shortens the list below it. */
export function Filter(props: { label: string; value: string; onChange: (value: string) => void; children?: ReactNode }) {
  return (
    <div className="filter">
      <input
        type="search"
        aria-label={props.label}
        placeholder={props.label}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && props.value) props.onChange('')
        }}
      />
      {props.children}
    </div>
  )
}
