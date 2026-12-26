/** The word after an @ that the user is writing, up to the cursor. */
export function mentionAt(text: string, cursor: number): { start: number; query: string } | null {
  const found = /(?:^|[\s(（])@([^\s@]*)$/u.exec(text.slice(0, cursor))
  return found && { start: cursor - found[1]!.length - 1, query: found[1]! }
}

/** Puts the path in the place of what was typed. Says where the cursor goes. */
export function complete(text: string, start: number, cursor: number, path: string) {
  // Without quotes, a path would end at the first space.
  const word = /\s/.test(path) ? `@"${path}" ` : `@${path} `
  return { text: text.slice(0, start) + word + text.slice(cursor).replace(/^ /, ''), cursor: start + word.length }
}

/** All folders that hold one of the files, with a slash at the end. */
export function withFolders(files: string[]): string[] {
  const folders = new Set<string>()
  for (const file of files) {
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) {
      const folder = file.slice(0, at + 1)
      if (folders.has(folder)) break
      folders.add(folder)
    }
  }
  return [...files, ...folders]
}

/** How well a path or a name fits, from 0 for the best to 3, or null if it does not. */
export function rank(path: string, wanted: string): number | null {
  const all = path.toLowerCase()
  const name = all.slice(all.lastIndexOf('/', all.length - 2) + 1)
  if (name.startsWith(wanted)) return 0
  if (name.includes(wanted)) return 1
  if (all.includes(wanted)) return 2
  // The letters in this order, as in the search of editors.
  let at = -1
  for (const letter of wanted) if ((at = all.indexOf(letter, at + 1)) < 0) return null
  return 3
}

/** The best matches first: the name counts more than the folders before it. */
export function search(paths: string[], query: string, limit = 50): string[] {
  const wanted = query.toLowerCase().replaceAll('\\', '/')
  return paths
    .flatMap((path) => {
      const at = rank(path, wanted)
      return at === null ? [] : [{ path, at }]
    })
    .sort((a, b) => a.at - b.at || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map(({ path }) => path)
}
