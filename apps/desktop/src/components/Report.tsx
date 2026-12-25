import { Fragment, useCallback, useEffect, useState } from 'react'
import { type Agent, type Project, readTokens, readWork, type Spent, type Subscription, type Tokens, type Work } from '../api'
import { describeError, type Texts, useTexts } from '../i18n'
import {
  modelName,
  type Price,
  priceOf,
  type Prices,
  PRICES_AT,
  series,
  shownPrice,
  sum,
  useOwnPrices,
} from '../prices'
import { Icon } from './Icon'
import { ShareDialog } from './ShareDialog'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']
const WEEKS = 8

/** How long tasks took, and what the tokens would have cost. */
export function Report({ projects }: { projects: Project[] }) {
  const t = useTexts()
  const [work, setWork] = useState<Work[]>()
  const [tokens, setTokens] = useState<Tokens>()
  const [errors, setErrors] = useState<{ work?: unknown; spent?: unknown }>({})
  const [loading, setLoading] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    setErrors({})
    // The tokens can take much longer.
    await Promise.all([
      readWork().then(setWork, (work) => setErrors((all) => ({ ...all, work }))),
      readTokens().then(setTokens, (spent) => setErrors((all) => ({ ...all, spent }))),
    ])
    setLoading(false)
  }, [])
  useEffect(() => {
    load()
  }, [load])
  const problem = (error: unknown) =>
    error !== undefined && (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  return (
    <section className="overview report">
      <header>
        <h2>{t.report}</h2>
        <button className="refresh" aria-label={t.refresh} title={t.refresh} disabled={loading} onClick={load}>
          <Icon name="refresh" size={14} />
        </button>
      </header>
      <div className="report-parts">
        <div>
          {problem(errors.work)}
          {work && <Statistics work={work} projects={projects} />}
        </div>
        <div>
          {problem(errors.spent)}
          {tokens ? <Bill {...tokens} projects={projects} /> : loading && <p className="hint">{t.countingTokens}</p>}
        </div>
      </div>
    </section>
  )
}

const hours = (seconds: number, t: Texts) =>
  t.duration(Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60))

function Statistics({ work, projects }: { work: Work[]; projects: Project[] }) {
  const t = useTexts()
  const done = work.filter((task) => task.status === 'done').length
  const total = work.reduce((sum, task) => sum + task.seconds, 0)
  const agents: (Agent | null)[] = ['claude-code', 'codex', 'antigravity', null]
  const rows = <K,>(keys: K[], name: (key: K) => string, of: (task: Work) => K) =>
    keys
      .map((key) => ({ name: name(key), tasks: work.filter((task) => of(task) === key) }))
      .filter((row) => row.tasks.length > 0)
  return (
    <section aria-label={t.statistics}>
      <h3>{t.statistics}</h3>
      <dl className="tiles">
        <div>
          <dt>{t.timeInProgress}</dt>
          <dd>{hours(total, t)}</dd>
        </div>
        <div>
          <dt>{t.tasksDone}</dt>
          <dd>{t.outOf(done, work.length)}</dd>
        </div>
      </dl>
      <Weeks work={work} />
      <Sums
        title={t.byProject}
        rows={rows(projects.map((p) => p.id), (id) => projects.find((p) => p.id === id)!.name, (task) => task.project_id)}
      />
      <Sums title={t.byAgent} rows={rows(agents, (a) => (a ? t.agents[a] : t.unassigned), (task) => task.assignee)} />
      <p className="note">{t.statisticsNote}</p>
    </section>
  )
}

function Sums({ title, rows }: { title: string; rows: { name: string; tasks: Work[] }[] }) {
  const t = useTexts()
  if (rows.length === 0) return null
  return (
    <table className="sums">
      <thead>
        <tr>
          <th>{title}</th>
          <th>{t.tasksDone}</th>
          <th>{t.timeInProgress}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ name, tasks }, i) => (
          <tr key={i}>
            <th scope="row">{name}</th>
            <td>{t.outOf(tasks.filter((task) => task.status === 'done').length, tasks.length)}</td>
            <td>{hours(tasks.reduce((sum, task) => sum + task.seconds, 0), t)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The last weeks, each from Monday, by local time. */
export function weeksUntil(now: Date): Date[] {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
  return Array.from(
    { length: WEEKS },
    (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7 * (WEEKS - 1 - i)),
  )
}

function Weeks({ work }: { work: Work[] }) {
  const t = useTexts()
  const starts = weeksUntil(new Date())
  const counts = starts.map((start, i) => {
    const end = starts[i + 1]?.getTime() ?? Infinity
    const at = (task: Work) => (task.done_at ? new Date(task.done_at).getTime() : NaN)
    return work.filter((task) => at(task) >= start.getTime() && at(task) < end).length
  })
  const most = Math.max(1, ...counts)
  const day = new Intl.DateTimeFormat(t.locale, { month: 'numeric', day: 'numeric' })
  return (
    <figure className="weeks">
      <figcaption>{t.donePerWeek}</figcaption>
      <ol>
        {starts.map((start, i) => (
          <li key={i} title={t.weekOf(day.format(start), counts[i] ?? 0)}>
            <b>{counts[i]}</b>
            <span className="bar" style={{ height: `${((counts[i] ?? 0) / most) * 72}px` }} />
            <small>{day.format(start)}</small>
          </li>
        ))}
      </ol>
    </figure>
  )
}

const MILK_TEA = 2

function Bill({ spent, unread, projects }: Tokens & { projects: Project[] }) {
  const t = useTexts()
  const [own, changePrice] = useOwnPrices()
  const months = [...new Set(spent.map((s) => s.month))].sort().reverse()
  const [chosen, setChosen] = useState<string>()
  const month = chosen && months.includes(chosen) ? chosen : months[0]
  const rows = spent.filter((s) => s.month === month)
  const models = [...new Set(rows.map((s) => modelName(s.model)))].sort()
  const [sharing, setSharing] = useState(false)
  const receipt = (names: boolean) => (
    <Receipt month={month} rows={rows} unread={unread} own={own} projects={projects} names={names} />
  )
  return (
    <section aria-label={t.bill}>
      <h3>
        {t.bill}
        {months.length > 0 && (
          <select aria-label={t.month} value={month} onChange={(e) => setChosen(e.target.value)}>
            {months.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        )}
        {rows.length > 0 && (
          <button className="share-button" onClick={() => setSharing(true)}>
            <Icon name="external" size={14} />
            {t.share}
          </button>
        )}
      </h3>
      {receipt(true)}
      {models.length > 0 && (
        <details className="prices">
          <summary>{t.prices}</summary>
          <p className="note">{t.pricesNote(PRICES_AT)}</p>
          <table>
            <thead>
              <tr>
                <th>{t.settingKinds.model}</th>
                <th>{t.priceInput}</th>
                <th>{t.priceCached}</th>
                <th>{t.priceOutput}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {models.map((model) => (
                <PriceRow key={model} model={model} own={own} onChange={changePrice} />
              ))}
            </tbody>
          </table>
        </details>
      )}
      {sharing && (
        <ShareDialog name={`tandra-${month}`} onClose={() => setSharing(false)}>
          {receipt}
        </ShareDialog>
      )}
    </section>
  )
}

function Receipt(props: {
  month: string | undefined
  rows: Spent[]
  unread: number
  own: Prices
  projects: Project[]
  /** Whether to tell what the projects are called. */
  names: boolean
}) {
  const t = useTexts()
  const { month, rows, unread, own, projects } = props
  const models = [...new Set(rows.map((s) => modelName(s.model)))].sort()
  const unknown = models.filter((model) => !priceOf(model, own))
  const total = sum(rows, own) ?? 0
  const money = new Intl.NumberFormat(t.locale, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
  })
  const count = new Intl.NumberFormat(t.locale, { notation: 'compact', maximumFractionDigits: 1 })
  const owners = groups(rows, (s) => ownerOf(s, projects), own)
  return (
    <article className="receipt">
      <header>
        <strong>{t.shop}</strong>
        <span>{t.slogan}</span>
        <span>{month ?? '—'}</span>
      </header>
      {owners.map(([owner, rows], i) => {
        const project = projects.find((p) => p.id === owner)
          const name = !project ? t.otherFolders : props.names ? project.name : t.someProject(i + 1)
        return (
          <section key={owner} aria-label={name}>
            <h4 className="line">
              <span>{name}</span>
              <span>{amount(sum(rows, own), money, t)}</span>
            </h4>
            <Lines rows={rows} own={own} money={money} count={count} />
          </section>
        )
      })}
      {TOOLS.filter((tool) => !rows.some((s) => s.tool === tool)).map((tool) => (
        <p className="line" key={tool}>
          <span>{t.programs[tool]}</span>
          <span>{t.noData}</span>
        </p>
      ))}
      <p className="line total">
        <span>{t.billTotal}</span>
        <span>{money.format(total)}</span>
      </p>
      {unknown.length > 0 && <p className="fine">{t.withoutPrice(unknown.map((model) => label(model, t)).join(', '))}</p>}
      {unread > 0 && <p className="fine">{t.unreadFiles(unread)}</p>}
      {total >= MILK_TEA && <p className="joke">{t.milkTea(Math.floor(total / MILK_TEA))}</p>}
      <div className="barcode" aria-hidden="true" />
      <footer>
        <strong>{t.notABill}</strong>
        <span>{t.billNote}</span>
      </footer>
    </article>
  )
}

/** Antigravity does not always say which one it was. */
const label = (model: string, t: Texts) => (model === 'unknown' ? t.unknownModel : model)

/** A project can be gone from the list since. */
const ownerOf = (s: Spent, projects: Project[]) =>
  projects.some((p) => p.id === s.project_id) ? s.project_id : null

/** The rows with the same key, and what costs most first. */
function groups<K>(rows: Spent[], key: (row: Spent) => K, own: Prices): [K, Spent[]][] {
  const all = new Map<K, Spent[]>()
  for (const row of rows) all.set(key(row), [...(all.get(key(row)) ?? []), row])
  return [...all].sort(([, a], [, b]) => (sum(b, own) ?? -1) - (sum(a, own) ?? -1))
}

const amount = (dollars: number | undefined, money: Intl.NumberFormat, t: Texts) =>
  dollars === undefined ? t.noPrice : money.format(dollars)

function Lines(props: {
  rows: Spent[]
  own: Prices
  money: Intl.NumberFormat
  count: Intl.NumberFormat
}) {
  const t = useTexts()
  const { own, money } = props
  const tokens = (rows: Spent[]) =>
    rows.reduce((all, s) => all + s.input + s.cached + s.write_short + s.write_long + s.output, 0)
  return groups(props.rows, (s) => s.tool, own).map(([tool, rows]) => (
    <Fragment key={tool}>
      <p className="line maker">{t.programs[tool]}</p>
      <ul>
        {groups(rows, (s) => (s.model === 'unknown' ? t.unknownModel : series(s.model)), own).map(
          ([name, rows]) => (
            <li key={name} aria-label={name}>
              <p className="line">
                <span>{name}</span>
                <span>{amount(sum(rows, own), money, t)}</span>
              </p>
              {groups(rows, (s) => modelName(s.model), own).map(([model, rows], _, all) => (
                <p className="line model" key={model}>
                  <span>
                    {model !== 'unknown' && <span>{model}</span>}{' '}
                    {t.tokenCount(props.count.format(tokens(rows)))}
                  </span>
                  {/* Of a single one, it is the sum above. */}
                  {all.length > 1 && <span>{amount(sum(rows, own), money, t)}</span>}
                </p>
              ))}
            </li>
          ),
        )}
      </ul>
    </Fragment>
  ))
}

function PriceRow(props: {
  model: string
  own: Prices
  onChange: (model: string, price: Partial<Price> | undefined) => void
}) {
  const t = useTexts()
  const { model, own } = props
  const price = shownPrice(model, own)
  const fields = [
    ['input', t.priceInput],
    ['cached', t.priceCached],
    ['output', t.priceOutput],
  ] as const
  return (
    <tr>
      <th scope="row">{label(model, t)}</th>
      {fields.map(([field, name]) => (
        <td key={field}>
          <PriceInput
            label={`${model} ${name}`}
            value={price[field]}
            onChange={(value) => props.onChange(model, { ...own[model], [field]: value })}
          />
        </td>
      ))}
      <td>
        {own[model] && (
          <button className="ghost" onClick={() => props.onChange(model, undefined)}>
            {t.resetPrice}
          </button>
        )}
      </td>
    </tr>
  )
}

function PriceInput(props: { label: string; value: number | undefined; onChange: (value: number) => void }) {
  // While it is typed, it may be empty or not yet a number.
  const [text, setText] = useState<string>()
  return (
    <input
      type="number"
      min="0"
      step="any"
      aria-label={props.label}
      value={text ?? props.value ?? ''}
      onChange={(e) => {
        setText(e.target.value)
        const value = e.target.valueAsNumber
        if (value >= 0) props.onChange(value)
      }}
      onBlur={() => setText(undefined)}
    />
  )
}
