import { assert, describe, envelope, FakeCli, FakeTime, okResult, test, type Reply } from './helpers.ts'
import { JOB_MARK, JOB_NAME, ServerDisksCleanup } from '../src/server-disks.ts'

const ours = (id: string) => ({ id, name: JOB_NAME, precheck: { command: `${JOB_MARK}1; exit 9` } })
function setup(jobs: unknown[], refuse?: string) {
  const time = new FakeTime()
  const cli = new FakeCli(time, (args): Reply =>
    args[1] === refuse ? okResult(JSON.stringify({ ok: false, error: { code: 'no' } })) : okResult(envelope({ automations: jobs })))
  const cleanup = new ServerDisksCleanup({ run: cli.run, now: time.now, servers: () => ['srv'] })
  const go = async (minutes: number): Promise<void> => {
    for (let i = 0; i < minutes * 6; i += 1) {
      time.advance(10_000)
      await cleanup.tick()
    }
  }
  return { cli, go, removed: () => cli.calls.filter((c) => c.args[1] === 'remove').map((c) => c.args[2]) }
}

describe('what 0.1.2 left on a server', () => {
  test('our automation goes; one with only our name, or only our mark, stays', async () => {
    const s = setup([ours('a'), { id: 'b', name: JOB_NAME, precheck: { command: 'true' } }, { id: 'c', name: 'Mine', precheck: { command: `${JOB_MARK}1` } }, { ...ours('--all') }])
    await s.go(60)
    assert.deepEqual(s.removed(), ['a'])
    assert.equal(s.cli.count((a) => a[1] === 'list'), 1, 'looked at once')
  })
  test('nothing is ever created', async () => {
    const s = setup([])
    await s.go(60)
    assert.equal(s.cli.calls.length, 1)
  })
  test('a server that refuses is asked later and later', async () => {
    const s = setup([ours('a')], 'remove')
    await s.go(60)
    assert.ok(s.removed().length >= 4 && s.removed().length <= 7, String(s.removed().length))
  })
})
