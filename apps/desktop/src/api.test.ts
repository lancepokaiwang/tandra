import { mockIPC } from '@tauri-apps/api/mocks'
import { expect, test, vi } from 'vitest'
import { openTerminal } from './api'

test('input that comes before the terminal is ready is sent afterwards, in order', async () => {
  const calls: [string, unknown][] = []
  let ready = (_id: number) => {}
  mockIPC((command, args) => {
    if (command === 'terminal_open') return new Promise((resolve) => (ready = resolve))
    calls.push([command, args])
  })
  const terminal = openTerminal(1, 'shell', undefined, { cols: 80, rows: 24 }, () => {}, () => {})
  terminal.write('\x1b[1;1R')
  terminal.write('ls')
  await new Promise((r) => setTimeout(r, 10))
  expect(calls).toEqual([])
  ready(7)
  await terminal.opened
  terminal.close()
  await vi.waitFor(() =>
    expect(calls).toEqual([
      ['terminal_write', { id: 7, data: '\x1b[1;1R' }],
      ['terminal_write', { id: 7, data: 'ls' }],
      ['terminal_close', { id: 7 }],
    ]),
  )
})
