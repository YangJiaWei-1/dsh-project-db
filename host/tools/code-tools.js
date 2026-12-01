/**
 * Read-only code tools exposed to the model.
 *
 * They share the panel's code-analysis service, so path containment, symlink
 * refusal and size caps are identical to what the UI enforces. Nothing here
 * writes files or runs commands.
 */

import { CODE_TOOL_DEFINITIONS, TOOL_NAMES, TOOL_OUTPUT } from './definitions.js'
import { auditToolFailure, createToolResult, sessionIdOf } from './result.js'

const { ok, fail } = createToolResult({
  limit: 200_000,
  hint: '输出过大，已截断；请缩小路径范围',
})

function codeContext(services, exec) {
  const sessionId = sessionIdOf(exec)
  try {
    return services.resolver.require(sessionId)
  } catch (error) {
    auditToolFailure(services, error, { action: 'code.read', project: '' })
    throw error
  }
}

export function registerCodeTools(ctx, services) {
  const handlers = {
    [TOOL_NAMES.codeTree]: async (args, exec) => {
      try {
        const context = codeContext(services, exec)
        const result = await services.codeAnalysis.tree(
          { path: args.path, depth: args.depth, maxEntries: args.max_entries },
          context,
        )
        return ok({
          projectPath: context.projectPath,
          ...result,
          note: result.truncated ? '结果已截断，请缩小 path 或降低 depth。' : undefined,
        })
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.codeRead]: async (args, exec) => {
      try {
        const context = codeContext(services, exec)
        const result = await services.codeAnalysis.readFile(
          { path: args.path, maxBytes: args.max_bytes },
          context,
        )
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    },
  }

  for (const definition of CODE_TOOL_DEFINITIONS) {
    ctx.tools?.register({
      ...definition,
      output: TOOL_OUTPUT,
      execute: handlers[definition.name],
    })
  }
}
