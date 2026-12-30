import { ALERT_CAP, ALERT_REARM_MS, type AlertNotice } from './alerts.ts'
import { neutralizeBidi } from './bounds.ts'
import { HISTORY_WINDOW_MS, HistoryRing } from './history.ts'
import type { DiskActivity, DiskDetail, DiskFull, DiskReading, DiskSample } from './model.ts'
import type { DiskSettings } from './settings.ts'
import { t } from '../panel/i18n.mjs'

export const DEVICE_LIMIT = 32
const HISTORY_STEP = 60_000
const MAX_IO_GAP = 75_000

export type DeviceCounters = {
  read: number
  write: number
  ops?: number | null
  workMs?: number | null
  workOps?: number | null
  busyMs?: number | null
}

function delta(after?: number | null, before?: number | null): number | null {
  return after == null || before == null || after < before ? null : after - before
}

export function deviceActivity(
  name: string, current: DeviceCounters, previous: DeviceCounters | undefined, elapsedMs: number
): DiskActivity {
  const valid = previous && elapsedMs >= 500 && elapsedMs <= MAX_IO_GAP ? previous : undefined
  const rate = (count: number | null): number | null => count === null ? null : count * 1000 / elapsedMs
  const ops = delta(current.ops, valid?.ops)
  const work = delta(current.workMs, valid?.workMs)
  const workOps = current.workOps === undefined ? ops : delta(current.workOps, valid?.workOps)
  const busy = delta(current.busyMs, valid?.busyMs)
  return {
    name,
    read: rate(delta(current.read, valid?.read)),
    write: rate(delta(current.write, valid?.write)),
    ops: rate(ops),
    wait: workOps && work !== null ? work / workOps : null,
    busy: busy === null ? null : Math.min(100, busy * 100 / elapsedMs)
  }
}

type Alarm = { since: number; last: number; clearSince: number | null; sent: boolean }
type DiskTrack = {
  history: HistoryRing<DiskSample>
  lastIo: number
  lastSpace: number
  low?: Alarm
  busy?: Alarm
}

export class DiskMonitor {
  private readonly tracks = new Map<string, DiskTrack>()
  private readonly notices: number[] = []

  observe(
    disk: DiskReading | null | undefined,
    now: number,
    machine: { id: string; name: string },
    settings: DiskSettings,
    notify?: (notice: AlertNotice) => void
  ): DiskDetail[] {
    if (!disk) {
      for (const track of this.tracks.values()) {
        if (!track.busy?.sent) delete track.busy
      }
      return []
    }
    const volumes = [...(disk.volumes ?? [])]
    if (!volumes.some((volume) => volume.main) && disk.totalBytes !== null && disk.usedBytes !== null) {
      volumes.unshift({ name: t('act.startupDisk'), totalBytes: disk.totalBytes, usedBytes: disk.usedBytes, main: true })
    }
    const remaining = new Map(disk.devices?.map((device) => [device.id ?? device.name, device]))
    const names = new Map<string, number>()
    const joined: { id: string; name: string; main: boolean; total: number | null; used: number | null; activity?: DiskActivity }[] = volumes.map((volume) => {
      const activity = volume.device ? remaining.get(volume.device) : undefined
      if (activity) remaining.delete(activity.id ?? activity.name)
      const occurrence = (names.get(volume.name) ?? 0) + 1
      names.set(volume.name, occurrence)
      return {
        id: volume.device ?? (volume.main ? 'system' : `volume:${volume.name}:${occurrence}`),
        name: volume.name, main: volume.main === true,
        total: volume.totalBytes, used: volume.usedBytes, activity
      }
    })
    for (const activity of remaining.values()) {
      joined.push({ id: activity.id ?? activity.name, name: activity.name, main: false, total: null, used: null, activity })
    }
    const details: DiskDetail[] = []
    const seen = new Set<string>()
    for (const row of joined.slice(0, DEVICE_LIMIT)) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      let track = this.tracks.get(row.id)
      if (!track) {
        track = { history: new HistoryRing<DiskSample>(), lastIo: -Infinity, lastSpace: -Infinity }
        this.tracks.set(row.id, track)
      }
      const ioTime = now - (disk.ioAgeMs ?? 0)
      const spaceTime = now - (disk.volumesAgeMs ?? disk.spaceAgeMs ?? 0)
      const hasIo = row.activity !== undefined && ioTime - track.lastIo >= 1_000
      const hasSpace = row.used !== null && spaceTime - track.lastSpace >= 1_000
      const free = row.total === null || row.used === null ? null : row.total - row.used
      const sample: DiskSample = {
        t: Math.floor(now / HISTORY_STEP) * HISTORY_STEP,
        used: row.used, free, read: row.activity?.read ?? null, write: row.activity?.write ?? null,
        ops: row.activity?.ops ?? null, wait: row.activity?.wait ?? null, busy: row.activity?.busy ?? null
      }
      track.history.trim(now)
      if (hasIo || hasSpace) track.history.add(sample, now)
      if (hasIo) track.lastIo = ioTime
      if (hasSpace) track.lastSpace = spaceTime
      if (hasSpace && free !== null && row.total !== null && row.total > 0) {
        const low = (free / row.total) * 100 <= settings.freePercent
        this.alert(track, 'low', low, spaceTime, 0, machine, row.name, now, notify)
      }
      if (hasIo) {
        if (sample.busy === null && !track.busy?.sent) delete track.busy
        else if (sample.busy !== null) this.alert(track, 'busy', sample.busy >= settings.busyPercent, ioTime, settings.busyMs, machine, row.name, now, notify)
      }
      const target = settings.cloudDisk === `${machine.name} / ${row.name}` || settings.cloudDisk === `${machine.id} / ${row.id}`
      const bandwidth = sample.read === null || sample.write === null ? null : sample.read + sample.write
      const history = track.history.all()
      details.push({
        ...sample, id: row.id, name: row.name, main: row.main, history,
        fill: fillRate(history, sample),
        cloudOps: target && settings.cloudOps > 0 && sample.ops !== null ? 100 * sample.ops / settings.cloudOps : null,
        cloudBandwidth: target && settings.cloudMBps > 0 && bandwidth !== null ? 100 * bandwidth / (settings.cloudMBps * 1e6) : null
      })
    }
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id)
    return details
  }

  private alert(
    track: DiskTrack, kind: 'low' | 'busy', raised: boolean, at: number, duration: number,
    machine: { id: string; name: string }, disk: string, now: number, notify?: (notice: AlertNotice) => void
  ): void {
    const prior = track[kind]
    if (!raised) {
      if (prior && (!prior.sent || at - (prior.clearSince ?? at) >= ALERT_REARM_MS)) delete track[kind]
      else if (prior) prior.clearSince ??= at
      return
    }
    const a = prior ?? { since: at, last: at, clearSince: null, sent: false }
    if (!a.sent && (a.clearSince !== null || at - a.last > MAX_IO_GAP)) a.since = at
    a.last = at
    a.clearSince = null
    track[kind] = a
    if (!notify || a.sent || at - a.since < duration) return
    while (this.notices.length > 0 && this.notices[0]! <= now - ALERT_CAP.windowMs) this.notices.shift()
    if (this.notices.length >= ALERT_CAP.total) return
    this.notices.push(now)
    a.sent = true
    const clean = (name: string) => neutralizeBidi(name).replace(/[\r\n\t]/g, ' ').slice(0, 54)
    notify({
      id: machine.id,
      name: machine.name,
      level: 'strained',
      kind: 'strained',
      title: t(kind === 'low' ? 'act.diskLowAlert' : 'act.diskBusyAlert', { disk: clean(disk) }).slice(0, 120),
      body: t('act.diskAlertHost', { machine: clean(machine.name) })
    })
  }
}

/** Free space below this share of a disk is red, whatever limit the person set. */
export const DISK_RED_PERCENT = 5

/** The fullest of a machine's disks when its free space is at or below `freePercent`. */
export function fullestDisk(disks: readonly DiskDetail[], freePercent: number): DiskFull | null {
  let worst: { name: string; free: number; share: number } | null = null
  for (const { name, used, free } of disks) {
    if (used === null || free === null || used + free <= 0) continue
    const share = (free / (used + free)) * 100
    if (share <= freePercent && (!worst || share < worst.share)) worst = { name, free, share }
  }
  if (!worst) return null
  const gb = worst.free / 1e9
  const free = gb >= 1000 ? `${(gb / 1000).toFixed(1)} TB` : gb >= 1 ? `${gb.toFixed(gb < 10 ? 1 : 0)} GB` : `${Math.round(worst.free / 1e6)} MB`
  return { name: neutralizeBidi(worst.name).slice(0, 54), free, red: worst.share < DISK_RED_PERCENT }
}

function fillRate(
history: DiskSample[], current: DiskSample): number | null {
  if (current.used === null || current.free === null) return null
  const total = current.used + current.free
  let first: DiskSample | undefined
  for (let index = history.length - 1; index >= 0; index--) {
    const point = history[index]!
    if (point.used === null || point.free === null) continue
    if (point.used + point.free !== total) break
    first = point
  }
  if (!first || current.t - first.t < 2 * HISTORY_STEP || current.t - first.t > HISTORY_WINDOW_MS) return null
  return Math.max(0, (current.used - first.used!) * 1000 / (current.t - first.t))
}
