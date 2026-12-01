/**
 * Feishu document routes (panel + tools share this API).
 *
 * Every route below /api/dsh-project-db/v1/feishu resolves the project from the
 * host session (or an allow-listed project picked in the panel), so grants,
 * confirmations and audit lines are always scoped to the project the user is
 * working in. Writes never bypass the service layer gates (grant + on-the-spot
 * confirmation) and cannot be triggered from a different project.
 */

import { ACTIONS } from '../constants.js'
import { AppError } from '../errors.js'

function projectContext(requestContext, services, { required = true } = {}) {
  if (required) return services.resolver.requireContext(requestContext.context)
  return requestContext.context
}

function toBool(value) {
  return value === true || value === 'true' || value === 1 || value === '1'
}

function toNumber(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function createFeishuRoutes(services) {
  const feishu = () => {
    if (!services.feishu) throw new AppError('INTERNAL', '飞书文档服务尚未初始化。', { status: 500 })
    return services.feishu
  }

  return [
    {
      method: 'GET',
      path: '/feishu/state',
      action: ACTIONS.feishuCapability,
      async handler({ query, requestContext }) {
        const context = projectContext(requestContext, services, { required: false })
        const force = toBool(query.get('force'))
        if (!context.hasProject) {
          const { capability, settings } = await feishu().capabilityState({ force })
          return {
            project: null,
            capability,
            settings,
            grants: [],
            recent: await services.feishu.store.listRecent(),
            rollbacks: [],
            audit: services.audit.readRecent?.({ limit: 30, prefix: 'feishu.' }) ?? [],
            message: '当前会话没有关联项目目录：飞书文档操作需要项目上下文，请打开一个项目文件夹后再使用。',
          }
        }
        return feishu().state({ project: context, force })
      },
    },
    {
      method: 'POST',
      path: '/feishu/capability',
      action: ACTIONS.feishuCapability,
      async handler({ body }) {
        const { capability, settings } = await feishu().capabilityState({ force: toBool(body.force) })
        return { capability, settings }
      },
    },
    {
      method: 'POST',
      path: '/feishu/settings',
      action: ACTIONS.feishuSettingsUpdate,
      async handler({ body }) {
        const settings = await feishu().updateSettings({ patch: body.patch || body })
        return { settings }
      },
    },
    {
      method: 'GET',
      path: '/feishu/grants',
      action: ACTIONS.feishuGrantList,
      async handler({ requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().listGrants({ project: context })
      },
    },
    {
      method: 'POST',
      path: '/feishu/grants',
      action: ACTIONS.feishuGrantUpdate,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().setGrant({
          project: context,
          input: body.input || '',
          bareTokenType: body.bareTokenType || '',
          docKey: body.docKey || '',
          level: body.level === 'write' ? 'write' : 'read',
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/grants/remove',
      action: ACTIONS.feishuGrantUpdate,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().removeGrant({ project: context, docKey: body.docKey || '' })
      },
    },
    {
      method: 'POST',
      path: '/feishu/inspect',
      action: ACTIONS.feishuInspect,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services, { required: false })
        const doc = await feishu().inspect({ input: body.input || '', bareTokenType: body.bareTokenType || '' })
        if (context.hasProject) await services.feishu.rememberDoc(context, doc)
        return { doc }
      },
    },
    {
      method: 'POST',
      path: '/feishu/search',
      action: ACTIONS.feishuSearch,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().search({
          project: context,
          query: body.query || '',
          pageSize: toNumber(body.pageSize, undefined),
          pageToken: body.pageToken || '',
          docTypes: body.docTypes || '',
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/read',
      action: ACTIONS.feishuDocRead,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().readDoc({
          project: context,
          input: body.input || '',
          bareTokenType: body.bareTokenType || '',
          docKey: body.docKey || '',
          scope: body.scope || 'full',
          detail: body.detail || '',
          format: body.format || 'xml',
          revisionId: toNumber(body.revisionId, 0),
          startBlockId: body.startBlockId || '',
          endBlockId: body.endBlockId || '',
          keyword: body.keyword || '',
          contextBefore: toNumber(body.contextBefore, undefined),
          contextAfter: toNumber(body.contextAfter, undefined),
          maxDepth: toNumber(body.maxDepth, undefined),
          confirm: toBool(body.confirm),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/read/confirm',
      action: ACTIONS.feishuDocConfirm,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().confirmRead({
          project: context,
          input: body.input || '',
          bareTokenType: body.bareTokenType || '',
          docKey: body.docKey || '',
        })
      },
    },
    {
      method: 'GET',
      path: '/feishu/doc/history',
      action: ACTIONS.feishuDocHistory,
      async handler({ query, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().docHistory({
          project: context,
          input: query.get('input') || '',
          bareTokenType: query.get('bareTokenType') || '',
          docKey: query.get('docKey') || '',
          pageSize: toNumber(query.get('pageSize'), undefined),
          pageToken: query.get('pageToken') || '',
          confirm: toBool(query.get('confirm')),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/doc/history',
      action: ACTIONS.feishuDocHistory,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().docHistory({
          project: context,
          input: body.input || '',
          bareTokenType: body.bareTokenType || '',
          docKey: body.docKey || '',
          pageSize: toNumber(body.pageSize, undefined),
          pageToken: body.pageToken || '',
          confirm: toBool(body.confirm),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/write',
      action: ACTIONS.feishuDocWrite,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().writeDoc({
          project: context,
          input: body.input || '',
          bareTokenType: body.bareTokenType || '',
          docKey: body.docKey || '',
          command: body.command || '',
          content: typeof body.content === 'string' ? body.content : '',
          pattern: body.pattern || '',
          blockId: body.blockId || '',
          startBlockId: body.startBlockId || '',
          endBlockId: body.endBlockId || '',
          srcBlockIds: Array.isArray(body.srcBlockIds) ? body.srcBlockIds : [],
          format: body.format || 'xml',
          expectedRevisionId: toNumber(body.expectedRevisionId, 0),
          referenceMap: body.referenceMap || '',
          dryRun: toBool(body.dryRun),
          confirm: toBool(body.confirm),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/doc/revert',
      action: ACTIONS.feishuDocRevert,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().revertDoc({ project: context, rollbackId: body.rollbackId || '', confirm: toBool(body.confirm) })
      },
    },
    {
      method: 'POST',
      path: '/feishu/base/tables',
      action: ACTIONS.feishuBaseTables,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().baseTables({ project: context, input: body.input || '', bareTokenType: body.bareTokenType || '', docKey: body.docKey || '', confirm: toBool(body.confirm) })
      },
    },
    {
      method: 'POST',
      path: '/feishu/base/fields',
      action: ACTIONS.feishuBaseFields,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().baseFields({ project: context, input: body.input || '', docKey: body.docKey || '', tableId: body.tableId || '', confirm: toBool(body.confirm) })
      },
    },
    {
      method: 'POST',
      path: '/feishu/base/views',
      action: ACTIONS.feishuBaseViews,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().baseViews({
          project: context,
          input: body.input || '',
          docKey: body.docKey || '',
          tableId: body.tableId || '',
          limit: toNumber(body.limit, 100),
          offset: toNumber(body.offset, 0),
          confirm: toBool(body.confirm),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/base/records',
      action: ACTIONS.feishuBaseRecords,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().baseRecords({
          project: context,
          input: body.input || '',
          docKey: body.docKey || '',
          tableId: body.tableId || '',
          viewId: body.viewId || '',
          filter: body.filter,
          sort: body.sort,
          fieldNames: Array.isArray(body.fieldNames) ? body.fieldNames : undefined,
          offset: toNumber(body.offset, 0),
          limit: toNumber(body.limit, undefined),
          inlineLimit: toNumber(body.inlineLimit, undefined),
          confirm: toBool(body.confirm),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/base/write',
      action: ACTIONS.feishuBaseRecordWrite,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().writeBase({
          project: context,
          input: body.input || '',
          bareTokenType: body.bareTokenType || '',
          docKey: body.docKey || '',
          tableId: body.tableId || '',
          operation: body.operation || '',
          records: body.records,
          updates: body.updates,
          recordIds: body.recordIds,
          field: body.field,
          fieldId: body.fieldId || '',
          confirm: toBool(body.confirm),
        })
      },
    },
    {
      method: 'POST',
      path: '/feishu/base/rollback',
      action: ACTIONS.feishuBaseRollback,
      async handler({ body, requestContext }) {
        const context = projectContext(requestContext, services)
        return feishu().rollbackBase({ project: context, rollbackId: body.rollbackId || '', confirm: toBool(body.confirm) })
      },
    },
    {
      method: 'GET',
      path: '/feishu/audit',
      action: ACTIONS.feishuCapability,
      async handler({ query }) {
        const limit = toNumber(query.get('limit'), 30)
        return { entries: services.audit.readRecent?.({ limit, prefix: 'feishu.' }) ?? [] }
      },
    },
  ]
}