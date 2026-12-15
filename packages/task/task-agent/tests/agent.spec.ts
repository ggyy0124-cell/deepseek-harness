/** Task Agent replacement creation authorization behavior. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TaskAgentRegistry, { taskAgentRegistry } from '@deepseek-ai/dsh-task-agent'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const sid = (value: string): SessionId => brandString<SessionId>(value)

async function registryContext(registry: typeof AgentRegistry = TaskAgentRegistry): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(registry)
  return ctx
}

async function agent(ctx: Context, id: string, parentSession?: string): Promise<Agent> {
  const session = await createUnpublishedSession(ctx, {
    id: sid(id),
    ...parentSession === undefined ? {} : { meta: { parentSession: sid(parentSession) } },
  })
  return {
    ctx: new Context(),
    id: sid(id),
    options: {},
    session,
    model: unsupportedModel(),
    inbox: { nextTurn: [], nextStep: [] } as never,
    status: 'idle',
    send: () => {},
    followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel: () => {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

describe('TaskAgentRegistry', () => {
  it('checks create, resume, data creation, and enter against the causal initiator and creator', async () => {
    const ctx = await registryContext()
    const initiator = await agent(ctx, 'initiator')
    const observations: string[] = []
    const remove = taskAgentRegistry(ctx).guardCreation((current, creator, id, operation) => {
      observations.push(`${operation}:${id}:${current?.id ?? '-'}:${creator ?? '-'}`)
      throw new Error('dispatch required')
    })

    await expect(ctx.agents.create({ sessionId: sid('create'), meta: { parentSession: sid('parent') } }))
      .rejects.toThrow('dispatch required')
    await expect(ctx.agents.resume({ resumeSessionId: sid('resume') }))
      .rejects.toThrow('dispatch required')
    const data = await ctx.sessionData.create(buildSessionHeader(sid('from-data'), { parentSession: sid('parent') }))
    await expect(ctx.agents.createFromData(data, { mode: 'create' })).rejects.toThrow('dispatch required')
    const entered = await agent(ctx, 'entered', 'parent')
    expect(() => ctx.agents.withInitiator(initiator, () => ctx.agents.enter(entered)))
      .toThrow('dispatch required')
    expect(observations).toEqual([
      'create:create:-:parent',
      'resume:resume:-:-',
      'create:from-data:-:parent',
      'enter:entered:initiator:parent',
    ])

    remove()
    const accepted = await agent(ctx, 'accepted')
    expect(() => ctx.agents.enter(accepted)).not.toThrow()
  })

  it('reports a creation that fails after its guards admitted it', async () => {
    const ctx = await registryContext()
    const failed: string[] = []
    const remove = taskAgentRegistry(ctx).guardCreation(() => {}, (id) => { failed.push(id) })
    // No agent-loop plugin registers a factory, so creation fails after the guards run.
    await expect(ctx.agents.create({ sessionId: sid('failed') })).rejects.toThrow('no agent factory registered')
    expect(failed).toEqual(['failed'])

    remove()
    await expect(ctx.agents.create({ sessionId: sid('unobserved') })).rejects.toThrow('no agent factory registered')
    expect(failed).toEqual(['failed'])
  })

  it('closes rejected data even when closing fails and settles an admitted data creation that fails', async () => {
    const ctx = await registryContext()
    const operations: string[] = []
    const failed: string[] = []
    const remove = taskAgentRegistry(ctx).guardCreation((_initiator, _creator, id, operation) => {
      operations.push(`${operation}:${id}`)
      if (id === 'restored') throw new Error('dispatch required')
    }, (id) => { failed.push(id) })
    const restored = await ctx.sessionData.create(buildSessionHeader(sid('restored')))
    vi.spyOn(restored, 'close').mockRejectedValueOnce(new Error('close failed'))
    await expect(ctx.agents.createFromData(restored, { mode: 'restore' })).rejects.toThrow('dispatch required')
    const admitted = await ctx.sessionData.create(buildSessionHeader(sid('admitted')))
    await expect(ctx.agents.createFromData(admitted, { mode: 'create' })).rejects.toThrow('no agent factory registered')
    expect(operations).toEqual(['resume:restored', 'create:admitted'])
    expect(failed).toEqual(['admitted'])
    remove()
  })

  it('rejects a composition that retained the ordinary registry', async () => {
    const ctx = await registryContext(AgentRegistry)
    expect(() => taskAgentRegistry(ctx)).toThrow('requires @deepseek-ai/dsh-task-agent')
  })
})
