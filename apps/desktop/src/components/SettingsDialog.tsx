import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { type AudioOutput, notify, type Project } from '../api'
import type { SettingsPage } from '../guide'
import { describeError, type Texts, useTexts } from '../i18n'
import { useSlider } from '../hooks'
import { useQuiet } from '../quiet'
import { QuietBar } from './QuietChoice'
import { chosenFor, currentOutput, kindOf, OUTPUT_KINDS, volumeFor, withKind } from '../output'
import { type ChangeSettings, CORNERS, DENSITIES, FONT_SIZES, PALETTES, type Palette, type Settings, TEXT_SIZES } from '../settings'
import { PLACES, TABS } from '../sidebar'
import { chime, SOUND_KINDS, type SoundId, soundsOf } from '../sound'
import type { Updates } from '../updates'
import { Accounts, GitHubAccount } from './Accounts'
import { TAB_ICONS, tabNames } from './BrowseTabs'
import { Extensions } from './Extensions'
import { Icon, type IconName } from './Icon'
import { placeNames } from './ProjectList'
import { Records } from './Records'

const PALETTE_SWATCH: Record<Palette, { bg: string; dot: string }> = {
  indigo: { bg: '#1e2433', dot: '#818cf8' },
  terracotta: { bg: '#231f1c', dot: '#e88a4a' },
  steel: { bg: '#161f2c', dot: '#58a6ff' },
  violet: { bg: '#221c35', dot: '#c4b5fd' },
  forest: { bg: '#1f5145', dot: '#e8a33d' },
  rose: { bg: '#3a1a26', dot: '#f78bab' },
  ocean: { bg: '#0c3a44', dot: '#5cc8da' },
  graphite: { bg: '#262626', dot: '#b5b5b5' },
  coffee: { bg: '#3a2a1c', dot: '#d9ab76' },
}

type Page = SettingsPage
const ICONS: Record<Page, IconName> = {
  general: 'settings',
  looks: 'palette',
  accounts: 'plug',
  extensions: 'spark',
  records: 'task',
  notices: 'bell',
  terminal: 'shell',
  updates: 'refresh',
}

export const pageNames = (t: Texts): Record<Page, string> => ({
  general: t.general,
  looks: t.looks,
  accounts: t.aiAccounts,
  extensions: t.ext.title,
  records: t.records,
  notices: t.notifications,
  terminal: t.programs.shell,
  updates: t.updatesSection,
})

const OUTPUT_MS = 2000
/** A click scrolls for so long. */
const GLIDE_MS = 1000

/** A part that is on the screen for a shorter time is only passed on the way to another one. */
const PASSING_MS = 300
/** A part is read a little before it comes into view, so that the keyboard finds something there, too. */
const AHEAD = '0px 0px 200px 0px'

/**
 * Which parts are in view now, and which have been. Some ask programs for what
 * they show, which takes long, so they wait until somebody looks.
 */
function useSeen(pages: RefObject<HTMLElement | null>, first: Page | undefined) {
  const [shown, setShown] = useState<Page[]>([])
  const [seen, setSeen] = useState<Page[]>(first ? [first] : [])
  useEffect(() => {
    const timers = new Map<Page, ReturnType<typeof setTimeout>>()
    let opened = false
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const id = target.id.slice('settings-'.length) as Page
          clearTimeout(timers.get(id))
          const show = () => {
            setShown((all) => [...all.filter((one) => one !== id), id])
            setSeen((all) => (all.includes(id) ? all : [...all, id]))
          }
          if (!isIntersecting) setShown((all) => all.filter((one) => one !== id))
          else if (opened) timers.set(id, setTimeout(show, PASSING_MS))
          else show()
        }
        opened = true
      },
      { root: pages.current, rootMargin: AHEAD },
    )
    for (const section of pages.current!.children) observer.observe(section)
    return () => {
      observer.disconnect()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [])
  return { shown, seen }
}

const Section = (props: { id: Page; title: string; now: Page; children: ReactNode }) => (
  <section id={`settings-${props.id}`} aria-label={props.title} data-now={props.id === props.now ? '' : undefined}>
    <h3>
      <span className="tile">
        <Icon name={ICONS[props.id]} />
      </span>
      {props.title}
    </h3>
    {props.children}
  </section>
)

/** Takes about the place of what comes, so that little moves then. */
const Later = () => <div className="later" />

const Group = (props: { icon: IconName; title: string; children: ReactNode }) => (
  <fieldset>
    <legend>
      <Icon name={props.icon} size={14} />
      {props.title}
    </legend>
    {props.children}
  </fieldset>
)

/** A few choices next to each other. */
function Choice<T extends string>(props: {
  icon: IconName
  title: string
  names: Record<T, string>
  all: readonly T[]
  value: T
  onChange: (value: T) => void
}) {
  const slider = useSlider<HTMLDivElement>()
  return (
    <Group icon={props.icon} title={props.title}>
      <div className="choice slide" ref={slider}>
        {props.all.map((one) => (
          <label key={one} data-current={one === props.value ? '' : undefined}>
            <input type="radio" name={props.title} checked={one === props.value} onChange={() => props.onChange(one)} />
            {props.names[one]}
          </label>
        ))}
      </div>
    </Group>
  )
}

export function SettingsDialog(props: {
  settings: Settings
  onChange: ChangeSettings
  updates: Updates
  projects: Project[]
  /** Where it opens. */
  page?: Page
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
  /** Where sounds come out. The user can plug something in while this is open. */
  const [output, setOutput] = useState<AudioOutput | null>(null)
  const pages = useRef<HTMLDivElement>(null)
  const { shown, seen } = useSeen(pages, props.page)
  const hears = shown.includes('notices')
  useEffect(() => {
    if (!hears) return
    let on = true
    const look = () => currentOutput().then((now) => on && setOutput(now))
    look()
    const timer = setInterval(look, OUTPUT_MS)
    return () => {
      on = false
      clearInterval(timer)
    }
  }, [hears])
  const volume = volumeFor(settings, output)
  const quiet = useQuiet(settings.quiet)
  const slider = useSlider<HTMLElement>()
  const tabsShown = settings.tabs.filter((tab) => !tab.hidden).length
  const [current, setCurrent] = useState<Page>(props.page ?? 'general')
  const titles = pageNames(t)
  const clicked = useRef(-Infinity)
  /** The part that the user has asked for. A new object for each click. */
  const [goal, setGoal] = useState<{ id: Page; glide?: boolean } | undefined>(props.page && { id: props.page })
  const goTo = (id: Page) => {
    setCurrent(id)
    setGoal({ id, glide: true })
  }
  // Some parts above it get their content later, and move it. It is held until the user does something.
  useEffect(() => {
    const area = pages.current!
    const section = goal && area.querySelector(`#settings-${goal.id}`)
    if (!section) return
    const hold = (behavior?: ScrollBehavior) => {
      clicked.current = performance.now()
      section.scrollIntoView({ block: 'start', behavior })
    }
    const heights = () => [...area.children].map((one) => one.clientHeight).join()
    let before = heights()
    const sizes = new ResizeObserver(() => {
      // It also tells of the sizes at the start, which would end the glide.
      const now = heights()
      if (now !== before) hold('instant')
      before = now
    })
    for (const one of area.children) sizes.observe(one)
    hold(goal.glide ? undefined : 'instant')
    const stop = () => sizes.disconnect()
    const signs = ['wheel', 'pointerdown', 'keydown'] as const
    const box = dialog.current!
    for (const sign of signs) box.addEventListener(sign, stop, { once: true, passive: true })
    return () => {
      stop()
      for (const sign of signs) box.removeEventListener(sign, stop)
    }
  }, [goal])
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
      // React also tells of the dialogs inside.
      onClose={(e) => e.target === e.currentTarget && props.onClose()}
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
          <nav className="slide" aria-label={t.settings} ref={slider}>
            {(Object.keys(titles) as Page[]).filter((id) => id !== 'updates' || status).map((id) => (
              <button
                key={id}
                aria-current={id === current ? 'true' : undefined}
                data-current={id === current ? '' : undefined}
                onClick={() => goTo(id)}
              >
                <Icon name={ICONS[id]} />
                {titles[id]}
              </button>
            ))}
          </nav>
          <div className="pages" ref={pages} onScroll={follow}>
            <Section id="general" now={current} title={titles.general}>
              <label className="setting">
                <Icon name="globe" />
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
                <Icon name="spark" />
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
                <Icon name="clock" />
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
                <Icon name="edit" />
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
            <Section id="looks" now={current} title={titles.looks}>
              <Group icon="half" title={t.appearance}>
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
              </Group>
              <Group icon="palette" title={t.palette}>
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
                <div className="accent">
                  <label>
                    <input
                      type="color"
                      value={settings.accent ?? PALETTE_SWATCH[settings.palette].dot}
                      onChange={(e) => onChange({ accent: e.target.value })}
                    />
                    <span>
                      {t.ownAccent}
                      <small>{t.ownAccentHint}</small>
                    </span>
                  </label>
                  {settings.accent && (
                    <button onClick={() => onChange({ accent: null })}>
                      <Icon name="refresh" size={14} />
                      {t.resetAccent}
                    </button>
                  )}
                </div>
              </Group>
              <Choice icon="spacing" title={t.density} names={t.densities} all={DENSITIES} value={settings.density} onChange={(density) => onChange({ density })} />
              <Choice icon="corner" title={t.corners} names={t.cornerNames} all={CORNERS} value={settings.corners} onChange={(corners) => onChange({ corners })} />
              <Choice icon="letter" title={t.textSize} names={t.textSizes} all={TEXT_SIZES} value={settings.textSize} onChange={(textSize) => onChange({ textSize })} />
              <Group icon="panel" title={t.sidebarSection}>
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
              </Group>
              <Group icon="browse" title={t.tabsSection}>
                <div className="shown-places">
                  {TABS.map((id) => {
                    const { hidden } = settings.tabs.find((tab) => tab.id === id)!
                    return (
                      <label key={id}>
                        <input
                          type="checkbox"
                          checked={!hidden}
                          // One must stay.
                          disabled={!hidden && tabsShown === 1}
                          onChange={(e) => onChange({ tabs: settings.tabs.map((tab) => (tab.id === id ? { id, hidden: !e.target.checked } : tab)) })}
                        />
                        <Icon name={TAB_ICONS[id]} size={14} />
                        {tabNames(t)[id]}
                      </label>
                    )
                  })}
                  <label>
                    <input type="checkbox" checked={settings.tabNames} onChange={(e) => onChange({ tabNames: e.target.checked })} />
                    {t.tabNames}
                  </label>
                </div>
              </Group>
            </Section>
            <Section id="accounts" now={current} title={titles.accounts}>
              <p className="hint">{t.aiAccountsHint}</p>
              {seen.includes('accounts') ? (
                <>
                  <Accounts />
                  <p className="hint">{t.githubHint}</p>
                  <GitHubAccount />
                </>
              ) : (
                <Later />
              )}
            </Section>
            <Section id="extensions" now={current} title={titles.extensions}>
              {seen.includes('extensions') ? <Extensions /> : <Later />}
            </Section>
            <Section id="records" now={current} title={titles.records}>
              {seen.includes('records') ? <Records projects={props.projects} /> : <Later />}
            </Section>
            <Section id="notices" now={current} title={titles.notices}>
              <QuietBar quiet={quiet} onEnd={() => onChange({ quiet: null })} />
              <div className="setting">
                <Icon name="bell" />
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
                <Icon name="sound" />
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
              {SOUND_KINDS.map((kind) => (
                <div key={kind} className="setting">
                  <Icon name="sound" />
                  <label htmlFor={`sound-${kind}`}>{t.sounds[kind]}</label>
                  <span className="volume">
                    <select
                      id={`sound-${kind}`}
                      value={settings.sounds[kind]}
                      disabled={!settings.sound}
                      onChange={(e) => {
                        const id = e.target.value as SoundId
                        onChange((now) => ({ sounds: { ...now.sounds, [kind]: id } }))
                        chime(id, volume)
                      }}
                    >
                      {soundsOf(kind).map((id, i) => (
                        <option key={id} value={id}>
                          {i === 0 ? t.defaultSound(t.soundNames[id]) : t.soundNames[id]}
                        </option>
                      ))}
                    </select>
                    <button
                      aria-label={t.hear(t.sounds[kind])}
                      title={t.hear(t.sounds[kind])}
                      disabled={!settings.sound}
                      onClick={() => chime(settings.sounds[kind], volume)}
                    >
                      <Icon name="sound" size={12} />
                      {t.hearShort}
                    </button>
                  </span>
                </div>
              ))}
              {OUTPUT_KINDS.map((kind) => {
                const key = kind === 'headphones' ? 'headphoneVolume' : 'volume'
                const hear = () => chime(settings.sounds.done, settings[key])
                return (
                  <div key={kind} className="setting">
                    <Icon name={kind === 'headphones' ? 'headphones' : 'sound'} />
                    <span>
                      <label htmlFor={`volume-${kind}`}>{t.volumes[kind]}</label>
                      {kind === kindOf(output, settings.outputs) && <small>{t.volumeNow}</small>}
                    </span>
                    <span className="volume">
                      <input
                        id={`volume-${kind}`}
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={settings[key]}
                        disabled={!settings.sound}
                        onChange={(e) => onChange({ [key]: Number(e.target.value) })}
                        onPointerUp={hear}
                        onKeyUp={(e) => e.key !== 'Tab' && hear()}
                      />
                    </span>
                  </div>
                )
              })}
              <div className="setting">
                <Icon name="plug" />
                <span>
                  <label htmlFor="output">{t.output}</label>
                  <small>{output?.name ?? t.outputUnknown}</small>
                </span>
                <select
                  id="output"
                  value={chosenFor(output, settings.outputs) ?? (output ? '' : 'speakers')}
                  disabled={!settings.sound}
                  onChange={(e) => {
                    const kind = OUTPUT_KINDS.find((one) => one === e.target.value)
                    onChange((now) => ({ outputs: withKind(now.outputs, output, kind) }))
                  }}
                >
                  {output && <option value="">{t.outputAuto(t.outputKinds[kindOf(output, {})])}</option>}
                  {OUTPUT_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t.outputKinds[kind]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <button
                  onClick={() => {
                    if (settings.sound) chime(settings.sounds.waiting, volume)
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
            <Section id="terminal" now={current} title={titles.terminal}>
              <label className="setting">
                <Icon name="letter" />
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
            <Section id="updates" now={current} title={titles.updates}>
              {status?.supported && (
                <div className="setting">
                  <Icon name="refresh" />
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
                  <Icon name="check" />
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
