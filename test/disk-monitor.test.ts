import { assert, describe, test } from './helpers.ts'
import { decodeBeacon, encodeBeacon } from '../src/beacon.ts'
import { DiskMonitor, deviceActivity } from '../src/disk-monitor.ts'
import { linuxVolumePlaces, parseDiskstats } from '../src/linux-system.ts'
import { parseDiskStats } from '../src/mac-system.ts'
import type { DiskActivity, DiskReading } from '../src/model.ts'
import { DEFAULT_DISK_SETTINGS, readSettings } from '../src/settings.ts'
import { parseDiskDevices, parseVolAnswer } from '../src/win-system.ts'
import { localSample } from './helpers.ts'

const machine = { id: 'fixture', name: 'Example computer' }
const settings = { ...DEFAULT_DISK_SETTINGS, busyMs: 120_000 }
const device = (busy: number | null): DiskActivity => ({
  id: 'linux:8:1', name: 'sda1', read: 800_000, write: 200_000, ops: 100, wait: 2.5, busy
})
function disk(busy: number | null, used = 420, ages = {}): DiskReading {
  return {
    totalBytes: 1000, usedBytes: used, readBytesPerSec: 800_000, writeBytesPerSec: 200_000,
    volumes: [{ name: 'Example volume', main: true, totalBytes: 1000, usedBytes: used, device: 'linux:8:1' }],
    devices: [device(busy)], ...ages
  }
}

describe('individual disk readings', () => {
  test('Linux joins filesystem space to the right kernel device and derives rates from two readings', () => {
    const mounts = '21 1 8:1 / / rw - ext4 /dev/disk/by-id/example rw'
    assert.deepEqual(linuxVolumePlaces(mounts, '/', true), [{ path: '/', name: '/', main: true, device: 'linux:8:1' }])
    const physical = new Set(['sda'])
    const mounted = new Set(['linux:8:1'])
    const before = parseDiskstats('8 1 sda1 20 0 100 10 10 0 50 20 0 100 110', physical, mounted)!.get('sda1')!
    const after = parseDiskstats('8 1 sda1 26 0 120 60 14 0 60 70 1 800 910', physical, mounted)!.get('sda1')!
    assert.deepEqual(deviceActivity('sda1', after, before, 1000), { name: 'sda1', read: 10240, write: 5120, ops: 10, wait: 10, busy: 70 })
    assert.equal(deviceActivity('sda1', before, after, 1000).busy, null, 'a reset is missing data')
  })

  test('macOS reports operations and total time only when IOKit supplies them', () => {
    const text = '+-o Driver <class IOBlockStorageDriver, id 0xab, registered>\n  "Statistics" = {"Bytes (Read)"=1000,"Bytes (Write)"=3000,"Operations (Read)"=6,"Operations (Write)"=4,"Total Time (Read)"=1000000,"Total Time (Write)"=2000000}\n  +-o Media <class IOMedia, id 0xba, registered>\n    "BSD Name" = "disk2"'
    const row = parseDiskStats(text, true)!.get('0xab')!
    assert.deepEqual(row, { device: 'disk2', read: 1000, write: 3000, ops: 10, workMs: 3 })
    const rates = deviceActivity(row.device!, row, { read: 0, write: 0, ops: 0, workMs: 0 }, 1000)
    assert.equal(rates.wait, 0.3)
    assert.equal(rates.busy, null, 'summed operation time is not device busy time')
  })

  test('Windows drive letters join to volume labels and missing counters stay null', () => {
    assert.equal(parseVolAnswer([{ n: 'C:\\', l: 'System', s: 1000, f: 600 }], 'C:\\', true)[0]!.device, 'C:')
    const before = parseDiskDevices({ d: [{ n: 'C:', r: 100, w: 200, o: 5, q: 7, a: 40, b: 500 }] }).get('C:')
    const after = parseDiskDevices({ d: [{ n: 'C:', r: 200, w: 400, o: 10, q: 10, a: 55, b: 1400 }] }).get('C:')!
    assert.deepEqual(deviceActivity('C:', after, before, 1000), { name: 'C:', read: 100, write: 200, ops: 5, wait: 5, busy: 90 })
    assert.equal(parseDiskDevices({ d: [{ n: 'C:', r: 0, w: 0 }] }).get('C:')!.busyMs, null)
  })

  test('existing paired beacons carry device identity, optional numbers and ages', () => {
    const source = disk(null, 420, { ioAgeMs: 4000, volumesAgeMs: 20_000 })
    const line = encodeBeacon({ ...localSample(), system: { net: null, gpu: null, battery: null, disk: source } }, { run: 'test', seq: 1, intervalMs: 5000 })
    assert.deepEqual(decodeBeacon(line)?.system?.disk, source)
  })
})

describe('disk history and notification settings', () => {
  test('a disk at 42% capacity can be busy for two minutes and warn once', () => {
    const monitor = new DiskMonitor()
    const notices: string[] = []
    const sample = (at: number, busy: number | null, ages = {}) =>
      monitor.observe(disk(busy, 420, ages), at, machine, settings, (notice) => notices.push(notice.title))
    sample(0, 96)
    sample(45_000, 97)
    sample(90_000, 98)
    sample(125_000, 95, { ioAgeMs: 35_000 })
    assert.deepEqual(notices, [], 'carried counters do not confirm sustained busy')
    sample(135_000, 96)
    sample(180_000, 96)
    assert.deepEqual(notices, ['Example volume has stayed busy'])
  })

  test('gaps break a busy episode and low space rearms after the recovery interval', () => {
    const monitor = new DiskMonitor()
    const notices: string[] = []
    const sample = (at: number, busy: number | null, used: number) =>
      monitor.observe(disk(busy, used), at, machine, settings, (notice) => notices.push(notice.title))
    sample(0, 99, 910)
    sample(120_000, 99, 930)
    sample(180_000, null, 500)
    sample(300_000, 0, 500)
    sample(360_000, 0, 920)
    assert.deepEqual(notices, ['Example volume is low on free space', 'Example volume is low on free space'])
  })

  test('keeps a half hour of data, estimates growth and compares only the named disk', () => {
    const monitor = new DiskMonitor()
    const cloud = readSettings({ cloudDisk: 'Example computer / Example volume', cloudDiskIops: 125, cloudDiskMBps: 2 }).disks
    for (let minute = 0; minute < 50; minute++) monitor.observe(disk(5, 400 + minute), minute * 60_000, machine, cloud)
    const [row] = monitor.observe(disk(5, 450), 50 * 60_000, machine, cloud)
    assert.equal(row!.history.length, 31)
    assert.equal(row!.main, true)
    assert.equal(row!.fill, 1 / 60)
    assert.equal(row!.cloudOps, 80)
    assert.equal(row!.cloudBandwidth, 50)
    assert.equal(monitor.observe(disk(5), 50 * 60_000, { ...machine, name: 'Different computer' }, cloud)[0]!.cloudOps, null)
  })
})
