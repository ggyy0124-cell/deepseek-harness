/** Task Profile replacement for the shared Agent registry. */
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type AgentHandle, type CreateAgentFromDataOptions, type CreateAgentOptions, type ResumeAgentOptions } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionData } from '@deepseek-ai/dsh-session-data'

/** Lifecycle step a creation guard authorizes. */
export type TaskAgentOperation = 'create' | 'resume' | 'enter'

/**
 * Check of one Agent creation step.
 * `creator` is the Session's recorded direct creator (`parentSession`); resume has no header yet and passes `undefined`.
 */
type CreationGuard = (initiator: Agent | undefined, creator: SessionId | undefined, id: SessionId, operation: TaskAgentOperation) => void

/** Agent registry with Task Profile creation authorization. */
export class TaskAgentRegistry extends AgentRegistry {
  private readonly creationGuards = new Set<CreationGuard>()
  private readonly creationFailures = new Set<(id: SessionId) => void>()

  /** Register a check before an Agent is created or published.
   * @param guard - check of the causal initiator and the Session's recorded creator.
   * @param onFailure - settle a reservation when factory creation or resume rolls back before publication.
   * @returns effect-scoped guard removal.
   */
  guardCreation(guard: CreationGuard, onFailure?: (id: SessionId) => void): () => void {
    const dispose = this.ctx.effect(() => {
      this.creationGuards.add(guard)
      if (onFailure !== undefined) this.creationFailures.add(onFailure)
      return () => { this.creationGuards.delete(guard); if (onFailure !== undefined) this.creationFailures.delete(onFailure) }
    }, 'taskAgents.guardCreation')
    return () => { void dispose() }
  }

  private assertCreation(creator: SessionId | undefined, id: SessionId, operation: TaskAgentOperation): void {
    const initiator = this.currentInitiator()
    for (const guard of this.creationGuards) guard(initiator, creator, id, operation)
  }

  private async settleCreation<T>(id: SessionId, operation: () => Promise<T>): Promise<T> {
    try { return await operation() }
    catch (error) {
      for (const failed of this.creationFailures) failed(id)
      throw error
    }
  }

  override async create(options: CreateAgentOptions): Promise<AgentHandle> {
    this.assertCreation(options.meta?.parentSession, options.sessionId, 'create')
    return this.settleCreation(options.sessionId, () => super.create(options))
  }

  override async resume(options: ResumeAgentOptions): Promise<AgentHandle> {
    this.assertCreation(undefined, options.resumeSessionId, 'resume')
    return this.settleCreation(options.resumeSessionId, () => super.resume(options))
  }

  override async createFromData(data: SessionData, options: CreateAgentFromDataOptions): Promise<AgentHandle> {
    const { id, parentSession } = data.header
    try { this.assertCreation(parentSession, id, options.mode === 'create' ? 'create' : 'resume') }
    catch (error) {
      await data.close().catch((_closeError: unknown) => {
        // The authorization failure remains the primary failure.
      })
      throw error
    }
    return this.settleCreation(id, () => super.createFromData(data, options))
  }

  override enter(agent: Agent): () => void {
    this.assertCreation(agent.session.header.parentSession, agent.id, 'enter')
    return super.enter(agent)
  }
}

/** Resolve the Task Profile Agent replacement.
 * @param ctx - context whose Agent provider must be task-aware.
 * @returns installed Task Agent registry.
 */
export function taskAgentRegistry(ctx: Context): TaskAgentRegistry {
  const agents = ctx.get('agents')
  if (!(agents instanceof TaskAgentRegistry)) throw new Error('Task Profile requires @deepseek-ai/dsh-task-agent')
  return agents
}

export default TaskAgentRegistry
