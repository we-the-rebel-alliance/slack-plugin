/**
 * Bounded immutable snapshots of exact direct_list pages and their thread membership.
 *
 * A direct thread detail receives only the stable thread key. direct_list records each selected page as its own
 * immutable snapshot, bound to the current account, workspace, user, session and credential generation, and keeps no
 * message content beyond thread keys and external ids. Snapshots expire and are bounded; a missing, expired, evicted
 * or other-binding snapshot is refused. The event's thread key and hash never contain a random handle.
 */

/** The authenticated binding one selected page and its detail read must share. */
export interface DirectBinding {
  readonly account: string
  readonly teamId: string
  readonly userId: string
  readonly sessionID: string
  readonly credentialID: string
  readonly credentialRevision: string
  readonly scopes: string
}

/** One immutable snapshot of a selected direct_list page's exact thread membership. */
interface PageSnapshot {
  readonly binding: DirectBinding
  readonly threads: ReadonlyMap<string, ReadonlySet<string>>
  readonly expiresAt: number
}

/** One pinned snapshot from a selected page; its id stays attached to that immutable page across async work. */
export interface DirectPageSnapshot {
  readonly id: string
  readonly members: ReadonlySet<string>
}

/** The per-plugin-context bounded direct page snapshot store. */
export interface DirectPageStore {
  /** Record one selected page as a new immutable snapshot; false when the proof is unsupported or cannot be retained. */
  register(binding: DirectBinding, memberships: ReadonlyMap<string, ReadonlySet<string>>): boolean
  /** Return every live selected-page snapshot for this exact thread key and current binding. */
  lookup(threadKey: string, binding: DirectBinding): readonly DirectPageSnapshot[] | undefined
  /** True while this exact pinned snapshot remains live and unchanged for the binding and thread key. */
  stillLive(snapshot: DirectPageSnapshot, threadKey: string, binding: DirectBinding): boolean
}

/** Snapshot lifetime, matching the plan lifetime. */
export const DIRECT_PAGE_TTL_MS = 15 * 60_000
/** Bounds on retained selected pages and their thread-membership snapshots. */
export const DIRECT_PAGE_MAX_PAGES = 64
export const DIRECT_PAGE_MAX_THREADS = 256

/** Stable binding key without exposing any credential or session value outside memory. */
export function bindingKeyOf(binding: DirectBinding): string {
  return JSON.stringify([binding.account, binding.teamId, binding.userId, binding.sessionID, binding.credentialID, binding.credentialRevision, binding.scopes])
}

/** True when two authenticated bindings identify the same account, user, session and credential generation. */
export function sameDirectBinding(left: DirectBinding, right: DirectBinding): boolean {
  return bindingKeyOf(left) === bindingKeyOf(right)
}

/** True when the binding carries every authenticated field needed to authorise a direct page snapshot. */
export function isSupportedDirectBinding(binding: DirectBinding): boolean {
  return (
    binding.account !== "" &&
    binding.teamId !== "" &&
    binding.userId !== "" &&
    binding.sessionID !== "" &&
    binding.credentialID !== "" &&
    binding.credentialRevision !== "" &&
    typeof binding.scopes === "string"
  )
}

/** One bounded in-memory store; nothing is persisted and no message text is retained. */
export function createDirectPageStore(now: () => number = Date.now): DirectPageStore {
  const pages = new Map<string, PageSnapshot>()
  const index = new Map<string, Set<string>>()
  let next = 0
  let threadCount = 0
  const threadIndexKey = (binding: DirectBinding, threadKey: string) => `${bindingKeyOf(binding)}\0${threadKey}`
  const removePage = (id: string, snapshot: PageSnapshot) => {
    pages.delete(id)
    threadCount -= snapshot.threads.size
    for (const threadKey of snapshot.threads.keys()) {
      const key = threadIndexKey(snapshot.binding, threadKey)
      const ids = index.get(key)
      if (ids === undefined) continue
      ids.delete(id)
      if (ids.size === 0) index.delete(key)
    }
  }
  const prune = () => {
    const at = now()
    for (const [id, snapshot] of [...pages]) {
      if (snapshot.expiresAt > at) continue
      removePage(id, snapshot)
    }
  }
  const evictFor = (incoming: number) => {
    while (pages.size >= DIRECT_PAGE_MAX_PAGES || threadCount + incoming > DIRECT_PAGE_MAX_THREADS) {
      const oldest = pages.entries().next().value
      if (oldest === undefined) break
      const [id, snapshot] = oldest
      removePage(id, snapshot)
    }
  }
  return {
    register(binding, memberships) {
      if (!isSupportedDirectBinding(binding)) return false
      prune()
      const threads = new Map<string, ReadonlySet<string>>()
      for (const [threadKey, members] of memberships) {
        if (members.size === 0) continue
        threads.set(threadKey, new Set(members))
      }
      if (threads.size === 0) return true
      if (threads.size > DIRECT_PAGE_MAX_THREADS) return false
      evictFor(threads.size)
      if (pages.size >= DIRECT_PAGE_MAX_PAGES || threadCount + threads.size > DIRECT_PAGE_MAX_THREADS) return false
      const id = `page_${++next}`
      const snapshot: PageSnapshot = { binding: { ...binding }, threads, expiresAt: now() + DIRECT_PAGE_TTL_MS }
      pages.set(id, snapshot)
      threadCount += threads.size
      for (const threadKey of threads.keys()) {
        const key = threadIndexKey(binding, threadKey)
        let ids = index.get(key)
        if (ids === undefined) {
          ids = new Set()
          index.set(key, ids)
        }
        ids.add(id)
      }
      return true
    },
    lookup(threadKey, binding) {
      if (!isSupportedDirectBinding(binding)) return undefined
      prune()
      const indexKey = threadIndexKey(binding, threadKey)
      const ids = index.get(indexKey)
      if (ids === undefined) return undefined
      const at = now()
      const found: DirectPageSnapshot[] = []
      for (const id of [...ids]) {
        const snapshot = pages.get(id)
        if (snapshot === undefined) {
          ids.delete(id)
          if (ids.size === 0) index.delete(indexKey)
          continue
        }
        if (snapshot.expiresAt <= at) {
          removePage(id, snapshot)
          continue
        }
        if (!sameDirectBinding(snapshot.binding, binding)) continue
        const members = snapshot.threads.get(threadKey)
        if (members === undefined) continue
        found.push({ id, members: new Set(members) })
      }
      return found.length === 0 ? undefined : found
    },
    stillLive(snapshot, threadKey, binding) {
      if (!isSupportedDirectBinding(binding)) return false
      prune()
      const page = pages.get(snapshot.id)
      if (page === undefined) return false
      const at = now()
      if (page.expiresAt <= at) {
        removePage(snapshot.id, page)
        return false
      }
      if (!sameDirectBinding(page.binding, binding)) return false
      const members = page.threads.get(threadKey)
      if (members === undefined || members.size !== snapshot.members.size) return false
      for (const id of members) if (!snapshot.members.has(id)) return false
      return true
    },
  }
}
