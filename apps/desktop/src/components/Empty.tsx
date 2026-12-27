import type { ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

/** Stands where there is nothing yet, with what the user can do about it. */
export const Empty = (props: { icon: IconName; text: string; children?: ReactNode }) => (
  <div className="nothing">
    <span>
      <Icon name={props.icon} size={22} />
    </span>
    <p>{props.text}</p>
    {props.children}
  </div>
)
