import { strict as assert } from 'node:assert'
import { it } from 'node:test'
import { sparkWindow } from '../panel/view.mjs'

const MIN = 60_000
const NOW = 100 * MIN
const at = (...minutes: number[]) => ({ points: minutes.map((m) => ({ t: NOW - m * MIN, v: 40 })), live: null })

it('a young curve covers the time since its first reading, not 30 empty minutes', () => {
  assert.equal(sparkWindow(null, NOW), null)
  assert.equal(sparkWindow(at(0), NOW), null)
  assert.equal(sparkWindow({ points: [], live: { t: NOW, v: 40 } }, NOW), null)
  assert.equal(sparkWindow(at(0.5, 0), NOW), 2 * MIN)
  assert.equal(sparkWindow(at(5, 4, 0), NOW), 5 * MIN)
  assert.equal(sparkWindow({ points: [{ t: NOW - 7 * MIN, v: 40 }], live: { t: NOW, v: 41 } }, NOW), 7 * MIN)
  assert.equal(sparkWindow(at(45, 20, 0), NOW), 30 * MIN)
})
