/**
 * Feishu document tools exposed to the model.
 *
 * Only read-side tools are registered. Feishu writes are deliberately absent:
 * per the product requirement a write must be confirmed by the user in the
 * panel (with a document-level write grant), so there is no model-callable
 * write path at all. Every tool funnels through FeishuService, which applies
 * the project context, read confirmation, secure-label gate, serialization and
 * audit — exactly the same path the panel uses.
 */

import { TOOL_NAMES, FEISHU_TOOL_DEFINITIONS, TOOL_OUTPUT } from './definitions.js'
import { createToolResult, sessionIdOf } from './result.js'

const { ok, fail } = createToolResult({
  limit: 120_000,
  hint: '输出过大，已截断；请缩小范围，或用面板查看完整结果',
})

function projectOf(services, exec) {
  return services.resolver.require(sessionIdOf(exec))
}

function registerFeishuTools(ctx, services) {
  const handlers = {
    [TOOL_NAMES.feishuStatus]: async (args, exec) => {
      const sessionId = sessionIdOf(exec)
      if (!sessionId) return fail(new Error('missing session id'))
      const resolved = services.resolver.resolve(sessionId)
      if (!resolved.hasProject) {
        const { capability, settings } = await services.feishu.capabilityState({ force: Boolean(args?.force) })
        return ok({ project: null, capability, settings, note: '当前会话没有项目目录，文档授权按项目记录，需在面板选择项目。' })
      }
      const state = await services.feishu.state({ project: resolved, force: Boolean(args?.force) })
      return ok({
        project: state.project,
        capability: state.capability,
        settings: state.settings,
        grants: state.grants,
        writeCommands: state.writeCommands,
        limits: state.limits,
      })
    },

    [TOOL_NAMES.feishuResolve]: async (args) => {
      const doc = await services.feishu.inspect({ input: args?.url, bareTokenType: args?.doc_type })
      return ok({ doc })
    },

    [TOOL_NAMES.feishuSearch]: async (args, exec) => {
      const project = projectOf(services, exec)
      const result = await services.feishu.search({
        project,
        query: args?.query,
        pageSize: args?.page_size,
        pageToken: args?.page_token,
      })
      return ok(result)
    },

    [TOOL_NAMES.feishuDocRead]: async (args, exec) => {
      const project = projectOf(services, exec)
      const result = await services.feishu.readDoc({
        project,
        input: args?.doc,
        scope: args?.scope,
        detail: args?.detail,
        format: args?.format,
        keyword: args?.keyword,
        startBlockId: args?.start_block_id,
        endBlockId: args?.end_block_id,
        confirm: args?.confirm === true,
      })
      return ok(result)
    },

    [TOOL_NAMES.feishuDocHistory]: async (args, exec) => {
      const project = projectOf(services, exec)
      const result = await services.feishu.docHistory({
        project,
        input: args?.doc,
        pageSize: args?.page_size,
        pageToken: args?.page_token,
        confirm: args?.confirm === true,
      })
      return ok(result)
    },

    [TOOL_NAMES.feishuBaseTables]: async (args, exec) => {
      const project = projectOf(services, exec)
      const result = await services.feishu.baseTables({ project, input: args?.doc, confirm: args?.confirm === true })
      return ok(result)
    },

    [TOOL_NAMES.feishuBaseRecords]: async (args, exec) => {
      const project = projectOf(services, exec)
      const result = await services.feishu.baseRecords({
        project,
        input: args?.doc,
        tableId: args?.table_id,
        viewId: args?.view_id,
        fieldNames: args?.field_names,
        filter: args?.filter,
        sort: args?.sort,
        offset: args?.offset,
        limit: args?.limit,
        confirm: args?.confirm === true,
      })
      return ok(result)
    },
  }

  for (const definition of FEISHU_TOOL_DEFINITIONS) {
    const execute = handlers[definition.name]
    if (!execute) continue
    ctx.tools?.register({ ...definition, output: TOOL_OUTPUT, execute })
  }
}

export { registerFeishuTools, FEISHU_TOOL_DEFINITIONS }