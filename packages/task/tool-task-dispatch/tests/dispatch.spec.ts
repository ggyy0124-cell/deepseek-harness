/** Scoped tool admission and plugin disposal through the real tool registry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import type { ToolExecutionResult, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { TaskService, TaskRun, TaskDispatchReceipt } from '@deepseek-ai/dsh-task'
import * as plugin from '../src/index.ts'
import { stub } from '../../task-local/tests/stub.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const dispatch = vi.fn(async (): Promise<TaskDispatchReceipt> => ({
    outcome: 'created', runId: 'child' as TaskRun['id'], sessionId: SessionId('child-session'), changed: false,
  }))
  // Dispatch reads only the run kind of the owning Session.
  const tasks: unknown = {
    forSession: (id: string) => id === 'special' ? { kind: 'manual' } : id === 'ordinary' ? { kind: 'ordinary' } : undefined,
    dispatch,
  }
  ctx.provide('tasks', tasks as TaskService)
  const fiber = await ctx.plugin(plugin)
  const agents: Agent[] = []
  await ctx.plugin({
    name: 'fixture-agents', inject: ['tools'],
    apply(inner: Context) {
      for (const id of ['special', 'ordinary', 'unmanaged']) {
        const agent = { id: SessionId(id) } as Agent
        Object.assign(agent, { ctx: createScope(inner, agent).ctx })
        agents.push(agent)
      }
    },
  })
  for (const agent of agents) await agentEvents(ctx, agent).serial('agent/created', { source: 'startup' })
  return { ctx, dispatch, fiber, agents }
}

const toolNames = (ctx: Context, agent: Agent | undefined): string[] => ctx.tools.getAll(agent).map(row => row.name)

async function call(ctx: Context, agent: Agent, id: string, args: Record<string, unknown>): Promise<ToolExecutionResult> {
  const batch = await ctx.tools.execute({
    agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: ToolCallId(id), name: 'task_dispatch', arguments: JSON.stringify(args) }],
  })
  return batch.results[0]!.result
}

describe('task dispatch tool', () => {
  it('registers only in special-task scopes and removes live registrations on unload', async () => {
    const { ctx, fiber, agents } = await setup()
    const [special, ordinary, unmanaged] = agents
    expect(toolNames(ctx, special)).toContain('task_dispatch')
    expect(toolNames(ctx, ordinary)).not.toContain('task_dispatch')
    expect(toolNames(ctx, unmanaged)).not.toContain('task_dispatch')
    await fiber.dispose()
    expect(toolNames(ctx, special)).not.toContain('task_dispatch')
  })
  it('delegates exact-Agent input and rejects calls outside that tool scope', async () => {
    const { ctx, dispatch, agents } = await setup()
    const special = agents[0]!
    const result = await call(ctx, special, 'dispatch', { request_id: 'bug-1', input_json: '{"id":1}' })
    expect(result.isError).not.toBe(true)
    expect(dispatch).toHaveBeenCalledWith(special.id, 'bug-1', { id: 1 })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ outcome: 'created', runId: 'child', sessionId: 'child-session', changed: false }) }])
    expect(ctx.tools.get('task_dispatch', special)?.presentCall?.({ request_id: 'bug-1', input_json: '{}' }))
      .toMatchObject({ card: 'generic', title: 'Dispatch business task', kind: 'other' })
    for (const args of [{ request_id: ' ', input_json: '{}' }, { request_id: 'bug-2', input_json: '{' }]) {
      const malformed = await call(ctx, special, 'invalid', args)
      expect(malformed.isError).toBe(true)
    }
    const denied = await call(ctx, agents[1]!, 'denied', { request_id: 'bug-1', input_json: '{"id":1}' })
    expect(denied.isError).toBe(true)
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it('retains ownership checks when a registered definition is invoked directly', async () => {
    const { ctx, agents } = await setup()
    const special = agents[0]!
    const definition = ctx.tools.get('task_dispatch', special)
    if (definition === undefined) throw new Error('Expected special-task dispatch tool')
    const execution = stub<ToolRunContext>({
      signal: new AbortController().signal,
      rootCallId: ToolCallId('direct'), callId: ToolCallId('direct'), name: 'task_dispatch', arguments: {},
      token: Symbol('direct'), deferContext() {}, concludeTurn() {},
    })
    await expect(definition.execute({ request_id: 'request', input_json: '{}' }, execution))
      .rejects.toThrow('requires its owning special Agent')
    await expect(definition.execute({ request_id: 'request', input_json: '{}' }, { ...execution, agent: agents[1]! }))
      .rejects.toThrow('requires its owning special Agent')
  })
})
