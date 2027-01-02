import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { click, composer, fakeBackend, IDLE, openProject, READY } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
})
const focused = () => document.activeElement as HTMLElement
const bell = () => screen.findByRole('button', { name: /^通知/ })

test('the notices keep the focus, and Escape closes them from anywhere', async () => {
  render(<App />)
  await openProject('one')
  const button = await bell()
  button.focus()
  await userEvent.keyboard('{Enter}')
  const panel = await screen.findByRole('dialog', { name: '通知' })
  expect(panel.getAttribute('aria-modal')).toBe('true')
  const inside = within(panel).getAllByRole('button')
  for (let i = 0; i < inside.length * 2 + 1; i++) {
    await userEvent.tab()
    expect(panel.contains(focused())).toBe(true)
  }
  inside[0]!.focus()
  await userEvent.tab({ shift: true })
  expect(focused()).toBe(inside.at(-1))
  // What had the focus can be gone.
  act(() => focused().blur())
  expect(focused()).toBe(document.body)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: '通知' })).toBeNull()
  expect(focused()).toBe(button)
})

test('a dialog above the notices is closed first', async () => {
  render(<App />)
  await openProject('one')
  await userEvent.click(await bell())
  await userEvent.keyboard('{Control>}k{/Control}')
  await screen.findByRole('combobox')
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: '通知' })).toBeTruthy()
})

test('the tabs of the editor are one stop, and lead to what they show', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  await userEvent.dblClick(await screen.findByRole('button', { name: /notes\.txt/ }).catch(async () => {
    await userEvent.click(screen.getByRole('tab', { name: /^檔案/ }))
    return screen.findByRole('button', { name: /notes\.txt/ })
  }))
  const bar = within(document.querySelector<HTMLElement>('.editor-bar')!)
  await waitFor(() => expect(bar.getAllByRole('tab')).toHaveLength(2))
  const stops = () => [...document.querySelectorAll<HTMLElement>('.editor-bar [role=tablist] button')].filter((one) => one.tabIndex === 0)
  expect(stops()).toHaveLength(1)
  const now = bar.getByRole('tab', { selected: true })
  expect(stops()[0]).toBe(now)
  const panel = document.getElementById(now.getAttribute('aria-controls')!)!
  expect(panel.getAttribute('role')).toBe('tabpanel')
  expect(panel.getAttribute('aria-labelledby')).toBe(now.id)
  expect(panel.hidden).toBe(false)
  now.focus()
  await userEvent.keyboard('{Delete}')
  await waitFor(() => expect(bar.getAllByRole('tab')).toHaveLength(1))
  expect(focused()).toBe(bar.getByRole('tab'))
})

test('the lists of a project are tabs that the arrows move through', async () => {
  render(<App />)
  await openProject('one')
  const list = within(await screen.findByRole('tablist', { name: '專案的列表' }))
  const names = () => list.getAllByRole('tab').map((tab) => [tab.textContent, tab.tabIndex, tab.getAttribute('aria-selected')])
  expect(names().slice(0, 2)).toEqual([['檔案', 0, 'true'], ['變更', -1, 'false']])
  expect(list.queryByRole('button')).toBeNull()
  list.getByRole('tab', { name: '檔案' }).focus()
  await userEvent.keyboard('{ArrowRight}')
  const now = list.getByRole('tab', { selected: true })
  expect([now.textContent, focused()]).toEqual(['變更', now])
  expect(document.getElementById(now.getAttribute('aria-controls')!)!.getAttribute('role')).toBe('tabpanel')
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
  expect(focused().textContent).toBe('PR')
  await userEvent.keyboard('{Home}')
  expect(focused().textContent).toBe('檔案')
})

test('the arrows move through the terminals without going into them', async () => {
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  const list = within(region.getByRole('tablist'))
  const second = list.getByRole('tab', { name: '終端機 2', selected: true })
  second.focus()
  await userEvent.keyboard('{ArrowLeft}')
  const first = list.getByRole('tab', { name: '終端機 1' })
  expect(first.getAttribute('aria-selected')).toBe('true')
  expect(focused()).toBe(first)
  expect(list.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([0, -1])
  await userEvent.keyboard('{Delete}')
  await waitFor(() => expect(list.getAllByRole('tab')).toHaveLength(1))
  expect(backend.sent('terminal_close')).toHaveLength(1)
})

test('a terminal that was not closed after all does not keep the focus on its tab', async () => {
  backend.answers.terminal_busy = () => true
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  const list = within(region.getByRole('tablist'))
  list.getByRole('tab', { name: '終端機 2' }).focus()
  await userEvent.keyboard('{Delete}')
  const dialog = within(await screen.findByRole('dialog'))
  await userEvent.click(dialog.getByRole('button', { name: '取消' }))
  const first = list.getByRole('tab', { name: '終端機 1' })
  await userEvent.click(first)
  await waitFor(() => expect(focused().closest('.screen')).toBeTruthy())
  // Closed with the keys, the next one still gets the focus on its tab.
  first.focus()
  await userEvent.keyboard('{Delete}')
  await userEvent.click(await screen.findByRole('button', { name: '停止並關閉' }))
  await waitFor(() => expect(list.getAllByRole('tab')).toHaveLength(1))
  await waitFor(() => expect(focused()).toBe(list.getByRole('tab')))
})

test('only the end of a turn is read out, and not each word', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  expect(screen.getByRole('log').getAttribute('aria-live')).toBe('off')
  const said = () => screen.getByTestId('chat-news').textContent
  backend.say(READY)
  expect(said()).toBe('')
  backend.say({ type: 'working' }, { type: 'text', id: 'a', role: 'assistant', text: 'hello', delta: false })
  expect(said()).toBe('')
  backend.say(IDLE)
  expect(said()).toBe('Codex 已完成')
  backend.say({ type: 'working' })
  expect(said()).toBe('')
  backend.say({ type: 'idle', error: 'no network' })
  expect(said()).toBe('Codex 因為錯誤而停止')
})

test('keys open and close the lists, the terminals and the settings', async () => {
  render(<App />)
  await openProject('one')
  const input = await click('與 Codex 的新對話').then(composer)
  const region = screen.getByRole('region', { name: '終端機' })
  const isShut = () => region.classList.contains('shut')
  const lists = () => screen.queryByRole('button', { name: '收合檔案清單' }) !== null
  expect([isShut(), lists()]).toEqual([true, true])
  // In a text field, Ctrl+B is a key of the field.
  input.focus()
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(lists()).toBe(true)
  await userEvent.keyboard('{Control>}[Backquote]{/Control}')
  expect(isShut()).toBe(false)
  await userEvent.keyboard('{Control>}[Backquote]{/Control}')
  expect(isShut()).toBe(true)
  act(() => focused().blur())
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(lists()).toBe(false)
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(lists()).toBe(true)
  input.focus()
  await userEvent.keyboard('{Control>},{/Control}')
  expect(await screen.findByRole('dialog', { name: '設定' })).toBeTruthy()
  // Nothing happens behind a dialog.
  await userEvent.keyboard('{Control>}b{/Control}{Control>}[Backquote]{/Control}')
  expect([isShut(), lists()]).toEqual([true, true])
})

test('the keys of a terminal and of the notices stay there', async () => {
  render(<App />)
  await openProject('one')
  const region = screen.getByRole('region', { name: '終端機' })
  await userEvent.click(within(region).getByRole('button', { name: '終端機' }))
  await waitFor(() => expect(focused().closest('.screen')).toBeTruthy())
  await userEvent.keyboard('{Control>}[Backquote]{/Control}{Control>}b{/Control}')
  expect(region.classList.contains('shut')).toBe(false)
  expect(screen.getByRole('button', { name: '收合檔案清單' })).toBeTruthy()
  await userEvent.click(await bell())
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(screen.getByRole('button', { name: '收合檔案清單' })).toBeTruthy()
})
