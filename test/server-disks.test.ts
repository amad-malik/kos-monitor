import { execFile } from 'node:child_process'
import { assert, describe, diagnosticsFor, envelope, FakeCli, FakeTime, flush, localSample, machineOf, okResult, test, type Reply } from './helpers.ts'
import type { AlertNotice } from '../src/alerts.ts'
import { FleetPoller } from '../src/poller.ts'
import { JOB_MARK, JOB_NAME, JOB_PROMPT, parseReading, READ_COMMAND, ServerDisks } from '../src/server-disks.ts'
import { readSettings } from '../src/settings.ts'

const GB = 1_000_000_000
/** Ten seconds on an invented server: `/` and a data disk with a space in its name. */
function answer(o: { rootFree?: number; busyMs?: number } = {}): string {
  return [
    'KOSMON 1',
    `V 252:4 ${40 * GB} ${o.rootFree ?? 30 * GB} /`,
    `V 252:16 ${100 * GB} ${25 * GB} /data\\040one`,
    'T 1000.00', 'cpu  100 0 100 800 0 0 0 0 0 0',
    'D 252:0 vda 1 10 1000 5 20 2000 10 100', 'D 252:4 vda4 0 10 1000 5 20 2000 10 100', 'D 252:16 vdb 1 0 0 0 0 0 0 0',
    'T 1010.00', 'cpu  300 0 200 1400 100 0 0 0 0 0',
    `D 252:0 vda 1 110 21000 105 120 42000 210 ${100 + (o.busyMs ?? 2500)}`, `D 252:4 vda4 0 110 21000 105 120 42000 210 ${100 + (o.busyMs ?? 2500)}`, 'D 252:16 vdb 1 0 0 0 0 0 0 0',
    'END', ''
  ].join('\n')
}

describe('one answer of a server', () => {
  test('gives sizes, traffic, wait, busy time and measured processor load', () => {
    const reading = parseReading(answer())!
    assert.deepEqual(reading.disk.volumes, [
      { name: '/', totalBytes: 40 * GB, usedBytes: 10 * GB, device: 'linux:252:4', main: true },
      { name: '/data one', totalBytes: 100 * GB, usedBytes: 75 * GB, device: 'linux:252:16' }
    ])
    const root = reading.disk.devices!.find((d) => d.id === 'linux:252:4')!
    assert.equal(root.read, 20_000 * 512 / 10)
    assert.equal(root.write, 40_000 * 512 / 10)
    assert.equal(root.ops, 20)
    assert.equal(root.wait, 300 / 200)
    assert.equal(root.busy, 25)
    // A partition's traffic is its disk's: the machine's own figure counts it once.
    assert.equal(reading.disk.readBytesPerSec, 20_000 * 512 / 10)
    // 1,000 ticks went by, 600 idle and 100 waiting for a disk.
    assert.equal(reading.cpu, 30)
  })

  test('anything not whole or not in shape is no reading', () => {
    for (const text of [undefined, 7, '', 'KOSMON 1\nE system\n', answer().slice(20), answer().replace('END', ''), answer().replaceAll('T 1010.00', 'T 990.00'), `${answer()}${'x'.repeat(9_000)}`]) {
      assert.equal(parseReading(text), null)
    }
    assert.equal(parseReading(answer().replace(`${30 * GB} /`, `${50 * GB} /`))!.disk.volumes!.length, 1, 'more free than there is')
  })

  test('the command only reads, always says no, and its answer on this computer is a reading', { skip: process.platform !== 'linux' }, async () => {
    assert.ok(READ_COMMAND.startsWith(JOB_MARK) && READ_COMMAND.endsWith('exit 9'))
    assert.ok(!/[^2]>[^=)&0]|\brm\b|\bmv\b|\btee\b|curl|wget/.test(READ_COMMAND.replace(/awk '[^']*'/g, '')), 'writes nothing')
    const { code, out } = await new Promise<{ code: unknown; out: string }>((resolve) =>
      execFile('/bin/sh', ['-c', READ_COMMAND.replace('sleep 10', 'sleep 1')], (error, stdout) => resolve({ code: error?.code, out: stdout })))
    assert.equal(code, 9)
    assert.ok(out.startsWith('KOSMON 1\n') && out.endsWith('END\n') && out.length < 4_000, out)
  })
})

/** One paired server that keeps automations as KOS does, a poller and the module on one clock. */
function setup(options: { worktrees?: unknown[]; refuse?: string; dropsCheck?: boolean; settings?: Record<string, unknown> } = {}) {
  const time = new FakeTime()
  const jobs: { id: string; name: string; enabled: boolean; precheck?: { command: string } }[] = []
  const runs: { precheckResult: { stdout: string; completedAt: number } }[] = []
  const alerts: AlertNotice[] = []
  const cli = new FakeCli(time, (args): Reply => {
    const what = args.slice(0, 2).join(' ')
    if (what === options.refuse) return okResult(JSON.stringify({ ok: false, error: { code: 'refused', message: 'no' } }))
    if (what === 'environment list') return okResult(envelope({ environments: [{ id: 'srv', name: 'srv', runtimeId: 'rt-srv' }] }))
    if (args[0] === 'diagnostics') return okResult(diagnosticsFor({ collectedAt: time.now(), runtimeId: `rt-${machineOf(args)}`, load1: 30, cores: 32 }))
    if (what === 'plugin list') return okResult(envelope({ plugins: [] }))
    if (what === 'worktree list') return okResult(envelope({ worktrees: options.worktrees ?? [{ id: 'repo-1::/srv/copy', isMainWorktree: false }, { id: 'repo-1::/srv/app', isMainWorktree: true }] }))
    if (what === 'automations list') return okResult(envelope({ automations: [{ id: 'other', name: JOB_NAME, precheck: { command: 'true' } }, ...jobs] }))
    if (what === 'automations create') {
      const job = { id: `job-${jobs.length + 1}`, name: args[args.indexOf('--name') + 1]!, enabled: !args.includes('--disabled'), ...(options.dropsCheck ? {} : { precheck: { command: args[args.indexOf('--precheck') + 1]! } }) }
      jobs.push(job)
      return okResult(envelope({ automation: job }))
    }
    if (what === 'automations edit') {
      const job = jobs.find((j) => j.id === args[2])!
      job.enabled = args.includes('--enabled')
      return okResult(envelope({ automation: job }))
    }
    if (what === 'automations remove') {
      jobs.splice(jobs.findIndex((j) => j.id === args[2]), 1)
      return okResult(envelope({ removed: true }))
    }
    if (what === 'automations runs') return okResult(envelope({ runs: [...runs].reverse().slice(0, 5) }))
    return okResult(envelope(null))
  })
  const poller = new FleetPoller({
    run: cli.run, now: time.now, localSample: () => localSample({ t: time.now() }), localName: () => 'desk', pluginId: 'kaidera-monitor', onDiskAlert: (n) => alerts.push(n)
  }, readSettings(options.settings ?? {}))
  let own = false
  const disks = new ServerDisks({
    run: cli.run, now: time.now, servers: () => poller.serverEntries().map((s) => ({ ...s, hasOwnDisks: own })),
    onReading: (id, t, reading) => poller.onServerReading(id, t, reading), onState: (id, state) => poller.onServerDisks(id, state)
  })
  const go = async (seconds: number): Promise<void> => {
    for (let i = 0; i < seconds; i += 5) {
      time.advance(5_000)
      poller.heartbeat()
      disks.tick()
      await flush()
    }
  }
  const ran = (stdout: string): void => void runs.push({ precheckResult: { stdout, completedAt: time.now() } })
  return { time, jobs, alerts, cli, disks, go, ran, server: () => poller.stateOf('srv')!, pluginArrives: () => { own = true } }
}

describe('the switch for one server', () => {
  test('nothing is put on a server by itself', async () => {
    const s = setup()
    await s.go(600)
    assert.deepEqual(s.server().serverDisks, { on: false, arrived: false, problem: null })
    assert.equal(s.cli.count((a) => a[1] === 'create'), 0)
  })

  test('on: one automation, its disks and measured load; pressed twice, still one; off: gone', async () => {
    const s = setup()
    await s.go(30)
    assert.equal(s.server().cpu.source, 'load')
    assert.equal(await s.disks.switch('srv', true), true)
    await s.disks.switch('srv', true)
    assert.equal(s.jobs.length, 1)
    assert.equal(s.jobs[0]!.enabled, true)
    assert.ok(s.cli.calls.find((c) => c.args[1] === 'create')!.args.includes('--disabled'), 'made switched off, then looked at')
    const create = s.cli.calls.find((c) => c.args[1] === 'create')!.args
    assert.equal(create[create.indexOf('--precheck') + 1], READ_COMMAND)
    assert.equal(create[create.indexOf('--prompt') + 1], JOB_PROMPT)
    assert.ok(create.includes('--extra-agent-args=--model haiku --effort low'))
    assert.equal(create[create.indexOf('--environment') + 1], 'srv')
    assert.equal(create[create.indexOf('--workspace') + 1], 'id:repo-1::/srv/app', 'the main folder, not a working copy')
    s.ran(answer())
    await s.go(60)
    const m = s.server()
    assert.deepEqual(m.serverDisks, { on: true, arrived: true, problem: null })
    assert.deepEqual(m.disks!.filter((d) => d.used !== null).map((d) => [d.name, d.used, d.free, d.busy]), [['/', 10 * GB, 30 * GB, 25], ['/data one', 75 * GB, 25 * GB, 0]])
    assert.deepEqual([m.cpu.percent, m.cpu.source, m.tier], [30, 'beacon', 'basic'])
    await s.disks.switch('srv', false)
    assert.equal(s.jobs.length, 0)
    assert.equal(s.cli.count((a) => a[1] === 'remove' && a[2] === 'other'), 0, 'someone else’s stays')
    assert.equal(s.server().disks, undefined)
    assert.equal(s.server().cpu.source, 'load')
  })

  test('low free space warns once', async () => {
    const s = setup()
    await s.go(30)
    await s.disks.switch('srv', true)
    for (let i = 0; i < 4; i += 1) {
      s.ran(answer({ rootFree: 2 * GB }))
      await s.go(60)
    }
    assert.equal(s.alerts.length, 1)
    assert.ok(s.alerts[0]!.title.includes('/'))
  })

  test('a disk busy for the set minutes warns, though it is read once a minute', async () => {
    const s = setup({ settings: { diskBusyMinutes: 3 } })
    await s.go(30)
    await s.disks.switch('srv', true)
    for (let i = 0; i < 6; i += 1) {
      s.ran(answer({ busyMs: 9_900 }))
      await s.go(60)
    }
    assert.ok(s.alerts.length >= 1)
  })

  test('a server without a project, one that refuses, and one that falls silent say so', async () => {
    const none = setup({ worktrees: [] })
    await none.go(30)
    assert.equal(await none.disks.switch('srv', true), false)
    assert.equal(none.server().serverDisks!.problem, 'project')
    const refused = setup({ refuse: 'automations create' })
    await refused.go(30)
    await refused.disks.switch('srv', true)
    assert.equal(refused.server().serverDisks!.problem, 'failed')
    const quiet = setup()
    await quiet.go(30)
    await quiet.disks.switch('srv', true)
    quiet.ran(answer())
    await quiet.go(400)
    assert.equal(quiet.server().serverDisks!.problem, 'quiet')
    assert.equal(quiet.server().disks, undefined, 'an old reading does not stand for now')
  })

  test('a server that does not keep the check never runs the automation, and it goes at once', async () => {
    const s = setup({ dropsCheck: true })
    await s.go(30)
    assert.equal(await s.disks.switch('srv', true), false)
    assert.equal(s.jobs.length, 0)
    assert.equal(s.cli.count((a) => a[1] === 'edit'), 0, 'never switched on')
    assert.equal(s.server().serverDisks!.problem, 'failed')
  })

  test('one that cannot be switched on is not left behind', async () => {
    const s = setup({ refuse: 'automations edit' })
    await s.go(30)
    assert.equal(await s.disks.switch('srv', true), false)
    assert.equal(s.jobs.length, 0)
  })

  test('a server that refuses the removal is asked again later and later', async () => {
    const s = setup({ refuse: 'automations remove' })
    await s.go(30)
    await s.disks.switch('srv', true)
    s.pluginArrives()
    await s.go(600)
    const asked = s.cli.count((a) => a[1] === 'remove')
    assert.ok(asked >= 3 && asked <= 5, `${asked} times in ten minutes`)
  })

  test('once KOS Monitor on the server reports its disks, the automation goes by itself', async () => {
    const s = setup()
    await s.go(30)
    await s.disks.switch('srv', true)
    s.pluginArrives()
    await s.go(30)
    assert.equal(s.jobs.length, 0)
  })
})
