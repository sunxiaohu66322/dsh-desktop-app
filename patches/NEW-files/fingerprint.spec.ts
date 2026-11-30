/** Cosmetic profile edits must not recompose the runtime; real edits must. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import { FSWatcher } from 'chokidar'
import { expect, it, onTestFinished, vi } from 'vitest'
import Hmr from '../src/index.ts'
import { canonicalize, digest } from '../src/fingerprint.ts'

const watchers = vi.hoisted(() => [] as FSWatcher[])
vi.mock('chokidar', async (original) => {
  const native = await original<typeof import('chokidar')>()
  return { ...native, watch: () => {
    const watcher = new native.FSWatcher()
    watchers.push(watcher)
    queueMicrotask(() => watcher.emit('ready'))
    return watcher
  } }
})

const patch = (value: string, extra = ''): string => `# profile patch
- insert:
    - id: timer
      name: cordis:timer
    - id: hmr
      name: cordis:hmr
      config: { root: [] }
    - id: probe
      name: cordis:probe
      config: { value: ${value} }
${extra}`

async function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hmr-fingerprint-')))
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, [])
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = {
    name: 'test', dir, patchPath: join(dir, 'cordis.patch.yml'), home, cwd: home,
    installAnchor: join(home, 'package.json'), startedBundles: [], overlays: [], telemetryDisabledEnv: undefined,
  }
  const starts = { probe: 0 }
  writeFileSync(profile.patchPath, patch('initial'))
  let commit: (() => void) | undefined
  const start = watchers.length
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (host) => {
    host.provide('profileContext', profile)
    host.provide('appReady', { onReady(listener) { commit = listener; return () => { commit = undefined } } })
    host.loader.builtins.timer = Timer
    host.loader.builtins.hmr = Hmr
    host.loader.builtins.probe = {
      apply(ctx: Context, config: { value: string }) {
        starts.probe += 1
        ctx.provide('profileProbe', config.value)
      },
    }
  })
  onTestFinished(async () => { await ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true }) })
  const configWatch = watchers.slice(start, start + 1)[0]!
  const write = (text: string) => { writeFileSync(profile.patchPath, text); configWatch.emit('change', profile.patchPath) }
  const drain = () => ctx.hmr.runExclusive(async () => {})
  return { ctx, profile, starts, write, drain, commit: () => commit?.() }
}

it('canonicalizes mappings but preserves array order', () => {
  expect(canonicalize({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalize({ a: { c: 3, d: 2 }, b: 1 }))
  expect(canonicalize([1, 2])).not.toBe(canonicalize([2, 1]))
  expect(digest({ a: 1 })).toBe(digest({ a: 1 }))
})

it('a comment-only edit does not rebuild plugins', async () => {
  const f = await fixture()
  f.commit()
  await f.drain()
  const before = f.starts.probe
  f.write(patch('initial', '# trailing note\n'))
  await f.drain()
  f.write(`# leading note\n${patch('initial')}`)
  await f.drain()
  expect(f.starts.probe).toBe(before)
  expect(f.ctx.get('profileProbe')).toBe('initial')
})

it('a whitespace-only edit does not rebuild plugins', async () => {
  const f = await fixture()
  f.commit()
  await f.drain()
  const before = f.starts.probe
  f.write(patch('initial').replace('config: { value: initial }', 'config:    {  value:   initial  }'))
  await f.drain()
  f.write(`\n\n${patch('initial')}\n\n\n`)
  await f.drain()
  expect(f.starts.probe).toBe(before)
  expect(f.ctx.get('profileProbe')).toBe('initial')
})

it('a real configuration edit still reloads', async () => {
  const f = await fixture()
  f.commit()
  await f.drain()
  const before = f.starts.probe
  f.write(patch('edited'))
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('edited')
  expect(f.starts.probe).toBeGreaterThan(before)
})

it('an unparseable patch file leaves the running generation in place', async () => {
  const f = await fixture()
  f.commit()
  await f.drain()
  const before = f.starts.probe
  f.write('- insert: [\n  broken: :\n')
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('initial')
  expect(f.starts.probe).toBe(before)
  // The next valid edit still applies, so a broken read did not poison the baseline.
  f.write(patch('recovered'))
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('recovered')
})

it('a failed reload does not advance the baseline fingerprint', async () => {
  const f = await fixture()
  f.commit()
  await f.drain()
  const before = f.starts.probe
  // A structurally invalid row fails the recomposition instead of becoming a warning.
  f.write('- insert:\n    - "a row must be a mapping"\n')
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('initial')
  expect(f.starts.probe).toBe(before)
  // Had the failed fingerprint been recorded, this edit would be considered unchanged.
  f.write(patch('after-failure'))
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('after-failure')
})
