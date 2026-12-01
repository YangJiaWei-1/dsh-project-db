/**
 * dsh-project-db host entry.
 *
 * Wires the data directory, services, HTTP panel API and model tools, then
 * registers disposal so disabling the plugin closes pools, kills git children
 * and drops cached results. There is deliberately no default export: the DSH
 * loader prefers `default`, which would hide the named `inject` below.
 */

import path from 'node:path'

import { API_PREFIX } from './host/constants.js'
import { ensurePrivateDir, resolveDataDir } from './host/utils.js'
import { ConfigStore } from './host/config/store.js'
import { AuditService } from './host/audit/audit-service.js'
import { ProjectContextResolver } from './host/context/project-context.js'
import { listWorkspaceProjects } from './host/context/workspace-projects.js'
import { AuthorizationService } from './host/context/authorization.js'
import { ConnectionManager } from './host/database/adapter.js'
import { MetadataService } from './host/database/metadata.js'
import { QueryService, ResultStore } from './host/database/query-service.js'
import { ExportService } from './host/database/export-service.js'
import { AnalysisService } from './host/database/analysis-service.js'

import { GitCapability } from './host/git/git-capability.js'
import { CloneService } from './host/git/clone-service.js'
import { FeishuCapability } from './host/feishu/capability.js'
import { FeishuRunner } from './host/feishu/runner.js'
import { FeishuInspector } from './host/feishu/inspect.js'
import { FeishuDocs } from './host/feishu/docs.js'
import { FeishuBase } from './host/feishu/base.js'
import { FeishuStore } from './host/feishu/store.js'
import { FeishuService } from './host/feishu/service.js'
import { createHttpRouter } from './host/http/index.js'
import { CodeAnalysisService } from './host/code-analysis/state-service.js'
import { AssistantService } from './host/assistant/assistant-service.js'
import { registerDbTools } from './host/tools/db-tools.js'
import { registerFeishuTools } from './host/tools/feishu-tools.js'
import { registerGitTools } from './host/tools/git-tools.js'
import { registerCodeTools } from './host/tools/code-tools.js'

export const name = 'dsh-project-db'

export const inject = ['webServer', 'sessions', 'tools', 'connection']

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console
  const root = config?.dataDir ? path.resolve(String(config.dataDir)) : resolveDataDir(process.env)
  ensurePrivateDir(root)

  const store = new ConfigStore({ root })
  const audit = new AuditService({ file: path.join(root, 'audit.jsonl'), logger })
  const manager = new ConnectionManager({ store, logger })
  // The panel can switch between the user's workspace projects; the resolver
  // reads that list lazily so the registry is ready when the first HTTP call
  // arrives, and it still falls back to the session directory when absent.
  const resolver = new ProjectContextResolver(ctx.sessions, {
    listProjects: () => listWorkspaceProjects(ctx),
  })
  const auth = new AuthorizationService(store)
  const resultStore = new ResultStore()
  const metadata = new MetadataService({ store, auth, audit, manager })
  const query = new QueryService({ store, auth, audit, manager, resultStore })
  const exporter = new ExportService({ store, auth, audit, resultStore })
  const analysis = new AnalysisService({ store, auth, audit, manager, logger })
  const codeAnalysis = new CodeAnalysisService({ dataDir: root, audit, logger })
  // 项目助手：借用宿主 agent 起一个只归本插件所有的隐藏会话（见 host/assistant）。
  const assistant = new AssistantService({ ctx, logger, config })
  const gitCapability = new GitCapability({ logger })
  const clone = new CloneService({ audit, gitCapability, logger })

  const feishuStore = new FeishuStore({ root })
  const feishuCapability = new FeishuCapability({ logger })
  const feishuRunner = new FeishuRunner({ capability: feishuCapability, logger })
  const feishuDocs = new FeishuDocs({ runner: feishuRunner, logger })
  const feishuBase = new FeishuBase({ runner: feishuRunner, logger, artifactDir: feishuStore.artifactDir })
  const feishuInspector = new FeishuInspector({ runner: feishuRunner, logger })
  const feishu = new FeishuService({
    store: feishuStore,
    audit,
    capability: feishuCapability,
    runner: feishuRunner,
    inspector: feishuInspector,
    docs: feishuDocs,
    base: feishuBase,
    logger,
  })

  const services = {
    store,
    audit,
    manager,
    resolver,
    auth,
    resultStore,
    metadata,
    query,
    exporter,
    analysis,
    codeAnalysis,
    assistant,
    gitCapability,
    clone,
    feishuStore,
    feishuCapability,
    feishuRunner,
    feishuDocs,
    feishuBase,
    feishuInspector,
    feishu,
    logger,
    dataDir: root,
  }

  const router = createHttpRouter({ ctx, services, logger })
  ctx.effect?.(
    () =>
      ctx.webServer?.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: router,
      }) ?? (() => {}),
    'project-db-http',
  )

  registerDbTools(ctx, services)
  registerGitTools(ctx, services)
  registerFeishuTools(ctx, services)
  registerCodeTools(ctx, services)

  ctx.effect?.(
    () => async () => {
      clone.dispose()
      resultStore.clear()
      await assistant.dispose()
      await manager.dispose()
    },
    'project-db-dispose',
  )

  logger.info?.('[dsh-project-db] ready (data dir: %s)', root)
}