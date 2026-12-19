// No imports from project

import fs from 'node:fs'
import path from 'node:path'
import zod from 'zod'

export function booleanString(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value
  }

  return zod.stringbool().safeParse(value).data ?? null
}

/**
 * Returns every path in (and below) the given directories that the current process cannot write to.
 * Directories that do not exist are skipped, they will be created when needed.
 */
export function getUnwritablePaths(dirs: string[]): string[] {
  const unwritable: string[] = []

  function check(p: string) {
    try {
      fs.accessSync(p, fs.constants.W_OK)
    } catch (_e) {
      unwritable.push(p)
      return
    }

    if (fs.statSync(p).isDirectory()) {
      for (const entry of fs.readdirSync(p)) {
        check(path.join(p, entry))
      }
    }
  }

  for (const dir of dirs) {
    if (fs.existsSync(dir)) {
      check(dir)
    }
  }

  return unwritable
}
