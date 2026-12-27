import { type ReactNode, useEffect, useRef, useState } from 'react'
import { notify, type Project } from '../api'
import { describeError, useTexts } from '../i18n'
import { FONT_SIZES, PALETTES, type Palette, type Settings } from '../settings'
import { PLACES } from '../sidebar'
import { chime } from '../sound'
import type { Updates } from '../updates'
import { Accounts } from './Accounts'
import { Icon, type IconName } from './Icon'
import { placeNames } from './ProjectList'
import { Records } from './Records'

const PALETTE_SWATCH: Record<Palette, { bg: string; dot: string }> = {
  indigo: { bg: '#1e2433', dot: '#818cf8' },
  terracotta: { bg: '#231f1c', dot: '#e88a4a' },
  steel: { bg: '#161f2c', dot: '#58a6ff' },
  violet: { bg: '#221c35', dot: '#c4b5fd' },
  forest: { bg: '#1f5145', dot: '#e8a33d' },
}

type Page = 'general' | 'looks' | 'accounts' | 'records' | 'notices' | 'terminal' | 'updates'
const ICONS: Record<Page, IconName> = {
  general: 'settings',
  looks: 'image',
  accounts: 'plug',
  records: 'task',
  notices: 'bell',
  terminal: 'shell',
  updates: 'refresh',
}

/** A click scrolls for so long. */
const GLIDE_MS = 1000

const Section = (props: { id: Page; title: string; children: ReactNode }) => (
  <section id={`settings-${props.id}`} aria-label={props.title}>
    <h3>{props.title}</h3>
    {props.children}
  </section>
)

export function SettingsDialog(props: {
  settings: Settings
  onChange: (change: Partial<Settings>) => void
  updates: Updates
  projects: Project[]
  onClose: () => void
}) {
  const t = useTexts()
  const dialog = useRef<HTMLDialogElement>(null)
  const { settings, onChange, updates } = props
  const { status } = updates
  // The browser gives the focus back only when the dialog itself closes.
  const close = () => dialog.current?.close()
  useEffect(() => dialog.current?.showModal(), [])
  const [problem, setProblem] = useState<unknown>()
  const pages = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<Page>('general')
  const titles = {
    general: t.general,
    looks: t.looks,
    accounts: t.aiAccounts,
    records: t.records,
    notices: t.notifications,
    terminal: t.programs.shell,
    updates: t.updatesSection,
  }
  const clicked = useRef(-Infinity)
  /**
   * Marks the section that is at the top. At the end it is the last one, unless
   * the user has just clicked on one that cannot come to the top.
   */
  const follow = () => {
    const area = pages.current!
    const sections = [...area.querySelectorAll<HTMLElement>(':scope > section')]
    const atEnd = area.scrollTop + area.clientHeight >= area.scrollHeight - 2
    const { top } = area.getBoundingClientRect()
    const here = sections.findLast((section) => section.getBoundingClientRect().top <= top + 40)
    const wanted = performance.now() - clicked.current < GLIDE_MS && sections.find((section) => section.id === `settings-${current}`)
    const now = atEnd ? wanted || sections.at(-1) : here
    if (now) setCurrent(now.id.slice('settings-'.length) as Page)
  }
  return (
    <dialog
      ref={dialog}
      className="settings wide"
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
        <div className="settings-pages">
          <nav aria-label={t.settings}>
            {(Object.keys(titles) as Page[]).filter((id) => id !== 'updates' || status).map((id) => (
              <button
                key={id}
                aria-current={id === current ? 'true' : undefined}
                onClick={() => {
                  setCurrent(id)
                  clicked.current = performance.now()
                  pages.current!.querySelector(`#settings-${id}`)!.scrollIntoView({ block: 'start' })
                }}
              >
                <Icon name={ICONS[id]} />
                {titles[id]}
              </button>
            ))}
          </nav>
          <div className="pages" ref={pages} onScroll={follow}>
            <Section id="general" title={titles.general}>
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
              <div className="setting">
                <span>
                  <label htmlFor="self-schedule">{t.selfSchedule}</label>
                  <small>{t.selfScheduleHint}</small>
                </span>
                <input
                  id="self-schedule"
                  className="switch"
                  type="checkbox"
                  checked={settings.selfSchedule}
                  onChange={(e) => onChange({ selfSchedule: e.target.checked })}
                />
              </div>
              <div className="setting">
                <span>
                  <label htmlFor="auto-title">{t.autoTitle}</label>
                  <small>{t.autoTitleHint}</small>
                </span>
                <input
                  id="auto-title"
                  className="switch"
                  type="checkbox"
                  checked={settings.autoTitle}
                  onChange={(e) => onChange({ autoTitle: e.target.checked })}
                />
              </div>
            </Section>
            <Section id="looks" title={titles.looks}>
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
              <fieldset>
                <legend>{t.sidebarSection}</legend>
                <div className="shown-places">
                  {PLACES.map((id) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        checked={!settings.places.find((place) => place.id === id)?.hidden}
                        onChange={(e) =>
                          onChange({ places: settings.places.map((place) => (place.id === id ? { id, hidden: !e.target.checked } : place)) })
                        }
                      />
                      {placeNames(t)[id]}
                    </label>
                  ))}
                  <label>
                    <input type="checkbox" checked={settings.usageRings} onChange={(e) => onChange({ usageRings: e.target.checked })} />
                    {t.usageRings}
                  </label>
                </div>
              </fieldset>
            </Section>
            <Section id="accounts" title={titles.accounts}>
              <p className="hint">{t.aiAccountsHint}</p>
              <Accounts />
            </Section>
            <Section id="records" title={titles.records}>
              <Records projects={props.projects} />
            </Section>
            <Section id="notices" title={titles.notices}>
              <div className="setting">
                <span>
                  <label htmlFor="notify">{t.notify}</label>
                  <small>{t.notifyHint}</small>
                </span>
                <input
                  id="notify"
                  className="switch"
                  type="checkbox"
                  checked={settings.notify}
                  onChange={(e) => onChange({ notify: e.target.checked })}
                />
              </div>
              <div className="setting">
                <span>
                  <label htmlFor="sound">{t.sound}</label>
                  <small>{t.soundHint}</small>
                </span>
                <input
                  id="sound"
                  className="switch"
                  type="checkbox"
                  checked={settings.sound}
                  onChange={(e) => onChange({ sound: e.target.checked })}
                />
              </div>
              <div className="setting">
                <label htmlFor="volume">{t.volume}</label>
                <span className="volume">
                  {(['waiting', 'done'] as const).map((kind) => (
                    <button
                      key={kind}
                      aria-label={t.hear(t.sounds[kind])}
                      title={t.hear(t.sounds[kind])}
                      disabled={!settings.sound}
                      onClick={() => chime(kind, settings.volume)}
                    >
                      <Icon name="bell" size={12} />
                      {t.sounds[kind]}
                    </button>
                  ))}
                  <input
                    id="volume"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={settings.volume}
                    disabled={!settings.sound}
                    onChange={(e) => onChange({ volume: Number(e.target.value) })}
                  />
                </span>
              </div>
              <div>
                <button
                  onClick={() => {
                    if (settings.sound) chime('waiting', settings.volume)
                    if (settings.notify) notify('Tandra', t.noticeExample).then(() => setProblem(undefined), setProblem)
                  }}
                >
                  <Icon name="bell" size={14} />
                  {t.tryNotice}
                </button>
              </div>
              {problem !== undefined && (
                <p role="alert" className="error">
                  {describeError(problem, t)}
                </p>
              )}
            </Section>
            <Section id="terminal" title={titles.terminal}>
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
            </Section>
            {status && (
            <Section id="updates" title={titles.updates}>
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
            </Section>
            )}
          </div>
        </div>
      </div>
    </dialog>
  )
}
