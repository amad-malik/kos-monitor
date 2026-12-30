// Takes away what KOS Monitor 0.1.2 could put on a paired server: one automation that read its
// disks. From 0.1.3 the plugin itself runs on the server for that (KOS 0.2.29), and an automation
// left behind would go on reading once a minute with nobody looking. Nothing else is touched: it
// must have both our name and our mark. Each server is looked at once in a run of the worker.
import type { CommandRunner } from './cli.ts'
import { parseEnvelope, type Envelope } from './parse.ts'

export const JOB_NAME = 'KOS Monitor: disk reading'
export const JOB_MARK = ': kos-monitor-disks '
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const RETRY_FIRST_MS = 60_000
const RETRY_MAX_MS = 60 * 60_000

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

/** The ids of our automations in `automations list --json`; null when the answer is not a list. */
export function findJobs(envelope: Envelope): string[] | null {
  const list = envelope.ok ? record(envelope.result).automations : null
  if (!Array.isArray(list)) return null
  return list.map(record)
    .filter((a) => a.name === JOB_NAME && typeof a.id === 'string' && JOB_ID.test(a.id) && String(record(a.precheck).command ?? '').startsWith(JOB_MARK))
    .map((a) => a.id as string)
}

export class ServerDisksCleanup {
  private readonly deps: { run: CommandRunner; now: () => number; servers: () => string[] }
  /** Per server: done, or when to try again and how often it failed. */
  private readonly seen = new Map<string, { done: boolean; due: number; failures: number }>()
  private busy = false
  private stopped = false

  constructor(deps: ServerDisksCleanup['deps']) {
    this.deps = deps
  }

  /** Looks at the next server that is due; one call at a time. */
  async tick(): Promise<void> {
    if (this.busy || this.stopped) return
    const now = this.deps.now()
    const id = this.deps.servers().find((s) => !this.seen.get(s)?.done && (this.seen.get(s)?.due ?? 0) <= now)
    if (id === undefined) return
    this.busy = true
    const entry = this.seen.get(id) ?? { done: false, due: 0, failures: 0 }
    this.seen.set(id, entry)
    try {
      const jobs = findJobs(await this.call(id, ['automations', 'list']))
      entry.done = jobs !== null
      for (const job of jobs ?? []) {
        if (this.stopped || !(await this.call(id, ['automations', 'remove', job])).ok) entry.done = false
      }
    } catch {
      entry.done = false
    } finally {
      this.busy = false
      if (!entry.done) {
        entry.due = this.deps.now() + Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(entry.failures, 10))
        entry.failures += 1
      }
    }
  }

  stop(): void {
    this.stopped = true
  }

  private async call(id: string, args: string[]): Promise<Envelope> {
    const result = await this.deps.run([...args, '--environment', id, '--json'], { timeoutMs: 15_000 })
    if (result.spawnError || result.timedOut || result.truncated) return { ok: false, code: 'call', message: '' }
    return parseEnvelope(result.stdout, result.stderr)
  }
}
