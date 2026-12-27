import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import { chooseFolder, type Subscription } from '../api'
import {
  applyChange,
  argsIn,
  argsOut,
  type Candidate,
  type Change,
  compareSkill,
  deleteSkill,
  type Extra,
  fetchSkills,
  type FoundServer,
  installSkill,
  type Offer,
  openSkills,
  pairsIn,
  pairsOut,
  type Place,
  type Plan,
  planChange,
  readExtensions,
  readSkill,
  type Server,
  type Skill,
  turnSkill,
  writeSkill,
} from '../extensions'
import { useLoaded } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { ConfirmDialog, Dialog, Form } from './Dialogs'
import { Icon } from './Icon'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']
type Close = () => void

function Problem({ error }: { error: unknown }) {
  const t = useTexts()
  if (error === undefined) return null
  return (
    <p role="alert" className="error">
      {describeError(error, t)}
    </p>
  )
}

/** Runs one thing at a time, and keeps what went wrong. */
function useWork() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  /** Says whether it went well. */
  const work = async (act: () => unknown) => {
    setBusy(true)
    setError(undefined)
    try {
      await act()
      return true
    } catch (e) {
      setError(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, work }
}

type Open =
  | { is: 'change'; title: string; change: Change }
  | { is: 'server'; found?: FoundServer }
  | { is: 'skill'; folder?: string }
  | { is: 'update' | 'text' | 'delete'; skill: Skill }

/** The MCP servers and the skills of all tools. */
export function Extensions() {
  const t = useTexts()
  const [asked, setAsked] = useState(0)
  const { value, error } = useLoaded('extensions', 0, readExtensions, asked)
  const [open, setOpen] = useState<Open>()
  const { error: problem, work } = useWork()
  const again = () => setAsked((n) => n + 1)
  const close = () => setOpen(undefined)
  const names = [...new Set(value?.servers.map((one) => one.name))].sort((a, b) => a.localeCompare(b))
  return (
    <div className="extensions">
      <p className="hint">{t.ext.hint}</p>
      <Problem error={error} />
      <Problem error={problem} />
      {value?.problems.map((one) => (
        <p key={one.tool} role="alert" className="error">
          {t.ext.unreadable(t.programs[one.tool], one.detail)}
        </p>
      ))}
      <header>
        <h4>{t.ext.servers}</h4>
        <button disabled={!value} onClick={() => setOpen({ is: 'server' })}>
          <Icon name="plus" size={14} />
          {t.ext.addServer}
        </button>
      </header>
      {value && names.length === 0 && <p className="hint">{t.ext.noServers}</p>}
      <ul aria-label={t.ext.servers}>
        {names.map((name) => (
          <ServerRow key={name} name={name} all={value!.servers.filter((one) => one.name === name)} onOpen={setOpen} />
        ))}
      </ul>
      <header>
        <h4>{t.ext.skills}</h4>
        <button disabled={!value} onClick={() => setOpen({ is: 'skill' })}>
          <Icon name="plus" size={14} />
          {t.ext.addSkill}
        </button>
      </header>
      {value?.skills.length === 0 && <p className="hint">{t.ext.noSkills}</p>}
      <ul aria-label={t.ext.skills}>
        {value?.skills.map((skill) => (
          <SkillRow
            key={`${skill.place}/${skill.id}`}
            skill={skill}
            onOpen={setOpen}
            onTurn={(on) =>
              skill.key
                ? setOpen({
                    is: 'change',
                    title: on ? t.ext.turnOnTitle(skill.name) : t.ext.turnOffTitle(skill.name),
                    change: { kind: 'turn_skill', tool: skill.place as Subscription, skill: skill.key, on },
                  })
                : work(async () => {
                    await turnSkill(skill, on)
                    again()
                  })
            }
          />
        ))}
      </ul>
      {!!value?.extras.length && <Extras all={value.extras} />}
      {open?.is === 'change' && (
        <Dialog title={open.title} onClose={close}>
          {(shut) => <Look change={open.change} onDone={again} close={shut} />}
        </Dialog>
      )}
      {open?.is === 'server' && <ServerDialog found={open.found} onDone={again} onClose={close} />}
      {open?.is === 'skill' && <SkillDialog folder={open.folder} onDone={again} onClose={close} />}
      {open?.is === 'update' && <SkillDialog update={open.skill} onDone={again} onClose={close} />}
      {open?.is === 'text' && <TextDialog skill={open.skill} onDone={again} onClose={close} />}
      {open?.is === 'delete' && (
        <ConfirmDialog
          title={t.ext.deleteSkill}
          what={open.skill.name}
          texts={[
            open.skill.link ? t.ext.deleteLink : t.ext.deleteSkillText,
            ...(open.skill.place === 'shared' ? [t.ext.sharedText] : []),
            ...(open.skill.also.length ? [t.ext.alsoText(open.skill.also.map((one) => t.ext.places[one]).join(t.ext.comma))] : []),
          ]}
          act={t.ext.delete}
          onAct={async () => {
            await deleteSkill(open.skill)
            again()
          }}
          onClose={close}
        />
      )}
    </div>
  )
}

/** A line that opens to what can be done with it. */
function Row(props: { name: string; about: string; title?: string; side: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="account">
      <div className="setting">
        <button className="ghost opens" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron" size={14} />
          <span>
            {props.name}
            <small title={props.title}>{props.about}</small>
          </span>
        </button>
        {props.side}
      </div>
      {open && <div className="opened">{props.children}</div>}
    </li>
  )
}

const addressOf = ({ command, args, url }: Server) => url ?? [command, ...args].filter(Boolean).join(' ')

function ServerRow(props: { name: string; all: FoundServer[]; onOpen: (open: Open) => void }) {
  const t = useTexts()
  const { name, all, onOpen } = props
  const own = all.some((one) => one.own)
  const change = (title: string, what: Change) => onOpen({ is: 'change', title, change: what })
  const stateOf = (tool: Subscription) => {
    const one = all.find((it) => it.tool === tool)
    return one ? (one.on ? 'on' : 'off') : 'none'
  }
  return (
    <Row
      name={name}
      about={addressOf(all[0]!.server)}
      title={addressOf(all[0]!.server)}
      side={
        <span className="has">
          {TOOLS.map((tool) => {
            const label = t.ext.labelled(t.programs[tool], t.ext.states[stateOf(tool)])
            return (
              <span key={tool} role="img" className={stateOf(tool)} aria-label={label} title={label}>
                <Icon name={tool} size={16} />
              </span>
            )
          })}
        </span>
      }
    >
      {own ? (
        <p className="hint">{t.ext.own}</p>
      ) : (
        <ul>
          {TOOLS.map((tool) => {
            const one = all.find((it) => it.tool === tool)
            return (
              <li key={tool} role="group" aria-label={t.programs[tool]} className="setting">
                <Icon name={tool} size={16} />
                <span>
                  {t.programs[tool]}
                  <small>{t.ext.states[stateOf(tool)]}</small>
                </span>
                {one ? (
                  <>
                    <button onClick={() => change(one.on ? t.ext.turnOffTitle(name) : t.ext.turnOnTitle(name), { kind: 'turn', tool, name, on: !one.on })}>
                      {one.on ? t.ext.turnOff : t.ext.turnOn}
                    </button>
                    <button onClick={() => onOpen({ is: 'server', found: one })}>{t.ext.edit}</button>
                    <button onClick={() => change(t.ext.removeTitle(name, t.programs[tool]), { kind: 'remove', tool, name })}>{t.ext.delete}</button>
                  </>
                ) : (
                  <button onClick={() => change(t.ext.copyTitle(name, t.programs[all[0]!.tool], t.programs[tool]), { kind: 'copy', from: all[0]!.tool, to: tool, name })}>
                    {t.ext.copyHere}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Row>
  )
}

function SkillRow(props: { skill: Skill; onOpen: (open: Open) => void; onTurn: (on: boolean) => void }) {
  const t = useTexts()
  const { skill, onOpen } = props
  return (
    <Row
      name={skill.name}
      about={[t.ext.places[skill.place], skill.description].filter(Boolean).join(' · ')}
      title={skill.description}
      side={
        <input
          className="switch"
          type="checkbox"
          aria-label={t.ext.use(skill.name, t.ext.places[skill.place])}
          checked={skill.on}
          disabled={skill.link && !skill.key}
          onChange={(e) => props.onTurn(e.target.checked)}
        />
      }
    >
      {skill.description && <p>{skill.description}</p>}
      <p className="hint">{skill.path}</p>
      {skill.link && <p className="hint">{t.ext.link}</p>}
      {skill.source && <p className="hint">{t.ext.from(skill.source.url)}</p>}
      <div className="account-acts">
        <button onClick={() => onOpen({ is: 'text', skill })}>{t.ext.edit}</button>
        {skill.source && !skill.link && <button onClick={() => onOpen({ is: 'update', skill })}>{t.ext.update}</button>}
        <button onClick={() => onOpen({ is: 'skill', folder: skill.path })}>{t.ext.copyTo}</button>
        <button onClick={() => onOpen({ is: 'delete', skill })}>{t.ext.delete}</button>
      </div>
    </Row>
  )
}

function Extras({ all }: { all: Extra[] }) {
  const t = useTexts()
  return (
    <details>
      <summary>{t.ext.extras}</summary>
      <p className="hint">{t.ext.extrasHint}</p>
      <ul>
        {all.map((one) => (
          <li key={`${one.tool}/${one.name}`}>
            <strong>
              <Icon name={one.tool} size={14} /> {one.name || t.ext.builtIn}
              {!one.on && ` (${t.ext.states.off})`}
            </strong>
            {one.servers.length > 0 && <small>{t.ext.labelled('MCP', one.servers.join(t.ext.comma))}</small>}
            {one.skills.length > 0 && <small>{t.ext.labelled('Skills', one.skills.join(t.ext.comma))}</small>}
          </li>
        ))}
      </ul>
    </details>
  )
}

/** Shows what a change would write, and writes it after a yes. */
function Look(props: { change: Change; plan?: Plan; onDone: () => void; onBack?: () => void; close: Close }) {
  const t = useTexts()
  const { change } = props
  const [plan, setPlan] = useState(props.plan)
  const { busy, error, work } = useWork()
  useEffect(() => {
    if (!props.plan) work(async () => setPlan(await planChange(change)))
  }, [])
  const starts = (change.kind === 'set' && change.server.command) || change.kind === 'copy'
  return (
    <div className="setup-plan">
      {plan && (
        <>
          <p>{t.recordsPlan}</p>
          <ul>
            {plan.changes.map((one) => (
              <li key={one.path}>
                <strong>{one.path}</strong>
                <small>
                  {one.is_new ? t.recordsNewFile : t.recordsBackup}
                  {one.reformats && ` ${t.recordsReformats}`}
                </small>
                <pre>{one.preview}</pre>
              </li>
            ))}
          </ul>
          {plan.lost.length > 0 && <p>{t.ext.lost(plan.lost.join(t.ext.comma))}</p>}
          {starts && <p>{t.ext.runs}</p>}
        </>
      )}
      <Problem error={error} />
      <footer>
        <button autoFocus type="button" onClick={props.onBack ?? props.close}>
          {props.onBack ? t.ext.back : t.cancel}
        </button>
        <button
          type="button"
          className={change.kind === 'remove' ? 'danger' : 'primary'}
          disabled={!plan || busy}
          onClick={() =>
            work(async () => {
              try {
                await applyChange(change, plan!.digest)
              } catch (e) {
                // The files may have changed since the look, or some of them are written.
                props.onDone()
                setPlan(await planChange(change).catch(() => undefined))
                throw e
              }
              props.onDone()
              props.close()
            })
          }
        >
          {change.kind === 'remove' ? t.ext.delete : t.recordsWrite}
        </button>
      </footer>
    </div>
  )
}

function ServerDialog(props: { found?: FoundServer; onDone: () => void; onClose: Close }) {
  const t = useTexts()
  const { found } = props
  const old = found?.server
  const [name, setName] = useState(found?.name ?? '')
  const [tools, setTools] = useState<Subscription[]>(found ? [found.tool] : [])
  const [far, setFar] = useState(!!old?.url)
  const [command, setCommand] = useState(old?.command ?? '')
  const [args, setArgs] = useState(argsOut(old?.args ?? []))
  const [env, setEnv] = useState(pairsOut(old?.env ?? {}, '='))
  const [url, setUrl] = useState(old?.url ?? '')
  const [headers, setHeaders] = useState(pairsOut(old?.headers ?? {}, ': '))
  const [looking, setLooking] = useState<{ change: Change; plan: Plan }>()
  const { busy, error, work } = useWork()
  const variables = pairsIn(env, '=')
  const fields = pairsIn(headers, ':')
  const ready = !!name.trim() && tools.length > 0 && (far ? !!url.trim() && !!fields : !!command.trim() && !!variables)
  const look = (e: FormEvent) => {
    e.preventDefault()
    if (!ready || busy) return
    const change: Change = {
      kind: 'set',
      tools,
      name: name.trim(),
      new: !found,
      server: far
        ? { command: null, args: [], env: {}, url: url.trim(), headers: fields! }
        : { command: command.trim(), args: argsIn(args), env: variables!, url: null, headers: {} },
    }
    work(async () => setLooking({ change, plan: await planChange(change) }))
  }
  return (
    <Dialog form title={found ? t.ext.editServer(found.name, t.programs[found.tool]) : t.ext.addServer} onClose={props.onClose}>
      {(close) =>
        looking ? (
          <Look {...looking} onDone={props.onDone} onBack={() => setLooking(undefined)} close={close} />
        ) : (
          <form onSubmit={look}>
            {!found && (
              <>
                <label className="field">
                  {t.ext.name}
                  <input autoFocus maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
                  <small>{t.ext.nameHint}</small>
                </label>
                <fieldset className="field">
                  <legend>{t.ext.addTo}</legend>
                  {TOOLS.map((tool) => (
                    <Check
                      key={tool}
                      name={t.programs[tool]}
                      on={tools.includes(tool)}
                      onTurn={(on) => setTools(TOOLS.filter((one) => (one === tool ? on : tools.includes(one))))}
                    />
                  ))}
                </fieldset>
              </>
            )}
            <fieldset className="field">
              <legend>{t.ext.kind}</legend>
              {[false, true].map((one) => (
                <label key={`${one}`}>
                  <input type="radio" name="kind" checked={far === one} onChange={() => setFar(one)} />
                  {one ? t.ext.far : t.ext.near}
                </label>
              ))}
            </fieldset>
            {far ? (
              <>
                <label className="field">
                  {t.ext.url}
                  <input value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
                </label>
                <label className="field">
                  {t.ext.headers}
                  <textarea rows={3} value={headers} placeholder="Authorization: Bearer …" onChange={(e) => setHeaders(e.target.value)} />
                  <small>{t.ext.perLine}</small>
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  {t.ext.command}
                  <input value={command} placeholder="npx" onChange={(e) => setCommand(e.target.value)} />
                </label>
                <label className="field">
                  {t.ext.args}
                  <textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} />
                  <small>{t.ext.argsHint}</small>
                </label>
                <label className="field">
                  {t.ext.env}
                  <textarea rows={3} value={env} placeholder="NAME=value" onChange={(e) => setEnv(e.target.value)} />
                  <small>{t.ext.perLine}</small>
                </label>
              </>
            )}
            {(far ? !fields : !variables) && (
              <p role="alert" className="error">
                {far ? t.ext.badHeaders : t.ext.badEnv}
              </p>
            )}
            {found && <p className="hint">{t.ext.masked}</p>}
            <Problem error={error} />
            <footer>
              <button type="button" onClick={close}>
                {t.cancel}
              </button>
              <button className="primary" type="submit" disabled={!ready || busy}>
                {t.ext.look}
              </button>
            </footer>
          </form>
        )
      }
    </Dialog>
  )
}

const Check = (props: { name: string; on: boolean; onTurn: (on: boolean) => void }) => (
  <label>
    <input type="checkbox" checked={props.on} onChange={(e) => props.onTurn(e.target.checked)} />
    {props.name}
  </label>
)

/** Skills from GitHub or a folder. What is in them is shown before anything is installed. */
function SkillDialog(props: { folder?: string; update?: Skill; onDone: () => void; onClose: Close }) {
  const t = useTexts()
  const { update } = props
  const [source, setSource] = useState('')
  const [folder, setFolder] = useState<string | null>(null)
  const [offer, setOffer] = useState<Offer>()
  const [chosen, setChosen] = useState<Candidate>()
  const [places, setPlaces] = useState<Place[]>([])
  const [state, setState] = useState<{ same: boolean; changed_here: boolean }>()
  const { busy, error, work } = useWork()
  const show = (from: string | null, found: Offer) => {
    setFolder(from)
    setOffer(found)
    setChosen(found.found.length === 1 ? found.found[0] : undefined)
  }
  const fetch = () => work(async () => show(null, await fetchSkills(source)))
  const look = (from: string) => work(async () => show(from, await openSkills(from)))
  useEffect(() => {
    if (props.folder) look(props.folder)
    if (update?.source)
      work(async () => {
        const found = await fetchSkills(update.source!.url)
        const compared = await compareSkill(update)
        show(null, found)
        const one = found.found.find((it) => it.path === compared.path)
        // It keeps the name that it has here.
        setChosen(one && { ...one, id: update.id })
        setPlaces([update.place])
        setState(compared)
      })
  }, [])
  const install = () =>
    work(async () => {
      // One of the places can be done even if another one fails.
      await installSkill(folder, chosen!, places, !!update).finally(props.onDone)
    })
  const title = update ? t.ext.updateTitle(update.name) : t.ext.addSkill
  return (
    <Dialog form title={title} busy={busy} onClose={props.onClose}>
      {(close) => (
        <div className="new-skill">
          {!offer && !update && !props.folder && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (source.trim() && !busy) fetch()
                }}
              >
                <label className="field">
                  {t.ext.source}
                  <input autoFocus value={source} placeholder="https://github.com/owner/repo" onChange={(e) => setSource(e.target.value)} />
                  <small>{t.ext.sourceHint}</small>
                </label>
                <button className="primary" type="submit" disabled={!source.trim() || busy}>
                  {t.ext.download}
                </button>
              </form>
              <button
                disabled={busy}
                onClick={async () => {
                  const from = await chooseFolder()
                  if (from) look(from)
                }}
              >
                <Icon name="folder" size={14} />
                {t.ext.fromFolder}
              </button>
            </>
          )}
          {busy && <p role="status">{t.ext.working}</p>}
          {state?.same && <p role="status">{t.ext.upToDate}</p>}
          {offer && !state?.same && (
            <>
              <p className="hint">{offer.url ?? folder}</p>
              {!update && offer.found.length > 1 && (
                <fieldset className="field found">
                  <legend>{t.ext.choose(offer.found.length)}</legend>
                  {offer.found.map((one) => (
                    <label key={one.path}>
                      <input type="radio" name="skill" checked={chosen?.path === one.path} onChange={() => setChosen(one)} />
                      <span>
                        {one.name}
                        <small>{one.description}</small>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {chosen?.problem && <Problem error={{ code: `ext_${chosen.problem}`, detail: chosen.id }} />}
              {chosen && !chosen.problem && (
                <>
                  <details open={chosen.files.length <= 12}>
                    <summary>{t.ext.files(chosen.files.length)}</summary>
                    <pre>{chosen.files.join('\n')}</pre>
                  </details>
                  <pre tabIndex={0} aria-label="SKILL.md">
                    {chosen.text}
                  </pre>
                  {!update && (
                    <fieldset className="field">
                      <legend>{t.ext.addTo}</legend>
                      {(['claude', 'shared'] as const).map((place) => (
                        <Check
                          key={place}
                          name={t.ext.places[place]}
                          on={places.includes(place)}
                          onTurn={(on) => setPlaces(on ? [...places, place] : places.filter((one) => one !== place))}
                        />
                      ))}
                    </fieldset>
                  )}
                  {state?.changed_here && <p className="error">{t.ext.changedHere}</p>}
                  {update && <p className="hint">{t.ext.oldIsKept}</p>}
                  <p>{t.ext.trust}</p>
                </>
              )}
            </>
          )}
          <Problem error={error} />
          <footer>
            <button type="button" disabled={busy} onClick={close}>
              {state?.same ? t.close : t.cancel}
            </button>
            {chosen && !chosen.problem && !state?.same && (
              <button className="primary" disabled={!places.length || busy} onClick={async () => (await install()) && close()}>
                {update ? t.ext.update : t.ext.install}
              </button>
            )}
          </footer>
        </div>
      )}
    </Dialog>
  )
}

function TextDialog(props: { skill: Skill; onDone: () => void; onClose: Close }) {
  const t = useTexts()
  const { skill } = props
  const { value, error } = useLoaded(skill.path, 0, async () => {
    const { text, hash } = await readSkill(skill)
    // The field has only simple line ends. The old ones come back when it is written.
    return { text: text.replaceAll('\r\n', '\n'), hash }
  })
  const [text, setText] = useState<string>()
  return (
    <Dialog form title={t.ext.editSkill(skill.name)} onClose={props.onClose}>
      {(close) => (
        <Form
          close={close}
          act={t.save}
          ready={!!value && text !== undefined && text !== value.text}
          onSubmit={async () => {
            await writeSkill(skill, text!, value!.hash)
            props.onDone()
          }}
        >
          <Problem error={error} />
          <label className="field">
            SKILL.md
            <textarea
              autoFocus
              className="code"
              rows={18}
              disabled={!value}
              value={text ?? value?.text ?? ''}
              onChange={(e) => setText(e.target.value)}
            />
            <small>{skill.link ? t.ext.link : t.ext.editHint}</small>
          </label>
        </Form>
      )}
    </Dialog>
  )
}
