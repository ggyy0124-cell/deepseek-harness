import { describe, expect, it } from 'vitest'
import {
  DSH_CI_SURFACE_ENV,
  isTaskProfileCiSurface,
  TASK_PROFILE_CI_SURFACE,
  TASK_PROFILE_COVERAGE_INCLUDES,
  TASK_PROFILE_COVERAGE_SUITES,
  TASK_PROFILE_TEST_INCLUDES,
} from './ci-task-profile-surface.ts'
import { COVERAGE_SHARD_ENV } from './coverage-partitions.ts'
import { ciSharedStaticGates, docQuickLeafGates, gatesForMode, taskProfileStaticGates } from './run-gates.ts'

function withEnv<T>(name: string, value: string | undefined, action: () => T): T {
  const previous = process.env[name]
  if (value === undefined) Reflect.deleteProperty(process.env, name)
  else process.env[name] = value
  try {
    return action()
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, name)
    else process.env[name] = previous
  }
}

describe('ci-task-profile-surface', () => {
  it('activates only when the surface env matches task-profile', () => {
    expect(withEnv(DSH_CI_SURFACE_ENV, undefined, () => isTaskProfileCiSurface())).toBe(false)
    expect(withEnv(DSH_CI_SURFACE_ENV, TASK_PROFILE_CI_SURFACE, () => isTaskProfileCiSurface())).toBe(true)
  })

  it('lists Task Profile test and coverage roots', () => {
    expect(TASK_PROFILE_TEST_INCLUDES.some(entry => entry.includes('packages/task/'))).toBe(true)
    expect(TASK_PROFILE_COVERAGE_INCLUDES).toContain('packages/task/*/src/**')
    expect(TASK_PROFILE_COVERAGE_SUITES).toContain('packages/task/')
  })
})

describe('Task Profile static gates', () => {
  it('keep every shared upstream static gate and quick documentation gate', () => {
    const [taskGates, upstreamGates] = withEnv('npm_execpath', '/private/pnpm.cjs',
      () => [taskProfileStaticGates(), [...ciSharedStaticGates(), ...docQuickLeafGates()]])
    const task = new Set(taskGates.map(gate => gate.id))
    for (const gate of upstreamGates) expect(task, gate.id).toContain(gate.id)
    expect(task).toContain('task-source-isolation')
  })
})

describe('Task Profile split CI lanes', () => {
  const ids = (mode: Parameters<typeof gatesForMode>[0], shard?: string): string[] =>
    withEnv('npm_execpath', '/private/pnpm.cjs', () => withEnv(DSH_CI_SURFACE_ENV, TASK_PROFILE_CI_SURFACE,
      () => withEnv(COVERAGE_SHARD_ENV, shard, () => gatesForMode(mode).map(gate => gate.id))))

  it('runs the Task coverage inventory on the first shard only', () => {
    expect(ids('ci-coverage-shard', '1/2')).toEqual(['coverage'])
    expect(ids('ci-coverage-shard', '2/2')).toEqual([])
  })

  it('builds once and runs the Task consumers on the restored build output', () => {
    expect(ids('ci-build')).toEqual(['build', 'publint', 'node-next-types'])
    const consumers = withEnv('npm_execpath', '/private/pnpm.cjs', () => withEnv(DSH_CI_SURFACE_ENV, TASK_PROFILE_CI_SURFACE,
      () => gatesForMode('ci-consumers-prebuilt')))
    expect(consumers.map(gate => [gate.id, gate.needs ?? []])).toEqual([['snapshot', []], ['task-e2e', []]])
  })

  it('refuses upstream-only lanes', () => {
    for (const mode of ['ci-bench-prebuilt', 'ci-web-snapshot-prebuilt', 'i18n'] as const)
      expect(() => ids(mode)).toThrow('is not used on the "task-profile" CI surface')
  })
})
