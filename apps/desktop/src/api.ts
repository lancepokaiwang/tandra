/** The only file that talks to the backend. */
import { Channel, invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

export type Project = { id: number; name: string; path: string; exists: boolean }
export type Entry = { name: string; path: string; is_dir: boolean }
export type Preview =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; data_url: string }
  | { kind: 'binary'; size: number }
  | { kind: 'too_large'; size: number }
export type ChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'
  /** A repository of its own inside the project. */
  | 'repository'
export type FileChange = { path: string; old_path: string | null; kind: ChangeKind }
export type GitStatus = { branch: string | null; changes: FileChange[] }
export type Diff = { text: string; truncated: boolean }
export type Program = 'claude' | 'codex' | 'antigravity' | 'shell'

export const listProjects = () => invoke<Project[]>('projects')

/** Lets the user choose a folder. Gives `null` if they change their mind. */
export async function addProject(): Promise<Project | null> {
  const path = await open({ directory: true })
  return path === null ? null : invoke<Project>('add_project', { path })
}

export const listDir = (projectId: number, path: string) =>
  invoke<Entry[]>('project_dir', { projectId, path })

export const readFile = (projectId: number, path: string) =>
  invoke<Preview>('project_file', { projectId, path })

export const readChanges = (projectId: number) =>
  invoke<GitStatus | null>('project_changes', { projectId })

export const readDiff = (projectId: number, change: FileChange) =>
  invoke<Diff>('project_diff', { projectId, path: change.path, oldPath: change.old_path })

export const openInVscode = (projectId: number) => invoke<void>('project_in_vscode', { projectId })

export type Terminal = {
  /** Fails if the program could not be started. */
  opened: Promise<unknown>
  write(data: string): void
  resize(cols: number, rows: number): void
  close(): void
}

/**
 * Input is accepted at once and sent when the terminal is ready. On Windows the
 * terminal asks a question first, and stays empty if the answer gets lost.
 */
export function openTerminal(
  projectId: number,
  program: Program,
  size: { cols: number; rows: number },
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Terminal {
  const events = new Channel<ArrayBuffer | { exit: number | null }>((event) => {
    if (event instanceof ArrayBuffer) onOutput(new Uint8Array(event))
    else onExit(event.exit)
  })
  const opened = invoke<number>('terminal_open', { projectId, program, ...size, events })
  // Each call waits for the one before, so that keys arrive in order. A
  // terminal that has just ended refuses calls, and that needs no message.
  let last: Promise<unknown> = opened.catch(() => {})
  const send = (command: string, args: object) => {
    last = last.then(async () => invoke(command, { id: await opened, ...args })).catch(() => {})
  }
  return {
    opened,
    write: (data) => send('terminal_write', { data }),
    resize: (cols, rows) => send('terminal_resize', { cols, rows }),
    close: () => send('terminal_close', {}),
  }
}
