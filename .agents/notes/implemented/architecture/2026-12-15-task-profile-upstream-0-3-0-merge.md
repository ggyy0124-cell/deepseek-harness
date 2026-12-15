# Agent Note: Task Profile adaptation to the upstream 0.3.0 merge

Status: implemented

English | [中文](2026-12-15-task-profile-upstream-0-3-0-merge.zh.md)

## Problem

The fork merged upstream `deepseek-ai/deepseek-harness` from `dsh-v0.2.1-rc.2` through `dsh-v0.3.0-rc.2`. Upstream split Session construction from storage: `SessionStore` moved to `dsh-session-store` and builds Sessions from `SessionData` that a `sessionData` service creates, so `create`, `fork`, and `Session.create` no longer exist. `AgentRegistry` dropped `parentAgent`, records the direct creator only in the Session header (`parentSession`), and gained `createFromData`. Projection folding moved to `getProjections` over Session data, tool execution became a batch call through a mounted tool registry, the shared webserver now requires an authorization decision for every route unless the route is anonymous, and the client primitives and Task Web moved to React 19 and CSS anchor positioning. CI split into coverage shards, one build lane, and consumers that restore the build output.

## Decision

`TaskSessionStore` extends the new store and checks Task ownership in `prepare` and `enter`, the two steps that make a Session writable. `TaskAgentRegistry` checks `create`, `resume`, `createFromData`, and `enter` against the causal initiator and the recorded creator (`meta.parentSession` or `header.parentSession`); `resume` passes no creator because the header is not read yet, and Task Local then resolves the creator from its own child records. A rejected `createFromData` closes the data it received.

Run statistics fold the stored log into detached `ArraySessionData` and keep that data as the per-Session cache, appending only events stored after the cached anchor.

The Task API prefix and the Task Web fallback register as anonymous webserver routes. The gateway authenticates device tokens and browser sessions itself, so the shared route authorization would only answer 503 in a profile that mounts no Web authentication. Request-source checks of a mounted connection still apply.

Task presets keep following the Web declarations with the reviewed `maxDepth: 1` and disabled workflow rows; the new Web `chat` preset is copied the same way.

The Task CI surface maps the split lanes: the first coverage shard runs the Task coverage inventory with its own thresholds and uploads nothing, the build lane runs the full build with publication checks, and the consumer lane runs the Task snapshot and Task Profile e2e against the restored build output. Upstream-only lanes stay repository-guarded.

The Task Web client is exempt from `react-perf/jsx-no-new-function-as-prop`; its inline handlers serve low-frequency operator pages.

## Alternatives considered

**Register the gateway with `auth: 'required'` and add a Task authorization listener.** Rejected because the gateway already owns its credentials and CSRF rules; a second admission layer would duplicate them without protecting anything new.

**Memoize every Task Web handler now.** Rejected for this merge because it touches 129 call sites without a measured rendering cost.

## Consequences

- Task Agents see the upstream 0.3.0 tool set and guidance, including `apply_patch`, `wait_agent`, and `plugin_manager` when the profile context is mounted; the Task snapshot pins them.
- The Session format stays version 4.
- Deployments keep their `--host` and `--trusted-host` flags.
