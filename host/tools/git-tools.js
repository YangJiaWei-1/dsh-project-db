/**
 * Git tools: capability check and asynchronous clone start.
 * Clone progress and cancellation stay in the panel; the tool returns a task id.
 */

import { ACTIONS } from '../constants.js'
import { GIT_TOOL_DEFINITIONS, TOOL_NAMES, TOOL_OUTPUT } from './definitions.js'
import { auditToolFailure, createToolResult, sessionIdOf } from './result.js'

// Git answers are small (a capability probe or a task id), so nothing is clipped.
const { ok, fail } = createToolResult({ limit: 0 })

function gitContext(services, exec) {
  const sessionId = sessionIdOf(exec)
  const context = services.resolver.resolve(sessionId)
  return {
    ...context,
    projectKey: context.projectKey || (sessionId ? `session:${sessionId}` : ''),
    projectPath: context.projectPath,
  }
}

export function registerGitTools(ctx, services) {
  const handlers = {
    [TOOL_NAMES.gitCheck]: async () => {
      try {
        const state = await services.gitCapability.check({ force: true })
        return ok({ git: state })
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.gitClone]: async (args, exec) => {
      const context = gitContext(services, exec)
      let task
      try {
        task = await services.clone.start(
          { url: args.url, parentDir: args.parent_dir, repoName: args.repo_name, branch: args.branch },
          context,
        )
        return ok({
          task,
          note: '克隆在后台执行。请让用户在“代码拉取”面板查看进度或取消；完成后会显示最终路径。',
        })
      } catch (error) {
        auditToolFailure(services, error, {
          action: ACTIONS.gitCloneStart,
          project: context.projectPath,
          deniedOnly: false,
        })
        return fail(error)
      }
    },
  }

  for (const definition of GIT_TOOL_DEFINITIONS) {
    ctx.tools?.register({
      ...definition,
      output: TOOL_OUTPUT,
      execute: handlers[definition.name],
    })
  }
}