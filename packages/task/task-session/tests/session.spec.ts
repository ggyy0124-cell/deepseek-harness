/** Task Session replacement authorization behavior. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import SessionStore from '@deepseek-ai/dsh-session-store'
import TaskSessionStore, { taskSessionStore } from '@deepseek-ai/dsh-task-session'
import { describe, expect, it } from 'vitest'

const id = (value: string): SessionId => brandString<SessionId>(value)

async function dataFor(ctx: Context, value: string): Promise<SessionData> {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) throw new Error('memory Session data required')
  return await provider.create(buildSessionHeader(id(value)))
}

describe('TaskSessionStore', () => {
  it('checks owned mutations and removes an effect-scoped policy', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(TaskSessionStore)
    let allowed = false
    const remove = taskSessionStore(ctx).guardMutations(
      sessionId => sessionId.startsWith('owned-'),
      () => { if (!allowed) throw new Error('owner required') },
    )

    const free = ctx.sessions.prepare(await dataFor(ctx, 'free'), { mode: 'create' })
    expect(free.id).toBe('free')
    const ownedData = await dataFor(ctx, 'owned-prepare')
    expect(() => ctx.sessions.prepare(ownedData, { mode: 'create' })).toThrow('owner required')

    allowed = true
    const owned = ctx.sessions.prepare(ownedData, { mode: 'create' })
    allowed = false
    expect(() => ctx.sessions.enter(owned)).toThrow('owner required')
    allowed = true
    const detach = ctx.sessions.enter(owned)
    detach()
    remove()
    allowed = false
    expect(ctx.sessions.prepare(await dataFor(ctx, 'owned-after-remove'), { mode: 'create' }).id).toBe('owned-after-remove')
    await ctx.fiber.dispose()
  })

  it('rejects a composition that retained the ordinary provider', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    expect(() => taskSessionStore(ctx)).toThrow('requires @deepseek-ai/dsh-task-session')
    await ctx.fiber.dispose()
  })
})
