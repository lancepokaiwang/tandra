/**
 * Files that go with a message. The tools can all read files themselves, so
 * the message only names them, below its text.
 */
const HEAD = 'Attached files:'

export const compose = (text: string, files: string[]) =>
  files.length === 0 ? text : [text.trim(), `${HEAD}\n${files.map((file) => `- ${file}`).join('\n')}`].filter(Boolean).join('\n\n')

/** What was put together above, also in a conversation from before. */
export function split(message: string): { text: string; files: string[] } {
  const found = /(?:^|\n\n)Attached files:\n((?:- [^\n]+(?:\n|$))+)$/.exec(message)
  if (!found) return { text: message, files: [] }
  return {
    text: message.slice(0, found.index),
    files: found[1]!.trimEnd().split('\n').map((line) => line.slice(2)),
  }
}

export const isPicture = (path: string) => /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(path)

export const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
