// How a file of the checkout is named, and what keeps every direct filesystem read, write or delete strictly inside
// the checkout: `..` escapes, NUL bytes, sibling-prefix collisions and symlinked directory escapes are refused.
import * as fs from 'fs/promises'
import * as path from 'path'
import { GitError } from './errors.js'
import type { GitDirectories } from './types.js'

/** Internal directory record carrying git's own `--show-toplevel` beside the public `GitDirectories` fields */
export interface LocatedDirectories extends GitDirectories {
  /** The working tree's root as git reported it (`--show-toplevel`); absent in a bare repository */
  top?: string
}

/**
 * `candidate` as a path relative to `root`, or `undefined` when `candidate` is outside `root`.
 * Uses `path.relative` rather than string prefix matching, so `/repo-other/a` is never mistaken for `/repo/a`.
 */
export function relativeWithin(root: string, candidate: string): string | undefined {
  const base = path.resolve(root)
  const target = path.resolve(candidate)
  const relative = path.relative(base, target)
  if (relative === '') return ''
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined
  return relative
}

/** Lexical fallback for the checkout root when git did not report `--show-toplevel` */
export function fallbackTop(workingDirectory: string, directories: GitDirectories | null | undefined): string {
  return path.resolve(workingDirectory, ...(directories?.prefix ?? '').split('/').filter(Boolean).map(() => '..'))
}

/** Where a checkout is open: the folder as its host spells it, git's name for that folder (`src/`, empty at the top), and the top */
export interface OpenedAt {
  folder: string
  prefix: string
  top: string
}

/**
 * A file as git names it, from the top of the checkout with `/` between; nothing for one outside the checkout. `file`
 * is that name already, or the file's whole path on disk.
 *
 * A whole path in the folder that is open is from git's name for that folder, whatever link or spelling the folder was
 * opened by. Any other is read as git reads one: the first folder on the way down that is in the checkout, by where it
 * really is, says where the rest of the path is from. So a link that leads to the checkout is seen through, and one
 * inside it keeps the name git has for it.
 */
export async function nameInCheckout({ folder, prefix, top }: OpenedAt, file: string): Promise<string | undefined> {
  const named = (names: string[]) => names.filter(Boolean).join('/')
  const inOpened = path.isAbsolute(file) ? relativeWithin(folder, file) : undefined
  if (inOpened !== undefined) return named([...prefix.split('/'), ...inOpened.split(path.sep)])
  const whole = path.resolve(top, file)
  const inTop = relativeWithin(top, whole)
  if (inTop !== undefined) return named(inTop.split(path.sep))
  if (!path.isAbsolute(file)) return undefined
  const realTop = await fs.realpath(top).catch(() => top)
  const { root } = path.parse(whole)
  const names = whole.slice(root.length).split(path.sep)
  for (let depth = 1; depth <= names.length; depth++) {
    const real = await fs.realpath(path.join(root, ...names.slice(0, depth))).catch(() => undefined)
    // Nothing is there, so nothing under it is in the checkout
    if (real === undefined) return undefined
    const within = relativeWithin(realTop, real)
    if (within !== undefined) return named([...within.split(path.sep), ...names.slice(depth)])
  }
  return undefined
}

/**
 * Resolves `given` inside `top` and verifies that neither lexical traversal (`..`) nor a symlinked ancestor
 * escapes `top`. With `followTargetSymlink`, the target itself (when it exists) must also resolve inside `top`
 * — used before writing or reading through a path, whereas unlinking a symlink itself only checks its parent.
 */
export async function resolveInsideTop(top: string, given: string, { followTargetSymlink = false }: { followTargetSymlink?: boolean } = {}): Promise<string> {
  if (!given || given.includes('\0')) throw new GitError(`Invalid path: ${JSON.stringify(given)}`)
  const resolvedTop = path.resolve(top)
  const resolved = path.resolve(resolvedTop, given)
  if (relativeWithin(resolvedTop, resolved) === undefined) {
    throw new GitError(`Path escapes repository: ${given}`)
  }
  const realTop = await fs.realpath(resolvedTop).catch(() => resolvedTop)
  // Walk up from the target (or its parent when unlinking a symlink itself) to the nearest existing path
  let cursor = followTargetSymlink ? resolved : path.dirname(resolved)
  for (;;) {
    const real = await fs.realpath(cursor).catch(() => undefined)
    if (real !== undefined) {
      if (relativeWithin(realTop, real) === undefined) {
        throw new GitError(`Path escapes repository through a symbolic link: ${given}`)
      }
      break
    }
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return resolved
}

/** Stage-0 index object specifier for `git show`: unambiguous even when `repoPath` starts with `2:` or `-` */
export const stageZeroSpec = (repoPath: string): string => `:0:${repoPath}`
