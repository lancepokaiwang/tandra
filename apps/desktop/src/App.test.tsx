import { mockIPC } from '@tauri-apps/api/mocks'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'

type Args = Record<string, unknown>
let calls: [string, Args][]
let answers: Record<string, (args: Args) => unknown>

const entry = (path: string, is_dir = false) => ({ name: path.split('/').at(-1), path, is_dir })

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW'])
  calls = []
  answers = {
    projects: () => [
      { id: 1, name: 'one', path: 'C:\\one', exists: true },
      { id: 2, name: 'two', path: 'C:\\two', exists: true },
      { id: 3, name: 'three', path: 'C:\\three', exists: false },
    ],
    project_dir: ({ projectId, path }) =>
      path === '' ? [entry('src', true), entry(`only-in-${projectId}.md`)] : [entry('src/main.rs')],
    project_changes: () => ({ branch: 'main', changes: [] }),
    project_file: () => ({ kind: 'text', text: 'hello\nworld\n', truncated: false }),
  }
  mockIPC((command, args) => {
    calls.push([command, args as Args])
    const answer = answers[command]
    if (!answer) throw new Error(`unexpected ${command}`)
    return answer(args as Args)
  })
})

const click = (name: string | RegExp) =>
  screen.findByRole('button', { name }).then((button) => userEvent.click(button))

test('the file tree loads a folder once it is opened', async () => {
  render(<App />)
  await screen.findByText('only-in-1.md')
  expect(calls.some(([c, a]) => c === 'project_dir' && a.path === 'src')).toBe(false)
  await click('src')
  expect(await screen.findByText('main.rs')).toBeTruthy()
  await click('src')
  expect(screen.queryByText('main.rs')).toBeNull()
})

test('a file is shown when it is clicked', async () => {
  render(<App />)
  await click('only-in-1.md')
  expect(await screen.findByText(/hello/)).toBeTruthy()
  expect(calls).toContainEqual(['project_file', { projectId: 1, path: 'only-in-1.md' }])
})

test('switching projects keeps each view as it was', async () => {
  render(<App />)
  await click('src')
  const opened = await screen.findByText('main.rs')
  await click(/^two/)
  await screen.findByText('only-in-2.md')
  expect(opened.isConnected).toBe(true)
  expect(opened.closest('[hidden]')).toBeTruthy()
  await click(/^one/)
  expect(opened.closest('[hidden]')).toBeNull()
})

test('a project whose folder is missing is marked and cannot be opened', async () => {
  render(<App />)
  const button = (await screen.findByText('three')).closest('button')!
  expect(within(button).getByText('找不到資料夾')).toBeTruthy()
  expect(button.disabled).toBe(true)
})

test('backend errors are shown in the chosen language', async () => {
  answers.project_file = () => {
    throw { code: 'not_found', detail: 'not found' }
  }
  render(<App />)
  await click('only-in-1.md')
  expect((await screen.findByRole('alert')).textContent).toBe('找不到這個檔案或資料夾。')
  await userEvent.selectOptions(screen.getByLabelText('語言'), 'en')
  expect(screen.getByRole('alert').textContent).toBe('This file or folder was not found.')
  expect(document.documentElement.lang).toBe('en')
  expect(localStorage.getItem('tandra.language')).toBe('en')
})

test('a changed file shows its diff', async () => {
  answers.project_changes = () => ({
    branch: 'main',
    changes: [{ path: 'b/new.txt', old_path: 'old.txt', kind: 'renamed' }],
  })
  answers.project_diff = () => ({ text: '@@ -1 +1 @@\n-before\n+after\n', truncated: false })
  render(<App />)
  await click(/^變更/)
  await click(/new\.txt/)
  expect(await screen.findByText('after')).toBeTruthy()
  expect(calls).toContainEqual([
    'project_diff',
    { projectId: 1, path: 'b/new.txt', oldPath: 'old.txt' },
  ])
})

test('changes are read again when the window gets the focus', async () => {
  render(<App />)
  await screen.findByText('only-in-1.md')
  const count = () => calls.filter(([c]) => c === 'project_changes').length
  await waitFor(() => expect(count()).toBeGreaterThan(0))
  const before = count()
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(count()).toBe(before + 1))
})

test('a chosen folder becomes a project', async () => {
  answers['plugin:dialog|open'] = () => 'C:\\four'
  answers.add_project = () => ({ id: 4, name: 'four', path: 'C:\\four', exists: true })
  render(<App />)
  await click('新增專案')
  expect(await screen.findByText('only-in-4.md')).toBeTruthy()
  expect(calls).toContainEqual(['add_project', { path: 'C:\\four' }])
})

test('without projects the window says how to start', async () => {
  answers.projects = () => []
  render(<App />)
  expect(await screen.findByText(/還沒有專案/)).toBeTruthy()
})

test('an old project list does not remove a project that was just added', async () => {
  render(<App />)
  await screen.findByText('only-in-1.md')
  let answerOld = () => {}
  const old = answers.projects!({})
  answers.projects = () => new Promise((resolve) => (answerOld = () => resolve(old)))
  window.dispatchEvent(new Event('focus'))
  answers['plugin:dialog|open'] = () => 'C:\\four'
  answers.add_project = () => ({ id: 4, name: 'four', path: 'C:\\four', exists: true })
  await click('新增專案')
  await screen.findByText('only-in-4.md')
  answerOld()
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.getByText('only-in-4.md')).toBeTruthy()
})

test('an error of the project list goes away when it works again', async () => {
  const works = answers.projects!
  answers.projects = () => {
    throw { code: 'store', detail: 'locked' }
  }
  render(<App />)
  await screen.findByRole('alert')
  answers.projects = works
  window.dispatchEvent(new Event('focus'))
  await screen.findByRole('button', { name: /^one/ })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a nested repository says why it has no diff', async () => {
  answers.project_changes = () => ({
    branch: 'main',
    changes: [{ path: 'trees/foo', old_path: null, kind: 'repository' }],
  })
  render(<App />)
  await click(/^變更/)
  await click(/foo/)
  expect(await screen.findByText(/自己的 git repo/)).toBeTruthy()
  expect(calls.some(([c]) => c === 'project_diff')).toBe(false)
})

test('one path with two changes leaves no row behind', async () => {
  const row = (kind: string) => ({ path: 'f.txt', old_path: null, kind })
  const other = { path: 'a.md', old_path: null, kind: 'added' }
  answers.project_changes = () => ({ branch: 'main', changes: [other, row('deleted'), row('untracked')] })
  render(<App />)
  await click(/^變更/)
  expect((await screen.findAllByRole('button', { name: /f\.txt/ })).length).toBe(2)
  answers.project_changes = () => ({ branch: 'main', changes: [row('untracked')] })
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(screen.getAllByRole('button', { name: /f\.txt/ }).length).toBe(1))
})

const changeReads = () => calls.filter(([c]) => c === 'project_changes').length

test('the refresh button reads files and changes at once', async () => {
  render(<App />)
  await screen.findByText('only-in-1.md')
  const [changes, dirs] = [changeReads(), calls.filter(([c]) => c === 'project_dir').length]
  await click('重新整理')
  expect(changeReads()).toBe(changes + 1)
  expect(calls.filter(([c]) => c === 'project_dir').length).toBe(dirs + 1)
})

test('changes are read every second, and less often without the focus', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  // Only the interval, because React needs the other timers.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const readsIn = async (seconds: number) => {
    const before = changeReads()
    for (let i = 0; i < seconds; i++) {
      vi.advanceTimersByTime(1000)
      await new Promise((r) => setTimeout(r, 20))
    }
    return changeReads() - before
  }
  try {
    render(<App />)
    await screen.findByText('only-in-1.md')
    expect(await readsIn(3)).toBe(3)
    focus.mockReturnValue(false)
    expect(await readsIn(6)).toBe(2)
    hidden.mockReturnValue(true)
    expect(await readsIn(6)).toBe(0)
  } finally {
    vi.useRealTimers()
    focus.mockRestore()
    hidden.mockRestore()
  }
})
