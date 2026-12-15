# Agent Note：Task Profile 适配上游 0.3.0 合并

Status: implemented

[English](2026-12-15-task-profile-upstream-0-3-0-merge.md) | 中文

## 问题

fork 将上游 `deepseek-ai/deepseek-harness` 从 `dsh-v0.2.1-rc.2` 合并到 `dsh-v0.3.0-rc.2`。上游把 Session 构造与存储拆开：`SessionStore` 移到 `dsh-session-store`，从 `sessionData` 服务创建的 `SessionData` 构造 Session，`create`、`fork` 与 `Session.create` 不再存在。`AgentRegistry` 去掉了 `parentAgent`，只在 Session 头（`parentSession`）记录直接创建者，并新增 `createFromData`。投影折叠改为对 Session 数据调用 `getProjections`，工具执行改为通过已挂载的工具注册表批量调用，共享 webserver 要求每条路由都有授权决定（匿名路由除外），客户端原语与 Task Web 改用 React 19 和 CSS anchor positioning。CI 拆成覆盖率分片、单一构建通道，以及恢复构建产物的消费者通道。

## 决定

`TaskSessionStore` 继承新的存储，在 `prepare` 与 `enter` 这两个让 Session 可写的步骤检查 Task 归属。`TaskAgentRegistry` 在 `create`、`resume`、`createFromData` 与 `enter` 时按因果发起者和记录的创建者（`meta.parentSession` 或 `header.parentSession`）检查；`resume` 尚未读取 Session 头，不传创建者，Task Local 再从自己的子记录解析创建者。被拒绝的 `createFromData` 会关闭它收到的数据。

Run 统计把存储的日志折叠进独立的 `ArraySessionData`，并把这份数据作为每个 Session 的缓存，只追加缓存锚点之后存储的事件。

Task API 前缀与 Task Web 回退路由注册为匿名 webserver 路由。网关自己认证设备令牌和浏览器会话，共享路由授权在未挂载 Web 认证的 profile 中只会返回 503。已挂载连接的请求来源检查仍然生效。

Task 预设继续沿用 Web 声明，审核过的差异仍是 `maxDepth: 1` 与禁用的 workflow 行；新增的 Web `chat` 预设按同样方式复制。

Task CI 范围对应拆分后的通道：第一个覆盖率分片运行 Task 覆盖率清单并自行检查阈值，不上传分片产物；构建通道运行完整构建与发布检查；消费者通道在恢复的构建产物上运行 Task 快照与 Task Profile e2e。仅上游使用的通道继续按仓库条件跳过。

Task Web 客户端豁免 `react-perf/jsx-no-new-function-as-prop`；其内联处理函数只服务低频的运维页面。

## 考虑过的替代方案

**网关以 `auth: 'required'` 注册并新增 Task 授权监听器。** 拒绝：网关已经负责自己的凭据与 CSRF 规则，再加一层准入只会重复这些规则，不保护任何新内容。

**现在就为所有 Task Web 处理函数做 memo。** 本次合并不做：这涉及 129 处调用点，且没有测得的渲染开销。

## 影响

- Task Agent 看到上游 0.3.0 的工具集与指引，包括 `apply_patch`、`wait_agent`，以及挂载 profile 上下文时的 `plugin_manager`；Task 快照固定了这些内容。
- Session 格式仍为版本 4。
- 部署继续使用原有的 `--host` 与 `--trusted-host` 参数。
