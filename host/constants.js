/**
 * Shared constants for the dsh-project-db host plugin.
 * Keep HTTP prefixes, tool names and limits in one place so the client,
 * the tools and the docs cannot drift apart.
 */

/** HTTP route prefix used by the panel and by the host tools. */
export const API_PREFIX = '/api/dsh-project-db/v1'

/** Client panel id shared by the sidebar entry and the main slot. */
export const PANEL_ID = 'dsh-project-db'

/** Engines supported by the first release. */
export const ENGINES = Object.freeze(['mysql', 'postgres'])

export const ENGINE_LABELS = Object.freeze({
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
})

export const TLS_MODES = Object.freeze(['disable', 'require', 'verify-ca', 'verify-full'])

export const DEFAULT_PORTS = Object.freeze({ mysql: 3306, postgres: 5432 })

/**
 * Hard limits. These are enforced on the host side; the client only mirrors
 * them for labels. Do not rely on client-side checks for safety.
 */
export const LIMITS = Object.freeze({
  previewRows: 50,
  maxResultRows: 2000,
  maxResultBytes: 4 * 1024 * 1024,
  maxStatements: 20,
  maxSqlBytes: 128 * 1024,
  queryTimeoutMs: 30_000,
  connectTimeoutMs: 10_000,
  maxHttpBodyBytes: 1024 * 1024,
  maxExportRows: 2000,
  maxTables: 2000,
  maxHistoryEntries: 50,
  maxAuditBytes: 5 * 1024 * 1024,
  maxImportEntries: 500,
  /**
   * Structural snapshot (database analysis document) written into the project.
   * There is no user-facing table cap: the whole schema is described and
   * rendered. analysisMaxTables is only a defensive ceiling for pathological
   * schemas (2000 = the generic maxTables bound), and analysisMaxFileBytes
   * bounds the single Markdown file.
   */
  analysisMaxTables: 2000,
  analysisMaxFileBytes: 16 * 1024 * 1024,
  /** Folder picker: entries returned per directory listing. */
  analysisFolderEntries: 300,
  /** Deep-dive document written by the agent that the panel opens (second Markdown file). */
  analysisDocMaxFileBytes: 4 * 1024 * 1024,
  gitMaxConcurrent: 2,
  gitLogTailLines: 80,
  /** Feishu document bridge (lark-cli subprocess). */
  feishuCommandTimeoutMs: 30_000,
  feishuLongTimeoutMs: 90_000,
  feishuMaxOutputBytes: 8 * 1024 * 1024,
  feishuDocContentMaxChars: 400_000,
  feishuSearchQueryMax: 30,
  feishuSearchPageSize: 20,
  feishuSearchDefaultPageSize: 15,
  feishuRecordInlineMax: 200,
  feishuRecordPageMax: 2000,
  feishuBatchWriteMax: 200,
  feishuSnapshotMaxRecords: 5000,
  feishuArtifactMaxBytes: 32 * 1024 * 1024,
  feishuRollbackHistory: 50,
  feishuAuditListMax: 100,
  feishuRecentDocsMax: 30,
  feishuCapabilityCacheMs: 60 * 1000,
  /** Code-analysis pipeline (code folder + requirement -> analysis documents). */
  codeAnalysisBrowseEntries: 300,
  codeAnalysisMaxManifestBytes: 2 * 1024 * 1024,
  codeAnalysisMaxReadBytes: 8 * 1024 * 1024,
  codeAnalysisMaxRequirementBytes: 20 * 1024 * 1024,
  codeAnalysisMaxSubfunctions: 300,
  codeAnalysisMaxSteps: 20,
  codeAnalysisPromptMaxBytes: 64 * 1024,
  codeAnalysisScanMaxFiles: 50_000,
  codeAnalysisScanMaxMs: 1_500,
  codeAnalysisScanMaxDepth: 24,
  codeAnalysisSessionStaleMs: 30 * 60 * 1000,
  codeAnalysisStructureStaleMs: 15 * 60 * 1000,
  codeAnalysisTasksMax: 100,
  codeAnalysisTaskListMax: 10,
  codeAnalysisGitTimeoutMs: 2_000,
  codeAnalysisGitMaxBytes: 4_096,
  codeReadMaxBytes: 64 * 1024,
  codeReadHardMaxBytes: 256 * 1024,
})

export const ACTIONS = Object.freeze({
  connectionCreate: 'connection.create',
  connectionUpdate: 'connection.update',
  connectionDelete: 'connection.delete',
  connectionTest: 'connection.test',
  connectionBatchTest: 'connection.batchTest',
  connectionsExport: 'connection.export',
  connectionsImport: 'connection.import',
  grantCreate: 'grant.create',
  grantRevoke: 'grant.revoke',
  metadataList: 'metadata.list',
  previewRows: 'preview.rows',
  queryReadonly: 'query.readonly',
  resultExport: 'result.export',
  analysisSnapshot: 'analysis.snapshot',
  analysisFolders: 'analysis.folders',
  analysisPrepare: 'analysis.prepare',
  analysisCheck: 'analysis.check',
  analysisDocWrite: 'analysis.doc.write',
  gitCheck: 'git.check',
  gitCloneStart: 'git.clone.start',
  gitCloneCancel: 'git.clone.cancel',
  feishuCapability: 'feishu.capability.check',
  feishuInspect: 'feishu.doc.inspect',
  feishuSearch: 'feishu.doc.search',
  feishuDocRead: 'feishu.doc.read',
  feishuDocConfirm: 'feishu.doc.read_confirm',
  feishuDocHistory: 'feishu.doc.history',
  feishuDocWrite: 'feishu.doc.write',
  feishuDocRevert: 'feishu.doc.revert',
  feishuBaseTables: 'feishu.base.tables',
  feishuBaseFields: 'feishu.base.fields',
  feishuBaseViews: 'feishu.base.views',
  feishuBaseRecords: 'feishu.base.records',
  feishuBaseRecordWrite: 'feishu.base.record.write',
  feishuBaseFieldWrite: 'feishu.base.field.write',
  feishuBaseRollback: 'feishu.base.rollback',
  feishuGrantList: 'feishu.grant.list',
  feishuGrantUpdate: 'feishu.grant.update',
  feishuSettingsUpdate: 'feishu.settings.update',
  codeAnalysisInspect: 'codeAnalysis.inspect',
  codeAnalysisPrepare: 'codeAnalysis.prepare',
  codeAnalysisState: 'codeAnalysis.state',
  codeAnalysisModulePrompt: 'codeAnalysis.modulePrompt',
  codeAnalysisSession: 'codeAnalysis.session',
  codeRead: 'codeAnalysis.read',
  assistantOpen: 'assistant.open',
  assistantClose: 'assistant.close',
})

/** Name of the export envelope format written by this plugin. */
export const EXPORT_FORMAT = 'dsh-project-db.connections'

export const IMPORT_SKIP_REASONS = Object.freeze({
  duplicateId: 'duplicate-id',
  duplicateConnection: 'duplicate-connection',
  unsupportedEngine: 'unsupported-engine',
})