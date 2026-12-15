/** Rewrites of preset entries that upstream retired after Task runs recorded them in a preset revision. */

/** Plugin entries removed upstream after Task runs recorded them, keyed to the entry that now provides their contribution. */
const RETIRED_ENTRIES: Readonly<Record<string, string>> = {
  // dsh-v0.2.1-rc.1 merged list_agents into the main subagent-control plugin and removed the /list-agents export.
  '@deepseek-ai/dsh-tool-subagent-control/list-agents': '@deepseek-ai/dsh-tool-subagent-control',
}

function entryName(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null && typeof (value as { name?: unknown }).name === 'string'
    ? (value as { name: string }).name
    : undefined
}

/**
 * Rewrite a recorded entry list so it mounts on the current packages: a retired entry is dropped when its
 * replacement is already a sibling, otherwise it is renamed to the replacement. Nested entry lists in plain
 * objects are rewritten the same way; other values, including `!!js` expressions, are kept as parsed.
 * @param value - parsed entry-list YAML of a recorded revision.
 * @returns the entry list with every retired entry replaced.
 */
export function migrateRetiredEntries(value: unknown): unknown {
  if (Array.isArray(value)) {
    const names = new Set(value.map(entryName))
    return value.flatMap((item: unknown) => {
      const name = entryName(item)
      const replacement = name === undefined ? undefined : RETIRED_ENTRIES[name]
      if (replacement === undefined) return [migrateRetiredEntries(item)]
      return names.has(replacement) ? [] : [{ ...(item as Record<string, unknown>), name: replacement }]
    })
  }
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, migrateRetiredEntries(item)]))
}
