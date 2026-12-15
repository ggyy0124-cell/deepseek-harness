/** Whole-log figures of a Run's Session, folded from the stored log by the Session projection units the Task host registered. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { checkSessionLog, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { ArraySessionData, type SessionDataService } from '@deepseek-ai/dsh-session-data'
import { SessionPersistenceNotFoundError, type SessionHandle, type SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
// Type-only: the `sessionStats`, `tokenUsage`, `contextPressure` and `contextBreakdown` projection key merges.
import type {} from '@deepseek-ai/dsh-session-stats/types'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type { TaskRun, TaskRunId, TaskService } from '@deepseek-ai/dsh-task'
import type { runContextSchema, runStatsSchema } from '@deepseek-ai/dsh-task-api-protocol'
import { z } from 'zod'
import { HttpProblem } from './http.ts'
import { fingerprint } from './transcript.ts'

type RunStats = z.input<typeof runStatsSchema>
type RunContext = z.input<typeof runContextSchema>
type JsonValue = z.infer<ReturnType<typeof z.json>>

/** Units that fold a stored log: the projection registry and the `sessionData` service holding their state cells. */
export interface RunLogFolder {
  readonly projections: Pick<SessionProjectionRegistry, 'getProjections'>
  readonly sessionData: SessionDataService
}

/** Detached data of one Session at a log position, kept so the next read folds only the events stored after it. */
interface Fold {
  readonly data: ArraySessionData
  /** Sequence of the last folded event; -1 before any event. */
  readonly endSeq: number
  /** Fingerprint of the event at `endSeq`, which the next read compares to detect a rewritten log. */
  readonly anchor: string
}

/** Last fold per Session, evicting the least recently read Session beyond the configured count. */
export class RunStatsCache {
  private readonly folds = new Map<string, Fold>()
  /** @param limit - Sessions whose fold is kept. */
  constructor(private readonly limit: number) {}
  /** Take the fold of a Session and mark it most recently used.
   * @param sessionId - Session identity.
   * @returns the stored fold, or undefined.
   */
  take(sessionId: string): Fold | undefined {
    const fold = this.folds.get(sessionId)
    if (fold !== undefined) {
      this.folds.delete(sessionId)
      this.folds.set(sessionId, fold)
    }
    return fold
  }
  /** Store the newest fold of a Session.
   * @param sessionId - Session identity.
   * @param fold - checkpoint at the end of the folded log.
   */
  put(sessionId: string, fold: Fold): void {
    this.folds.delete(sessionId)
    this.folds.set(sessionId, fold)
    for (const oldest of this.folds.keys()) {
      if (this.folds.size <= this.limit) break
      this.folds.delete(oldest)
    }
  }
}

/** Fold the log after the cached position, or from the first event when the cached fold no longer matches the log. */
async function foldLog(folder: RunLogFolder, handle: SessionHandle,
  cached: Fold | undefined, signal: AbortSignal): Promise<{ snapshot: ProjectionSnapshot; fold: Fold }> {
  const floor = cached === undefined ? 0 : Math.max(cached.endSeq, 0)
  const read = await handle.read(SessionLogOffset(floor), undefined, { signal })
  signal.throwIfAborted()
  const first = read.events[0]
  let data: ArraySessionData
  if (cached === undefined) {
    data = new ArraySessionData(checkSessionLog(handle.id, handle.header, read.events, handle.inheritedEventCount, read.eventState),
      folder.sessionData)
  } else if (cached.endSeq === -1 ? first?.seq === 0 || first === undefined
    : first !== undefined && first.seq === cached.endSeq && fingerprint(first) === cached.anchor) {
    // The cached data ends at the anchor event; the new events follow it.
    data = cached.data
    data.append(cached.endSeq === -1 ? read.events : read.events.slice(1))
  } else {
    // The cached fold describes a different log when the event it ended at changed or is gone; refold from the start.
    return foldLog(folder, handle, undefined, signal)
  }
  const last = read.events.at(-1)
  const fold = last === undefined ? { ...cached ?? { endSeq: -1, anchor: '' }, data } : { data, endSeq: last.seq, anchor: fingerprint(last) }
  return { snapshot: folder.projections.getProjections(data), fold }
}

/** Fold the stored log of a Run's Session through every registered unit, reusing and refreshing the cached fold.
 * @param tasks - Task ownership lookup; arbitrary Session identities are never accepted.
 * @param persistence - existing read-only Session storage access.
 * @param folder - units that fold the log.
 * @param cache - last fold per Session, so repeated reads of a growing log fold only the new events.
 * @param runId - execution selected by the authenticated owner.
 * @param signal - caller lifetime, including gateway disposal.
 * @returns the Run and the snapshot as of the last stored event.
 */
async function foldRun(
  tasks: Pick<TaskService, 'getRun'>,
  persistence: Pick<SessionPersistence, 'open'>,
  folder: RunLogFolder,
  cache: RunStatsCache,
  runId: string,
  signal: AbortSignal,
): Promise<{ run: TaskRun; snapshot: ProjectionSnapshot }> {
  signal.throwIfAborted()
  const run = tasks.getRun(brandString<TaskRunId>(runId))
  if (run === undefined) throw new HttpProblem(404, 'not_found', 'Task execution not found')
  try {
    await using handle = await persistence.open(run.sessionId, 'read', { signal })
    const { snapshot, fold } = await foldLog(folder, handle, cache.take(run.sessionId), signal)
    cache.put(run.sessionId, fold)
    return { run, snapshot }
  } catch (error) {
    if (error instanceof SessionPersistenceNotFoundError)
      throw new HttpProblem(409, 'session_unavailable', 'Task Session is not available yet')
    throw error
  }
}

/** Read the whole-log figures of a Run without preparing its Session or activating an Agent.
 * @param tasks - Task ownership lookup; arbitrary Session identities are never accepted.
 * @param persistence - existing read-only Session storage access.
 * @param folder - units that fold the log; a figure is null when its unit is not registered.
 * @param cache - last fold per Session, so repeated reads of a growing log fold only the new events.
 * @param runId - execution selected by the authenticated owner.
 * @param signal - caller lifetime, including gateway disposal.
 * @returns figures as of the last stored event.
 */
export async function readRunStats(
  tasks: Pick<TaskService, 'getRun'>,
  persistence: Pick<SessionPersistence, 'open'>,
  folder: RunLogFolder,
  cache: RunStatsCache,
  runId: string,
  signal: AbortSignal,
): Promise<RunStats> {
  const { run, snapshot } = await foldRun(tasks, persistence, folder, cache, runId, signal)
  const { sessionStats, tokenUsage, contextPressure, contextBreakdown } = snapshot.values
  return {
    runId: run.id,
    sessionId: run.sessionId,
    asOfSeq: snapshot.asOfSeq,
    session: sessionStats ?? null,
    usage: tokenUsage ?? null,
    context: contextPressure === undefined ? null : {
      pressureTokens: contextPressure.pressureTokens ?? null,
      projectedTokens: contextPressure.projectedTokens ?? null,
      contextWindow: contextPressure.contextWindow ?? null,
    },
    composition: contextBreakdown ?? null,
  }
}

/** A projection view as JSON: fields the view leaves undefined are dropped, as they would be on any wire. */
function jsonView(value: unknown): Record<string, JsonValue> | null {
  if (value === undefined || value === null) return null
  return z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(value)))
}

/** Read the context insight of a Run, folded by the `dsh-context` plugin's units, without preparing its Session.
 * @param tasks - Task ownership lookup; arbitrary Session identities are never accepted.
 * @param persistence - existing read-only Session storage access.
 * @param folder - units that fold the log; the plugin's units are registered only when it is installed.
 * @param cache - last fold per Session, shared with the Run statistics.
 * @param runId - execution selected by the authenticated owner.
 * @param signal - caller lifetime, including gateway disposal.
 * @returns the plugin's views as of the last stored event; 404 `context_unavailable` when the plugin is not installed.
 */
export async function readRunContext(
  tasks: Pick<TaskService, 'getRun'>,
  persistence: Pick<SessionPersistence, 'open'>,
  folder: RunLogFolder,
  cache: RunStatsCache,
  runId: string,
  signal: AbortSignal,
): Promise<RunContext> {
  const { run, snapshot } = await foldRun(tasks, persistence, folder, cache, runId, signal)
  // The plugin's keys are not part of the harness projection map; read them by name.
  const values: Readonly<Record<string, unknown>> = snapshot.values
  const timeline = jsonView(values['contextTimeline'])
  if (timeline === null)
    throw new HttpProblem(404, 'context_unavailable', 'The dsh-context plugin is not installed on this Task host')
  return { runId: run.id, sessionId: run.sessionId, asOfSeq: snapshot.asOfSeq, timeline, headers: jsonView(values['contextHeaders']) }
}
