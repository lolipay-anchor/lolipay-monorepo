export function splitProviderLink(message: string): [string, string | null, string] {
  const found = message.match(/https:\/\/[^\s;]+/)
  if (!found || found.index === undefined) return [message, null, '']
  return [
    message.slice(0, found.index),
    found[0],
    message.slice(found.index + found[0].length),
  ]
}
