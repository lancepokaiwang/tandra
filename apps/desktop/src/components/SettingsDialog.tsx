import { useEffect, useRef } from 'react'
import { describeError, useTexts } from '../i18n'
import { FONT_SIZES, PALETTES, type Palette, type Settings } from '../settings'
import type { Updates } from '../updates'
import { Icon } from './Icon'

const PALETTE_SWATCH: Record<Palette, { bg: string; dot: string }> = {
  indigo: { bg: '#1e2433', dot: '#818cf8' },
  terracotta: { bg: '#231f1c', dot: '#e88a4a' },
  steel: { bg: '#161f2c', dot: '#58a6ff' },
  violet: { bg: '#221c35', dot: '#c4b5fd' },
  forest: { bg: '#1f5145', dot: '#e8a33d' },
}

export function SettingsDialog(props: {
  settings: Settings
  onChange: (change: Partial<Settings>) => void
  updates: Updates
  onClose: () => void
}) {
  const t = useTexts()
  const dialog = useRef<HTMLDialogElement>(null)
  const { settings, onChange, updates } = props
  const { status } = updates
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
        <fieldset>
          <legend>{t.palette}</legend>
          <div className="palettes">
            {PALETTES.map((palette) => (
              <label key={palette} className="palette-option">
                <input
                  type="radio"
                  name="palette"
                  checked={settings.palette === palette}
                  onChange={() => onChange({ palette })}
                />
                <span
                  className="palette-chip"
                  aria-hidden="true"
                  style={
                    {
                      '--chip-bg': PALETTE_SWATCH[palette].bg,
                      '--chip-dot': PALETTE_SWATCH[palette].dot,
                    } as React.CSSProperties
                  }
                >
                  <i />
                </span>
                {t.palettes[palette]}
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
        {status?.supported && (
          <div className="setting">
            <span>
              <label htmlFor="auto-update">{t.autoUpdate}</label>
              <small>{t.autoUpdateHint}</small>
            </span>
            <input
              id="auto-update"
              className="switch"
              type="checkbox"
              checked={settings.autoUpdate}
              onChange={(e) => onChange({ autoUpdate: e.target.checked })}
            />
          </div>
        )}
        {status && (
          <div className="setting">
            <span>
              {t.version} <span>{status.version}</span>
              <small role="status">
                {!status.supported
                  ? t.updateUnsupported
                  : status.ready !== null
                    ? t.updateReady(status.ready)
                    : updates.latest && t.updateNone}
              </small>
            </span>
            {status.supported && status.ready === null && (
              <button disabled={updates.checking} onClick={updates.check}>
                {updates.checking ? t.updateChecking : t.updateCheck}
              </button>
            )}
          </div>
        )}
        {updates.error !== undefined && (
          <p role="alert" className="error">
            {describeError(updates.error, t)}
          </p>
        )}
      </div>
    </dialog>
  )
}
