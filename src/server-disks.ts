// Disks of a paired server without a window, on a KOS that runs no plugins there (0.2.28).
//
// A person switches it on for one server. That puts one KOS automation there, whose check command
// reads the disks once a minute, prints them and ends with "no", so KOS never starts its agent. The
// answer stands in the automation's run history, which the pairing already lets this computer
// read. No port is opened and no terminal is used. The same switch takes the automation away, and
// so does this module, once KOS Monitor itself runs on that server and reports its disks.
//
// Everything a server answers is untrusted: it is bounded and parsed, never run or put in a command
// unless it has the shape of an id.
import { firstEntries, clipText, isEnvironmentId, TEXT_LIMITS } from './bounds.ts'
import type { CommandRunner } from './cli.ts'
import { deviceActivity, type DeviceCounters } from './disk-monitor.ts'
import type { DiskActivity, DiskReading, ServerDisksState, VolumeReading } from './model.ts'
import { parseEnvelope, type Envelope } from './parse.ts'

export const JOB_NAME = 'KOS Monitor: disk reading'
/** The start of the check command of every version: how our own automation is told from others. */
export const JOB_MARK = ': kos-monitor-disks '
/** Asked only when a person presses "Run now" there: one word, from a small model. */
export const JOB_PROMPT = 'Reply with the word OK. Do nothing else.'
const JOB_AGENT = ['--provider', 'claude', '--extra-agent-args=--model haiku --effort low']
const SAMPLE_SECONDS = 10
const JOB_TIMEOUT_SECONDS = 40

/** The local filesystems on a disk, one line per disk: its device number and the best mount. */
const MOUNTS_AWK =
  '{s=0;for(i=7;i<=NF;i++)if($i=="-"){s=i;break}if(!s)next;y=$(s+1);v=$(s+2);p=$5;' +
  'if(y!~/^(ext[234]|xfs|btrfs|f2fs|jfs|vfat|exfat|ntfs3?)$/||v!~/^\\/dev\\//||v~/^\\/dev\\/(loop|zram|ram)/)next;' +
  'if(p~/^\\/(proc|sys|dev|run|etc|boot|snap|var\\/snap|var\\/lib\\/(docker|containers|kubelet))(\\/|$)/&&p!~/^\\/run\\/media\\//)next;' +
  'w=($4=="/");if(!(v in b)||(w&&!r[v])||(w==r[v]&&length(p)<length(b[v]))){b[v]=p;r[v]=w;d[v]=$3}}END{for(v in b)print d[v],b[v]}'
/** The counters of each physical disk and each mounted device. */
const COUNTERS_AWK =
  'BEGIN{n=split(k,a," ");for(i=1;i<=n;i++)w[a[i]]=1}{if($3~/^(loop|ram|zram|sr|fd|nbd)[0-9]/)next;' +
  'q=$3;gsub("/","!",q);f="/sys/block/" q "/size";e=((getline x < f)>0&&x>0);close(f);' +
  'h=(e&&$3!~/^(dm-|md|zd|bcache|drbd)/);i=$1":"$2;if((h||w[i])&&c++<16)print "D",i,$3,(h?1:0),$4,$6,$7,$8,$10,$11,$13}'

/** What the automation runs: it only reads, and always ends with 9, KOS's "do not start". Its
 *  answer stays below the 4,000 characters KOS keeps. */
export const READ_COMMAND = [
  `${JOB_MARK}1`,
  'export LC_ALL=C',
  'echo KOSMON 1',
  '[ -r /proc/diskstats ] || { echo "E system"; exit 9; }',
  `m=$(awk '${MOUNTS_AWK}' /proc/self/mountinfo | sort -k2 | head -n 14)`,
  `printf '%s\\n' "$m" | while read -r d p; do [ -n "$p" ] && echo "V $d $(df -B1 --output=size,avail "$(printf '%b' "$(printf '%s' "$p" | sed 's/\\\\\\([0-7]\\)/\\\\0\\1/g')")" | tail -n 1) $p"; done`,
  `k=$(printf '%s\\n' "$m" | cut -d' ' -f1 | tr '\\n' ' ')`,
  `s() { echo "T $(cut -d' ' -f1 /proc/uptime)"; head -n 1 /proc/stat; awk -v k="$k" '${COUNTERS_AWK}' /proc/diskstats; }`,
  's',
  `sleep ${SAMPLE_SECONDS}`,
  's',
  'echo END',
  'exit 9'
].join('; ')

export type ServerReading = { disk: DiskReading; cpu: number | null }

const count = (value: string | undefined): number | null =>
  value !== undefined && /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
const add = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b)

type Sample = { ms: number; cpu: number[] | null; devices: Map<string, DeviceCounters & { name: string; whole: boolean }> }

/** One answer of READ_COMMAND; null when it is not whole or not in its shape. */
export function parseReading(text: unknown): ServerReading | null {
  if (typeof text !== 'string' || text.length > 8_000) return null
  const lines = text.trimEnd().split('\n')
  if (lines[0] !== 'KOSMON 1' || lines[lines.length - 1] !== 'END') return null
  const volumes: VolumeReading[] = []
  const samples: Sample[] = []
  for (const line of lines) {
    const f = line.trim().split(/\s+/)
    const sample = samples[samples.length - 1]
    if (f[0] === 'V') {
      const m = /^V (\d+:\d+)\s+(\d+)\s+(\d+) (\/.*)$/.exec(line)
      const total = count(m?.[2])
      const avail = count(m?.[3])
      if (!m || !total || avail === null || avail > total) continue
      const path = m[4]!.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)))
      volumes.push({ name: clipText(path, TEXT_LIMITS.label), totalBytes: total, usedBytes: total - avail, device: `linux:${m[1]}`, ...(path === '/' ? { main: true } : {}) })
    } else if (f[0] === 'T' && /^\d{1,12}(\.\d+)?$/.test(f[1] ?? '')) {
      samples.push({ ms: Number(f[1]) * 1000, cpu: null, devices: new Map() })
    } else if (f[0] === 'cpu' && sample) {
      const ticks = f.slice(1, 9).map((v) => count(v))
      if (ticks.length === 8 && ticks.every((v) => v !== null)) sample.cpu = ticks as number[]
    } else if (f[0] === 'D' && sample && /^\d+:\d+$/.test(f[1] ?? '') && f[2]) {
      const sectors = [count(f[5]), count(f[8])]
      if (sectors[0] == null || sectors[1] == null) continue
      sample.devices.set(`linux:${f[1]}`, {
        name: clipText(f[2], TEXT_LIMITS.label), whole: f[3] === '1', read: sectors[0] * 512, write: sectors[1] * 512,
        ops: add(count(f[4]), count(f[7])), workMs: add(count(f[6]), count(f[9])), busyMs: count(f[10])
      })
    }
  }
  const [before, after] = samples
  if (volumes.length === 0 || !before || !after || samples.length !== 2 || after.ms <= before.ms) return null
  const elapsed = after.ms - before.ms
  const devices: DiskActivity[] = []
  let read: number | null = null
  let write: number | null = null
  for (const [id, now] of after.devices) {
    const activity = deviceActivity(now.name, now, before.devices.get(id), elapsed)
    devices.push({ ...activity, id })
    if (now.whole && activity.read !== null) read = (read ?? 0) + activity.read
    if (now.whole && activity.write !== null) write = (write ?? 0) + activity.write
  }
  volumes.sort((a, b) => Number(b.main === true) - Number(a.main === true))
  const main = volumes[0]!.main ? volumes[0]! : null
  return {
    disk: { totalBytes: main?.totalBytes ?? null, usedBytes: main?.usedBytes ?? null, readBytesPerSec: read, writeBytesPerSec: write, volumes, devices },
    cpu: busyPercent(before.cpu, after.cpu)
  }
}

/** The share of processor time not idle (idle and waiting for a disk both count as idle). */
function busyPercent(before: number[] | null, after: number[] | null): number | null {
  if (!before || !after) return null
  const total = (t: number[]): number => t.reduce((sum, v) => sum + v, 0)
  const idle = (t: number[]): number => t[3]! + t[4]!
  const all = total(after) - total(before)
  const rest = idle(after) - idle(before)
  return all > 0 && rest >= 0 && rest <= all ? ((all - rest) / all) * 100 : null
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
/** `<repo id>::<path>`: only ever one argument of its own, never read by a shell. */
const WORKTREE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}::[^\0\r\n]{1,1024}$/

/** Our automations in `automations list --json`; null when the answer is not a list. */
export function findJobs(envelope: Envelope): { id: string; enabled: boolean }[] | null {
  const list = envelope.ok ? record(envelope.result).automations : null
  if (!Array.isArray(list)) return null
  return list.map(record)
    .filter((a) => a.name === JOB_NAME && typeof a.id === 'string' && JOB_ID.test(a.id) && String(record(a.precheck).command ?? '').startsWith(JOB_MARK))
    .map((a) => ({ id: a.id as string, enabled: a.enabled !== false }))
}

/** Whether an automation, as the server gives it back, still has exactly our check. */
const keepsCheck = (automation: Record<string, unknown>): boolean => record(automation.precheck).command === READ_COMMAND

/** The place on the server for the automation: a project's main folder where there is one, since a
 *  working copy may be deleted, and the automation would go with it. */
function placeFor(envelope: Envelope): string | null {
  const list = envelope.ok ? record(envelope.result).worktrees : null
  const places = firstEntries(list, 512).map(record)
    .filter((w) => w.isBare !== true && w.isArchived !== true && typeof w.id === 'string' && WORKTREE_ID.test(w.id))
  return ((places.find((w) => w.isMainWorktree === true) ?? places[0])?.id as string | undefined) ?? null
}

/** The readings in `automations runs --json`, oldest first, each with the server's own time. */
export function readRuns(envelope: Envelope): { t: number; reading: ServerReading | null; unsupported: boolean }[] | null {
  const list = envelope.ok ? record(envelope.result).runs : null
  if (!Array.isArray(list)) return null
  const out: { t: number; reading: ServerReading | null; unsupported: boolean }[] = []
  for (const entry of firstEntries(list, 10)) {
    const check = record(record(entry).precheckResult)
    const t = check.completedAt
    if (typeof t !== 'number' || !Number.isFinite(t)) continue
    out.push({ t, reading: parseReading(check.stdout), unsupported: typeof check.stdout === 'string' && check.stdout.startsWith('KOSMON 1\nE system') })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** A machine as this module sees it. */
export type ServerEntry = { id: string; online: boolean; hasOwnDisks: boolean }
export type ServerDisksDeps = {
  run: CommandRunner
  now: () => number
  servers: () => ServerEntry[]
  /** A new reading, oldest first, with the server's time. */
  onReading: (id: string, t: number, reading: ServerReading) => void
  onState: (id: string, state: ServerDisksState | null) => void
  timeoutMs?: number
  log?: (message: string) => void
}

export const LIST_INTERVAL_MS = 5 * 60_000
export const RUNS_INTERVAL_MS = 30_000
const RETRY_MAX_MS = 10 * 60_000
/** Calls at once, over all servers. */
const MAX_CALLS = 2
/** Without a new reading for this long, the switch says that none arrives. */
export const QUIET_MS = 4 * 60_000

type Server = {
  jobs: string[]
  listed: boolean
  listDue: number
  runsDue: number
  failures: number
  clearDue: number
  clearFailures: number
  busy: boolean
  switching: boolean
  problem: ServerDisksState['problem'] | null
  /** The newest answer's time on the server, and when one last came here. */
  newest: number
  arrivedAt: number | null
  since: number
}

export class ServerDisks {
  private readonly deps: ServerDisksDeps
  private readonly servers = new Map<string, Server>()
  private calls = 0
  private stopped = false

  constructor(deps: ServerDisksDeps) {
    this.deps = deps
  }

  /** Starts what is due. */
  tick(): void {
    if (this.stopped) return
    const now = this.deps.now()
    const entries = this.deps.servers()
    const known = new Set(entries.map((e) => e.id))
    for (const id of this.servers.keys()) if (!known.has(id)) this.servers.delete(id)
    for (const entry of entries) {
      const server = this.serverOf(entry.id)
      if (this.calls >= MAX_CALLS) return
      if (!entry.online || server.busy || server.switching) continue
      if (entry.hasOwnDisks && server.jobs.length > 0) {
        // KOS Monitor there reports them itself. A server that refuses is asked later and later.
        if (now >= server.clearDue) void this.guard(entry.id, server, () => this.clear(entry.id, server))
      }
      else if (now >= server.listDue) void this.guard(entry.id, server, () => this.readJobs(entry, server))
      else if (server.jobs.length > 0 && now >= server.runsDue) void this.guard(entry.id, server, () => this.readNewest(entry.id, server))
    }
  }

  /** The person's switch. Resolves when the server has answered. */
  async switch(id: string, on: boolean): Promise<boolean> {
    const server = this.servers.get(id)
    if (!server || server.switching || this.stopped || !isEnvironmentId(id)) return false
    server.switching = true
    server.problem = null
    this.tell(id, server)
    try {
      // What is there now, so there is never a second one, and nothing is left behind.
      const jobs = findJobs(await this.call(id, ['automations', 'list']))
      if (!jobs) return this.failed(server)
      server.listed = true
      server.jobs = jobs.map((j) => j.id)
      if (!on) {
        for (const job of jobs) {
          if (!(await this.call(id, ['automations', 'remove', job.id])).ok) return this.failed(server)
          server.jobs = server.jobs.filter((other) => other !== job.id)
        }
        server.arrivedAt = null
        return true
      }
      if (jobs.length > 0) return jobs.some((j) => j.enabled) || (await this.enable(id, jobs[0]!.id)) || this.failed(server)
      const listed = await this.call(id, ['worktree', 'list'])
      if (!listed.ok) return this.failed(server)
      const place = placeFor(listed)
      if (!place) {
        server.problem = 'project'
        return false
      }
      const made = await this.call(id, [
        'automations', 'create', '--name', JOB_NAME, '--trigger', '* * * * *', ...JOB_AGENT, '--prompt', JOB_PROMPT,
        '--workspace', `id:${place}`, '--fresh-session', '--precheck', READ_COMMAND, '--precheck-timeout', String(JOB_TIMEOUT_SECONDS),
        '--missed-run-grace-minutes', '0', '--disabled'
      ])
      const automation = made.ok ? record(record(made.result).automation) : {}
      const job = automation.id
      if (typeof job !== 'string' || !JOB_ID.test(job)) return this.failed(server)
      // Without its check it would start an agent every minute. So it is made switched off, and is
      // switched on only when the server shows that it kept the check; else it goes at once.
      if (!keepsCheck(automation) || automation.enabled !== false || !(await this.enable(id, job))) {
        if (!(await this.call(id, ['automations', 'remove', job])).ok) this.deps.log?.(`server disks: automation ${job} could not be removed`)
        return this.failed(server)
      }
      server.jobs = [job]
      server.arrivedAt = null
      server.since = this.deps.now()
      server.runsDue = this.deps.now() + RUNS_INTERVAL_MS
      return true
    } finally {
      server.switching = false
      this.tell(id, server)
    }
  }

  stop(): void {
    this.stopped = true
  }

  /** Switches our automation on; true when the server shows it on, with its check. */
  private async enable(id: string, job: string): Promise<boolean> {
    const answer = await this.call(id, ['automations', 'edit', job, '--enabled'])
    const automation = answer.ok ? record(record(answer.result).automation) : {}
    return automation.id === job && automation.enabled === true && keepsCheck(automation)
  }

  private serverOf(id: string): Server {
    let server = this.servers.get(id)
    if (!server) {
      server = { jobs: [], listed: false, listDue: 0, runsDue: 0, failures: 0, clearDue: 0, clearFailures: 0, busy: false, switching: false, problem: null, newest: 0, arrivedAt: null, since: this.deps.now() }
      this.servers.set(id, server)
    }
    return server
  }

  private failed(server: Server): boolean {
    server.problem = 'failed'
    return false
  }

  private async guard(id: string, server: Server, job: () => Promise<void>): Promise<void> {
    server.busy = true
    this.calls += 1
    try {
      await job()
    } catch (error) {
      this.deps.log?.(`server disks failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      server.busy = false
      this.calls -= 1
      if (!this.stopped) this.tell(id, server)
    }
  }

  private async clear(id: string, server: Server): Promise<void> {
    if (await this.switch(id, false)) {
      server.clearFailures = 0
      return
    }
    server.clearFailures += 1
    server.clearDue = this.deps.now() + Math.min(RETRY_MAX_MS, 60_000 * 2 ** (server.clearFailures - 1))
  }

  private async readJobs(entry: ServerEntry, server: Server): Promise<void> {
    const jobs = findJobs(await this.call(entry.id, ['automations', 'list']))
    const now = this.deps.now()
    if (!jobs) {
      server.failures += 1
      server.listDue = now + Math.min(RETRY_MAX_MS, 60_000 * 2 ** (server.failures - 1))
      return
    }
    server.failures = 0
    server.listDue = now + LIST_INTERVAL_MS
    if (server.switching) return // the switch read them after us
    server.listed = true
    if (server.jobs.length === 0 && jobs.length > 0) server.since = now
    server.jobs = jobs.map((j) => j.id)
  }

  private async readNewest(id: string, server: Server): Promise<void> {
    const runs = readRuns(await this.call(id, ['automations', 'runs', '--id', server.jobs[0]!, '--limit', '5']))
    const now = this.deps.now()
    server.runsDue = now + RUNS_INTERVAL_MS
    if (!runs || server.jobs.length === 0 || this.stopped) return
    for (const run of runs) {
      if (run.t <= server.newest) continue
      server.newest = run.t
      server.problem = run.reading ? null : run.unsupported ? 'system' : 'unreadable'
      if (!run.reading) continue
      server.arrivedAt = now
      this.deps.onReading(id, run.t, run.reading)
    }
  }

  private tell(id: string, server: Server): void {
    if (!server.listed && !server.switching && !server.problem) return this.deps.onState(id, null)
    const on = server.jobs.length > 0
    const quiet = on && this.deps.now() - (server.arrivedAt ?? server.since) > QUIET_MS
    this.deps.onState(id, {
      on,
      ...(server.switching ? { switching: true as const } : {}),
      arrived: server.arrivedAt !== null,
      problem: server.problem ?? (quiet ? 'quiet' : null)
    })
  }

  private async call(id: string, args: string[]): Promise<Envelope> {
    const result = await this.deps.run([...args, '--environment', id, '--json'], { timeoutMs: this.deps.timeoutMs ?? 15_000 })
    if (result.spawnError || result.timedOut || result.truncated) return { ok: false, code: 'call', message: '' }
    return parseEnvelope(result.stdout, result.stderr)
  }
}
