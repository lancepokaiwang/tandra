import { useEffect, useRef } from 'react'
import { useTexts } from '../i18n'
import { FONT_SIZES, type Settings } from '../settings'
import { Icon } from './Icon'

export function SettingsDialog(props: {
  settings: Settings
  onChange: (change: Partial<Settings>) => void
  onClose: () => void
}) {
  const t = useTexts()
  const dialog = useRef<HTMLDialogElement>(null)
  const { settings, onChange } = props
  // The browser gives the focus back only when the dialog itself closes.
  const close = () => dialog.current?.close()
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog
      ref={dialog}
      className="settings"
      aria-labelledby="settings-title"
      onClose={props.onClose}
      // The dialog fills its own box, so only the area around it is the target.
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div className="settings-body">
        <header>
          <h2 id="settings-title">{t.settings}</h2>
          <button className="ghost" aria-label={t.close} onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        <fieldset>
          <legend>{t.appearance}</legend>
          <div className="themes">
            {(['system', 'light', 'dark'] as const).map((theme) => (
              <label key={theme} className="theme">
                <input
                  type="radio"
                  name="theme"
                  checked={settings.theme === theme}
                  onChange={() => onChange({ theme })}
                />
                <span className={`swatch ${theme}`} aria-hidden="true">
                  <i />
                  <i />
                </span>
                {t.themes[theme]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="setting">
          <span>{t.language}</span>
          <select
            value={settings.language}
            onChange={(e) => onChange({ language: e.target.value as Settings['language'] })}
          >
            <option value="system">{t.systemLanguage}</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </label>
        <label className="setting">
          <span>{t.terminalFontSize}</span>
          <select
            value={settings.fontSize}
            onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
          >
            {FONT_SIZES.map((size) => (
              <option key={size}>{size}</option>
            ))}
          </select>
        </label>
        <div className="setting">
          <span>
            <label htmlFor="motion">{t.motion}</label>
            <small>{t.motionHint}</small>
          </span>
          <input
            id="motion"
            className="switch"
            type="checkbox"
            checked={settings.motion}
            onChange={(e) => onChange({ motion: e.target.checked })}
          />
        </div>
      </div>
    </dialog>
  )
}
