/**
 * dsh-project-db · 客户端入口（单文件模块）
 *
 * 形态：window.__ModuleLoader__.load({ id, factory(require) })。
 * 内部按「app / state / api / components / database / git」分区；宿主侧只认 apply。
 * 前缀 .pdb-；所有颜色走 DSH 主题 token，深浅色主题自动适配。
 */
window.__ModuleLoader__.load({
  id: 'dsh-project-db',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PANEL_ID = 'dsh-project-db'
    const API = '/api/dsh-project-db/v1'
    const STYLE_ID = 'pdb-panel-styles'
    const TITLE = '项目数据库与代码'
    const MAX_TABS = 12

    // Set by apply() so deep components can reach optional host services
    // (directory picker) without threading ctx through every prop.
    let hostContext = null

    // Project picked in the panel header, carried on every request as
    // `x-dsh-project-path` (URL-encoded: Windows paths can be non-Latin1).
    // Empty string = follow the current session directory, the previous default.
    // The host re-validates it against the session dir + workspace registry, so
    // this value only ever *selects* among projects the user already owns.
    let apiProjectPath = ''

    function setApiProjectPath(value) {
      apiProjectPath = typeof value === 'string' ? value : ''
    }

    /* ============================== app: styles ============================== */

    const CSS = `
.pdb-root{
  /* 配色对齐 dsh-mcp-connector 的市场面板：浅灰底 + 白卡 + indigo 强调 */
  --pdb-brand:#5143ce;
  --pdb-brand-hover:#4338ca;
  --pdb-brand-soft:#eef2ff;
  --pdb-brand-line:#c7d2fe;
  --pdb-page:#f8f9fb;
  --pdb-card:#ffffff;
  --pdb-soft:#f3f4f6;
  --pdb-soft-2:#f9fafb;
  --pdb-line:#e5e7eb;
  --pdb-line-2:#d1d5db;
  --pdb-text:#111827;
  --pdb-text-2:#4b5563;
  --pdb-text-3:#6b7280;
  --pdb-ok:#166534;
  --pdb-ok-soft:#f0fdf4;
  --pdb-ok-line:#bbf7d0;
  --pdb-warn:#b45309;
  --pdb-warn-soft:#fffbeb;
  --pdb-warn-line:#fde68a;
  --pdb-err:#b91c1c;
  --pdb-err-soft:#fef2f2;
  --pdb-err-line:#fecaca;
  --pdb-radius:12px;
  --pdb-shadow-sm:0 1px 2px rgba(16,24,40,.05);
  --pdb-shadow:0 1px 3px rgba(16,24,40,.08),0 1px 2px rgba(16,24,40,.04);
  --pdb-shadow-lg:0 18px 44px rgba(16,24,40,.18),0 2px 8px rgba(16,24,40,.06);
  display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;overflow:hidden;
  background:var(--pdb-page);color:var(--pdb-text);font-size:13px;line-height:1.5;font-family:inherit;
  letter-spacing:.1px;
}
.pdb-root *{box-sizing:border-box}
.pdb-root button,.pdb-root input,.pdb-root select,.pdb-root textarea{font:inherit;color:inherit}

/* ---------- chrome ---------- */
.pdb-header{display:flex;align-items:center;gap:12px;padding:14px 18px 10px;background:var(--pdb-card);border-bottom:1px solid var(--pdb-line);flex-wrap:wrap}
.pdb-brand-ico{width:34px;height:34px;border-radius:10px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:#fff;
  background:linear-gradient(135deg,#6366f1,var(--pdb-brand) 58%,var(--pdb-brand-hover));box-shadow:0 3px 10px color-mix(in srgb,var(--pdb-brand) 38%,transparent)}
.pdb-brand-text{display:flex;flex-direction:column;gap:1px;min-width:0}
.pdb-title{font-size:16px;font-weight:650;letter-spacing:.1px;line-height:1.25}
.pdb-subtitle{font-size:11.5px;color:var(--pdb-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46vw}
.pdb-spacer{flex:1}
.pdb-project{display:inline-flex;align-items:center;gap:6px;max-width:min(560px,50vw);padding:3px 9px;border-radius:999px;background:var(--pdb-soft);color:var(--pdb-text-2);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pdb-project .dot{width:6px;height:6px;border-radius:50%;background:var(--pdb-ok);flex:none}
.pdb-project.off .dot{background:var(--pdb-warn)}
.pdb-project-pick{display:inline-flex;align-items:center;gap:7px;min-width:0;max-width:min(520px,44vw);padding:2px 6px 2px 10px;
  border:1px solid var(--pdb-line);border-radius:10px;background:var(--pdb-card);box-shadow:var(--pdb-shadow-sm)}
.pdb-project-dot{width:7px;height:7px;border-radius:50%;background:var(--pdb-ok);flex:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--pdb-ok) 16%,transparent)}
.pdb-project-dot.off{background:var(--pdb-warn);box-shadow:0 0 0 3px color-mix(in srgb,var(--pdb-warn) 16%,transparent)}
.pdb-project-select{max-width:min(470px,38vw);padding:2px 4px;border:0;background:transparent;box-shadow:none;color:var(--pdb-text-2);font-size:12px;text-overflow:ellipsis;cursor:pointer}
.pdb-project-select:focus{box-shadow:none;border:0}
.pdb-project-select:disabled{opacity:.6;cursor:not-allowed}
.pdb-project-select option{background:var(--pdb-card);color:var(--pdb-text)}
.pdb-tabbar{display:flex;align-items:center;gap:12px;padding:0 18px 12px;background:var(--pdb-card);border-bottom:1px solid var(--pdb-line);flex-wrap:wrap}
.pdb-tabs{display:inline-flex;gap:2px;padding:3px;border-radius:10px;background:var(--pdb-soft)}
.pdb-tab{border:0;background:transparent;padding:6px 14px;border-radius:8px;cursor:pointer;color:var(--pdb-text-2);font-size:12.5px;font-weight:500;line-height:1.4;transition:background .16s,color .16s,box-shadow .16s}
.pdb-tab:hover{color:var(--pdb-text)}
.pdb-tab.active{background:var(--pdb-card);color:var(--pdb-brand);font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.12)}
.pdb-tabbar-hint{font-size:11.5px;color:var(--pdb-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* ---------- layout ---------- */
.pdb-body{flex:1;min-height:0;display:flex;overflow:hidden;background:var(--pdb-page)}
.pdb-split{display:flex;flex:1;min-height:0;min-width:0;gap:12px;padding:12px}
.pdb-body>.pdb-split>.pdb-side{width:268px;flex:none;display:flex;flex-direction:column;min-height:0;background:var(--pdb-card);
  border:1px solid var(--pdb-line);border-radius:var(--pdb-radius);box-shadow:var(--pdb-shadow-sm);overflow:hidden}
.pdb-body>.pdb-split>.pdb-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--pdb-card);
  border:1px solid var(--pdb-line);border-radius:var(--pdb-radius);box-shadow:var(--pdb-shadow-sm);overflow:hidden}
.pdb-body>.pdb-pane{flex:1;min-height:0;min-width:0;margin:12px;display:flex;flex-direction:column;
  background:var(--pdb-card);border:1px solid var(--pdb-line);border-radius:var(--pdb-radius);box-shadow:var(--pdb-shadow-sm);overflow:hidden}
.pdb-body>.pdb-asst-keep{margin:12px;background:var(--pdb-card);border:1px solid var(--pdb-line);border-radius:var(--pdb-radius);
  box-shadow:var(--pdb-shadow-sm);overflow:hidden}
.pdb-side{display:flex;flex-direction:column;min-height:0;min-width:0}
.pdb-side-head{display:flex;align-items:center;gap:8px;padding:11px 13px;border-bottom:1px solid var(--pdb-line);flex:none}
.pdb-side-title{font-size:12px;font-weight:650;color:var(--pdb-text);letter-spacing:.2px;display:inline-flex;align-items:center;gap:6px}
.pdb-side-count{font-weight:500;color:var(--pdb-text-3);font-size:11.5px}
.pdb-side-actions{display:flex;gap:6px;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid var(--pdb-line);flex:none}
.pdb-side-list{flex:1;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px;min-height:0}
.pdb-side-foot{padding:9px 12px;border-top:1px solid var(--pdb-line);font-size:11px;color:var(--pdb-text-3);line-height:1.5;background:color-mix(in srgb,var(--pdb-soft) 55%,transparent)}
.pdb-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.pdb-main .pdb-split{padding:0;gap:0}
.pdb-main .pdb-split>.pdb-side{width:232px;flex:none;display:flex;flex-direction:column;min-height:0;background:transparent;border:0;border-right:1px solid var(--pdb-line);border-radius:0;box-shadow:none;overflow:visible}
.pdb-main .pdb-split>.pdb-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:transparent;border:0;border-radius:0;box-shadow:none;overflow:visible}
.pdb-toolbar{display:flex;align-items:center;gap:9px;padding:10px 14px;border-bottom:1px solid var(--pdb-line);flex-wrap:wrap;flex:none}
.pdb-toolbar>strong{font-size:13px;font-weight:650}
.pdb-limit-note{display:inline-flex;align-items:flex-start;gap:6px;order:3;flex:1 0 100%;margin-top:2px;
  white-space:normal;line-height:1.55;font-size:11px;color:var(--pdb-text-3)}
.pdb-limit-note::before{content:'';width:6px;height:6px;margin-top:6px;border-radius:50%;background:var(--pdb-warn);flex:none}
.pdb-toolbar-right{margin-left:auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap}

/* ---------- connection card ---------- */
.pdb-conn{display:flex;flex-direction:column;gap:4px;padding:10px 11px;border-radius:10px;cursor:pointer;border:1px solid var(--pdb-line);
  background:var(--pdb-card);position:relative;transition:border-color .16s,box-shadow .16s,background .16s}
.pdb-conn:hover{border-color:var(--pdb-line-2);box-shadow:var(--pdb-shadow-sm)}
.pdb-conn.active{border-color:var(--pdb-brand-line);background:var(--pdb-brand-soft);box-shadow:0 1px 3px color-mix(in srgb,var(--pdb-brand) 14%,transparent)}
.pdb-conn.active::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:3px;border-radius:0 3px 3px 0;background:var(--pdb-brand)}
.pdb-conn-top{display:flex;align-items:flex-start;gap:9px;min-width:0}
.pdb-conn-ico{width:27px;height:27px;border-radius:8px;flex:none;display:inline-flex;align-items:center;justify-content:center;
  font-size:11px;font-weight:700;letter-spacing:.2px;color:var(--pdb-brand);background:var(--pdb-soft);border:1px solid var(--pdb-line)}
.pdb-conn.active .pdb-conn-ico{background:var(--pdb-card);border-color:var(--pdb-brand-line)}
.pdb-conn-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.pdb-conn-line{display:flex;align-items:center;gap:6px;min-width:0}
.pdb-conn-name{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.pdb-conn-meta{font-size:11px;color:var(--pdb-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.pdb-conn-actions{display:flex;gap:4px;margin-top:4px;flex-wrap:wrap}

/* ---------- buttons / inputs ---------- */
.pdb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid var(--pdb-line-2);background:var(--pdb-card);
  color:var(--pdb-text);padding:5px 12px;border-radius:8px;cursor:pointer;white-space:nowrap;font-size:12px;font-weight:500;line-height:1.45;
  transition:background .15s,border-color .15s,box-shadow .15s,color .15s;box-shadow:var(--pdb-shadow-sm)}
.pdb-btn:hover:not(:disabled){background:var(--pdb-soft)}
.pdb-btn:active:not(:disabled){transform:translateY(.5px)}
.pdb-btn:focus-visible{outline:2px solid var(--pdb-brand-line);outline-offset:1px}
.pdb-btn:disabled{opacity:1;cursor:not-allowed;box-shadow:none;background:var(--pdb-soft);border-color:var(--pdb-line);color:var(--pdb-text-3)}
.pdb-btn.ghost:disabled{background:transparent;border-color:transparent;color:var(--pdb-text-3)}
.pdb-btn.primary:disabled{background:var(--pdb-soft);border-color:var(--pdb-line);color:var(--pdb-text-3)}
.pdb-btn.primary{background:var(--pdb-brand);border-color:transparent;color:#fff;box-shadow:0 1px 2px color-mix(in srgb,var(--pdb-brand) 42%,transparent)}
.pdb-btn.primary:hover:not(:disabled){background:var(--pdb-brand-hover);box-shadow:0 3px 10px color-mix(in srgb,var(--pdb-brand) 32%,transparent)}
.pdb-btn.ghost{background:transparent;border-color:transparent;color:var(--pdb-text-2);box-shadow:none}
.pdb-btn.ghost:hover:not(:disabled){background:var(--pdb-soft);color:var(--pdb-text)}
.pdb-btn.danger{color:var(--pdb-err);border-color:color-mix(in srgb,var(--pdb-err) 34%,transparent);background:color-mix(in srgb,var(--pdb-err) 6%,var(--pdb-card))}
.pdb-btn.danger:hover:not(:disabled){background:color-mix(in srgb,var(--pdb-err) 13%,transparent)}
.pdb-btn.sm{padding:3px 9px;font-size:11.5px;border-radius:7px}
.pdb-seg{display:inline-flex;gap:2px;padding:3px;border-radius:9px;background:var(--pdb-soft)}
.pdb-seg .pdb-btn{border:0;background:transparent;box-shadow:none;color:var(--pdb-text-2);padding:4px 11px;border-radius:7px}
.pdb-seg .pdb-btn:hover:not(:disabled){background:color-mix(in srgb,var(--pdb-card) 60%,transparent);color:var(--pdb-text)}
.pdb-seg .pdb-btn.primary{background:var(--pdb-card);color:var(--pdb-brand);box-shadow:var(--pdb-shadow-sm);font-weight:600}
.pdb-input,.pdb-select,.pdb-textarea{border:1px solid var(--pdb-line-2);background:var(--pdb-card);border-radius:8px;padding:5px 9px;outline:none;min-width:0;
  font-size:12px;color:var(--pdb-text);transition:border-color .15s,box-shadow .15s}
.pdb-input:hover,.pdb-select:hover,.pdb-textarea:hover{border-color:color-mix(in srgb,var(--pdb-text-3) 55%,transparent)}
.pdb-input:focus,.pdb-select:focus,.pdb-textarea:focus{border-color:var(--pdb-brand);box-shadow:0 0 0 3px var(--pdb-brand-soft)}
.pdb-input::placeholder,.pdb-textarea::placeholder{color:var(--pdb-text-3)}
.pdb-textarea{resize:vertical;min-height:64px;width:100%}
.pdb-inline{display:flex;align-items:center;gap:6px;flex-wrap:wrap}

/* ---------- badges / feedback ---------- */
.pdb-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;font-size:11px;line-height:1.6;
  border:1px solid transparent;white-space:nowrap;font-weight:500}
.pdb-badge.ok{color:var(--pdb-ok);background:color-mix(in srgb,var(--pdb-ok) 11%,transparent);border-color:color-mix(in srgb,var(--pdb-ok) 26%,transparent)}
.pdb-badge.warn{color:var(--pdb-warn);background:color-mix(in srgb,var(--pdb-warn) 12%,transparent);border-color:color-mix(in srgb,var(--pdb-warn) 28%,transparent)}
.pdb-badge.err{color:var(--pdb-err);background:color-mix(in srgb,var(--pdb-err) 11%,transparent);border-color:color-mix(in srgb,var(--pdb-err) 26%,transparent)}
.pdb-badge.muted{color:var(--pdb-text-2);background:var(--pdb-soft);border-color:var(--pdb-line)}
.pdb-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:40px 24px;color:var(--pdb-text-2);
  text-align:center;flex:1;min-height:180px}
.pdb-empty-ico{width:52px;height:52px;border-radius:14px;display:flex;align-items:center;justify-content:center;
  background:var(--pdb-brand-soft);color:var(--pdb-brand);border:1px solid var(--pdb-brand-line)}
.pdb-empty strong{color:var(--pdb-text);font-weight:600;font-size:14px}
.pdb-empty p{margin:0;max-width:440px;font-size:12px;line-height:1.6}
.pdb-error{margin:8px 12px;padding:9px 11px;border-radius:10px;border:1px solid color-mix(in srgb,var(--pdb-err) 32%,transparent);
  background:color-mix(in srgb,var(--pdb-err) 8%,transparent);color:var(--pdb-err);font-size:12px;white-space:pre-wrap;word-break:break-word;flex:none}
.pdb-grant-row{display:flex;align-items:center;gap:12px;padding:12px 14px;margin-bottom:8px;border:1px solid var(--pdb-line);
  border-radius:10px;background:var(--pdb-card);box-shadow:var(--pdb-shadow-sm)}
.pdb-grant-name{font-weight:650;font-size:12.5px;color:var(--pdb-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pdb-note{margin:6px 12px;padding:7px 10px;border-radius:8px;background:var(--pdb-soft);color:var(--pdb-text-2);font-size:11.5px;flex:none;white-space:pre-line}
.pdb-loading{display:inline-flex;align-items:center;gap:6px;color:var(--pdb-text-2);font-size:12px;padding:2px 4px}
.pdb-spin{width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,var(--pdb-text-3) 45%,transparent);border-top-color:var(--pdb-brand);animation:pdb-spin .8s linear infinite}
@keyframes pdb-spin{to{transform:rotate(360deg)}}
.pdb-hint{font-size:11.5px;color:var(--pdb-text-3);line-height:1.55}
.pdb-kbd{font-family:ui-monospace,monospace;font-size:10.5px;padding:1px 5px;border-radius:5px;border:1px solid var(--pdb-line-2);
  background:var(--pdb-card);color:var(--pdb-text-2);box-shadow:0 1px 0 var(--pdb-line)}
.pdb-toast{position:fixed;right:18px;bottom:18px;z-index:80;max-width:420px;padding:10px 14px;border-radius:10px;background:var(--pdb-card);
  border:1px solid var(--pdb-line);border-left:3px solid var(--pdb-brand);box-shadow:var(--pdb-shadow-lg);font-size:12px;white-space:pre-wrap;word-break:break-word;color:var(--pdb-text)}
.pdb-toast.err{border-left-color:var(--pdb-err);color:var(--pdb-err)}
.pdb-toast.ok{border-left-color:var(--pdb-ok)}
.pdb-warn{border:1px solid color-mix(in srgb,var(--pdb-warn) 34%,transparent);background:color-mix(in srgb,var(--pdb-warn) 9%,transparent);
  color:var(--pdb-warn);border-radius:10px;padding:8px 10px;font-size:11.5px}

/* ---------- panes / trees / tables ---------- */
.pdb-pane{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.pdb-scroll{flex:1;min-height:0;overflow:auto}
.pdb-tree{display:flex;flex-direction:column;gap:1px;padding:2px}
.pdb-tree-item{display:flex;align-items:center;gap:7px;padding:5px 8px;border-radius:7px;cursor:pointer;font-size:12px;
  color:var(--pdb-text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .14s,color .14s}
.pdb-tree-item:hover{background:var(--pdb-soft);color:var(--pdb-text)}
.pdb-tree-item.active{background:var(--pdb-brand-soft);color:var(--pdb-brand);font-weight:600}
.pdb-tree-item .ico{flex:none;opacity:.7;font-size:10px}
.pdb-tree-group{padding:8px 8px 2px;font-size:10.5px;text-transform:uppercase;letter-spacing:.6px;color:var(--pdb-text-3);font-weight:600}
.pdb-table-wrap{flex:1;min-height:0;overflow:auto;border-top:1px solid var(--pdb-line)}
table.pdb-table{border-collapse:separate;border-spacing:0;width:max-content;min-width:100%;font-size:12px;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
table.pdb-table th{position:sticky;top:0;z-index:1;background:var(--pdb-soft);text-align:left;padding:6px 10px;
  border-bottom:1px solid var(--pdb-line);font-weight:600;white-space:nowrap;cursor:pointer;user-select:none;color:var(--pdb-text-2);font-size:11.5px}
table.pdb-table th:hover{color:var(--pdb-text)}
table.pdb-table th .dir{opacity:.65;margin-left:4px;font-size:10px}
table.pdb-table td{padding:5px 10px;border-bottom:1px solid color-mix(in srgb,var(--pdb-line) 70%,transparent);max-width:360px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:top}
table.pdb-table tbody tr:hover td{background:var(--pdb-brand-soft)}
table.pdb-table td.null{color:var(--pdb-text-3);font-style:italic}
.pdb-row-num{position:sticky;left:0;background:var(--pdb-soft);color:var(--pdb-text-3);text-align:right;min-width:40px;font-size:11px}

/* ---------- query pane ---------- */
.pdb-qtabs{display:flex;align-items:center;gap:6px;padding:10px 14px 0;overflow-x:auto;flex:none}
.pdb-qtab{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--pdb-line);border-radius:8px;
  background:var(--pdb-card);color:var(--pdb-text-2);cursor:pointer;white-space:nowrap;font-size:12px;max-width:220px;transition:background .14s,border-color .14s,color .14s}
.pdb-qtab:hover{border-color:var(--pdb-line-2);color:var(--pdb-text)}
.pdb-qtab.active{background:var(--pdb-brand-soft);border-color:var(--pdb-brand-line);color:var(--pdb-brand);font-weight:600}
.pdb-qtab .x{border:0;background:transparent;cursor:pointer;color:inherit;opacity:.5;padding:0 2px;line-height:1;border-radius:4px}
.pdb-qtab .x:hover{opacity:1;background:color-mix(in srgb,var(--pdb-text-3) 18%,transparent)}
.pdb-editor-toolbar{display:flex;align-items:center;gap:6px;padding:8px 14px;flex-wrap:wrap;flex:none}
.pdb-editor{flex:0 0 auto;height:clamp(150px,26vh,230px);position:relative;display:flex;margin:0 14px;border:1px solid var(--pdb-line-2);border-radius:10px;
  overflow:hidden;background:var(--pdb-card);box-shadow:var(--pdb-shadow-sm)}
.pdb-root .pdb-editor-highlight,.pdb-root .pdb-editor-input{margin:0;padding:11px 13px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:12.5px;line-height:1.65;white-space:pre;tab-size:2;border:0;overflow:auto}
.pdb-root .pdb-editor-highlight{position:absolute;inset:0;pointer-events:none;color:var(--pdb-text);background:transparent}
.pdb-root .pdb-editor-input{position:relative;width:100%;height:100%;background:transparent;resize:none;outline:none;color:transparent;
  -webkit-text-fill-color:transparent;caret-color:var(--pdb-text)}
.pdb-root .pdb-editor-input::selection{background:color-mix(in srgb,var(--pdb-brand) 26%,transparent)}
.pdb-tok-keyword{color:var(--dsw-alias-syntax-keyword,#c026d3);font-weight:600}
.pdb-tok-string{color:var(--dsw-alias-syntax-string,#0f766e)}
.pdb-tok-number{color:var(--dsw-alias-syntax-number,#1d4ed8)}
.pdb-tok-comment{color:var(--pdb-text-3);font-style:italic}
.pdb-tok-function{color:var(--dsw-alias-syntax-function,#7c3aed)}
.pdb-tok-ident{color:var(--pdb-text)}
.pdb-tok-operator{color:var(--dsw-alias-syntax-operator,#b45309)}
.pdb-tok-semicolon{color:var(--pdb-text-2)}
.pdb-suggest{position:absolute;z-index:5;left:13px;bottom:10px;max-height:210px;overflow:auto;background:var(--pdb-card);
  border:1px solid var(--pdb-line);border-radius:10px;box-shadow:var(--pdb-shadow-lg);padding:4px;min-width:220px}
.pdb-suggest button{display:flex;align-items:center;gap:6px;width:100%;text-align:left;border:0;background:transparent;padding:4px 8px;
  border-radius:6px;cursor:pointer;font-family:ui-monospace,monospace;font-size:12px}
.pdb-suggest button:hover,.pdb-suggest button.active{background:var(--pdb-brand-soft);color:var(--pdb-brand)}
.pdb-suggest .kind{margin-left:auto;opacity:.55;font-size:10px}
.pdb-progress{height:5px;border-radius:999px;background:var(--pdb-soft);overflow:hidden;flex:1;min-width:80px}
.pdb-progress-bar{height:100%;background:var(--pdb-brand);transition:width .3s ease}

/* ---------- modal / form ---------- */
.pdb-modal-mask{position:fixed;inset:0;z-index:60;background:rgba(15,23,42,.42);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:24px}
.pdb-modal{width:min(680px,96vw);max-height:90vh;display:flex;flex-direction:column;background:var(--pdb-card);
  border:1px solid var(--pdb-line);border-radius:14px;box-shadow:var(--pdb-shadow-lg);overflow:hidden}
.pdb-modal-head{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid var(--pdb-line);font-weight:650;font-size:14px}
.pdb-modal-body{padding:16px;overflow:auto;display:flex;flex-direction:column;gap:12px}
.pdb-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--pdb-line);
  background:color-mix(in srgb,var(--pdb-soft) 60%,transparent)}
.pdb-field{display:flex;flex-direction:column;gap:4px}
.pdb-label{font-size:11.5px;color:var(--pdb-text-2);font-weight:500}
.pdb-label .req{color:var(--pdb-err);margin-left:2px}
.pdb-grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.pdb-grid3{display:grid;grid-template-columns:2fr 1fr 1fr;gap:12px}
.pdb-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;user-select:none}

/* ---------- git ---------- */
.pdb-git{display:flex;flex:1;min-height:0;overflow:hidden}
.pdb-git-form{width:min(520px,50%);min-width:330px;padding:18px;display:flex;flex-direction:column;gap:12px;border-right:1px solid var(--pdb-line);overflow:auto}
.pdb-git-side{flex:1;min-width:320px;display:flex;flex-direction:column;overflow:auto;padding:16px 18px;gap:12px}
.pdb-section-title{font-size:11.5px;font-weight:650;color:var(--pdb-text-2);letter-spacing:.4px;text-transform:uppercase;margin:2px 0}
.pdb-task{border:1px solid var(--pdb-line);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;background:var(--pdb-card);box-shadow:var(--pdb-shadow-sm)}
.pdb-task-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.pdb-task-url{font-family:ui-monospace,monospace;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--pdb-text-2);max-width:100%}
.pdb-path{font-family:ui-monospace,monospace;font-size:11.5px;word-break:break-all;background:var(--pdb-soft);padding:5px 9px;border-radius:7px;border:1px solid var(--pdb-line);color:var(--pdb-text-2)}
.pdb-picker{border:1px solid var(--pdb-line);border-radius:10px;background:var(--pdb-card);padding:10px;display:flex;flex-direction:column;gap:7px;box-shadow:var(--pdb-shadow-sm)}
.pdb-picker-crumbs{display:flex;align-items:center;gap:2px;flex-wrap:wrap;font-size:11.5px}
.pdb-crumb{padding:2px 6px;border-radius:6px;border:0;background:transparent;color:var(--pdb-text);font:inherit;cursor:pointer}
.pdb-crumb:hover{background:var(--pdb-soft)}
.pdb-crumb-sep{color:var(--pdb-text-3);font-size:10.5px}
.pdb-picker-list{display:flex;flex-direction:column;gap:1px;max-height:172px;overflow:auto}
.pdb-picker-row{display:flex;align-items:center;gap:7px;padding:5px 8px;border-radius:7px;cursor:pointer;font-size:12px;border:0;
  background:transparent;color:inherit;text-align:left;font:inherit;width:100%}
.pdb-picker-row:hover{background:var(--pdb-soft)}
.pdb-picker-row.is-selected{background:var(--pdb-brand-soft);color:var(--pdb-brand);font-weight:600}
.pdb-log{font-family:ui-monospace,monospace;font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-all;max-height:120px;
  overflow:auto;color:var(--pdb-text-2);background:var(--pdb-soft);border-radius:8px;padding:7px 9px}

/* ---------- feishu ---------- */
.pdb-feishu{display:flex;flex:1;min-height:0;min-width:0}
.pdb-body>.pdb-feishu{flex:1;min-height:0;min-width:0;margin:12px;background:var(--pdb-card);border:1px solid var(--pdb-line);
  border-radius:var(--pdb-radius);box-shadow:var(--pdb-shadow-sm);overflow:hidden}
.pdb-feishu-form{width:min(400px,46%);min-width:318px;display:flex;flex-direction:column;gap:10px;padding:16px;overflow:auto;border-right:1px solid var(--pdb-line)}
.pdb-feishu-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.pdb-feishu-card{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border:1px solid var(--pdb-line);border-radius:10px;background:var(--pdb-card);box-shadow:var(--pdb-shadow-sm)}
.pdb-feishu-preview{flex:1;min-height:120px;overflow:auto;margin:10px 14px 12px;padding:10px 12px;border:1px solid var(--pdb-line);
  border-radius:10px;background:var(--pdb-soft);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
.pdb-feishu-list{display:flex;flex-direction:column;gap:5px;max-height:260px;overflow:auto}
.pdb-feishu-row{display:flex;align-items:center;gap:7px;padding:6px 9px;border:1px solid var(--pdb-line);border-radius:8px;font-size:12px;background:var(--pdb-card)}
.pdb-feishu-row .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ---------- code analysis ---------- */
.pdb-ca{display:flex;flex:1;min-height:0;overflow:auto;flex-direction:column;gap:12px;padding:14px;background:transparent}
.pdb-ca-card{border:1px solid var(--pdb-line);border-radius:12px;padding:14px;background:var(--pdb-card);display:flex;flex-direction:column;gap:10px;box-shadow:var(--pdb-shadow-sm)}
.pdb-ca-inputs{display:grid;grid-template-columns:1fr 1fr;gap:12px;max-width:860px}
.pdb-ca-path{display:flex;gap:8px;align-items:center;border:1px solid var(--pdb-line-2);border-radius:8px;
  background:var(--pdb-card);padding:4px 5px 4px 10px;font-family:ui-monospace,monospace;font-size:11.5px;min-height:32px}
.pdb-ca-path .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--pdb-text-2)}
.pdb-ca-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding-top:2px}
.pdb-ca-summary{display:flex;gap:8px;flex-wrap:wrap;font-size:11.5px;color:var(--pdb-text-2)}
.pdb-ca-row{display:flex;gap:12px;align-items:flex-start;padding:10px 6px;border-top:1px solid var(--pdb-line)}
.pdb-ca-row:first-child{border-top:0}
.pdb-ca-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.pdb-ca-row-meta{display:flex;gap:8px;flex-wrap:wrap;font-size:11.5px;color:var(--pdb-text-2);word-break:break-all}
.pdb-ca-row-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center;justify-content:flex-end}
.pdb-ca-chips{display:flex;gap:6px;flex-wrap:wrap}
.pdb-ca-chip{border:1px solid var(--pdb-line);border-radius:999px;padding:4px 12px;font-size:11.5px;cursor:pointer;background:var(--pdb-card);color:var(--pdb-text-2);font:inherit;font-size:11.5px;transition:background .14s,border-color .14s,color .14s}
.pdb-ca-chip:hover{border-color:var(--pdb-line-2);color:var(--pdb-text)}
.pdb-ca-chip.active{background:var(--pdb-brand-soft);border-color:var(--pdb-brand-line);color:var(--pdb-brand);font-weight:600}
.pdb-ca-prompt{max-height:46vh;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,monospace;font-size:11.5px;
  line-height:1.6;background:var(--pdb-soft);padding:12px;border-radius:10px;border:1px solid var(--pdb-line);color:var(--pdb-text-2)}
.pdb-ca-warn{color:var(--pdb-warn);font-size:11.5px}
.pdb-ca-error{color:var(--pdb-err);font-size:11.5px;word-break:break-word}
.pdb-ca-empty{padding:26px;text-align:center;color:var(--pdb-text-3);font-size:12px}
.pdb-ca-dir{font-family:ui-monospace,monospace;font-size:11px;color:var(--pdb-text-3);word-break:break-all}
@media (max-width:760px){.pdb-ca-inputs{grid-template-columns:1fr}.pdb-ca-row{flex-direction:column}.pdb-ca-row-actions{width:100%;justify-content:flex-start}}

/* ---------- assistant ---------- */
.pdb-asst-keep{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0}
.pdb-asst{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow:hidden}
.pdb-asst-bar{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--pdb-line);flex-wrap:wrap;
  font-size:11.5px;color:var(--pdb-text-2);flex:none}
.pdb-asst-badge{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;background:var(--pdb-soft);font-size:11px;border:1px solid var(--pdb-line)}
.pdb-asst-badge .dot{width:6px;height:6px;border-radius:50%;background:var(--pdb-ok);flex:none}
.pdb-asst-badge.running .dot{background:var(--pdb-brand);animation:pdb-asst-pulse 1.1s ease-in-out infinite}
.pdb-asst-badge.readonly .dot{background:var(--pdb-ok)}
.pdb-asst-badge.unrestricted{color:var(--pdb-warn);border-color:color-mix(in srgb,var(--pdb-warn) 34%,transparent)}
.pdb-asst-badge.unrestricted .dot{background:var(--pdb-warn)}
@keyframes pdb-asst-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.pdb-asst-list{flex:1;min-height:0;overflow:auto;padding:18px 16px 8px;display:flex;flex-direction:column;gap:14px}
.pdb-asst-msg{display:flex;gap:10px;align-items:flex-start}
.pdb-asst-msg.user{flex-direction:row-reverse}
.pdb-asst-avatar{width:24px;height:24px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;
  background:var(--pdb-soft);color:var(--pdb-text-2);border:1px solid var(--pdb-line)}
.pdb-asst-msg.user .pdb-asst-avatar{background:var(--pdb-brand);color:#fff;border-color:transparent}
.pdb-asst-bubble{max-width:min(760px,86%);padding:10px 13px;border-radius:14px;background:var(--pdb-soft);white-space:pre-wrap;
  word-break:break-word;font-size:12.5px;line-height:1.65;border:1px solid var(--pdb-line)}
.pdb-asst-msg.user .pdb-asst-bubble{background:var(--pdb-brand-soft);border-color:var(--pdb-brand-line)}
.pdb-asst-bubble.pending{color:var(--pdb-text-3)}
.pdb-asst-think{margin-top:7px;font-size:11px;color:var(--pdb-text-3)}
.pdb-asst-think summary{cursor:pointer}
.pdb-asst-think div{margin-top:5px;white-space:pre-wrap;max-height:180px;overflow:auto;font-family:ui-monospace,monospace;font-size:11px;line-height:1.55}
.pdb-asst-tools{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.pdb-asst-tool{border:1px solid var(--pdb-line);border-radius:10px;background:var(--pdb-card);overflow:hidden}
.pdb-asst-tool-head{display:flex;align-items:center;gap:6px;padding:6px 9px;cursor:pointer;font-size:11.5px;color:var(--pdb-text-2)}
.pdb-asst-tool-head .name{font-family:ui-monospace,monospace;color:var(--pdb-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pdb-asst-tool-head .err{color:var(--pdb-err)}
.pdb-asst-tool-body{padding:0 9px 8px;display:flex;flex-direction:column;gap:5px}
.pdb-asst-code{margin:0;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-family:ui-monospace,monospace;
  font-size:11px;line-height:1.55;color:var(--pdb-text-2);background:var(--pdb-soft);border-radius:8px;padding:8px 10px}
.pdb-asst-empty{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px 24px;text-align:center;color:var(--pdb-text-2);font-size:12px}
.pdb-asst-hero{display:flex;flex-direction:column;align-items:center;gap:8px}
.pdb-asst-hero .title{font-size:15px;font-weight:650;color:var(--pdb-text)}
.pdb-asst-hero .sub{max-width:460px;line-height:1.6;color:var(--pdb-text-3);font-size:11.5px}
.pdb-asst-proj{font-family:ui-monospace,monospace;font-size:11px;color:var(--pdb-text-3);background:var(--pdb-soft);
  border:1px solid var(--pdb-line);border-radius:999px;padding:3px 12px;max-width:520px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pdb-asst-chips{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;max-width:640px}
.pdb-asst-hints{display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:520px;width:100%;
  margin:4px auto 0;color:var(--pdb-text-3);font-size:11.5px}
.pdb-asst-hints>div{text-align:left;margin-bottom:2px;align-self:flex-start}
.pdb-asst-hintline{align-self:flex-start;text-align:left;border-radius:999px;padding:4px 12px;color:var(--pdb-text-2)}
.pdb-asst-hints{align-items:flex-start}
.pdb-asst-chip{border:1px solid var(--pdb-line);background:var(--pdb-card);padding:6px 12px;margin:0;font:inherit;font-size:12px;line-height:1.5;
  cursor:pointer;color:var(--pdb-text-2);border-radius:999px;text-align:left;transition:border-color .14s,color .14s,background .14s}
.pdb-asst-chip:hover{border-color:var(--pdb-brand-line);color:var(--pdb-brand);background:var(--pdb-brand-soft)}
.pdb-asst-chip:disabled{opacity:.55;cursor:default}
.pdb-asst-hintline{display:block;max-width:560px}
.pdb-asst-stage{display:flex;flex-direction:column;align-items:center;gap:9px;padding:8px 0 2px}
.pdb-asst-stage .title{font-size:15px;font-weight:650;color:var(--pdb-text)}
.pdb-asst-hero .title{letter-spacing:.1px}
.pdb-asst-stage .sub{max-width:460px;line-height:1.6;font-size:11.5px;color:var(--pdb-text-3)}
.pdb-asst-composer{display:flex;gap:9px;align-items:flex-end;padding:12px 16px 14px;border-top:1px solid var(--pdb-line);flex:none}
.pdb-asst-input{flex:1;min-height:40px;max-height:150px;resize:vertical;border:1px solid var(--pdb-line-2);border-radius:10px;
  background:var(--pdb-card);padding:9px 11px;font-size:12.5px;line-height:1.55;outline:none;transition:border-color .15s,box-shadow .15s}
.pdb-asst-input:focus{border-color:var(--pdb-brand);box-shadow:0 0 0 3px var(--pdb-brand-soft)}
.pdb-asst-hint{padding:0 16px 12px;font-size:11px;color:var(--pdb-text-3)}
.pdb-asst-error{margin:0 16px 12px;border:1px solid color-mix(in srgb,var(--pdb-err) 32%,transparent);background:color-mix(in srgb,var(--pdb-err) 8%,transparent);
  color:var(--pdb-err);border-radius:10px;padding:8px 10px;font-size:11.5px;word-break:break-word}

/* ---------- scrollbars ---------- */
.pdb-scroll::-webkit-scrollbar,.pdb-side-list::-webkit-scrollbar,.pdb-table-wrap::-webkit-scrollbar,.pdb-log::-webkit-scrollbar,
.pdb-qtabs::-webkit-scrollbar,.pdb-feishu-form::-webkit-scrollbar,.pdb-ca::-webkit-scrollbar{width:10px;height:10px}
.pdb-scroll::-webkit-scrollbar-thumb,.pdb-side-list::-webkit-scrollbar-thumb,.pdb-table-wrap::-webkit-scrollbar-thumb,.pdb-log::-webkit-scrollbar-thumb,
.pdb-qtabs::-webkit-scrollbar-thumb,.pdb-feishu-form::-webkit-scrollbar-thumb,.pdb-ca::-webkit-scrollbar-thumb{
  background:color-mix(in srgb,var(--pdb-text-3) 42%,transparent);border-radius:999px;border:2px solid transparent;background-clip:padding-box}
.pdb-scroll::-webkit-scrollbar-thumb:hover,.pdb-side-list::-webkit-scrollbar-thumb:hover,.pdb-table-wrap::-webkit-scrollbar-thumb:hover{
  background:color-mix(in srgb,var(--pdb-text-3) 68%,transparent);background-clip:padding-box}
.pdb-scroll::-webkit-scrollbar-track,.pdb-side-list::-webkit-scrollbar-track,.pdb-table-wrap::-webkit-scrollbar-track,.pdb-log::-webkit-scrollbar-track,
.pdb-qtabs::-webkit-scrollbar-track,.pdb-feishu-form::-webkit-scrollbar-track,.pdb-ca::-webkit-scrollbar-track{background:transparent}
`

    function ensureStyles() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    /* ============================== api ============================== */

    class ApiError extends Error {
      constructor(error) {
        super((error && error.message) || '请求失败')
        this.name = 'ApiError'
        this.error = error || { message: '请求失败' }
      }
    }

    async function request(path, options = {}) {
      const { method = 'GET', body, sessionId, signal } = options
      const headers = {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (sessionId) headers['x-dsh-session-id'] = String(sessionId)
      if (apiProjectPath) headers['x-dsh-project-path'] = encodeURIComponent(apiProjectPath)
      const response = await fetch(`${API}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || !payload || payload.ok === false) {
        throw new ApiError(payload?.error || { message: `请求失败（HTTP ${response.status}）` })
      }
      return payload
    }

    function errorMessage(error) {
      if (!error) return '未知错误'
      if (error.error?.message) return error.error.message
      return error.message || String(error)
    }

    /* ============================== helpers ============================== */

    const ENGINE_LABELS = { mysql: 'MySQL', postgres: 'PostgreSQL' }
    const ENGINE_GLYPH = { mysql: 'MY', postgres: 'PG', mariadb: 'MA', sqlite: 'SL' }
    const TLS_OPTIONS = [
      ['disable', '关闭'],
      ['require', '要求 TLS（不校验证书）'],
      ['verify-ca', '校验 CA'],
      ['verify-full', '校验 CA 与主机名'],
    ]
    const SQL_KEYWORDS = new Set(
      (
        'select from where and or not in is null like ilike between exists join inner left right full outer cross on as ' +
        'group by order having limit offset union all distinct case when then else end insert into values update set delete ' +
        'with recursive returning show describe desc explain analyze table create alter drop truncate grant revoke begin ' +
        'commit rollback asc using natural over partition window fetch first next rows only for share nowait skip locked ' +
        'true false default cast interval current_timestamp current_date current_time'
      )
        .split(/\s+/)
        .map((keyword) => keyword.toUpperCase()),
    )
    const SQL_FUNCTIONS = new Set(
      (
        'count sum avg min max coalesce nullif greatest least now date_trunc extract substring trim upper lower length ' +
        'replace concat jsonb_agg json_agg jsonb_build_object json_build_object to_char to_date to_timestamp row_number ' +
        'rank dense_rank lag lead array_agg string_agg generate_series unnest date_part'
      )
        .split(/\s+/)
        .map((name) => name.toUpperCase()),
    )

    function cx(...values) {
      return values.filter(Boolean).join(' ')
    }

    function formatTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    function formatDuration(ms) {
      if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return ''
      const value = Number(ms)
      if (value < 1000) return `${Math.round(value)} ms`
      return `${(value / 1000).toFixed(value < 10000 ? 2 : 1)} s`
    }
    function connectionSubtitle(connection) {
      const address = `${connection.host}:${connection.port}`
      const db = connection.database ? `/${connection.database}` : ''
      return `${address}${db}`
    }

    async function copyText(text) {
      const value = String(text ?? '')
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(value)
          return true
        }
      } catch {
        // fall through
      }
      try {
        const area = document.createElement('textarea')
        area.value = value
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(area)
        return ok
      } catch {
        return false
      }
    }

    function downloadText(filename, text, contentType) {
      const blob = new Blob([text], { type: contentType || 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename || 'download.txt'
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }

    function cellText(value) {
      if (value === null || value === undefined) return 'NULL'
      if (typeof value === 'object') {
        try {
          return JSON.stringify(value)
        } catch {
          return String(value)
        }
      }
      return String(value)
    }

    /** Bitable cell values arrive as arrays/objects; flatten them for the grid. */
    function baseCellText(value) {
      if (value === null || value === undefined) return ''
      let text
      if (Array.isArray(value)) {
        text = value
          .map((item) => (item && typeof item === 'object' ? String(item.name || item.text || item.id || '') : String(item)))
          .filter(Boolean)
          .join('、')
      } else if (typeof value === 'object') {
        if (typeof value.text === 'string') text = value.text
        else if (typeof value.name === 'string') text = value.name
        else if (typeof value.link === 'string') text = value.link
        else if (Array.isArray(value.lng) || 'lng' in value) text = `${value.lng ?? ''},${value.lat ?? ''}`
        else {
          try {
            text = JSON.stringify(value)
          } catch {
            text = String(value)
          }
        }
      } else {
        text = String(value)
      }
      text = text.replace(/\s+/g, ' ').trim()
      return text.length > 160 ? `${text.slice(0, 160)}…` : text
    }

    function tsvFrom(columns, rows) {
      const header = columns.map((column) => column.name || column).join('\t')
      const lines = rows.map((row) =>
        row.map((cell) => cellText(cell).replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t'),
      )
      return [header, ...lines].join('\n')
    }

    function sortRows(rows, columnIndex, direction) {
      const factor = direction === 'desc' ? -1 : 1
      return rows.slice().sort((left, right) => {
        const a = left[columnIndex]
        const b = right[columnIndex]
        if (a === b) return 0
        if (a === null || a === undefined) return 1
        if (b === null || b === undefined) return -1
        const na = Number(a)
        const nb = Number(b)
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return (na - nb) * factor
        return String(a).localeCompare(String(b), 'zh-CN') * factor
      })
    }

    function tokenizeSql(sql) {
      const tokens = []
      const source = String(sql || '')
      let index = 0
      const push = (type, text) => tokens.push({ type, text })
      while (index < source.length) {
        const char = source[index]
        if (/\s/.test(char)) {
          let end = index + 1
          while (end < source.length && /\s/.test(source[end])) end += 1
          push('ws', source.slice(index, end))
          index = end
          continue
        }
        if (char === '-' && source[index + 1] === '-') {
          let end = source.indexOf('\n', index)
          if (end < 0) end = source.length
          push('comment', source.slice(index, end))
          index = end
          continue
        }
        if (char === '#') {
          let end = source.indexOf('\n', index)
          if (end < 0) end = source.length
          push('comment', source.slice(index, end))
          index = end
          continue
        }
        if (char === '/' && source[index + 1] === '*') {
          let end = source.indexOf('*/', index + 2)
          end = end < 0 ? source.length : end + 2
          push('comment', source.slice(index, end))
          index = end
          continue
        }
        if (char === "'" || char === '"' || char === '`') {
          let end = index + 1
          while (end < source.length) {
            if (source[end] === char) {
              if (source[end + 1] === char) {
                end += 2
                continue
              }
              end += 1
              break
            }
            if (source[end] === '\\' && char !== '`') {
              end += 2
              continue
            }
            end += 1
          }
          push('string', source.slice(index, end))
          index = end
          continue
        }
        if (/[0-9]/.test(char)) {
          let end = index + 1
          while (end < source.length && /[0-9a-fA-FxX._]/.test(source[end])) end += 1
          push('number', source.slice(index, end))
          index = end
          continue
        }
        if (/[A-Za-z_$@\u4e00-\u9fa5]/.test(char)) {
          let end = index + 1
          while (end < source.length && /[A-Za-z0-9_$@\u4e00-\u9fa5]/.test(source[end])) end += 1
          const word = source.slice(index, end)
          const upper = word.toUpperCase()
          if (SQL_KEYWORDS.has(upper)) push('keyword', word)
          else if (SQL_FUNCTIONS.has(upper) && source[end] === '(') push('function', word)
          else push('ident', word)
          index = end
          continue
        }
        if ('+-*/%=<>!|&^~'.includes(char)) {
          push('operator', char)
          index += 1
          continue
        }
        if (char === ';') {
          push('semicolon', char)
          index += 1
          continue
        }
        push('ident', char)
        index += 1
      }
      return tokens
    }

    const CLAUSE_BREAKS = new Set([
      'SELECT',
      'FROM',
      'WHERE',
      'GROUP BY',
      'ORDER BY',
      'HAVING',
      'LIMIT',
      'OFFSET',
      'UNION',
      'UNION ALL',
      'INSERT INTO',
      'VALUES',
      'UPDATE',
      'SET',
      'DELETE FROM',
      'RETURNING',
      'WITH',
      'JOIN',
      'LEFT JOIN',
      'RIGHT JOIN',
      'INNER JOIN',
      'FULL JOIN',
      'CROSS JOIN',
      'ON',
    ])

    function formatSql(sql) {
      const tokens = tokenizeSql(sql)
      const parts = []
      let depth = 0
      let pendingNewline = false
      let previousWord = ''
      for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i]
        if (token.type === 'ws') continue
        if (token.type === 'comment') {
          parts.push(parts.length ? `\n${'  '.repeat(depth)}${token.text.trim()}` : token.text.trim())
          pendingNewline = true
          continue
        }
        const upper = token.text.toUpperCase().replace(/\s+/g, ' ')
        const text = token.type === 'keyword' ? upper : token.text
        if (token.text === '(') {
          depth += 1
          parts.push('(')
          previousWord = ''
          continue
        }
        if (token.text === ')') {
          depth = Math.max(0, depth - 1)
          parts.push(')')
          previousWord = ''
          continue
        }
        if (token.text === ',') {
          parts.push(',')
          if (depth === 0) pendingNewline = true
          previousWord = ''
          continue
        }
        let breakBefore = false
        if (token.type === 'keyword' && depth === 0) {
          if (CLAUSE_BREAKS.has(upper)) breakBefore = true
          if (upper === 'JOIN' || upper.endsWith(' JOIN')) breakBefore = true
        }
        if (breakBefore && parts.length && previousWord !== '(') {
          parts.push(`\n${'  '.repeat(depth)}`)
        } else if (pendingNewline && parts.length) {
          parts.push(`\n${'  '.repeat(depth + 1)}`)
        } else if (parts.length && !parts[parts.length - 1].endsWith('(') && !parts[parts.length - 1].endsWith('\n') && !parts[parts.length - 1].endsWith('  ')) {
          parts.push(' ')
        }
        parts.push(text)
        pendingNewline = false
        previousWord = token.text
      }
      return parts
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }

    function currentWordAt(value, caret) {
      const before = value.slice(0, caret)
      const match = before.match(/[A-Za-z0-9_$@.]+$/)
      return match ? match[0] : ''
    }

    /* ============================== components: primitives ============================== */

    // 面板里的品牌图标：数据库圆柱。描边用 currentColor，跟随品牌色块反白。
    function DbGlyph({ size = 18 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': 1.7,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': 'true',
        },
        h('ellipse', { cx: 12, cy: 5.6, rx: 7.4, ry: 2.9 }),
        h('path', { d: 'M4.6 5.6v6.1c0 1.6 3.3 2.9 7.4 2.9s7.4-1.3 7.4-2.9V5.6' }),
        h('path', { d: 'M4.6 11.7v6.1c0 1.6 3.3 2.9 7.4 2.9s7.4-1.3 7.4-2.9v-6.1' }),
      )
    }

    // 助手面板的空态图标：对话 + 星火。
    function AssistGlyph({ size = 24 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': 1.7,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M11 2.8l1.55 4.25L16.8 8.6l-4.25 1.55L11 14.4 9.45 10.15 5.2 8.6l4.25-1.55z' }),
        h('path', { d: 'M18.4 14.6l.75 2.05 2.05.75-2.05.75-.75 2.05-.75-2.05-2.05-.75 2.05-.75z' }),
      )
    }

    function Button({ children, variant, small, ...rest }) {
      return h(
        'button',
        {
          type: 'button',
          className: cx('pdb-btn', variant, small && 'sm'),
          ...rest,
        },
        children,
      )
    }

    function Badge({ tone, children, title }) {
      return h('span', { className: cx('pdb-badge', tone || 'muted'), title }, children)
    }

    function Spinner({ label }) {
      return h('span', { className: 'pdb-loading' }, h('span', { className: 'pdb-spin' }), label || '加载中…')
    }

    function Empty({ title, children, icon }) {
      return h(
        'div',
        { className: 'pdb-empty' },
        h('span', { className: 'pdb-empty-ico', 'aria-hidden': 'true' }, icon || h(DbGlyph, { size: 24 })),
        h('strong', null, title),
        children ? h('p', null, children) : null,
      )
    }

    function Field({ label, required, hint, children }) {
      return h(
        'label',
        { className: 'pdb-field' },
        h('span', { className: 'pdb-label' }, label, required ? h('span', { className: 'req' }, '*') : null),
        children,
        hint ? h('span', { className: 'pdb-hint' }, hint) : null,
      )
    }

    function Modal({ title, children, footer, onClose, width }) {
      useEffect(() => {
        const handler = (event) => {
          if (event.key === 'Escape') onClose?.()
        }
        window.addEventListener('keydown', handler)
        return () => window.removeEventListener('keydown', handler)
      }, [onClose])
      return h(
        'div',
        {
          className: 'pdb-modal-mask',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onClose?.()
          },
        },
        h(
          'div',
          { className: 'pdb-modal', style: width ? { width: `min(${width}px, 96vw)` } : undefined },
          h(
            'div',
            { className: 'pdb-modal-head' },
            h('span', { style: { flex: 1 } }, title),
            h(Button, { variant: 'ghost', small: true, onClick: onClose, 'aria-label': '关闭' }, '✕'),
          ),
          h('div', { className: 'pdb-modal-body' }, children),
          footer ? h('div', { className: 'pdb-modal-foot' }, footer) : null,
        ),
      )
    }

    /* ============================== SQL editor ============================== */

    function SqlEditor({ value, onChange, engine, onRun, completions, onSelectionChange, placeholder }) {
      const inputRef = useRef(null)
      const preRef = useRef(null)
      const selectionRef = useRef(null)
      const [suggestOpen, setSuggestOpen] = useState(false)
      const [suggestIndex, setSuggestIndex] = useState(0)
      const [word, setWord] = useState('')

      const reportSelection = useCallback(() => {
        const input = inputRef.current
        if (!input || !onSelectionChange) return
        const start = input.selectionStart ?? 0
        const end = input.selectionEnd ?? start
        const text = start !== end ? value.slice(start, end) : ''
        const previous = selectionRef.current
        if (previous && previous.start === start && previous.end === end) return
        selectionRef.current = { text, start, end }
        onSelectionChange({ text, start, end })
      }, [onSelectionChange, value])

      const tokens = useMemo(() => tokenizeSql(value), [value])
      const filtered = useMemo(() => {
        const list = completions || []
        const prefix = word.toLowerCase()
        const seen = new Set()
        return list
          .filter((item) => {
            const key = `${item.kind}:${item.label}`
            if (seen.has(key)) return false
            seen.add(key)
            if (!prefix) return true
            return String(item.label).toLowerCase().startsWith(prefix)
          })
          .slice(0, 30)
      }, [completions, word])

      const syncScroll = useCallback(() => {
        if (!preRef.current || !inputRef.current) return
        preRef.current.scrollTop = inputRef.current.scrollTop
        preRef.current.scrollLeft = inputRef.current.scrollLeft
      }, [])

      const applySuggestion = useCallback(
        (item) => {
          const input = inputRef.current
          if (!input || !item) return
          const caret = input.selectionStart ?? value.length
          const before = value.slice(0, caret)
          const after = value.slice(caret)
          const match = before.match(/[A-Za-z0-9_$@.]+$/)
          const start = match ? caret - match[0].length : caret
          const next = `${value.slice(0, start)}${item.insert || item.label}${after}`
          onChange(next)
          setSuggestOpen(false)
          requestAnimationFrame(() => {
            const position = start + String(item.insert || item.label).length
            input.focus()
            input.setSelectionRange(position, position)
            syncScroll()
          })
        },
        [onChange, syncScroll, value],
      )

      const handleKeyDown = (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault()
          setSuggestOpen(false)
          onRun?.()
          return
        }
        if ((event.ctrlKey || event.metaKey) && event.code === 'Space') {
          event.preventDefault()
          const input = event.currentTarget
          setWord(currentWordAt(value, input.selectionStart ?? 0))
          setSuggestIndex(0)
          setSuggestOpen(true)
          return
        }
        if (event.key === 'Tab' && event.shiftKey) {
          event.preventDefault()
          const input = event.currentTarget
          const start = input.selectionStart ?? 0
          const end = input.selectionEnd ?? 0
          onChange(`${value.slice(0, start)}  ${value.slice(end)}`)
          requestAnimationFrame(() => input.setSelectionRange(start + 2, start + 2))
          return
        }
        if (!suggestOpen) return
        if (event.key === 'Escape') {
          event.preventDefault()
          setSuggestOpen(false)
          return
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setSuggestIndex((index) => Math.min(filtered.length - 1, index + 1))
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setSuggestIndex((index) => Math.max(0, index - 1))
          return
        }
        if (event.key === 'Enter' && filtered.length && !event.ctrlKey && !event.metaKey) {
          event.preventDefault()
          applySuggestion(filtered[suggestIndex])
        }
      }

      return h(
        'div',
        { className: 'pdb-editor' },
        h(
          'pre',
          { ref: preRef, className: 'pdb-editor-highlight', 'aria-hidden': 'true' },
          tokens.map((token, index) => h('span', { key: index, className: `pdb-tok-${token.type}` }, token.text)),
        ),
        h('textarea', {
          ref: inputRef,
          className: 'pdb-editor-input',
          value,
          placeholder: placeholder || '在这里编写只读 SQL…',
          spellCheck: false,
          onChange: (event) => {
            onChange(event.target.value)
            if (suggestOpen) {
              const input = event.currentTarget
              setWord(currentWordAt(event.target.value, input.selectionStart ?? 0))
            }
          },
          onScroll: syncScroll,
          onKeyDown: handleKeyDown,
          onKeyUp: reportSelection,
          onMouseUp: reportSelection,
          onSelect: reportSelection,
          onClick: () => setSuggestOpen(false),
          onBlur: () => setTimeout(() => setSuggestOpen(false), 120),
        }),
        suggestOpen && filtered.length
          ? h(
              'div',
              { className: 'pdb-suggest', onMouseDown: (event) => event.preventDefault() },
              filtered.map((item, index) =>
                h(
                  'button',
                  {
                    key: `${item.kind}:${item.label}`,
                    type: 'button',
                    className: index === suggestIndex ? 'active' : undefined,
                    onClick: () => applySuggestion(item),
                  },
                  h('span', null, item.label),
                  h('span', { className: 'kind' }, item.kind),
                ),
              ),
            )
          : null,
      )
    }

    /* ============================== toast ============================== */

    function useToast() {
      const [toast, setToast] = useState(null)
      const timer = useRef(null)
      const notify = useCallback((message, tone) => {
        if (timer.current) clearTimeout(timer.current)
        setToast({ message: String(message ?? ''), tone: tone || 'info' })
        timer.current = setTimeout(() => setToast(null), tone === 'err' ? 7000 : 3200)
      }, [])
      useEffect(() => () => timer.current && clearTimeout(timer.current), [])
      return [toast, notify]
    }

    /* ============================== shell: session resolution ============================== */

    // 「main」槽是全局面板：宿主不会给它 props.sessionId，而且任何 DSH 版本的会话列表
    // 快照都没有 current 字段。因此这里自行解析「主视图当前持有的会话」——与
    // dsh-mcp-connector 用 retainedBy.mainView 找当前会话的做法一致，解析结果仍通过
    // x-dsh-session-id 回传，宿主侧只信 ctx.sessions.get(id).header.cwd，安全模型不变。
    function clientSessionsService(ctx = hostContext) {
      if (!ctx) return null
      try {
        const viaGet = typeof ctx.get === 'function' ? ctx.get('sessions') : null
        if (viaGet) return viaGet
      } catch {
        // 服务尚未就绪：退回到上下文直挂字段
      }
      return ctx.sessions || null
    }

    function snapshotOf(observable) {
      if (!observable) return undefined
      try {
        return typeof observable.getSnapshot === 'function' ? observable.getSnapshot() : observable
      } catch {
        return undefined
      }
    }

    // 「New Session」等价物：uiWorkspace.startSession(workspaceId?, options?) 由
    // 客户端 workspace 导航服务提供（dsh-client-ui-workspace/src/client/navigation.ts:338）。
    // options 就是 StartSessionOptions = DraftInitializationOptions { prompt, whenDraftExists }，
    // 宿主会把 prompt 塞进新会话的输入框草稿。不传 workspaceId 时继承当前/最近 workspace。
    function clientWorkspaceNavigation(ctx = hostContext) {
      if (!ctx || typeof ctx.get !== 'function') return null
      try {
        return ctx.get('uiWorkspace') || null
      } catch {
        return null
      }
    }

    function clientConversationService(ctx = hostContext) {
      if (!ctx || typeof ctx.get !== 'function') return null
      try {
        return ctx.get('conversation') || null
      } catch {
        return null
      }
    }

    /** `source` 标签的取值取决于宿主版本；ui-workspace 自己用的是 workspaceOperation。 */
    const SESSION_REFERENCE_SOURCES = ['workspaceOperation', 'controllerOperation', 'gateway']

    /**
     * Start the analysis conversation as a normal Workspace session, seed it with the
     * task card — and do **not** navigate. The panel stays exactly where it is; the new
     * session shows up in the sidebar as an ordinary conversation (it already has a turn
     * under way), so the user can open it whenever they want to watch, interrupt or
     * answer an approval.
     *
     * Why not `uiWorkspace.startSession`: it always `replaceMain(…, 'reveal')`, i.e. it
     * drags the user out of the plugin panel, and coming back means re-picking the
     * connection. Why not `uiWorkspace.connectWorkspace`: it reuses the user's own
     * unsent "New Session" blank, so the task card would land in their draft.
     * `sessions.create` + `ISession.prompt(content, 'queue')` is the same thing the
     * composer does on Enter, minus the navigation.
     *
     * @returns {Promise<{status: 'sent'|'prefilled'|'failed', sessionId: string, reason?: string}>}
     */
    async function startTaskCardConversation(prompt, options = {}, ctx = hostContext) {
      const sessions = clientSessionsService(ctx)
      if (!sessions || typeof sessions.create !== 'function' || typeof sessions.using !== 'function') {
        return { status: 'failed', sessionId: '', reason: '当前 DSH 没有暴露会话服务' }
      }
      const workspaceService = clientWorkspacesService(ctx)
      const workspaceId =
        options.workspaceId ||
        workspaceIdOfSession(snapshotOf(workspaceService?.list), options.currentSessionId) ||
        recentWorkspaceId(snapshotOf(workspaceService?.list), snapshotOf(sessions.list))
      let sessionId = ''
      try {
        sessionId = await sessions.create(workspaceId ? { workspaceId } : {})
      } catch (failure) {
        return { status: 'failed', sessionId: '', reason: errorMessage(failure) }
      }
      if (typeof sessionId !== 'string' || !sessionId) {
        return { status: 'failed', sessionId: '', reason: '新建会话没有返回会话 ID' }
      }
      const conversation = clientConversationService(ctx)
      const body = [{ type: 'text', text: prompt }]
      let refused = ''
      for (const source of SESSION_REFERENCE_SOURCES) {
        let pending
        try {
          pending = await sessions.using(sessionId, { source }, async (reference) => {
            const binding = await (reference?.ready ?? Promise.resolve(reference?.binding))
            const session = binding?.session
            if (!session || typeof session.prompt !== 'function') throw new Error('会话绑定不可用')
            if (options.title && typeof session.rename === 'function') {
              // 让它在侧栏里一眼可认；失败不影响发送。
              try {
                await session.rename(options.title)
              } catch {
                // ignore
              }
            }
            return session.prompt(body, 'queue')
          })
        } catch (failure) {
          refused = errorMessage(failure)
          continue
        }
        if (pending?.ok === true) return { status: 'sent', sessionId }
        refused = pending?.error?.message || '宿主拒绝了这条消息'
        break
      }
      // 发不进去时不要把任务卡丢掉：预填成草稿，用户点「打开该对话」后按回车即可。
      const input = conversation?.input
      if (input && typeof input.requestDraftInitialization === 'function') {
        for (const source of SESSION_REFERENCE_SOURCES) {
          try {
            await sessions.using(sessionId, { source }, (reference) => {
              input.requestDraftInitialization(reference.binding, { prompt, whenDraftExists: 'append' })
            })
            return { status: 'prefilled', sessionId }
          } catch {
            continue
          }
        }
      }
      return { status: 'failed', sessionId, reason: refused || '无法把任务卡送进新会话' }
    }

    /** Reveal an existing session in the main view (only on an explicit user click). */
    function openConversation(sessionId, ctx = hostContext) {
      if (typeof sessionId !== 'string' || !sessionId) return false
      const navigation = clientWorkspaceNavigation(ctx)
      if (!navigation || typeof navigation.openSession !== 'function') return false
      try {
        navigation.openSession(sessionId)
        return true
      } catch {
        return false
      }
    }

    // 客户端 workspaces 服务（Workspace Controller）：用来把「当前会话」映射到它所属的
    // workspaceId —— navigation.ts:346 推导当前 workspace 用的就是 items[].sessionIds。
    function clientWorkspacesService(ctx = hostContext) {
      if (!ctx || typeof ctx.get !== 'function') return null
      try {
        return ctx.get('workspaces') || null
      } catch {
        return null
      }
    }

    /** workspaces 快照里找包含该会话的 workspaceId；找不到返回空串。 */
    function workspaceIdOfSession(snapshot, sessionId) {
      if (typeof sessionId !== 'string' || !sessionId) return ''
      const items = Array.isArray(snapshot?.items) ? snapshot.items : []
      const row = items.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId))
      return typeof row?.workspaceId === 'string' ? row.workspaceId : ''
    }

    /**
     * Mirror of `recentWorkspace` in
     * `dsh-client-ui-workspace/src/client/navigation.ts:578`: the workspace whose
     * newest session is the newest of all, falling back to `createdAt`.
     * Used when the current session cannot be mapped to a workspace (for example
     * a draft that the host has not listed yet).
     * @returns {string} workspace id or '' when the snapshot is unusable.
     */
    function recentWorkspaceId(workspaceSnapshot, sessionSnapshot) {
      const items = Array.isArray(workspaceSnapshot?.items) ? workspaceSnapshot.items : []
      const byId = sessionSnapshot?.byId && typeof sessionSnapshot.byId === 'object' ? sessionSnapshot.byId : {}
      let selected = ''
      let selectedTime = Number.NEGATIVE_INFINITY
      for (const workspace of items) {
        const workspaceId = workspace?.workspaceId
        if (typeof workspaceId !== 'string' || workspaceId === '') continue
        let latest = Number.NEGATIVE_INFINITY
        const sessionIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
        for (const sessionId of sessionIds) {
          const session = byId[sessionId]
          if (session && Number.isFinite(session.updatedAt)) latest = Math.max(latest, session.updatedAt)
        }
        if (latest === Number.NEGATIVE_INFINITY) latest = Date.parse(workspace.createdAt)
        if (selected === '' || latest > selectedTime) {
          selected = workspaceId
          selectedTime = Number.isFinite(latest) ? latest : Number.NEGATIVE_INFINITY
        }
      }
      return selected
    }

    // 会话列表在不同版本里分别挂在 service.list 或 service 本身上，这里统一取可观察物。
    function clientSessionsList(ctx = hostContext) {
      const service = clientSessionsService(ctx)
      if (!service) return undefined
      const list = service.list
      if (list && (typeof list === 'object' || typeof list === 'function')) return list
      if (typeof service.getSnapshot === 'function') return service
      return undefined
    }

    function useObservable(observable) {
      const [snapshot, setSnapshot] = useState(() => snapshotOf(observable))
      useEffect(() => {
        setSnapshot(snapshotOf(observable))
        if (!observable || typeof observable.subscribe !== 'function') return undefined
        const read = () => setSnapshot(snapshotOf(observable))
        const subscription = observable.subscribe(read)
        if (typeof subscription === 'function') return subscription
        if (subscription && typeof subscription.dispose === 'function') return () => subscription.dispose()
        return undefined
      }, [observable])
      return snapshot
    }

    function sessionIdFromSnapshot(snapshot, explicit) {
      if (typeof explicit === 'string' && explicit) return explicit
      const byId = snapshot && typeof snapshot.byId === 'object' && snapshot.byId !== null ? snapshot.byId : null
      const entries = byId ? Object.entries(byId).map(([id, item]) => ({ id, item: item || {} })) : []
      const retained = entries.find((entry) => Number(entry.item?.retainedBy?.mainView ?? 0) > 0)
      if (retained) return typeof retained.item.id === 'string' ? retained.item.id : retained.id
      if (typeof snapshot?.current === 'string' && snapshot.current) return snapshot.current
      const withCwd = entries.filter((entry) => typeof entry.item?.cwd === 'string' && entry.item.cwd)
      if (withCwd.length === 1) return withCwd[0].id
      return ''
    }

    /* ============================== shell ============================== */

    function PanelRoot(props) {
      ensureStyles()
      const sessionsSnapshot = useObservable(clientSessionsList())
      const sessionId = sessionIdFromSnapshot(sessionsSnapshot, props?.sessionId)
      const sessionsPending = !sessionsSnapshot || sessionsSnapshot.phase === 'pending'
      const [tab, setTab] = useState('database')
      // 助手页签只要进过一次就常驻（切到别的页签只是隐藏），这样对话内容不会因为切页签丢失。
      const [assistantMounted, setAssistantMounted] = useState(false)
      useEffect(() => {
        if (tab === 'assistant') setAssistantMounted(true)
      }, [tab])
      const [project, setProject] = useState(null)
      const [projects, setProjects] = useState([])
      const [selection, setSelection] = useState('')
      const [contextError, setContextError] = useState('')
      const [toast, notify] = useToast()

      // `requested` is the project picked in the header ('' = session default).
      const loadContext = useCallback(
        async (requested = '') => {
          setApiProjectPath(requested)
          if (!sessionId) {
            setProject(null)
            setProjects([])
            setContextError(
              sessionsPending
                ? '正在识别当前会话与项目目录…'
                : '当前面板没有关联会话。请从对话界面打开本面板，以便识别项目目录。',
            )
            return
          }
          try {
            const payload = await request('/projects', { sessionId, projectPath: requested })
            setProjects(payload.projects || [])
            setProject(payload.current ? { ...payload.current, sessionId } : null)
            setContextError('')
          } catch (error) {
            // A saved pick can go stale (workspace removed, another user's
            // session): fall back to the session directory instead of showing
            // an error the user cannot clear from the header.
            if (requested && error?.error?.code === 'PROJECT_NOT_ALLOWED') {
              setApiProjectPath('')
              setSelection('')
              setProject(null)
              setContextError('所选项目已不在工作区列表里，已切回「跟随当前会话」。')
              return
            }
            // The web bundle is served from disk on every load, so a refreshed
            // page can run newer UI against a host process that still has the
            // previous routes. Keep the panel usable and say what to do.
            if (error?.error?.code === 'NOT_FOUND') {
              const fallback = await request('/context', { sessionId }).catch(() => null)
              setProjects([])
              setSelection('')
              setApiProjectPath('')
              setProject(fallback?.project ? { ...fallback.project, sessionId } : null)
              setContextError('宿主仍在运行旧版插件（没有 /projects 接口），项目下拉暂不可用；完全退出并重新打开 DSH 后即可切换项目。')
              return
            }
            setProject(null)
            setContextError(errorMessage(error))
          }
        },
        [sessionId, sessionsPending],
      )

      useEffect(() => {
        loadContext(selection)
      }, [loadContext, selection])

      const chooseProject = (value) => {
        // Set the header before the request so the very next refresh already
        // reads the chosen project instead of the session directory.
        setApiProjectPath(value)
        setSelection(value)
      }

      const refreshContext = () => loadContext(selection)

      const options = projects.slice()
      if (selection && !options.some((item) => item.path === selection)) {
        options.push({ title: '（当前所选项目）', path: selection, workspaceId: project?.workspaceId || '' })
      }
      const sessionPath = project?.sessionPath || ''
      const followLabel = sessionPath ? `跟随当前会话 · ${sessionPath}` : '跟随当前会话'

      return h(
        'div',
        { className: 'pdb-root' },
        h(
          'div',
          { className: 'pdb-header' },
          h('span', { className: 'pdb-brand-ico' }, h(DbGlyph, { size: 19 })),
          h(
            'div',
            { className: 'pdb-brand-text' },
            h('span', { className: 'pdb-title' }, TITLE),
            h('span', { className: 'pdb-subtitle' }, '只读优先的数据库、代码与飞书文档工作台'),
          ),
          h('span', { className: 'pdb-spacer' }),
          h(
            'div',
            { className: 'pdb-project-pick' },
            h('span', { className: cx('pdb-project-dot', !project?.hasProject && 'off') }),
            h(
              'select',
              {
                className: 'pdb-select pdb-project-select',
                value: selection,
                disabled: !sessionId,
                title: project?.path
                  ? `当前项目目录：${project.path}\n下拉可切换为你的工作区项目`
                  : contextError || '项目路径由当前会话的工作目录决定',
                onChange: (event) => chooseProject(event.target.value),
              },
              h('option', { value: '' }, followLabel),
              options.map((item) =>
                h('option', { key: item.path, value: item.path }, `${item.title} — ${item.path}`),
              ),
            ),
          ),
          h(Button, { variant: 'ghost', small: true, onClick: refreshContext, title: '重新读取项目列表与项目上下文' }, '刷新'),
        ),
        h(
          'div',
          { className: 'pdb-tabbar' },
          h(
            'div',
            { className: 'pdb-tabs' },
            h('button', { type: 'button', className: cx('pdb-tab', tab === 'database' && 'active'), onClick: () => setTab('database') }, '数据库'),
            h('button', { type: 'button', className: cx('pdb-tab', tab === 'git' && 'active'), onClick: () => setTab('git') }, '代码拉取'),
            h('button', { type: 'button', className: cx('pdb-tab', tab === 'code' && 'active'), onClick: () => setTab('code') }, '代码分析'),
            h('button', { type: 'button', className: cx('pdb-tab', tab === 'feishu' && 'active'), onClick: () => setTab('feishu') }, '飞书文档'),
            h('button', { type: 'button', className: cx('pdb-tab', tab === 'assistant' && 'active'), onClick: () => setTab('assistant') }, '助手'),
          ),
          h('span', { className: 'pdb-spacer' }),
          h('span', { className: 'pdb-tabbar-hint' }, '口令本机加密保存 · 界面不回显'),
        ),
        contextError ? h('div', { className: 'pdb-error' }, contextError) : null,
        h(
          'div',
          { className: 'pdb-body' },
          tab === 'database'
            ? h(DatabaseTab, { sessionId, project, notify, disabled: !sessionId })
            : tab === 'git'
              ? h(GitTab, { sessionId, project, notify, disabled: !sessionId })
              : tab === 'code'
                ? h(CodeAnalysisTab, { sessionId, project, notify, disabled: !sessionId })
                : tab === 'assistant'
                  ? null
                  : h(FeishuTab, { sessionId, project, notify, disabled: !sessionId }),
          assistantMounted
            ? h(
                'div',
                { className: 'pdb-asst-keep', style: { display: tab === 'assistant' ? 'flex' : 'none' } },
                h(AssistantTab, { sessionId, project, notify, disabled: !sessionId }),
              )
            : null,
        ),
        toast
          ? h('div', { className: cx('pdb-toast', toast.tone === 'err' && 'err', toast.tone === 'ok' && 'ok') }, toast.message)
          : null,
      )
    }

    /* ============================== assistant: tab ============================== */

    // 助手的纯函数部分单独提出来，便于单测（不依赖 React / 网络）。
    // 启动超时：宿主 agents.create 若卡住，界面必须在有限时间内给出可读的失败原因，
    // 而不是一直停在「空状态 + 禁用输入框」这种看起来坏掉但又不报错的样子。
    const ASSISTANT_OPEN_TIMEOUT_MS = 20000
    const ASSISTANT_EMPTY_HINTS = [
      '这个库有哪些表？每张表大概是做什么的？',
      '帮我看看 orders 表的结构和最近几条数据',
      '把当前项目的目录结构简单介绍一下',
      'src 目录下的入口文件主要做了什么？',
    ]

    function assistantArgsText(raw) {
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (text === '') return '（无参数）'
      try {
        return JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        return text
      }
    }

    function assistantStatusLabel(status) {
      if (status === 'running') return '正在回复'
      return '空闲'
    }

    function assistantToolSummary(tool) {
      if (!tool) return ''
      const failed = tool.isError ? '（失败）' : ''
      if (tool.result === '' || tool.result === undefined) return `${tool.name}${failed}`
      return `${tool.name}${failed}`
    }

    function AssistantTab({ sessionId, project, notify, disabled }) {
      const [state, setState] = useState(null)
      const [draft, setDraft] = useState('')
      const [error, setError] = useState('')
      const [sending, setSending] = useState(false)
      const [opening, setOpening] = useState(false)
      const [openTools, setOpenTools] = useState({})
      const assistantIdRef = useRef('')
      const openingRef = useRef(false)
      const listRef = useRef(null)

      const applyPayload = useCallback((payload) => {
        const next = payload?.assistant || null
        if (!next) return
        assistantIdRef.current = next.assistantId || ''
        setState(next)
      }, [])

      const open = useCallback(
        async (reset) => {
          if (openingRef.current) return
          openingRef.current = true
          setOpening(true)
          setError('')
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          const timer = controller ? setTimeout(() => controller.abort(), ASSISTANT_OPEN_TIMEOUT_MS) : null
          try {
            applyPayload(
              await request(reset ? '/assistant/reset' : '/assistant/open', {
                method: 'POST',
                sessionId,
                body: {
                  assistantId: assistantIdRef.current || undefined,
                  projectPath: project?.path || undefined,
                },
                signal: controller ? controller.signal : undefined,
              }),
            )
          } catch (err) {
            const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')
            setError(
              aborted
                ? `助手启动超时（${Math.round(ASSISTANT_OPEN_TIMEOUT_MS / 1000)} 秒没有响应）。宿主的 agent 可能没能创建，可以点「重试」。`
                : errorMessage(err),
            )
          } finally {
            if (timer) clearTimeout(timer)
            openingRef.current = false
            setOpening(false)
          }
        },
        [sessionId, project?.path, applyPayload],
      )

      // 首次进入 / 切换会话时开一个助手；只在本标签页存在期间持有。
      useEffect(() => {
        assistantIdRef.current = ''
        setState(null)
        setDraft('')
        setError('')
        open(false)
      }, [open])

      // 面板重挂载 / 切页签都不关闭助手：Host 侧按会话保留（只在内存里），
      // 重新打开时会复用同一个助手，对话内容因此不会丢。要清空用「新对话」。
      // 真正的释放由 Host 侧闲置回收、插件停用或 DSH 退出完成。

      // 只在「正在回复」时轮询：宿主把历史写在会话里，读派生历史即可，不会丢流。
      useEffect(() => {
        if (!state?.assistantId || state.status !== 'running') return undefined
        const assistantId = state.assistantId
        const timer = setTimeout(async () => {
          try {
            applyPayload(
              await request(`/assistant/state?assistantId=${encodeURIComponent(assistantId)}`, { sessionId }),
            )
          } catch (err) {
            setError(errorMessage(err))
          }
        }, 800)
        return () => clearTimeout(timer)
      }, [state, sessionId, applyPayload])

      // 贴底：新消息到达时滚到底部
      useEffect(() => {
        const node = listRef.current
        if (node) node.scrollTop = node.scrollHeight
      }, [state?.messages?.length, state?.status])

      const send = async (preset) => {
        const content = typeof preset === 'string' ? preset : draft
        const text = String(content || '').trim()
        if (text === '' || !state?.assistantId || sending) return
        setSending(true)
        setError('')
        try {
          await request('/assistant/send', {
            method: 'POST',
            sessionId,
            body: { assistantId: state.assistantId, text },
          })
          setDraft('')
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'running',
                  messages: [...(prev.messages || []), { id: `local-${Date.now()}`, role: 'user', text }],
                }
              : prev,
          )
        } catch (err) {
          setError(errorMessage(err))
        } finally {
          setSending(false)
        }
      }

      const stop = async () => {
        if (!state?.assistantId) return
        try {
          await request('/assistant/stop', { method: 'POST', sessionId, body: { assistantId: state.assistantId } })
        } catch (err) {
          setError(errorMessage(err))
        }
      }

      const running = state?.status === 'running'
      const messages = state?.messages || []
      const restriction = state?.restriction
      const toggleTool = (key) => setOpenTools((prev) => ({ ...prev, [key]: !prev[key] }))

      const renderTool = (tool, key) => {
        const opened = Boolean(openTools[key])
        return h(
          'div',
          { className: 'pdb-asst-tool', key },
          h(
            'div',
            { className: 'pdb-asst-tool-head', onClick: () => toggleTool(key) },
            h('span', null, opened ? '▾' : '▸'),
            h('span', { className: cx('name', tool.isError && 'err') }, assistantToolSummary(tool)),
            h('span', { className: 'pdb-spacer' }),
            h('span', null, tool.result === '' ? '运行中…' : tool.isError ? '失败' : '完成'),
          ),
          opened
            ? h(
                'div',
                { className: 'pdb-asst-tool-body' },
                h('div', { className: 'pdb-section-title' }, '参数'),
                h('pre', { className: 'pdb-asst-code' }, assistantArgsText(tool.arguments)),
                h('div', { className: 'pdb-section-title' }, '结果'),
                h('pre', { className: 'pdb-asst-code' }, tool.result === '' ? '（等待返回）' : tool.result),
              )
            : null,
        )
      }

      const renderMessage = (message, index) => {
        const isUser = message.role === 'user'
        const key = message.id || `m-${index}`
        return h(
          'div',
          { className: cx('pdb-asst-msg', isUser && 'user'), key },
          h('div', { className: 'pdb-asst-avatar' }, isUser ? '我' : 'AI'),
          h(
            'div',
            { className: 'pdb-asst-bubble' },
            isUser ? message.text : message.text || (message.tools?.length ? '' : '……'),
            !isUser && message.reasoning
              ? h(
                  'details',
                  { className: 'pdb-asst-think' },
                  h('summary', null, '思考过程'),
                  h('div', null, message.reasoning),
                )
              : null,
            !isUser && message.tools?.length
              ? h(
                  'div',
                  { className: 'pdb-asst-tools' },
                  message.tools.map((tool, toolIndex) => renderTool(tool, `${key}-${tool.id || toolIndex}`)),
                )
              : null,
          ),
        )
      }

      return h(
        'div',
        { className: 'pdb-asst' },
        h(
          'div',
          { className: 'pdb-asst-bar' },
          h(
            'span',
            { className: cx('pdb-asst-badge', running && 'running') },
            h('span', { className: 'dot' }),
            opening ? '正在连接…' : assistantStatusLabel(state?.status),
          ),
          restriction && restriction.restricted
            ? h('span', { className: 'pdb-asst-badge readonly', title: (restriction.allow || []).join('、') }, h('span', { className: 'dot' }), `只读工具 ${restriction.allow?.length || 0} 个`)
            : restriction
              ? h('span', { className: 'pdb-asst-badge unrestricted', title: restriction.reason || '' }, h('span', { className: 'dot' }), '未能限定工具（请注意）')
              : null,
          h('span', { className: 'pdb-spacer' }),
          h(Button, { variant: 'ghost', small: true, disabled: opening, onClick: () => open(true), title: '关闭当前助手会话并重新开始（历史不保留）' }, '新对话'),
          running ? h(Button, { variant: 'ghost', small: true, onClick: stop, title: '停止当前回复' }, '停止') : null,
        ),
        restriction && !restriction.restricted && restriction.reason
          ? h('div', { className: 'pdb-asst-error' }, `工具范围没能收紧：${restriction.reason}。助手仍可用，但请自己留意它调用的是什么。`)
          : null,
        error ? h('div', { className: 'pdb-asst-error' }, error) : null,
        messages.length === 0
          ? h(
              'div',
              { className: 'pdb-asst-empty' },
              h('span', { className: 'pdb-empty-ico' }, h(AssistGlyph, { size: 24 })),
              messages.length === 0 && state?.assistantId
                ? h(
                    'div',
                    { className: 'pdb-asst-hero' },
                    h('div', { className: 'title' }, '问点什么，我按只读权限帮你查'),
                    h('div', { className: 'sub' }, '可以直接让我看表结构、跑只读 SQL、读代码或查飞书文档；每一步都会说明依据。'),
                  )
                : null,
              opening
                ? h(
                    'div',
                    { className: 'pdb-asst-stage' },
                    h('div', { className: 'title' }, '正在连接助手…'),
                    h('div', { className: 'sub' }, '正在向宿主申请一个只读 agent，通常几秒内完成。'),
                  )
                : !state?.assistantId
                  ? h(
                      'div',
                      { className: 'pdb-asst-stage' },
                      h('div', { className: 'title' }, '助手还没有启动'),
                      h(
                        'div',
                        { className: 'sub' },
                        error
                          ? '原因见上方的红色提示。修好环境后点「重试」。'
                          : '可以点「重试」重新申请；若反复失败，请看上方提示里的原因。',
                      ),
                      h(Button, { variant: 'primary', small: true, onClick: () => open(true) }, '重试'),
                    )
                  : null,
              messages.length === 0 && !opening
                ? h(
                    'div',
                    { className: 'pdb-asst-hints' },
                    h('div', null, '可以这样问：'),
                    ASSISTANT_EMPTY_HINTS.map((hint) =>
                      h(
                        'button',
                        { key: hint, type: 'button', className: 'pdb-asst-chip pdb-asst-hintline', onClick: () => send(hint) },
                        `· ${hint}`,
                      ),
                    ),
                  )
                : null,
              project?.path ? h('div', { className: 'pdb-asst-proj', title: project.path }, project.path) : null,
            )
          : null,
        messages.length
          ? h('div', { className: 'pdb-asst-list', ref: listRef }, messages.map(renderMessage))
          : null,
        running && messages.length > 0
          ? h('div', { className: 'pdb-asst-hint' }, '助手正在回复…')
          : null,
        h(
          'div',
          { className: 'pdb-asst-composer' },
          h('textarea', {
            className: 'pdb-asst-input',
            value: draft,
            placeholder: opening
              ? '正在连接助手…'
              : !state?.assistantId
                ? '助手还没启动，点上面的「重试」'
                : '问点什么…（Ctrl+Enter 发送）',
            disabled: opening || !state?.assistantId,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                send()
              }
            },
          }),
          h(
            Button,
            {
              variant: 'primary',
              disabled: opening || !state?.assistantId || running || draft.trim() === '',
              onClick: () => send(),
            },
            '发送',
          ),
        ),
      )
    }

    /* ============================== database: shared table ============================== */

    function DataTable({ columns, rows, sort, onSort, emptyText }) {
      if (!columns?.length) return h(Empty, { title: emptyText || '没有数据' })
      return h(
        'div',
        { className: 'pdb-table-wrap' },
        h(
          'table',
          { className: 'pdb-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { className: 'pdb-row-num' }, '#'),
              columns.map((column, index) =>
                h(
                  'th',
                  {
                    key: `${column.name || column}-${index}`,
                    title: column.dataType ? `${column.name} · ${column.dataType}` : column.name,
                    onClick: onSort ? () => onSort(column, index) : undefined,
                    style: onSort ? undefined : { cursor: 'default' },
                  },
                  column.name || column,
                  sort && sort.index === index
                    ? h('span', { className: 'dir' }, sort.direction === 'desc' ? '▼' : '▲')
                    : null,
                ),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            rows.length === 0
              ? h('tr', null, h('td', { colSpan: columns.length + 1, style: { textAlign: 'center', color: 'var(--dsw-alias-label-secondary)' } }, emptyText || '空结果'))
              : rows.map((row, rowIndex) =>
                  h(
                    'tr',
                    { key: rowIndex },
                    h('td', { className: 'pdb-row-num' }, rowIndex + 1),
                    row.map((cell, cellIndex) =>
                      h(
                        'td',
                        {
                          key: cellIndex,
                          className: cell === null || cell === undefined ? 'null' : undefined,
                          title: cellText(cell),
                        },
                        cellText(cell),
                      ),
                    ),
                  ),
                ),
          ),
        ),
      )
    }

    function TestResultLine({ result }) {
      if (!result) return null
      if (result.ok) {
        return h(Badge, { tone: 'ok', title: result.engine }, `连接成功 · ${formatDuration(result.durationMs)}`)
      }
      return h(
        'span',
        { className: 'pdb-badge err', title: result.error?.message || '' },
        `${result.error?.category || '错误'}：${result.error?.message || '测试失败'}`,
      )
    }

    /* ============================== database: connection dialog ============================== */

    const EMPTY_FORM = {
      name: '',
      engine: 'mysql',
      host: '127.0.0.1',
      port: '3306',
      database: '',
      username: '',
      password: '',
      tlsMode: 'disable',
      ca: '',
    }

    function formFromConnection(connection) {
      if (!connection) return { ...EMPTY_FORM }
      return {
        name: connection.name || '',
        engine: connection.engine || 'mysql',
        host: connection.host || '',
        port: String(connection.port || ''),
        database: connection.database || '',
        username: connection.username || '',
        password: '',
        tlsMode: connection.tls?.mode || 'disable',
        ca: '',
      }
    }

    function payloadFromForm(form) {
      const payload = {
        name: form.name.trim(),
        engine: form.engine,
        host: form.host.trim(),
        port: Number(form.port),
        database: form.database.trim(),
        username: form.username.trim(),
        tls: form.tlsMode === 'disable' ? 'disable' : { mode: form.tlsMode, ca: form.ca.trim() || undefined },
      }
      if (form.password !== '') payload.password = form.password
      return payload
    }

    function ConnectionDialog({ mode, connection, sessionId, onClose, onSaved, notify }) {
      const [form, setForm] = useState(() => formFromConnection(connection))
      const [testResult, setTestResult] = useState(null)
      const [testing, setTesting] = useState(false)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const editing = mode === 'edit'
      const update = (key, value) => setForm((current) => ({ ...current, [key]: value }))

      const switchEngine = (engine) => {
        setForm((current) => {
          const known = Object.values(ENGINE_LABELS)
          const next = { ...current, engine }
          if (!current.port || known.some(() => false) || ['3306', '5432'].includes(String(current.port))) {
            next.port = engine === 'postgres' ? '5432' : '3306'
          }
          return next
        })
      }

      const test = async () => {
        setTesting(true)
        setTestResult(null)
        setError('')
        try {
          const payload = editing
            ? await request(`/connections/${encodeURIComponent(connection.id)}/test`, {
                method: 'POST',
                body: { password: form.password === '' ? undefined : form.password },
                sessionId,
              })
            : await request('/connections/test', { method: 'POST', body: payloadFromForm(form), sessionId })
          setTestResult(payload.result)
        } catch (failure) {
          setTestResult({ ok: false, error: failure.error || { message: errorMessage(failure) } })
        } finally {
          setTesting(false)
        }
      }

      const save = async () => {
        setSaving(true)
        setError('')
        try {
          const body = payloadFromForm(form)
          const payload = editing
            ? await request(`/connections/${encodeURIComponent(connection.id)}`, { method: 'PUT', body, sessionId })
            : await request('/connections', { method: 'POST', body, sessionId })
          notify(editing ? '连接已更新' : '连接已创建', 'ok')
          onSaved?.(payload.connection)
          onClose?.()
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setSaving(false)
        }
      }

      const tlsVerify = form.tlsMode === 'verify-ca' || form.tlsMode === 'verify-full'

      return h(
        Modal,
        {
          title: editing ? '编辑数据库连接' : '新建数据库连接',
          onClose,
          footer: [
            h(Button, { key: 'test', onClick: test, disabled: testing || saving }, testing ? '测试中…' : '测试连接'),
            h(Button, { key: 'cancel', variant: 'ghost', onClick: onClose, disabled: saving }, '取消'),
            h(Button, { key: 'save', variant: 'primary', onClick: save, disabled: saving || testing }, saving ? '保存中…' : '保存'),
          ],
        },
        h(
          'div',
          { className: 'pdb-grid2' },
          h(Field, { label: '显示名称', required: true }, h('input', { className: 'pdb-input', value: form.name, maxLength: 80, placeholder: '例如：生产只读库', onChange: (event) => update('name', event.target.value) })),
          h(
            Field,
            { label: '数据库类型', required: true },
            h(
              'select',
              { className: 'pdb-select', value: form.engine, onChange: (event) => switchEngine(event.target.value) },
              h('option', { value: 'mysql' }, 'MySQL'),
              h('option', { value: 'postgres' }, 'PostgreSQL'),
            ),
          ),
        ),
        h(
          'div',
          { className: 'pdb-grid3' },
          h(Field, { label: '主机', required: true }, h('input', { className: 'pdb-input', value: form.host, placeholder: 'db.example.com', onChange: (event) => update('host', event.target.value) })),
          h(Field, { label: '端口', required: true }, h('input', { className: 'pdb-input', type: 'number', min: 1, max: 65535, value: form.port, onChange: (event) => update('port', event.target.value) })),
          h(Field, { label: '默认库/Schema', hint: '可留空，浏览时再选' }, h('input', { className: 'pdb-input', value: form.database, placeholder: form.engine === 'mysql' ? '数据库名' : 'postgres', onChange: (event) => update('database', event.target.value) })),
        ),
        h(
          'div',
          { className: 'pdb-grid2' },
          h(Field, { label: '用户名', required: true }, h('input', { className: 'pdb-input', value: form.username, autoComplete: 'off', onChange: (event) => update('username', event.target.value) })),
          h(
            Field,
            { label: editing ? '口令（留空保持不变）' : '口令', hint: '保存在宿主数据目录，AES-256-GCM 加密，界面不回显' },
            h('input', { className: 'pdb-input', type: 'password', value: form.password, autoComplete: 'new-password', onChange: (event) => update('password', event.target.value) }),
          ),
        ),
        h(
          Field,
          { label: 'TLS / SSL' },
          h(
            'select',
            { className: 'pdb-select', value: form.tlsMode, onChange: (event) => update('tlsMode', event.target.value) },
            TLS_OPTIONS.map(([value, label]) => h('option', { key: value, value }, label)),
          ),
        ),
        tlsVerify
          ? h(Field, { label: 'CA 证书（PEM）', hint: '必填；仅支持校验服务端证书，不会关闭主机名校验' }, h('textarea', { className: 'pdb-textarea', rows: 4, value: form.ca, placeholder: '-----BEGIN CERTIFICATE-----', onChange: (event) => update('ca', event.target.value) }))
          : null,
        testResult ? h('div', { className: 'pdb-inline' }, h(TestResultLine, { result: testResult })) : null,
        error ? h('div', { className: 'pdb-error' }, error) : null,
      )
    }

    /* ============================== database: import / export ============================== */

    function ExportDialog({ sessionId, connections, onClose, notify }) {
      const [passphrase, setPassphrase] = useState('')
      const [confirm, setConfirm] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [done, setDone] = useState(null)
      const submit = async () => {
        if (passphrase.length < 8) return setError('口令至少 8 位')
        if (passphrase !== confirm) return setError('两次输入的口令不一致')
        setBusy(true)
        setError('')
        try {
          const payload = await request('/connections/export', { method: 'POST', body: { passphrase }, sessionId })
          downloadText(payload.filename, payload.content, 'application/json;charset=utf-8')
          setDone({ filename: payload.filename, count: payload.count })
          notify(`已导出 ${payload.count} 个连接`, 'ok')
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setBusy(false)
        }
      }
      return h(
        Modal,
        {
          title: '导出连接（加密）',
          onClose,
          footer: [
            h(Button, { key: 'copy', variant: 'ghost', disabled: !done, onClick: async () => { const ok = await copyText(done.filename); notify(ok ? '文件名已复制' : '复制失败', ok ? 'ok' : 'err') } }, '复制文件名'),
            h(Button, { key: 'close', onClick: onClose }, '关闭'),
            h(Button, { key: 'go', variant: 'primary', onClick: submit, disabled: busy || Boolean(done) }, busy ? '导出中…' : '导出'),
          ],
        },
        h('p', { className: 'pdb-hint' }, `将导出 ${connections.length} 个连接的配置与口令。文件使用口令派生的 AES-256-GCM 加密，口令不会写入文件，请另行保管。`),
        h(Field, { label: '加密口令', required: true }, h('input', { className: 'pdb-input', type: 'password', value: passphrase, onChange: (event) => setPassphrase(event.target.value) })),
        h(Field, { label: '确认口令', required: true }, h('input', { className: 'pdb-input', type: 'password', value: confirm, onChange: (event) => setConfirm(event.target.value) })),
        error ? h('div', { className: 'pdb-error' }, error) : null,
        done ? h('div', { className: 'pdb-note' }, `已生成 ${done.filename}（${done.count} 个连接）。`) : null,
      )
    }

    function ImportDialog({ sessionId, onClose, onImported, notify }) {
      const [text, setText] = useState('')
      const [passphrase, setPassphrase] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [summary, setSummary] = useState(null)
      const fileRef = useRef(null)
      const submit = async () => {
        setBusy(true)
        setError('')
        setSummary(null)
        try {
          const payload = await request('/connections/import', { method: 'POST', body: { text, passphrase }, sessionId })
          setSummary(payload.summary)
          notify(`导入完成：成功 ${payload.summary.success}，跳过 ${payload.summary.skipped}，失败 ${payload.summary.failed}`, 'ok')
          onImported?.()
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setBusy(false)
        }
      }
      return h(
        Modal,
        {
          title: '导入连接（加密文件）',
          onClose,
          footer: [
            h(Button, { key: 'close', variant: 'ghost', onClick: onClose }, '关闭'),
            h(Button, { key: 'go', variant: 'primary', onClick: submit, disabled: busy || !text.trim() || !passphrase }, busy ? '导入中…' : '导入'),
          ],
        },
        h('p', { className: 'pdb-hint' }, '选择本插件导出的加密 JSON 文件。相同 ID 或相同连接将被跳过，不会覆盖现有配置，也不会自动授予只读权限。'),
        h('div', { className: 'pdb-inline' }, h(Button, { onClick: () => fileRef.current?.click() }, '选择文件'), h('input', { ref: fileRef, type: 'file', accept: '.json,application/json', style: { display: 'none' }, onChange: async (event) => { const file = event.target.files?.[0]; if (file) setText(await file.text()); event.target.value = '' } })),
        h(Field, { label: '文件内容' }, h('textarea', { className: 'pdb-textarea', rows: 5, value: text, placeholder: '在此粘贴 JSON，或选择文件', onChange: (event) => setText(event.target.value), style: { fontFamily: 'ui-monospace,monospace', fontSize: 11 } })),
        h(Field, { label: '文件口令', required: true }, h('input', { className: 'pdb-input', type: 'password', value: passphrase, onChange: (event) => setPassphrase(event.target.value) })),
        error ? h('div', { className: 'pdb-error' }, error) : null,
        summary
          ? h(
              'div',
              { className: 'pdb-note' },
              `总数 ${summary.total} · 成功 ${summary.success} · 跳过 ${summary.skipped} · 失败 ${summary.failed}`,
              summary.skippedEntries?.length ? `\n跳过：${summary.skippedEntries.map((entry) => `${entry.name || entry.id}（${entry.reason}）`).join('；')}` : '',
              summary.failedEntries?.length ? `\n失败：${summary.failedEntries.map((entry) => `${entry.name || `#${entry.index}`}（${entry.reason}）`).join('；')}` : '',
            )
          : null,
      )
    }

    /* ============================== database: analysis document ============================== */

    function analysisSlug(name) {
      return (
        String(name || 'db')
          .toLowerCase()
          .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
          .replace(/\s+/g, '_')
          .replace(/_{2,}/g, '_')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || 'db'
      )
    }

function defaultAnalysisFolder() {
      return 'docs/db'
    }

    function analysisFileName(connection) {
      const engine = connection?.engine === 'postgres' ? 'postgres' : 'mysql'
      return `${engine}-${analysisSlug(connection?.name)}.md`
    }

    function analysisDetailName(connection) {
      return `${analysisFileName(connection).replace(/\.md$/i, '')}-详解.md`
    }

    function joinFolder(folder, name) {
      return folder ? `${folder}/${name}` : name
    }

    /**
     * In-project folder picker: breadcrumb + sub-folder list. Only folders the
     * host reports (real directories inside the project) can be selected, so the
     * panel never has to guess a path the host would reject.
     */
    function FolderPicker({ sessionId, value, onChange }) {
      const [browse, setBrowse] = useState(value || '')
      const [listing, setListing] = useState(null)
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')

      const load = useCallback(
        async (target) => {
          setLoading(true)
          setError('')
          try {
            const payload = await request('/analysis/folders', { method: 'POST', body: { path: target }, sessionId })
            setListing(payload)
            setBrowse(payload.path || '')
          } catch (failure) {
            setError(errorMessage(failure))
          } finally {
            setLoading(false)
          }
        },
        [sessionId],
      )

      useEffect(() => {
        load(value || '')
      }, [load])

      const segments = browse ? browse.split('/') : []
      const selected = value || ''
      return h(
        'div',
        { className: 'pdb-picker' },
        h(
          'div',
          { className: 'pdb-picker-crumbs' },
          h(Button, { small: true, variant: 'ghost', onClick: () => load(''), disabled: loading }, listing?.projectName || '项目根目录'),
          segments.map((segment, index) =>
            h(
              'span',
              { key: `crumb-${index}`, className: 'pdb-inline' },
              h('span', { className: 'pdb-crumb-sep' }, '/'),
              h(
                Button,
                { small: true, variant: 'ghost', onClick: () => load(segments.slice(0, index + 1).join('/')), disabled: loading },
                segment,
              ),
            ),
          ),
          loading ? h(Spinner, { label: '读取中' }) : null,
        ),
        error ? h('div', { className: 'pdb-error' }, error) : null,
        h(
          'div',
          { className: 'pdb-picker-list' },
          browse
            ? h(Button, { small: true, variant: 'ghost', onClick: () => load(listing?.parent || ''), disabled: loading }, '..（上一级）')
            : null,
          (listing?.entries || []).map((entry) =>
            h(
              'button',
              {
                key: entry.path,
                type: 'button',
                className: `pdb-picker-row${entry.path === selected ? ' is-selected' : ''}`,
                onClick: () => load(entry.path),
                title: entry.path,
              },
              `📁 ${entry.name}`,
            ),
          ),
          listing && !loading && !(listing.entries || []).length ? h('div', { className: 'pdb-hint' }, '这里没有子文件夹') : null,
        ),
        listing?.truncated ? h('div', { className: 'pdb-hint' }, '子文件夹过多，只列出前 300 个') : null,
        h(
          'div',
          { className: 'pdb-inline' },
          h(
            Button,
            { small: true, variant: browse === selected ? 'primary' : 'ghost', onClick: () => onChange(browse) },
            browse === selected ? '已选择此文件夹' : '选择此文件夹',
          ),
          h('span', { className: 'pdb-hint' }, `保存到：${selected || '项目根目录'}`),
        ),
      )
    }

    /**
     * Write the structure snapshot into a project folder, then open a new DSH
     * conversation and submit the task card into it immediately. The agent in
     * that conversation writes `<engine>-<db>-详解.md`; the panel's 「检查文件」
     * button just reports whether the file is there yet (no subagent, nothing to
     * maintain across host versions).
     */
    function AnalysisDialog({ connection, sessionId, project, notify, onClose }) {
      const [folder, setFolder] = useState(defaultAnalysisFolder())
      const [schema, setSchema] = useState('public')
      const [includeViews, setIncludeViews] = useState(true)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [preview, setPreview] = useState(null)
      const [prepared, setPrepared] = useState(null)
      const [check, setCheck] = useState(null)
      // '' | 'sent'（已自动发送）| 'prefilled'（已预填草稿）| 'failed'
      const [handoff, setHandoff] = useState('')
      const [targetSession, setTargetSession] = useState('')
      const hasProject = Boolean(project?.hasProject)
      const granted = Boolean(connection.granted)
      const snapshotPath = joinFolder(folder, analysisFileName(connection))
      const detailPath = joinFolder(folder, analysisDetailName(connection))

      const readSnapshot = async () => {
        setBusy('preview')
        setError('')
        try {
          const payload = await request('/analysis/snapshot', {
            method: 'POST',
            body: {
              connectionId: connection.id,
              path: snapshotPath,
              schema: connection.engine === 'postgres' ? schema : undefined,
              includeViews,
              write: false,
            },
            sessionId,
          })
          setPreview(payload)
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setBusy('')
        }
      }

      const prepare = async () => {
        setBusy('prepare')
        setError('')
        setCheck(null)
        setHandoff('')
        setTargetSession('')
        try {
          const payload = await request('/analysis/prepare', {
            method: 'POST',
            body: {
              connectionId: connection.id,
              folder,
              schema: connection.engine === 'postgres' ? schema : undefined,
              includeViews,
            },
            sessionId,
          })
          setPrepared(payload)
          // 建一个正常会话（侧栏可见、可交互）并把任务卡发进去；不跳转，面板留在原处。
          // 若面板切到了某个工作区项目，新对话要落在该项目的工作区里。
          const handoffResult = await startTaskCardConversation(payload.taskCard, {
            currentSessionId: sessionId,
            workspaceId: project?.workspaceId || undefined,
            title: `数据库详解 · ${connection.name}`,
          })
          setTargetSession(handoffResult.sessionId || '')
          setHandoff(handoffResult.status)
          notify(
            handoffResult.status === 'sent'
              ? `快照已写入 ${payload.snapshotPath}，任务卡已发送到新对话（未跳转，侧栏可找到）`
              : handoffResult.status === 'prefilled'
                ? `快照已写入 ${payload.snapshotPath}，任务卡已预填到新对话（未跳转），打开后按回车发送`
                : `快照已写入 ${payload.snapshotPath}；无法自动发送（${handoffResult.reason || '未知原因'}），请复制任务卡`,
            handoffResult.status === 'failed' ? 'err' : 'ok',
          )
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setBusy('')
        }
      }

      const checkFile = async () => {
        setBusy('check')
        setError('')
        try {
          const payload = await request('/analysis/check', {
            method: 'POST',
            body: { connectionId: connection.id, folder },
            sessionId,
          })
          setCheck(payload)
          notify(
            payload.exists ? `详解文档已生成：${payload.detailPath}` : `还没有 ${payload.detailPath}，等对话跑完再看一次`,
            payload.exists ? 'ok' : 'info',
          )
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setBusy('')
        }
      }

      const copy = async (text, message) => {
        const done = await copyText(text)
        notify(done ? message : '复制失败', done ? 'ok' : 'err')
      }

      const taskLabel = check ? (check.exists ? '详细文档已生成' : '还没有详解文档') : ''

      return h(
        Modal,
        {
          title: '生成数据库分析文档',
          width: 720,
          onClose,
          footer: [
            h(Button, { key: 'close', variant: 'ghost', onClick: onClose }, '关闭'),
            h(Button, { key: 'preview', onClick: readSnapshot, disabled: Boolean(busy) || !granted }, busy === 'preview' ? '读取中…' : '仅预览结构'),
            h(
              Button,
              { key: 'prepare', variant: 'primary', onClick: prepare, disabled: Boolean(busy) || !granted || !hasProject },
              busy === 'prepare' ? '生成中…' : '生成快照并发送到新对话',
            ),
            h(
              Button,
              { key: 'check', onClick: checkFile, disabled: Boolean(busy) || !granted || !hasProject },
              busy === 'check' ? '检查中…' : '检查文件',
            ),
          ],
        },
        h(
          'p',
          { className: 'pdb-hint' },
          '会在所选文件夹生成两个文件：`<engine>-<连接名>.md`（机器生成的结构快照，可反复 diff）与 `<engine>-<连接名>-详解.md`（业务详解文档）。' +
            '点「生成快照并发送到新对话」会写结构快照，并在侧栏建一个正常的新对话、把任务卡直接发进去（不跳转，面板留在原处）；' +
            '想跟进时点「打开该对话」，看进度、打断或应答审批都在那个普通会话里完成；它的 agent 读结构、做小样本抽查（每表 LIMIT 20）并写出详解文档。' +
            '它不会改数据库，也不会覆盖结构快照；对话跑完后回到这里点「检查文件」确认产物。',
        ),
        !granted ? h('div', { className: 'pdb-warn' }, '该连接还没有授予当前项目只读访问，先到「授权」页授权。') : null,
        !hasProject ? h('div', { className: 'pdb-warn' }, '当前会话没有项目目录，只能预览，无法写入。') : null,
        h(
          Field,
          { label: '保存文件夹（项目内）', required: true, hint: '点文件夹进入下一级，点「选择此文件夹」确认。' },
          hasProject ? h(FolderPicker, { sessionId, value: folder, onChange: setFolder }) : h('span', { className: 'pdb-hint' }, '无项目目录'),
        ),
        h('div', { className: 'pdb-hint' }, `结构快照：${snapshotPath}　·　详细文档：${detailPath}`),
        h(
          'div',
          { className: 'pdb-inline' },
          connection.engine === 'postgres'
            ? h(Field, { label: 'schema' }, h('input', { className: 'pdb-input', style: { width: 120 }, value: schema, onChange: (event) => setSchema(event.target.value) }))
            : null,
          h(Field, { label: '范围' }, h('span', { className: 'pdb-hint' }, '全部表（不设上限）')),
          h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: includeViews, onChange: (event) => setIncludeViews(event.target.checked) }), '包含视图'),
        ),
        error ? h('div', { className: 'pdb-error' }, error) : null,
        preview
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { className: 'pdb-note' }, `预览（未写盘）· ${preview.target} · ${preview.tableCount} 张表${preview.viewCount ? ` / ${preview.viewCount} 个视图` : ''} · 指纹 ${preview.fingerprint}`),
              h('pre', { className: 'pdb-feishu-preview', style: { maxHeight: 180 } }, preview.preview || ''),
            )
          : null,
        prepared
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
              h('div', { className: 'pdb-note' }, `结构快照已写入 · ${prepared.snapshotPath} · ${prepared.tableCount} 张表 · 指纹 ${prepared.fingerprint}`),
              h('div', { className: 'pdb-path' }, prepared.detailPath),
              handoff === 'sent' || handoff === 'prefilled'
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
                    h(
                      'div',
                      { className: 'pdb-hint' },
                      handoff === 'sent'
                        ? '任务卡已发送到新对话（没有跳转，面板留在原处）。它现在就在侧栏的会话列表里，是个普通会话：随时点「打开该对话」去看进度、打断或应答审批；跑完回这里点「检查文件」。'
                        : '任务卡已预填到新对话的输入框（没有跳转）。点「打开该对话」，确认内容后按回车发送即可；跑完回这里点「检查文件」。',
                    ),
                    h(
                      'div',
                      { className: 'pdb-inline' },
                      h(Button, { small: true, variant: 'primary', onClick: () => openConversation(targetSession) && onClose() }, '打开该对话'),
                      h('span', { className: 'pdb-hint' }, `会话 ${targetSession}`),
                    ),
                  )
                : h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
                    h('div', { className: 'pdb-warn' }, '当前 DSH 没有暴露会话接口（或发送被拒绝），请手动新建对话并粘贴下面的任务卡。'),
                    h(Button, { small: true, onClick: () => copy(prepared.taskCard, '任务卡已复制') }, '复制任务卡'),
                  ),
              h(
                'div',
                { className: 'pdb-inline' },
                h(Button, { small: true, onClick: () => copy(prepared.taskCard, '任务卡已复制') }, '复制任务卡'),
                h(Button, { small: true, variant: 'ghost', onClick: () => copy(prepared.detailPath, '路径已复制') }, '复制路径'),
                h(Button, { small: true, variant: 'ghost', onClick: checkFile, disabled: busy === 'check' }, busy === 'check' ? '检查中…' : '检查文件'),
              ),
              check
                ? h(
                    'div',
                    { className: 'pdb-inline' },
                    h(Badge, { tone: check.exists ? 'ok' : 'muted' }, taskLabel),
                    h(
                      'span',
                      { className: 'pdb-hint' },
                      check.exists
                        ? `${Math.max(1, Math.round((check.bytes || 0) / 1024))} KiB · 检查于 ${check.checkedAt}`
                        : `检查于 ${check.checkedAt}${check.snapshotExists ? '' : '（连结构快照也不在，可能已被移动）'}`,
                    ),
                  )
                : null,
              check?.refused ? h('div', { className: 'pdb-warn' }, '该路径不是普通文件（可能是符号链接），已拒绝读取。') : null,
              check?.preview
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    h('div', { className: 'pdb-section-title' }, '详细文档开头（前 4000 字符）'),
                    h('pre', { className: 'pdb-feishu-preview', style: { maxHeight: 200 } }, check.preview),
                  )
                : null,
            )
          : null,
      )
    }

    /* ============================== database: structure pane ============================== */

    function StructurePane({ connection, sessionId, notify, onCatalog }) {
      const mysql = connection.engine === 'mysql'
      const [scope, setScope] = useState(connection.database || (mysql ? '' : 'public'))
      const [scopeOptions, setScopeOptions] = useState([])
      const [tables, setTables] = useState([])
      const [search, setSearch] = useState('')
      const [selectedTable, setSelectedTable] = useState('')
      const [preview, setPreview] = useState(null)
      const [page, setPage] = useState(1)
      const [pageSize, setPageSize] = useState(20)
      const [order, setOrder] = useState({ column: null, direction: 'asc' })
      const [loadingScope, setLoadingScope] = useState(false)
      const [loadingTables, setLoadingTables] = useState(false)
      const [loadingPreview, setLoadingPreview] = useState(false)
      const [error, setError] = useState('')

      useEffect(() => {
        let cancelled = false
        setScopeOptions([])
        setTables([])
        setSelectedTable('')
        setPreview(null)
        setError('')
        const load = async () => {
          setLoadingScope(true)
          try {
            const payload = await request('/metadata/list', {
              method: 'POST',
              body: { connectionId: connection.id, level: mysql ? 'databases' : 'schemas' },
              sessionId,
            })
            if (cancelled) return
            const names = (payload.items || payload.databases || payload.schemas || []).map((item) => (typeof item === 'string' ? item : item.name)).filter(Boolean)
            setScopeOptions(names)
            setScope((current) => {
              if (current && names.includes(current)) return current
              if (mysql && connection.database && names.includes(connection.database)) return connection.database
              return names[0] || current
            })
          } catch (failure) {
            if (!cancelled) setError(errorMessage(failure))
          } finally {
            if (!cancelled) setLoadingScope(false)
          }
        }
        load()
        return () => {
          cancelled = true
        }
      }, [connection.id, connection.database, connection.engine, mysql, sessionId])

      useEffect(() => {
        if (!scope) return undefined
        let cancelled = false
        setLoadingTables(true)
        setError('')
        const timer = setTimeout(async () => {
          try {
            const payload = await request('/metadata/list', {
              method: 'POST',
              body: { connectionId: connection.id, level: 'tables', database: mysql ? scope : connection.database, schema: mysql ? undefined : scope, search: search.trim() || undefined },
              sessionId,
            })
            if (cancelled) return
            const rows = (payload.items || payload.tables || []).map((item) => (typeof item === 'string' ? { name: item } : item))
            setTables(rows)
            onCatalog?.({ scope, schema: mysql ? undefined : scope, database: mysql ? scope : connection.database, tables: rows })
          } catch (failure) {
            if (!cancelled) setError(errorMessage(failure))
          } finally {
            if (!cancelled) setLoadingTables(false)
          }
        }, 220)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [connection.id, connection.database, mysql, onCatalog, scope, search, sessionId])

      const loadPreview = useCallback(
        async (table, targetPage, requestedOrder) => {
          if (!table) return
          setLoadingPreview(true)
          setError('')
          try {
            const activeOrder = requestedOrder || order
            const payload = await request('/metadata/preview', {
              method: 'POST',
              body: {
                connectionId: connection.id,
                table,
                database: mysql ? scope : connection.database,
                schema: mysql ? undefined : scope,
                page: targetPage,
                pageSize,
                orderBy: activeOrder.column || undefined,
                direction: activeOrder.column ? activeOrder.direction : undefined,
              },
              sessionId,
            })
            setPreview(payload)
          } catch (failure) {
            setPreview(null)
            setError(errorMessage(failure))
          } finally {
            setLoadingPreview(false)
          }
        },
        [connection.database, connection.id, mysql, order, pageSize, scope, sessionId],
      )

      useEffect(() => {
        if (selectedTable) loadPreview(selectedTable, page)
        return undefined
      }, [loadPreview, page, selectedTable])

      useEffect(() => {
        if (!selectedTable || !preview?.columns?.length) return
        onCatalog?.({
          scope,
          schema: mysql ? undefined : scope,
          database: mysql ? scope : connection.database,
          tables: tables.map((table) => (table.name === selectedTable ? { ...table, columns: preview.columns } : table)),
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [preview, selectedTable])

      const selectTable = (table) => {
        setSelectedTable(table)
        setPage(1)
        setOrder({ column: null, direction: 'asc' })
        setPreview(null)
      }

      const sortBy = (column) => {
        const next = !order.column
          ? { column: column.name, direction: 'asc' }
          : order.column !== column.name
            ? { column: column.name, direction: 'asc' }
            : { column: column.name, direction: order.direction === 'asc' ? 'desc' : 'asc' }
        setOrder(next)
        setPage(1)
      }

      const total = preview?.total
      const pageCount = typeof total === 'number' ? Math.max(1, Math.ceil(total / pageSize)) : null

      return h(
        'div',
        { className: 'pdb-split' },
        h(
          'div',
          { className: 'pdb-side', style: { width: 232 } },
          h(
            'div',
            { className: 'pdb-side-head' },
            h('span', { className: 'pdb-side-title' }, mysql ? '数据库' : 'Schema'),
            loadingScope ? h(Spinner, { label: '' }) : null,
          ),
          h(
            'div',
            { className: 'pdb-side-actions', style: { flexDirection: 'column', alignItems: 'stretch', gap: 6 } },
            h(
              'select',
              { className: 'pdb-select', style: { width: '100%' }, value: scope, onChange: (event) => { setScope(event.target.value); setSelectedTable(''); setPreview(null) } },
              scopeOptions.length === 0 ? h('option', { value: scope }, scope || '（无）') : null,
              scopeOptions.map((name) => h('option', { key: name, value: name }, name)),
            ),
            h('input', { className: 'pdb-input', style: { width: '100%', marginTop: 6 }, placeholder: '搜索表名…', value: search, onChange: (event) => setSearch(event.target.value) }),
          ),
          h(
            'div',
            { className: 'pdb-side-list' },
            loadingTables
              ? h(Spinner, { label: '加载表…' })
              : tables.length === 0
                ? h('div', { className: 'pdb-hint', style: { padding: 8 } }, '没有匹配的表')
                : h(
                    'div',
                    { className: 'pdb-tree' },
                    tables.map((table) =>
                      h(
                        'div',
                        {
                          key: table.name,
                          className: cx('pdb-tree-item', selectedTable === table.name && 'active'),
                          title: table.name,
                          onClick: () => selectTable(table.name),
                        },
                        h('span', { className: 'ico' }, '▤'),
                        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, table.name),
                      ),
                    ),
                  ),
          ),
        ),
        h(
          'div',
          { className: 'pdb-main' },
          h(
            'div',
            { className: 'pdb-toolbar' },
            h('strong', { style: { fontSize: 12.5 } }, selectedTable || '选择一张表'),
            preview?.limitNotice ? h('span', { className: 'pdb-limit-note', title: preview.limitNotice }, preview.limitNotice) : null,
            h('span', { className: 'pdb-toolbar-right' },
              h(
                'select',
                { className: 'pdb-select', value: String(pageSize), onChange: (event) => { setPageSize(Number(event.target.value)); setPage(1) } },
                [10, 20, 50].map((size) => h('option', { key: size, value: size }, `每页 ${size} 行`)),
              ),
              h(Button, { small: true, disabled: !preview?.rows?.length, onClick: async () => { const ok = await copyText(tsvFrom(preview.columns || [], preview.rows || [])); notify(ok ? '已复制当前页' : '复制失败', ok ? 'ok' : 'err') } }, '复制本页'),
              h(Button, { small: true, disabled: !selectedTable, onClick: () => loadPreview(selectedTable, page) }, loadingPreview ? '刷新中…' : '刷新'),
            ),
          ),
          error ? h('div', { className: 'pdb-error' }, error) : null,
          !selectedTable
            ? h(Empty, { title: '浏览表结构与数据' }, '从左侧选择一张表。预览默认最多 50 行，仅执行只读查询。')
            : loadingPreview && !preview
              ? h('div', { className: 'pdb-pane' }, h(Spinner, { label: '读取表数据…' }))
              : preview
                ? h(
                    'div',
                    { className: 'pdb-pane' },
                    h(DataTable, { columns: preview.columns || [], rows: preview.rows || [], sort: order.column ? { index: (preview.columns || []).findIndex((column) => column.name === order.column), direction: order.direction } : null, onSort: sortBy, emptyText: '表为空' }),
                    h(
                      'div',
                      { className: 'pdb-toolbar', style: { borderBottom: 0, borderTop: '1px solid var(--dsw-alias-border-l1)' } },
                      h('span', { className: 'pdb-hint' }, typeof total === 'number' ? `共 ${total} 行` : '总行数未知'),
                      h('span', { className: 'pdb-toolbar-right' },
                        h(Button, { small: true, disabled: page <= 1, onClick: () => setPage((value) => Math.max(1, value - 1)) }, '上一页'),
                        h('span', { className: 'pdb-hint' }, `第 ${page} 页${pageCount ? ` / ${pageCount}` : ''}`),
                        h(Button, { small: true, disabled: !preview.hasMore, onClick: () => setPage((value) => value + 1) }, '下一页'),
                      ),
                    ),
                  )
                : null,
        ),
      )
    }

    /* ============================== database: query pane ============================== */

    function ResultBlock({ result, ordinal, connection, sessionId, notify }) {
      const [sort, setSort] = useState(null)
      const [page, setPage] = useState(1)
      const [pageSize, setPageSize] = useState(100)
      const rows = useMemo(() => {
        if (!result?.rows || !sort) return result?.rows || []
        return sortRows(result.rows, sort.index, sort.direction)
      }, [result?.rows, sort])
      const columns = result?.columns || []
      const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
      const safePage = Math.min(page, pageCount)
      const visibleRows = rows.slice((safePage - 1) * pageSize, safePage * pageSize)
      useEffect(() => {
        setPage(1)
      }, [result?.resultId, sort])
      const sortBy = (column, index) => {
        setSort((current) =>
          !current || current.index !== index
            ? { index, direction: 'asc' }
            : { index, direction: current.direction === 'asc' ? 'desc' : 'asc' },
        )
      }
      const exportAs = async (format) => {
        try {
          const payload = await request('/results/export', {
            method: 'POST',
            body: { connectionId: connection.id, resultId: result.resultId, format },
            sessionId,
          })
          downloadText(payload.filename, payload.content, payload.contentType)
          notify(`已导出 ${payload.rowCount} 行`, 'ok')
        } catch (failure) {
          notify(errorMessage(failure), 'err')
        }
      }
      return h(
        'div',
        { className: 'pdb-pane', style: { borderTop: '1px solid var(--pdb-line)', maxHeight: '46vh' } },
        h(
          'div',
          { className: 'pdb-toolbar' },
          h('strong', { style: { fontSize: 12 } }, `语句 ${Number.isFinite(result.idx) ? result.idx + 1 : ordinal || 1}`),
          result.ok ? h(Badge, { tone: 'ok' }, `${result.rowCount} 行 · ${formatDuration(result.durationMs)}`) : h(Badge, { tone: 'err' }, '失败'),
          result.truncated ? h(Badge, { tone: 'warn' }, '已截断') : null,
          h('span', { className: 'pdb-toolbar-right' },
            h(Button, { small: true, disabled: !visibleRows.length, onClick: async () => { const ok = await copyText(tsvFrom(columns, visibleRows)); notify(ok ? '已复制本页结果' : '复制失败', ok ? 'ok' : 'err') } }, '复制本页'),
            h(Button, { small: true, disabled: !result.resultId, onClick: () => exportAs('csv') }, '导出 CSV'),
            h(Button, { small: true, disabled: !result.resultId, onClick: () => exportAs('json') }, '导出 JSON'),
          ),
        ),
        result.ok
          ? h(DataTable, { columns, rows: visibleRows, sort, onSort: sortBy, emptyText: '查询没有返回行' })
          : h('div', { className: 'pdb-error' }, `${result.error?.category ? `[${result.error.category}] ` : ''}${result.error?.message || '执行失败'}`),
        result.ok && rows.length
          ? h(
              'div',
              { className: 'pdb-toolbar', style: { borderTop: '1px solid var(--dsw-alias-border-l2)' } },
              h('span', { className: 'pdb-muted', style: { fontSize: 12 } },
                `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, rows.length)} / ${rows.length} 行`),
              h('span', { className: 'pdb-toolbar-right' },
                h(Button, { small: true, disabled: safePage <= 1, onClick: () => setPage((value) => Math.max(1, value - 1)) }, '上一页'),
                h(Button, { small: true, disabled: safePage >= pageCount, onClick: () => setPage((value) => Math.min(pageCount, value + 1)) }, '下一页'),
                h('select', {
                  className: 'pdb-select',
                  value: pageSize,
                  onChange: (event) => { setPageSize(Number(event.target.value)); setPage(1) },
                  'aria-label': '每页行数',
                }, [50, 100, 200, 500].map((size) => h('option', { key: size, value: size }, `${size} 行/页`))),
              ),
            )
          : null,
      )
    }

    function QueryPane({ connection, sessionId, notify, catalog }) {
      const [tabs, setTabs] = useState(() => [{ id: 'tab-1', title: '查询 1', sql: '', database: connection.database || '', result: null, running: false, error: '', selection: null }])
      const [activeId, setActiveId] = useState('tab-1')
      const [databases, setDatabases] = useState([])
      const [history, setHistory] = useState([])
      const [showHistory, setShowHistory] = useState(false)
      const counter = useRef(2)
      const active = tabs.find((tab) => tab.id === activeId) || tabs[0]

      useEffect(() => {
        let cancelled = false
        request('/metadata/list', { method: 'POST', body: { connectionId: connection.id, level: 'databases' }, sessionId })
          .then((payload) => {
            if (cancelled) return
            setDatabases((payload.items || payload.databases || []).map((item) => (typeof item === 'string' ? item : item.name)).filter(Boolean))
          })
          .catch(() => {})
        return () => {
          cancelled = true
        }
      }, [connection.id, sessionId])

      const loadHistory = useCallback(async () => {
        try {
          const payload = await request('/query/history?limit=30', { sessionId })
          setHistory(payload.history || [])
        } catch {
          setHistory([])
        }
      }, [sessionId])

      useEffect(() => {
        loadHistory()
      }, [loadHistory])

      const patchTab = (id, patch) =>
        setTabs((current) => current.map((tab) => (tab.id === id ? { ...tab, ...(typeof patch === 'function' ? patch(tab) : patch) } : tab)))

      const addTab = () => {
        if (tabs.length >= MAX_TABS) return notify(`最多同时打开 ${MAX_TABS} 个查询标签`, 'err')
        const id = `tab-${counter.current}`
        counter.current += 1
        setTabs((current) => [...current, { id, title: `查询 ${current.length + 1}`, sql: '', database: active?.database || connection.database || '', result: null, running: false, error: '', selection: null }])
        setActiveId(id)
      }

      const closeTab = (id) => {
        setTabs((current) => {
          const next = current.filter((tab) => tab.id !== id)
          if (next.length === 0) {
            const fresh = { id: `tab-${counter.current}`, title: '查询 1', sql: '', database: connection.database || '', result: null, running: false, error: '', selection: null }
            counter.current += 1
            setActiveId(fresh.id)
            return [fresh]
          }
          if (id === activeId) setActiveId(next[next.length - 1].id)
          return next
        })
      }

      const completions = useMemo(() => {
        const list = []
        for (const keyword of SQL_KEYWORDS) list.push({ label: keyword.toUpperCase(), kind: 'keyword' })
        for (const table of catalog?.tables || []) {
          list.push({ label: table.name, kind: 'table', insert: quoteName(connection.engine, table.name) })
          for (const column of table.columns || []) list.push({ label: column.name, kind: 'column' })
        }
        return list
      }, [catalog, connection.engine])

      const run = async () => {
        if (!active) return
        const sql = active.selection && active.selection.text?.trim() ? active.selection.text : active.sql
        if (!sql.trim()) return notify('SQL 为空', 'err')
        patchTab(active.id, { running: true, error: '', result: null })
        try {
          const payload = await request('/query', { method: 'POST', body: { connectionId: connection.id, sql, database: active.database || undefined, timeoutMs: 30000 }, sessionId })
          patchTab(active.id, { running: false, result: payload })
          loadHistory()
        } catch (failure) {
          patchTab(active.id, { running: false, error: errorMessage(failure) })
        }
      }

      const formatActive = () => {
        if (!active) return
        patchTab(active.id, { sql: formatSql(active.sql), selection: null })
      }

      const useHistory = (entry) => {
        if (!active) return
        patchTab(active.id, { sql: entry.sql, database: entry.database || active.database })
        setShowHistory(false)
      }

      const statements = active?.result?.statements || []

      return h(
        'div',
        { className: 'pdb-pane' },
        h(
          'div',
          { className: 'pdb-qtabs' },
          tabs.map((tab) =>
            h(
              'div',
              { key: tab.id, className: cx('pdb-qtab', tab.id === activeId && 'active'), onClick: () => {
                setActiveId(tab.id)
                setTabs((current) => current.map((item) => (item.id === tab.id ? { ...item, selection: null } : item)))
              }, title: tab.title },
              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, tab.title),
              h('button', { type: 'button', className: 'x', onClick: (event) => { event.stopPropagation(); closeTab(tab.id) }, 'aria-label': '关闭标签' }, '×'),
            ),
          ),
          h(Button, { variant: 'ghost', small: true, onClick: addTab, title: '新建查询标签' }, '＋'),
        ),
        h(
          'div',
          { className: 'pdb-editor-toolbar' },
          connection.engine === 'mysql'
            ? h(
                'select',
                { className: 'pdb-select', value: active?.database || '', onChange: (event) => patchTab(active.id, { database: event.target.value }) },
                h('option', { value: '' }, '（默认库）'),
                databases.map((name) => h('option', { key: name, value: name }, name)),
              )
            : h(Badge, { tone: 'muted' }, `数据库 ${connection.database || 'postgres'}`),
          h(Button, { variant: 'primary', small: true, onClick: run, disabled: active?.running }, active?.running ? '执行中…' : '执行 ▶'),
          h(Button, { small: true, onClick: formatActive }, '格式化'),
          h(Button, { small: true, onClick: () => setShowHistory((value) => !value) }, showHistory ? '隐藏历史' : '历史'),
          h('span', { className: 'pdb-toolbar-right' },
            h('span', { className: 'pdb-hint' }, active?.selection?.text ? '将执行选中内容' : '执行全部语句'),
            h('span', { className: 'pdb-hint' }, h('span', { className: 'pdb-kbd' }, 'Ctrl'), '+', h('span', { className: 'pdb-kbd' }, 'Enter')),
          ),
        ),
        h('div', { className: 'pdb-hint', style: { padding: '0 12px 4px' } },
          '只允许 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN；执行超时 30 秒；单次最多 20 条 / 128 KiB；单语句结果最多 2000 行 / 4 MB；导出为前 2000 行。'),
        showHistory
          ? h(
              'div',
              { style: { maxHeight: 180, overflow: 'auto', margin: '0 14px 10px', border: '1px solid var(--pdb-line)', borderRadius: 10, background: 'var(--pdb-card)' } },
              history.length === 0
                ? h('div', { className: 'pdb-hint', style: { padding: 8 } }, '暂无历史（仅记录最近 50 条，不含结果数据）')
                : history.map((entry, index) =>
                    h(
                      'div',
                      { key: entry.id || index, className: 'pdb-tree-item', style: { cursor: 'pointer', margin: 2, display: 'block' }, onClick: () => useHistory(entry), title: entry.sql },
                      h('div', { style: { fontFamily: 'ui-monospace,monospace', fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, entry.sql),
                      h('div', { className: 'pdb-hint', style: { fontSize: 10.5 } }, `${formatTime(entry.at)}${entry.outcome ? ` · ${entry.outcome}` : ''}`),
                    ),
                  ),
            )
          : null,
        h(SqlEditor, {
          value: active?.sql || '',
          engine: connection.engine,
          completions,
          onRun: run,
          onChange: (value) => patchTab(active.id, { sql: value }),
          onSelectionChange: (selection) => patchTab(active.id, { selection }),
          placeholder: '只读 SQL；选中后在工具栏点“执行”只跑选中部分，Ctrl+Space 补全表/列',
        }),
        active?.selection?.text
          ? h('div', { className: 'pdb-note' }, `已选中 ${active.selection.text.split('\n').length} 行，将只执行选中内容。`)
          : null,
        active?.error ? h('div', { className: 'pdb-error' }, active.error) : null,
        active?.running ? h('div', { style: { padding: 12 } }, h(Spinner, { label: '执行中…' })) : null,
        active?.result
          ? h(
              'div',
              { className: 'pdb-scroll', style: { marginTop: 6 } },
              active.result.stopped ? h('div', { className: 'pdb-note' }, `执行在第 ${active.result.executedCount} 条后停止；未执行后续语句。`) : null,
              active.result.statements.map((statement, index) =>
                h(ResultBlock, { key: statement.idx ?? index, result: statement, ordinal: index + 1, connection, sessionId, notify }),
              ),
              h('div', { className: 'pdb-hint', style: { padding: '4px 12px 10px' } }, `单语句上限 ${active.result.limits?.maxResultRows || 2000} 行 / 4 MB；结果缓存 30 分钟。`),
            )
          : null,
      )
    }

    function quoteName(engine, name) {
      return engine === 'mysql' ? `\`${String(name).replace(/`/g, '``')}\`` : `"${String(name).replace(/"/g, '""')}"`
    }

    /* ============================== database: grants pane ============================== */

    function GrantsPane({ connections, sessionId, project, notify, onChanged }) {
      const [busy, setBusy] = useState('')
      const toggle = async (connection) => {
        setBusy(connection.id)
        try {
          if (connection.granted) await request(`/grants/${encodeURIComponent(connection.id)}`, { method: 'DELETE', sessionId })
          else await request('/grants', { method: 'POST', body: { connectionId: connection.id }, sessionId })
          notify(connection.granted ? '已撤销只读授权（立即生效）' : '已授予当前项目的只读访问', 'ok')
          await onChanged?.()
        } catch (failure) {
          notify(errorMessage(failure), 'err')
        } finally {
          setBusy('')
        }
      }
      if (!project?.hasProject) {
        return h(Empty, { title: '没有项目上下文' }, '只读授权绑定当前会话所在的项目目录。请从具体项目的对话中打开本面板。')
      }
      return h(
        'div',
        { className: 'pdb-pane' },
        h('div', { className: 'pdb-note' }, `本面板所在项目：${project.path}\n只读授权按项目隔离；撤销后立即生效。模型工具与界面共用同一授权。`),
        h(
          'div',
          { className: 'pdb-scroll', style: { padding: '4px 12px 12px' } },
          connections.length === 0
            ? h(Empty, { title: '还没有数据库连接' }, '先在左侧新建连接，再回到这里授予只读访问。')
            : connections.map((connection) =>
                h(
                  'div',
                  { key: connection.id, className: 'pdb-grant-row' },
                  h('div', { className: 'grow', style: { minWidth: 0 } },
                    h('div', { className: 'pdb-grant-name' }, connection.name),
                    h('div', { className: 'pdb-conn-meta' }, `${ENGINE_LABELS[connection.engine] || connection.engine} · ${connectionSubtitle(connection)}`),
                  ),
                  connection.granted ? h(Badge, { tone: 'ok' }, '已授权只读') : h(Badge, { tone: 'muted' }, '未授权'),
                  h(Button, { small: true, variant: connection.granted ? 'danger' : 'primary', disabled: busy === connection.id, onClick: () => toggle(connection) }, busy === connection.id ? '处理中…' : connection.granted ? '撤销' : '授予只读'),
                ),
              ),
        ),
      )
    }

    /* ============================== database: tab ============================== */

    function DatabaseTab({ sessionId, project, notify, disabled }) {
      const [connections, setConnections] = useState([])
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')
      const [selectedId, setSelectedId] = useState('')
      const [view, setView] = useState('structure')
      const [dialog, setDialog] = useState(null)
      const [testState, setTestState] = useState({})
      const [batchRunning, setBatchRunning] = useState(false)
      const [catalog, setCatalog] = useState({ tables: [] })

      const refresh = useCallback(async () => {
        if (!sessionId) {
          setConnections([])
          return
        }
        setLoading(true)
        setError('')
        try {
          const payload = await request('/connections', { sessionId })
          const list = payload.connections || []
          setConnections(list)
          setSelectedId((current) => (list.some((item) => item.id === current) ? current : list[0]?.id || ''))
        } catch (failure) {
          setError(errorMessage(failure))
        } finally {
          setLoading(false)
        }
      }, [sessionId, project?.path])

      useEffect(() => {
        refresh()
      }, [refresh])

      const selected = connections.find((connection) => connection.id === selectedId) || null

      const testOne = async (connection) => {
        setTestState((current) => ({ ...current, [connection.id]: { loading: true } }))
        try {
          const payload = await request(`/connections/${encodeURIComponent(connection.id)}/test`, { method: 'POST', body: {}, sessionId })
          setTestState((current) => ({ ...current, [connection.id]: { result: payload.result } }))
        } catch (failure) {
          setTestState((current) => ({ ...current, [connection.id]: { result: { ok: false, error: failure.error || { message: errorMessage(failure) } } } }))
        }
      }

      const testAll = async () => {
        setBatchRunning(true)
        try {
          const payload = await request('/connections/batch-test', { method: 'POST', body: {}, sessionId })
          const next = {}
          for (const item of payload.results || []) next[item.id] = { result: item.result }
          setTestState(next)
          notify(payload.summary || '批量测试完成', payload.summary?.includes('失败') ? 'err' : 'ok')
        } catch (failure) {
          notify(errorMessage(failure), 'err')
        } finally {
          setBatchRunning(false)
        }
      }

      const remove = async (connection) => {
        try {
          await request(`/connections/${encodeURIComponent(connection.id)}`, { method: 'DELETE', sessionId })
          notify(`已删除本地连接 ${connection.name}（不会删除数据库中的任何数据）`, 'ok')
          setDialog(null)
          await refresh()
        } catch (failure) {
          notify(errorMessage(failure), 'err')
        }
      }

      if (disabled) {
        return h(Empty, { title: '未关联会话' }, '请在对话界面中打开此面板，以便识别项目目录；页头的项目下拉可切换到你的工作区项目。')
      }

      return h(
        'div',
        { className: 'pdb-split' },
        h(
          'div',
          { className: 'pdb-side' },
          h(
            'div',
            { className: 'pdb-side-head' },
            h('span', { className: 'pdb-side-title' }, '连接', h('span', { className: 'pdb-side-count' }, connections.length)),
            h(Button, { variant: 'ghost', small: true, onClick: refresh, disabled: loading }, '↻'),
          ),
          h(
            'div',
            { className: 'pdb-side-actions' },
            h(Button, { variant: 'primary', small: true, onClick: () => setDialog({ type: 'new' }) }, '新建'),
            h(Button, { small: true, onClick: () => setDialog({ type: 'import' }), disabled: connections.length >= 500 }, '导入'),
            h(Button, { small: true, onClick: () => setDialog({ type: 'export' }) }, '导出'),
            h(Button, { small: true, onClick: testAll, disabled: batchRunning || connections.length === 0 }, batchRunning ? '测试中…' : '全部测试'),
          ),
          error ? h('div', { className: 'pdb-error' }, error) : null,
          h(
            'div',
            { className: 'pdb-side-list' },
            loading && connections.length === 0
              ? h(Spinner, { label: '加载连接…' })
              : connections.length === 0
                ? h('div', { className: 'pdb-hint', style: { padding: 8 } }, '还没有连接。点“新建”添加 MySQL / PostgreSQL 连接。')
                : connections.map((connection) => {
                    const state = testState[connection.id]
                    return h(
                      'div',
                      {
                        key: connection.id,
                        className: cx('pdb-conn', connection.id === selectedId && 'active'),
                        onClick: () => setSelectedId(connection.id),
                      },
                      h(
                        'div',
                        { className: 'pdb-conn-top' },
                        h('span', { className: 'pdb-conn-ico', 'aria-hidden': 'true' }, ENGINE_GLYPH[connection.engine] || 'DB'),
                        h(
                          'div',
                          { className: 'pdb-conn-body' },
                          h(
                            'div',
                            { className: 'pdb-conn-line' },
                            h('span', { className: 'pdb-conn-name', title: connection.name }, connection.name),
                            connection.granted ? h(Badge, { tone: 'ok', title: '当前项目已授予只读访问' }, '只读') : null,
                            connection.hasPassword ? null : h(Badge, { tone: 'warn', title: '没有保存口令' }, '无口令'),
                          ),
                          h('div', { className: 'pdb-conn-meta', title: connectionSubtitle(connection) }, `${ENGINE_LABELS[connection.engine] || connection.engine} · ${connectionSubtitle(connection)}`),
                        ),
                      ),
                      state?.loading
                        ? h(Spinner, { label: '测试中…' })
                        : state?.result
                          ? h('div', { style: { marginTop: 2 } }, h(TestResultLine, { result: state.result }))
                          : null,
                      h(
                        'div',
                        { className: 'pdb-conn-actions' },
                        h(Button, { small: true, variant: 'ghost', onClick: (event) => { event.stopPropagation(); testOne(connection) } }, '测试'),
                        h(Button, { small: true, variant: 'ghost', onClick: (event) => { event.stopPropagation(); setDialog({ type: 'edit', connection }) } }, '编辑'),
                        h(Button, { small: true, variant: 'ghost', onClick: (event) => { event.stopPropagation(); setDialog({ type: 'delete', connection }) } }, '删除'),
                      ),
                    )
                  }),
          ),
          h('div', { className: 'pdb-side-foot' }, '口令加密保存，界面不回显；删除只影响本地配置。'),
        ),
        h(
          'div',
          { className: 'pdb-main' },
          selected
            ? h(
                React.Fragment,
                null,
                h(
                  'div',
                  { className: 'pdb-toolbar' },
                  h('strong', { style: { fontSize: 12.5 } }, selected.name),
                  h(Badge, { tone: 'muted' }, ENGINE_LABELS[selected.engine] || selected.engine),
                  selected.granted ? null : h(Badge, { tone: 'warn' }, '未授予只读'),
                  h(
                    'div',
                    { className: 'pdb-toolbar-right' },
                    h(Button, { key: 'analysis', small: true, variant: 'ghost', title: '把表结构导出成项目内的分析文档', onClick: () => setDialog({ type: 'analysis', connection: selected }) }, '分析文档'),
                    h(
                      'div',
                      { key: 'views', className: 'pdb-seg' },
                      h(Button, { key: 'structure', small: true, variant: view === 'structure' ? 'primary' : 'ghost', onClick: () => setView('structure') }, '表结构'),
                      h(Button, { key: 'query', small: true, variant: view === 'query' ? 'primary' : 'ghost', onClick: () => setView('query') }, 'SQL 查询'),
                      h(Button, { key: 'grants', small: true, variant: view === 'grants' ? 'primary' : 'ghost', onClick: () => setView('grants') }, '授权'),
                    ),
                  ),
                ),
                view === 'grants'
                  ? h(GrantsPane, { connections, sessionId, project, notify, onChanged: refresh })
                  : !selected.granted
                    ? h(
                        'div',
                        { className: 'pdb-pane' },
                        h(Empty, { title: '需要先授予只读访问' }, '界面与对话工具共用同一项目级授权。授权后只能执行只读查询；撤销立即生效。'),
                        h('div', { style: { display: 'flex', justifyContent: 'center', paddingBottom: 24 } },
                          h(Button, { variant: 'primary', onClick: async () => { if (!project?.hasProject) return notify('没有项目上下文，无法授权', 'err'); await request('/grants', { method: 'POST', body: { connectionId: selected.id }, sessionId }).then(() => refresh()).then(() => notify('已授予只读访问', 'ok')).catch((failure) => notify(errorMessage(failure), 'err')) } }, '授予当前项目只读访问'),
                        ),
                      )
                    : view === 'structure'
                      ? h(StructurePane, { key: selected.id, connection: selected, sessionId, notify, onCatalog: setCatalog })
                      : h(QueryPane, { key: selected.id, connection: selected, sessionId, notify, catalog }),
              )
            : h(Empty, { title: loading ? '正在加载…' : '选择或新建一个数据库连接' }, '支持 MySQL 与 PostgreSQL。连接配置保存在本机宿主数据目录，不会上传。'),
        ),
        dialog?.type === 'new' || dialog?.type === 'edit'
          ? h(ConnectionDialog, {
              mode: dialog.type,
              connection: dialog.connection,
              sessionId,
              notify,
              onClose: () => setDialog(null),
              onSaved: refresh,
            })
          : null,
        dialog?.type === 'delete'
          ? h(
              Modal,
              {
                title: '删除本地连接',
                onClose: () => setDialog(null),
                footer: [
                  h(Button, { key: 'cancel', variant: 'ghost', onClick: () => setDialog(null) }, '取消'),
                  h(Button, { key: 'ok', variant: 'danger', onClick: () => remove(dialog.connection) }, '删除'),
                ],
              },
              h('p', null, `确定删除「${dialog.connection.name}」的本地配置与口令？`),
              h('p', { className: 'pdb-hint' }, '只删除本机保存的连接配置、口令和项目授权；不会连接或修改数据库中的任何数据。'),
            )
          : null,
        dialog?.type === 'export' ? h(ExportDialog, { sessionId, connections, onClose: () => setDialog(null), notify }) : null,
        dialog?.type === 'analysis'
          ? h(AnalysisDialog, { connection: dialog.connection, sessionId, project, notify, onClose: () => setDialog(null) })
          : null,
        dialog?.type === 'import'
          ? h(ImportDialog, { sessionId, onClose: () => setDialog(null), onImported: refresh, notify })
          : null,
      )
    }

    /* ============================== git ============================== */

    const TASK_STATUS_TEXT = {
      running: '克隆中',
      succeeded: '已完成',
      failed: '失败',
      cancelled: '已取消',
    }

    function taskTone(status) {
      if (status === 'succeeded') return 'ok'
      if (status === 'failed') return 'err'
      if (status === 'running') return 'muted'
      return 'warn'
    }

    function GitTab({ sessionId, project, notify, disabled }) {
      const [git, setGit] = useState(null)
      const [checking, setChecking] = useState(false)
      const [url, setUrl] = useState('')
      const [parentDir, setParentDir] = useState(project?.path || '')
      const [repoName, setRepoName] = useState('')
      const [autoName, setAutoName] = useState(true)
      const [branch, setBranch] = useState('')
      const [preview, setPreview] = useState(null)
      const [previewError, setPreviewError] = useState('')
      const [tasks, setTasks] = useState([])
      const [cloning, setCloning] = useState(false)

      const projectPath = project?.path || ''
      const lastProjectPathRef = useRef(projectPath)

      useEffect(() => {
        const previous = lastProjectPathRef.current
        lastProjectPathRef.current = projectPath
        // Follow the picked project unless the user typed their own directory.
        setParentDir((current) => (!current || current === previous ? projectPath : current))
      }, [projectPath])

      const loadTasks = useCallback(async () => {
        if (!sessionId) return
        try {
          const payload = await request('/git/tasks?limit=20', { sessionId })
          setTasks(payload.tasks || [])
        } catch {
          // task list failures are non-fatal; the form still works
        }
      }, [sessionId, projectPath])

      const checkGit = useCallback(
        async (force) => {
          if (!sessionId) return
          setChecking(true)
          try {
            const payload = await request(`/git/capability${force ? '?refresh=1' : ''}`, { sessionId })
            setGit(payload.git)
          } catch (failure) {
            setGit({ available: false, message: errorMessage(failure) })
          } finally {
            setChecking(false)
          }
        },
        [sessionId, projectPath],
      )

      useEffect(() => {
        checkGit(false)
      }, [checkGit])

      useEffect(() => {
        loadTasks()
      }, [loadTasks])

      useEffect(() => {
        if (!tasks.some((task) => task.status === 'running')) return undefined
        const timer = setInterval(loadTasks, 1500)
        return () => clearInterval(timer)
      }, [loadTasks, tasks])

      useEffect(() => {
        if (!sessionId || !url.trim() || !parentDir.trim()) {
          setPreview(null)
          setPreviewError('')
          return undefined
        }
        let cancelled = false
        const timer = setTimeout(async () => {
          try {
            const payload = await request('/git/preview', {
              method: 'POST',
              body: { url: url.trim(), parentDir: parentDir.trim(), repoName: repoName.trim() || undefined, branch: branch.trim() || undefined },
              sessionId,
            })
            if (cancelled) return
            setPreview(payload)
            setPreviewError('')
            if (autoName && payload.repoName && payload.repoName !== repoName) setRepoName(payload.repoName)
          } catch (failure) {
            if (cancelled) return
            setPreview(null)
            setPreviewError(errorMessage(failure))
          }
        }, 320)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [autoName, branch, parentDir, repoName, sessionId, url])

      const pickDirectory = async () => {
        try {
          const workspace = hostContext?.get?.('uiWorkspace')
          const picked = await workspace?.pickDirectory?.()
          const value = typeof picked === 'string' ? picked : picked?.path || picked?.directory || ''
          if (value) setParentDir(value)
        } catch (failure) {
          notify(`目录选择器不可用，请直接输入绝对路径：${errorMessage(failure)}`, 'err')
        }
      }

      const clone = async () => {
        setCloning(true)
        try {
          const payload = await request('/git/clone', {
            method: 'POST',
            body: { url: url.trim(), parentDir: parentDir.trim(), repoName: repoName.trim() || undefined, branch: branch.trim() || undefined },
            sessionId,
          })
          notify('克隆任务已启动，可在右侧查看进度', 'ok')
          setTasks((current) => [payload.task, ...current.filter((task) => task.id !== payload.task.id)])
        } catch (failure) {
          notify(errorMessage(failure), 'err')
        } finally {
          setCloning(false)
        }
      }

      const cancel = async (task) => {
        try {
          const payload = await request(`/git/tasks/${encodeURIComponent(task.id)}/cancel`, { method: 'POST', sessionId })
          setTasks((current) => current.map((item) => (item.id === payload.task.id ? payload.task : item)))
          notify('已请求取消克隆', 'ok')
        } catch (failure) {
          notify(errorMessage(failure), 'err')
        }
      }

      if (disabled) {
        return h(Empty, { title: '未关联会话' }, '请在对话界面中打开此面板。克隆任务与当前会话绑定。')
      }

      const blocked = preview && preview.exists && preview.empty === false
      const targetPath = preview?.targetPath || ''

      return h(
        'div',
        { className: 'pdb-pane' },
        h(
          'div',
          { className: 'pdb-toolbar' },
          git?.available
            ? h(Badge, { tone: 'ok' }, `Git 可用 · ${git.version || ''}`)
            : checking
              ? h(Spinner, { label: '检测 Git…' })
              : h(Badge, { tone: 'err', title: git?.message || '' }, '未检测到 Git'),
          h('span', { className: 'pdb-toolbar-right' },
            h(Button, { small: true, onClick: () => checkGit(true), disabled: checking }, '重新检测'),
          ),
        ),
        git && !git.available
          ? h('div', { className: 'pdb-error' }, git.message || '本机没有可用的 git 命令，请先安装 Git 并确保它在 PATH 中。')
          : null,
        h(
          'div',
          { className: 'pdb-git' },
          h(
            'div',
            { className: 'pdb-git-form' },
            h('div', { className: 'pdb-section-title' }, '仓库地址'),
            h(
              Field,
              { label: 'HTTPS / SSH 地址', required: true, hint: '支持 GitHub、GitLab（含自建）及标准 Git。不要在地址中携带 Token 或口令。' },
              h('input', { className: 'pdb-input', value: url, placeholder: 'https://github.com/owner/repo.git 或 git@host:owner/repo.git', onChange: (event) => setUrl(event.target.value) }),
            ),
            h(
              Field,
              { label: '宿主可写父目录', required: true, hint: '选择本机可写目录，或直接填绝对路径（支持中文与空格）。' },
              h(
                'div',
                { className: 'pdb-inline' },
                h('input', { className: 'pdb-input', style: { flex: 1 }, value: parentDir, placeholder: 'D:\\Projects', onChange: (event) => setParentDir(event.target.value) }),
                h(Button, { small: true, onClick: pickDirectory }, '浏览…'),
                projectPath ? h(Button, { small: true, variant: 'ghost', onClick: () => setParentDir(projectPath) }, '项目目录') : null,
              ),
            ),
            h(
              'div',
              { className: 'pdb-grid2' },
              h(
                Field,
                { label: '仓库子目录名', hint: '留空则用仓库名；不覆盖非空目录。' },
                h('input', { className: 'pdb-input', value: repoName, placeholder: preview?.repoName || 'repo', onChange: (event) => { setAutoName(false); setRepoName(event.target.value) } }),
              ),
              h(
                Field,
                { label: '分支', hint: '留空使用远端默认分支。' },
                h('input', { className: 'pdb-input', value: branch, placeholder: 'main / develop', onChange: (event) => setBranch(event.target.value) }),
              ),
            ),
            previewError ? h('div', { className: 'pdb-error', style: { margin: 0 } }, previewError) : null,
            h(
              'div',
              null,
              h('div', { className: 'pdb-hint', style: { marginBottom: 4 } }, '最终克隆路径'),
              h('div', { className: 'pdb-path' }, targetPath || '（填写地址与父目录后显示）'),
            ),
            preview?.insecure
              ? h('div', { className: 'pdb-warn' }, '该地址使用明文 HTTP / git 协议，凭据与数据不会被传输层加密。建议改用 HTTPS 或 SSH。')
              : null,
            blocked
              ? h('div', { className: 'pdb-warn' }, '目标目录已存在且非空，不能覆盖。请换一个仓库子目录名或父目录。')
              : null,
            (preview?.warnings || []).map((warning, index) => h('div', { key: index, className: 'pdb-warn' }, warning)),
            h(
              'div',
              { className: 'pdb-inline', style: { marginTop: 4 } },
              h(Button, { variant: 'primary', onClick: clone, disabled: cloning || !preview?.targetPath || blocked || git?.available === false }, cloning ? '启动中…' : '开始克隆'),
              h('span', { className: 'pdb-hint' }, '克隆不运行仓库中的任何代码，也不会删除你已有的文件。'),
            ),
            h('div', { className: 'pdb-hint', style: { marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l1)' } }, '凭据：复用本机 git credential helper / SSH key。本插件不保存 Token，不关闭 TLS 或 SSH 主机校验。'),
          ),
          h(
            'div',
            { className: 'pdb-git-side' },
            h(
              'div',
              { className: 'pdb-inline' },
              h('strong', { style: { fontSize: 12 } }, '克隆任务'),
              h('span', { className: 'pdb-spacer' }),
              h(Button, { small: true, variant: 'ghost', onClick: loadTasks }, '刷新'),
            ),
            tasks.length === 0
              ? h(Empty, { title: '还没有克隆任务' }, '在左侧填写地址与目录后开始克隆。进度会实时显示在这里。')
              : tasks.map((task) =>
                  h(
                    'div',
                    { key: task.id, className: 'pdb-task' },
                    h(
                      'div',
                      { className: 'pdb-task-head' },
                      h(Badge, { tone: taskTone(task.status) }, TASK_STATUS_TEXT[task.status] || task.status),
                      task.protocol ? h(Badge, { tone: 'muted' }, task.protocol) : null,
                      task.branch ? h(Badge, { tone: 'muted' }, task.branch) : null,
                      h('span', { className: 'pdb-spacer' }),
                      task.status === 'running'
                        ? h(Button, { small: true, variant: 'danger', onClick: () => cancel(task) }, '取消')
                        : null,
                    ),
                    h('div', { className: 'pdb-task-url', title: task.url }, task.url),
                    task.status === 'running'
                      ? h(
                          'div',
                          { className: 'pdb-inline' },
                          h('div', { className: 'pdb-progress' }, h('div', { className: 'pdb-progress-bar', style: { width: `${Math.max(2, Number(task.progress?.percent) || 0)}%` } })),
                          h('span', { className: 'pdb-hint', style: { minWidth: 88, textAlign: 'right' } }, (task.progress?.phase || '准备中').slice(0, 40)),
                        )
                      : null,
                    h(
                      'div',
                      { className: 'pdb-inline' },
                      h('span', { className: 'pdb-path', style: { flex: 1 } }, task.targetPath || task.parentDir || ''),
                      h(Button, { small: true, variant: 'ghost', onClick: async () => { const ok = await copyText(task.targetPath || ''); notify(ok ? '路径已复制' : '复制失败', ok ? 'ok' : 'err') } }, '复制路径'),
                    ),
                    task.status === 'succeeded'
                      ? h('div', { className: 'pdb-hint' }, `完成于 ${formatTime(task.finishedAt)}${task.durationMs ? ` · ${formatDuration(task.durationMs)}` : ''}`)
                      : null,
                    task.status === 'failed' || task.status === 'cancelled'
                      ? h('div', { className: 'pdb-warn' }, `${task.message || (task.status === 'cancelled' ? '已取消' : '克隆失败')}${task.residualPath ? `\n可能残留目录：${task.residualPath}（不会自动删除，请手动确认后处理）` : ''}`)
                      : null,
                    task.status === 'running' && task.logTail?.length
                      ? h('div', { className: 'pdb-log' }, task.logTail.slice(-6).join('\n'))
                      : null,
                  ),
                ),
            h('div', { className: 'pdb-hint', style: { marginTop: 4 } }, '任务按会话隔离，只保留最近 1 小时；插件停用时会终止仍在运行的 git 进程。'),
          ),
        ),
      )
    }

    /* ============================== feishu ============================== */

    const FEISHU_SUBTABS = [
      ['read', '读取预览'],
      ['base', '多维表格'],
      ['write', '写入与回滚'],
      ['audit', '设置与审计'],
    ]
    const FEISHU_SCOPES = [
      ['full', '整篇'],
      ['outline', '大纲'],
      ['section', '按标题小节'],
      ['range', '按块区间'],
      ['keyword', '按关键词'],
    ]
    const FEISHU_DETAILS = [
      ['simple', '简单'],
      ['with-ids', '带块 ID'],
      ['full', '完整'],
    ]
    const FEISHU_FORMATS = [
      ['xml', 'XML'],
      ['markdown', 'Markdown'],
    ]
    const FEISHU_WRITE_LABELS = {
      append: '追加内容',
      str_replace: '文本替换',
      block_replace: '替换块',
      block_insert_after: '块后插入',
      block_copy_insert_after: '复制块插入',
      block_move_after: '移动块',
      block_delete: '删除块',
      overwrite: '整篇覆盖',
    }
    const FEISHU_RISKY = new Set(['block_delete', 'block_move_after', 'overwrite'])
    const FEISHU_TYPE_LABELS = {
      docx: '新版文档',
      doc: '旧版文档',
      bitable: '多维表格',
      wiki: '知识库文档',
      sheet: '电子表格',
      mindnote: '思维笔记',
      slides: '幻灯片',
      file: '云盘文件',
      folder: '文件夹',
    }

    function FeishuTab({ sessionId, project, notify, disabled }) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [subtab, setSubtab] = useState('read')
      const [link, setLink] = useState('')
      const [doc, setDoc] = useState(null)
      const [docBusy, setDocBusy] = useState(false)
      const [scope, setScope] = useState('full')
      const [detail, setDetail] = useState('with-ids')
      const [format, setFormat] = useState('xml')
      const [keyword, setKeyword] = useState('')
      const [startBlock, setStartBlock] = useState('')
      const [endBlock, setEndBlock] = useState('')
      const [reading, setReading] = useState(false)
      const [readResult, setReadResult] = useState(null)
      const [pendingConfirm, setPendingConfirm] = useState('')
      const [history, setHistory] = useState(null)
      const [searchQuery, setSearchQuery] = useState('')
      const [searchBusy, setSearchBusy] = useState(false)
      const [searchResult, setSearchResult] = useState(null)
      const [tables, setTables] = useState([])
      const [tableId, setTableId] = useState('')
      const [fields, setFields] = useState([])
      const [views, setViews] = useState([])
      const [viewId, setViewId] = useState('')
      const [recordLimit, setRecordLimit] = useState('100')
      const [recordOffset, setRecordOffset] = useState('0')
      const [fieldProjection, setFieldProjection] = useState('')
      const [sortJson, setSortJson] = useState('')
      const [filterJson, setFilterJson] = useState('')
      const [recordsResult, setRecordsResult] = useState(null)
      const [baseBusy, setBaseBusy] = useState(false)
      const [writeCommand, setWriteCommand] = useState('append')
      const [writeContent, setWriteContent] = useState('')
      const [writePattern, setWritePattern] = useState('')
      const [writeBlockId, setWriteBlockId] = useState('')
      const [writeConfirm, setWriteConfirm] = useState(false)
      const [riskAck, setRiskAck] = useState(false)
      const [writeBusy, setWriteBusy] = useState(false)
      const [writeResult, setWriteResult] = useState(null)
      const [baseWriteOp, setBaseWriteOp] = useState('create')
      const [baseWriteJson, setBaseWriteJson] = useState('')
      // Bumped on every inspect so the auto-open effect runs once per link.
      const autoBaseRef = useRef('')

      const call = useCallback(
        (path, body) => request(path, { method: 'POST', body: body || {}, sessionId }),
        [sessionId, project?.path],
      )

      const refresh = useCallback(async () => {
        if (!sessionId) return
        try {
          const payload = await request('/feishu/state', { sessionId })
          setState(payload)
          setError('')
        } catch (failure) {
          setError(errorMessage(failure))
        }
      }, [sessionId, project?.path])

      useEffect(() => {
        refresh()
      }, [refresh])

      const guard = useCallback(async (action) => {
        try {
          setError('')
          await action()
        } catch (failure) {
          setError(errorMessage(failure))
          const code = failure?.error?.code
          if (code === 'FEISHU_CONFIRM_REQUIRED') setPendingConfirm(failure?.error?.details?.kind || 'read')
          if (code === 'FEISHU_REVISION_CONFLICT') {
            const current = failure?.error?.details?.currentRevisionId
            if (current) notify(`文档已被他人修改（当前修订 ${current}），已重新读取后请再试`, 'err')
          }
        }
      }, [notify])

      const inspect = useCallback(async (input) => {
        const value = String(input || link || '').trim()
        if (!value) {
          notify('请先粘贴飞书文档链接或 token', 'err')
          return
        }
        await guard(async () => {
          setDocBusy(true)
          try {
            const payload = await call('/feishu/inspect', { input: value })
            autoBaseRef.current = ''
            setDoc(payload.doc)
            setSubtab(payload.doc?.flow === 'base' ? 'base' : 'read')
            setReadResult(null)
            setRecordsResult(null)
            setTables([])
            setTableId('')
            setFields([])
            notify(`已解析：${payload.doc.title || payload.doc.tokenSuffix}`, 'ok')
            await refresh()
          } finally {
            setDocBusy(false)
          }
        })
      }, [call, guard, link, notify, refresh])

      const readDoc = useCallback(async (confirmed) => {
        await guard(async () => {
          setReading(true)
          try {
            const payload = await call('/feishu/read', {
              input: doc && doc.source === 'url' ? link.trim() : '',
              docKey: doc?.docKey || '',
              scope,
              detail,
              format,
              keyword: scope === 'section' || scope === 'keyword' ? keyword : '',
              startBlockId: scope === 'range' ? startBlock : '',
              endBlockId: scope === 'range' ? endBlock : '',
              confirm: Boolean(confirmed),
            })
            setReadResult(payload)
            setPendingConfirm('')
            if (payload.doc) setDoc({ ...payload.doc, source: doc?.source })
            await refresh()
          } finally {
            setReading(false)
          }
        })
      }, [call, detail, doc, endBlock, format, guard, keyword, link, refresh, scope, startBlock])

      const loadHistory = useCallback(async () => {
        await guard(async () => {
          const payload = await call('/feishu/doc/history', { docKey: doc?.docKey || '', confirm: true })
          setHistory(payload)
        })
      }, [call, doc, guard])

      const runSearch = useCallback(async () => {
        await guard(async () => {
          setSearchBusy(true)
          try {
            const payload = await call('/feishu/search', { query: searchQuery, pageSize: 15 })
            setSearchResult(payload)
          } finally {
            setSearchBusy(false)
          }
        })
      }, [call, guard, searchQuery])

      const fetchRecords = useCallback(async (table, view, limit, offset) => {
        await guard(async () => {
          setBaseBusy(true)
          try {
            const payload = await call('/feishu/base/records', {
              docKey: doc?.docKey || '',
              tableId: table,
              viewId: view || '',
              limit: Number(limit) || 100,
              offset: Number(offset) || 0,
              fieldNames: fieldProjection ? fieldProjection.split(',').map((item) => item.trim()).filter(Boolean) : undefined,
              sort: sortJson.trim() ? JSON.parse(sortJson) : undefined,
              filter: filterJson.trim() ? JSON.parse(filterJson) : undefined,
              confirm: true,
            })
            setRecordsResult(payload)
            if (payload.fields) setFields(payload.fields)
          } finally {
            setBaseBusy(false)
          }
        })
      }, [call, doc, fieldProjection, filterJson, guard, sortJson])

      /** Load tables, then preselect one (URL hint or first) with its fields, views and records. */
      const openBase = useCallback(async (preferredTableId, preferredViewId) => {
        await guard(async () => {
          setBaseBusy(true)
          try {
            const payload = await call('/feishu/base/tables', { docKey: doc?.docKey || '' })
            const list = payload.tables || []
            setTables(list)
            // Keep the table/view hints from the pasted link: the doc descriptor
            // returned here only carries identity, not the URL hints.
            if (payload.doc) setDoc({ ...payload.doc, tableId: doc?.tableId || '', viewId: doc?.viewId || '', source: doc?.source })
            const wanted = list.find((item) => item.tableId === preferredTableId)
            const target = wanted?.tableId || list[0]?.tableId || ''
            setTableId(target)
            if (!target) {
              setFields([])
              setViews([])
              setRecordsResult(null)
              notify('该多维表格没有可见的数据表，请确认当前账号权限', 'err')
              await refresh()
              return
            }
            const [fieldPayload, viewPayload] = await Promise.all([
              call('/feishu/base/fields', { docKey: doc?.docKey || '', tableId: target }),
              call('/feishu/base/views', { docKey: doc?.docKey || '', tableId: target }),
            ])
            setFields(fieldPayload.fields || fieldPayload.list || [])
            const viewList = viewPayload.views || []
            setViews(viewList)
            const view = viewList.some((item) => item.viewId === preferredViewId) ? preferredViewId : ''
            setViewId(view)
            setRecordsResult(null)
            await refresh()
            await fetchRecords(target, view, recordLimit, recordOffset)
          } finally {
            setBaseBusy(false)
          }
        })
      }, [call, doc, fetchRecords, guard, notify, recordLimit, recordOffset, refresh])

      const loadTables = useCallback(async () => {
        await openBase('', '')
      }, [openBase])

      const loadTableMeta = useCallback(async (id) => {
        if (!id) return
        await guard(async () => {
          setBaseBusy(true)
          try {
            const [fieldPayload, viewPayload] = await Promise.all([
              call('/feishu/base/fields', { docKey: doc?.docKey || '', tableId: id }),
              call('/feishu/base/views', { docKey: doc?.docKey || '', tableId: id }),
            ])
            setFields(fieldPayload.fields || fieldPayload.list || [])
            setViews(viewPayload.views || [])
            setViewId('')
            setRecordsResult(null)
          } finally {
            setBaseBusy(false)
          }
        })
      }, [call, doc, guard])

      const loadRecords = useCallback(async () => {
        if (!tableId) {
          notify('请先点「读取数据表」并选择一张数据表', 'err')
          return
        }
        await fetchRecords(tableId, viewId, recordLimit, recordOffset)
      }, [fetchRecords, notify, recordLimit, recordOffset, tableId, viewId])

      // A Bitable link with ?table=/?view= should show data immediately instead
      // of waiting for two manual clicks. Runs once per inspected link.
      useEffect(() => {
        if (subtab !== 'base' || !doc || doc.flow !== 'base') return
        const key = doc.docKey
        if (autoBaseRef.current === key) return
        autoBaseRef.current = key
        openBase(doc.tableId || '', doc.viewId || '')
      }, [doc, openBase, subtab])

      const confirmThenRun = useCallback(async () => {
        const kind = pendingConfirm
        await guard(async () => {
          if (kind === 'write-confirm') {
            setWriteConfirm(true)
            setPendingConfirm('')
            notify('已勾选写入确认，请再次点击「执行写入」', 'ok')
            return
          }
          await call('/feishu/read/confirm', {
            input: doc && doc.source === 'url' ? link.trim() : '',
            docKey: doc?.docKey || '',
          })
          setPendingConfirm('')
          await refresh()
          // A Bitable is confirmed the same way, but the follow-up read must go
          // through the base surface, not the document reader.
          if (doc?.flow === 'base') await openBase(doc.tableId || '', doc.viewId || '')
          else await readDoc(true)
        })
      }, [call, doc, guard, link, notify, openBase, pendingConfirm, readDoc, refresh])

      const submitWrite = useCallback(async (dryRun) => {
        if (!writeConfirm) {
          notify('请先勾选「我已确认这次写入」', 'err')
          setPendingConfirm('write-confirm')
          return
        }
        if (FEISHU_RISKY.has(writeCommand) && !riskAck) {
          notify('删除、移动与整篇覆盖属于高风险操作，需再勾选风险确认', 'err')
          return
        }
        await guard(async () => {
          setWriteBusy(true)
          try {
            const payload = await call('/feishu/write', {
              docKey: doc?.docKey || '',
              command: writeCommand,
              content: writeCommand === 'block_delete' || writeCommand === 'block_move_after' ? '' : writeContent,
              pattern: writeCommand === 'str_replace' ? writePattern : '',
              blockId: writeBlockId,
              format,
              expectedRevisionId: readResult?.revisionId || 0,
              dryRun: Boolean(dryRun),
              confirm: true,
            })
            setWriteResult(payload)
            if (payload.doc) setDoc({ ...payload.doc, source: doc?.source })
            notify(dryRun ? '预演完成（未写入）' : `写入成功：${payload.result}`, 'ok')
            await refresh()
          } finally {
            setWriteBusy(false)
          }
        })
      }, [call, doc, format, guard, notify, readResult, refresh, riskAck, writeBlockId, writeCommand, writeConfirm, writeContent, writePattern])

      const revertRollback = useCallback(async (rollbackId) => {
        await guard(async () => {
          await call('/feishu/doc/revert', { rollbackId, confirm: true })
          notify('已发起回滚', 'ok')
          await refresh()
        })
      }, [call, guard, notify, refresh])

      const submitBaseWrite = useCallback(async () => {
        if (!writeConfirm) {
          notify('请先勾选「我已确认这次写入」', 'err')
          setPendingConfirm('write-confirm')
          return
        }
        await guard(async () => {
          setBaseBusy(true)
          try {
            const parsed = baseWriteJson.trim() ? JSON.parse(baseWriteJson) : undefined
            const body = { docKey: doc?.docKey || '', tableId, operation: baseWriteOp, confirm: true }
            if (baseWriteOp === 'create') body.records = parsed || []
            if (baseWriteOp === 'update') body.updates = parsed || {}
            if (baseWriteOp === 'delete') body.recordIds = parsed || []
            const payload = await call('/feishu/base/write', body)
            setWriteResult(payload)
            notify('多维表格写入完成，可在「写入与回滚」页查看快照与回滚', 'ok')
            await refresh()
          } finally {
            setBaseBusy(false)
          }
        })
      }, [baseWriteJson, baseWriteOp, call, doc, guard, notify, refresh, tableId, writeConfirm])

      const addGrant = useCallback(async (level) => {
        await guard(async () => {
          await call('/feishu/grants', { docKey: doc?.docKey || '', input: doc ? '' : link.trim(), level })
          notify(level === 'write' ? '已授予可写' : '已授予只读', 'ok')
          await refresh()
        })
      }, [call, doc, guard, link, notify, refresh])

      const removeGrant = useCallback(async (docKey) => {
        await guard(async () => {
          await call('/feishu/grants/remove', { docKey })
          notify('已撤销授权', 'ok')
          await refresh()
        })
      }, [call, guard, notify, refresh])

      const saveSettings = useCallback(async (patch) => {
        await guard(async () => {
          await call('/feishu/settings', { patch })
          await refresh()
        })
      }, [call, guard, refresh])

      const capability = state?.capability
      const settings = state?.settings || {}
      const grants = state?.grants || []
      const recent = state?.recent || []
      const rollbacks = state?.rollbacks || []
      const audit = state?.audit || []
      const writeCommands = state?.writeCommands || []
      const limits = state?.limits || {}

      if (disabled) {
        return h(Empty, { title: '未关联会话' }, '请从对话界面打开面板，以便识别项目目录与飞书授权。')
      }

      const capabilityCard = h(
        'div',
        { className: 'pdb-feishu-card' },
        h(
          'div',
          { className: 'pdb-inline' },
          h('span', { className: 'pdb-section-title' }, '外部能力'),
          capability?.available
            ? h(Badge, { tone: 'ok', title: capability.commandLabel || '' }, `lark-cli ${capability.version || ''}`)
            : h(Badge, { tone: 'err' }, '未检测到 lark-cli'),
          capability?.auth?.ready ? h(Badge, { tone: 'ok' }, `已登录 · ${capability.auth.userName || capability.auth.identity || ''}`) : h(Badge, { tone: 'warn' }, '未登录'),
          h(Button, { small: true, variant: 'ghost', onClick: refresh }, '刷新'),
        ),
        capability?.available ? null : h('div', { className: 'pdb-hint' }, capability?.hint || '请先安装并登录 lark-cli：npm install -g @larksuite/cli，然后执行 lark-cli auth login。'),
        capability?.features && !capability.features.search
          ? h('div', { className: 'pdb-warn' }, '当前账号缺少 search:docs:read 权限：关键词检索不可用，粘贴链接读取与多维表格仍可用。插件不会自动申请额外权限。')
          : null,
        capability?.auth?.missingScopes?.length
          ? h('div', { className: 'pdb-hint', title: capability.auth.missingScopes.join(' ') }, `缺失权限：${capability.auth.missingScopes.slice(0, 3).join(', ')}`)
          : null,
      )

      const linkCard = h(
        'div',
        { className: 'pdb-feishu-card' },
        h('span', { className: 'pdb-section-title' }, '链接解析'),
        h('input', {
          className: 'pdb-input',
          placeholder: '粘贴 docx / wiki / base 链接或 token',
          value: link,
          onChange: (event) => setLink(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter') inspect()
          },
        }),
        h(
          'div',
          { className: 'pdb-inline' },
          h(Button, { variant: 'primary', small: true, disabled: docBusy, onClick: () => inspect() }, docBusy ? '解析中…' : '解析链接'),
          doc ? h(Badge, { tone: 'muted' }, FEISHU_TYPE_LABELS[doc.type] || doc.type) : null,
          doc ? h('span', { className: 'pdb-hint' }, `…${doc.tokenSuffix}`) : null,
        ),
        doc
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
              h('span', { className: 'pdb-conn-name', title: doc.title }, doc.title || '（无标题）'),
              doc.wiki ? h('span', { className: 'pdb-hint' }, `知识库节点 ${doc.wiki.nodeToken} → 目标 ${doc.wiki.objType}`) : null,
            )
          : null,
      )

      const searchCard = h(
        'div',
        { className: 'pdb-feishu-card' },
        h('span', { className: 'pdb-section-title' }, '关键词检索'),
        h(
          'div',
          { className: 'pdb-inline' },
          h('input', {
            className: 'pdb-input',
            style: { flex: 1 },
            placeholder: `≤${limits.searchQueryMax || 30} 字符`,
            value: searchQuery,
            onChange: (event) => setSearchQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') runSearch()
            },
          }),
          h(Button, { small: true, disabled: searchBusy, onClick: runSearch }, searchBusy ? '检索中…' : '检索'),
        ),
        h('div', { className: 'pdb-hint' }, '检索只返回当前账号可见的文档，单页最多 20 条；不提供“全部文档”列表。'),
        searchResult
          ? h(
              'div',
              { className: 'pdb-feishu-list' },
              searchResult.results?.length
                ? searchResult.results.map((item) =>
                    h(
                      'div',
                      { className: 'pdb-feishu-row', key: item.token || item.url },
                      h('span', { className: 'grow', title: item.title }, item.title || item.url || item.token),
                      h(Badge, { tone: 'muted' }, FEISHU_TYPE_LABELS[item.type] || item.type || ''),
                      h(Button, { small: true, variant: 'ghost', onClick: () => { setLink(item.url || item.token); inspect(item.url || item.token) } }, '解析'),
                    ),
                  )
                : h('div', { className: 'pdb-hint' }, '没有匹配结果（或该账号无权检索）。'),
            )
          : null,
      )

      const grantsCard = h(
        'div',
        { className: 'pdb-feishu-card' },
        h(
          'div',
          { className: 'pdb-inline' },
          h('span', { className: 'pdb-section-title' }, '文档授权'),
          h('span', { className: 'pdb-hint' }, `共 ${grants.length} 个`),
        ),
        doc
          ? h(
              'div',
              { className: 'pdb-inline' },
              h(Button, { small: true, onClick: () => addGrant('read') }, '授予只读'),
              h(Button, { small: true, variant: 'primary', onClick: () => addGrant('write') }, '授予可写'),
            )
          : h('div', { className: 'pdb-hint' }, '先解析一个文档，再授予授权。'),
        h(
          'div',
          { className: 'pdb-feishu-list' },
          grants.length
            ? grants.map((grant) =>
                h(
                  'div',
                  { className: 'pdb-feishu-row', key: grant.docKey },
                  h('span', { className: 'grow', title: grant.title }, grant.title || grant.docKey),
                  h(Badge, { tone: grant.level === 'write' ? 'warn' : 'muted' }, grant.level === 'write' ? '可写' : '只读'),
                  h('span', { className: 'pdb-hint' }, `…${grant.tokenSuffix || ''}`),
                  h(Button, { small: true, variant: 'ghost', onClick: () => removeGrant(grant.docKey) }, '撤销'),
                ),
              )
            : h('div', { className: 'pdb-hint' }, '当前项目还没有文档授权。读取只需首次确认，写入必须授予“可写”。'),
        ),
      )

      const recentCard = h(
        'div',
        { className: 'pdb-feishu-card' },
        h('span', { className: 'pdb-section-title' }, '最近使用'),
        recent.length
          ? h(
              'div',
              { className: 'pdb-feishu-list' },
              recent.slice(0, 10).map((item) =>
                h(
                  'div',
                  { className: 'pdb-feishu-row', key: item.docKey },
                  h('span', { className: 'pdb-grow grow', title: item.title }, item.title || item.docKey),
                  h(Badge, { tone: 'muted' }, FEISHU_TYPE_LABELS[item.type] || item.type || ''),
                  h(Button, { small: true, variant: 'ghost', onClick: () => { setLink(item.url || ''); inspect(item.url || item.docKey) } }, '打开'),
                ),
              ),
            )
          : h('div', { className: 'pdb-hint' }, '还没有读取记录。'),
      )

      const docHeader = h(
        'div',
        { className: 'pdb-toolbar' },
        h('span', { className: 'pdb-conn-name', style: { maxWidth: 320 }, title: doc?.title }, doc ? doc.title || doc.docKey : '尚未选择文档'),
        doc ? h(Badge, { tone: 'muted' }, FEISHU_TYPE_LABELS[doc.type] || doc.type) : null,
        doc ? h('span', { className: 'pdb-kbd' }, `…${doc.tokenSuffix}`) : null,
        readResult?.revisionId ? h(Badge, { tone: 'ok' }, `修订 ${readResult.revisionId}`) : null,
        h('span', { className: 'pdb-spacer', style: { flex: 1 } }),
        h(
          'div',
          { className: 'pdb-tabs' },
          FEISHU_SUBTABS.map(([id, label]) =>
            h('button', { key: id, type: 'button', className: cx('pdb-tab', subtab === id && 'active'), onClick: () => setSubtab(id) }, label),
          ),
        ),
      )

      const confirmBanner = pendingConfirm
        ? h(
            'div',
            { className: 'pdb-warn', style: { margin: '8px 12px' } },
            pendingConfirm === 'write-confirm'
              ? '写入需要用户当场确认：请勾选「我已确认这次写入」后再执行。'
              : doc?.flow === 'base'
                ? '该多维表格是首次读取，需要你确认一次数据边界。确认后本项目后续读取不再询问，并会直接加载这张表的记录。'
                : '该文档是首次读取，需要你确认一次数据边界。确认后本项目后续读取不再询问。',
            ' ',
            h(
              Button,
              { small: true, onClick: confirmThenRun },
              pendingConfirm === 'write-confirm' ? '知道了' : doc?.flow === 'base' ? '我确认并加载数据' : '我确认并继续读取',
            ),
          )
        : null

      const readPane = h(
        'div',
        { className: 'pdb-pane' },
        h(
          'div',
          { className: 'pdb-toolbar' },
          h(
            'select',
            { className: 'pdb-select', value: scope, onChange: (event) => setScope(event.target.value) },
            FEISHU_SCOPES.map(([value, label]) => h('option', { key: value, value }, label)),
          ),
          h(
            'select',
            { className: 'pdb-select', value: detail, onChange: (event) => setDetail(event.target.value) },
            FEISHU_DETAILS.map(([value, label]) => h('option', { key: value, value }, label)),
          ),
          h(
            'select',
            { className: 'pdb-select', value: format, onChange: (event) => setFormat(event.target.value) },
            FEISHU_FORMATS.map(([value, label]) => h('option', { key: value, value }, label)),
          ),
          scope === 'section' || scope === 'keyword'
            ? h('input', { className: 'pdb-input', placeholder: scope === 'section' ? '标题关键词' : '全文关键词，可用 a|b', value: keyword, onChange: (event) => setKeyword(event.target.value) })
            : null,
          scope === 'range'
            ? h('input', { className: 'pdb-input', placeholder: '起始块 ID', value: startBlock, onChange: (event) => setStartBlock(event.target.value) })
            : null,
          scope === 'range'
            ? h('input', { className: 'pdb-input', placeholder: '结束块 ID（空=文末）', value: endBlock, onChange: (event) => setEndBlock(event.target.value) })
            : null,
          h(Button, { variant: 'primary', small: true, disabled: reading || !doc, onClick: () => readDoc(false) }, reading ? '读取中…' : '读取'),
          h(Button, { small: true, variant: 'ghost', disabled: !doc, onClick: loadHistory }, '历史版本'),
        ),
        error ? h('div', { className: 'pdb-error' }, error) : null,
        confirmBanner,
        readResult
          ? h(
              'div',
              { className: 'pdb-inline', style: { padding: '6px 12px' } },
              h(Badge, { tone: 'ok' }, `${readResult.contentLength || 0} 字符`),
              readResult.truncated ? h(Badge, { tone: 'warn' }, '已截断') : null,
              readResult.scope ? h(Badge, { tone: 'muted' }, `scope=${readResult.scope}`) : null,
              readResult.tips?.length ? h('span', { className: 'pdb-hint', title: readResult.tips.join('\n') }, `${readResult.tips.length} 条提示`) : null,
            )
          : null,
        readResult?.outline?.length
          ? h(
              'div',
              { className: 'pdb-feishu-list', style: { padding: '0 12px', maxHeight: 150 } },
              readResult.outline.slice(0, 40).map((heading, index) =>
                h(
                  'div',
                  { className: 'pdb-feishu-row', key: index, style: { cursor: 'pointer' }, onClick: () => { setScope('section'); setKeyword(heading.text); readDoc(true) } },
                  h('span', { className: 'pdb-kbd' }, `H${heading.level ?? ''}`),
                  h('span', { className: 'grow' }, heading.text),
                ),
              ),
            )
          : null,
        h('div', { className: 'pdb-feishu-preview' }, reading ? '正在读取…' : readResult?.content || '选择读取方式后点击「读取」，正文会显示在这里。'),
        history
          ? h(
              'div',
              { className: 'pdb-feishu-list', style: { padding: '0 12px 10px', maxHeight: 160 } },
              h('div', { className: 'pdb-section-title' }, `历史版本（${history.entries?.length || 0} 条）`),
              (history.entries || []).map((entry) =>
                h(
                  'div',
                  { className: 'pdb-feishu-row', key: entry.historyVersionId },
                  h('span', { className: 'pdb-kbd' }, `rev ${entry.revisionId}`),
                  h('span', { className: 'grow', title: entry.name }, entry.name || entry.description || ''),
                  h('span', { className: 'pdb-hint' }, formatTime(entry.editTime)),
                ),
              ),
            )
          : null,
      )

      const fieldNames = (fields || []).map((field) => field.name).filter(Boolean)
      const recordColumns = [{ name: 'record_id' }, ...fieldNames.map((name) => ({ name }))]
      const recordRows = (recordsResult?.records || []).map((record) => [
        record.record_id || '',
        ...fieldNames.map((name) => baseCellText(record[name])),
      ])

      const basePane = h(
        'div',
        { className: 'pdb-pane' },
        h(
          'div',
          { className: 'pdb-toolbar' },
          h(Button, { small: true, disabled: baseBusy || !doc, onClick: loadTables }, baseBusy ? '加载中…' : '读取数据表'),
          h(
            'select',
            { className: 'pdb-select', value: tableId, onChange: (event) => { const value = event.target.value; setTableId(value); setRecordsResult(null); loadTableMeta(value).then(() => fetchRecords(value, '', recordLimit, recordOffset)) } },
            h('option', { value: '' }, '选择数据表'),
            tables.map((table) => h('option', { key: table.tableId, value: table.tableId }, table.name || table.tableId)),
          ),
          views.length
            ? h(
                'select',
                { className: 'pdb-select', value: viewId, onChange: (event) => { const value = event.target.value; setViewId(value); fetchRecords(tableId, value, recordLimit, recordOffset) } },
                h('option', { value: '' }, '全部视图'),
                views.map((view) => h('option', { key: view.viewId, value: view.viewId }, view.name || view.viewId)),
              )
            : null,
          h(Button, { variant: 'primary', small: true, disabled: baseBusy || !tableId, onClick: loadRecords }, '查询记录'),
        ),
        error ? h('div', { className: 'pdb-error' }, error) : null,
        h(
          'div',
          { className: 'pdb-toolbar' },
          h('input', { className: 'pdb-input', style: { width: 110 }, placeholder: '字段投影 a,b', value: fieldProjection, onChange: (event) => setFieldProjection(event.target.value) }),
          h('input', { className: 'pdb-input', style: { width: 90 }, placeholder: 'limit', value: recordLimit, onChange: (event) => setRecordLimit(event.target.value) }),
          h('input', { className: 'pdb-input', style: { width: 90 }, placeholder: 'offset', value: recordOffset, onChange: (event) => setRecordOffset(event.target.value) }),
          h('input', { className: 'pdb-input', style: { flex: 1, minWidth: 160 }, placeholder: '排序 JSON，如 [{"field":"Updated","desc":true}]', value: sortJson, onChange: (event) => setSortJson(event.target.value) }),
          h('input', { className: 'pdb-input', style: { flex: 1, minWidth: 160 }, placeholder: '筛选 JSON（飞书 filter 结构）', value: filterJson, onChange: (event) => setFilterJson(event.target.value) }),
        ),
        fields.length
          ? h(
              'div',
              { className: 'pdb-inline', style: { padding: '4px 12px' } },
              fields.slice(0, 14).map((field) =>
                h(Badge, { key: field.id || field.name, tone: 'muted', title: field.type }, field.name),
              ),
              fields.length > 14 ? h('span', { className: 'pdb-hint' }, `+${fields.length - 14}`) : null,
            )
          : null,
        recordsResult
          ? h(
              'div',
              { className: 'pdb-inline', style: { padding: '4px 12px' } },
              h(Badge, { tone: 'ok' }, `${recordsResult.recordCount ?? recordRows.length} 条`),
              recordsResult.hasMore ? h(Badge, { tone: 'warn' }, `还有更多（next offset ${recordsResult.nextOffset ?? ''}）`) : null,
              recordsResult.artifact?.path ? h('span', { className: 'pdb-hint', title: recordsResult.artifact.path }, `完整结果已落盘：${recordsResult.artifact.path}`) : null,
            )
          : null,
        recordsResult && recordRows.length
          ? h(DataTable, { columns: recordColumns, rows: recordRows, emptyText: '没有记录' })
          : h(Empty, { title: '还没有记录' }, baseBusy ? '正在读取多维表格…' : '粘贴带 ?table= 的多维表格链接会自动加载首屏；也可以点「读取数据表」选择数据表。大表完整结果会写入宿主侧文件，这里只展示首页。'),
      )

      const needsContent = writeCommand !== 'block_delete' && writeCommand !== 'block_move_after'
      const writePane = h(
        'div',
        { className: 'pdb-pane', style: { overflow: 'auto' } },
        h(
          'div',
          { className: 'pdb-feishu-card', style: { margin: 12 } },
          h('span', { className: 'pdb-section-title' }, '普通文档写入'),
          h(
            'div',
            { className: 'pdb-inline' },
            h(
              'select',
              { className: 'pdb-select', value: writeCommand, onChange: (event) => setWriteCommand(event.target.value) },
              Object.entries(FEISHU_WRITE_LABELS).map(([value, label]) => h('option', { key: value, value }, label)),
            ),
            writeCommand === 'str_replace' ? h('input', { className: 'pdb-input', style: { flex: 1 }, placeholder: '被替换的原文本（pattern）', value: writePattern, onChange: (event) => setWritePattern(event.target.value) }) : null,
            ['block_replace', 'block_insert_after', 'block_delete', 'block_move_after', 'block_copy_insert_after'].includes(writeCommand)
              ? h('input', { className: 'pdb-input', style: { width: 200 }, placeholder: '块 ID（-1 表示文末）', value: writeBlockId, onChange: (event) => setWriteBlockId(event.target.value) })
              : null,
          ),
          needsContent
            ? h('textarea', { className: 'pdb-textarea', rows: 7, placeholder: '写入内容（XML 片段，遵循飞书文档块结构）', value: writeContent, onChange: (event) => setWriteContent(event.target.value) })
            : h('div', { className: 'pdb-hint' }, '删除与移动不需要内容；它们属于高风险操作，必须勾选风险确认。'),
          h(
            'div',
            { className: 'pdb-inline' },
            h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: writeConfirm, onChange: (event) => setWriteConfirm(event.target.checked) }), '我已确认这次写入'),
            FEISHU_RISKY.has(writeCommand)
              ? h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: riskAck, onChange: (event) => setRiskAck(event.target.checked) }), '我理解该操作高风险且可能需要人工回滚')
              : null,
            h(Button, { small: true, disabled: writeBusy || !doc, onClick: () => submitWrite(true) }, '预演'),
            h(Button, { variant: 'primary', small: true, disabled: writeBusy || !doc, onClick: () => submitWrite(false) }, writeBusy ? '写入中…' : '执行写入'),
          ),
          h('div', { className: 'pdb-hint' }, `乐观锁使用当前读取到的修订号 ${readResult?.revisionId || '（先读取文档）'}；文档被他人修改时会拒绝写入。整篇覆盖需在「设置」中打开开关。`),
          settings.allowOverwrite ? h('div', { className: 'pdb-warn' }, '整篇覆盖开关已打开：overwrite 仍要求每次勾选确认，并登记回滚凭据。') : null,
          writeResult
            ? h('div', { className: 'pdb-note' }, `${writeResult.dryRun ? '预演结果' : '写入结果'}：${writeResult.result} · 修订 ${writeResult.revisionId} · 变更块 ${writeResult.updatedBlocksCount ?? 0}${writeResult.rollbackId ? ` · 回滚凭据 ${writeResult.rollbackId}` : ''}`)
            : null,
        ),
        h(
          'div',
          { className: 'pdb-feishu-card', style: { margin: '0 12px 12px' } },
          h('span', { className: 'pdb-section-title' }, '多维表格批量写入'),
          h(
            'div',
            { className: 'pdb-inline' },
            h(
              'select',
              { className: 'pdb-select', value: baseWriteOp, onChange: (event) => setBaseWriteOp(event.target.value) },
              h('option', { value: 'create' }, '新建记录'),
              h('option', { value: 'update' }, '更新记录'),
              h('option', { value: 'delete' }, '删除记录'),
            ),
            h('span', { className: 'pdb-hint' }, `表：${tableId || '未选择'} · 单次最多 ${limits.batchWriteMax || 200} 条`),
          ),
          h('textarea', {
            className: 'pdb-textarea',
            rows: 5,
            placeholder: baseWriteOp === 'create' ? '[{"任务":"写文档","状态":["Todo"]}]' : baseWriteOp === 'update' ? '{"recXXXX":{"状态":["Done"]}}' : '["recXXXX","recYYYY"]',
            value: baseWriteJson,
            onChange: (event) => setBaseWriteJson(event.target.value),
          }),
          h(
            'div',
            { className: 'pdb-inline' },
            h(Button, { small: true, variant: 'primary', disabled: baseBusy || !tableId, onClick: submitBaseWrite }, baseBusy ? '提交中…' : '执行表格写入'),
            h('span', { className: 'pdb-hint' }, '写前会按字段类型校验并取快照；类型不匹配会被拒绝。'),
          ),
          h(
            'div',
            { className: 'pdb-inline' },
            h(Button, { small: true, variant: 'ghost', disabled: !tableId, onClick: loadTableMeta.bind(null, tableId) }, '刷新字段'),
            tables.length ? h('span', { className: 'pdb-hint' }, `${tables.length} 个数据表`) : null,
          ),
        ),
        h(
          'div',
          { className: 'pdb-feishu-card', style: { margin: '0 12px 12px' } },
          h(
            'div',
            { className: 'pdb-inline' },
            h('span', { className: 'pdb-section-title' }, '回滚凭据'),
            h('span', { className: 'pdb-hint' }, `保留最近 ${limits.rollbackHistory || 50} 条`),
          ),
          rollbacks.length
            ? h(
                'div',
                { className: 'pdb-feishu-list' },
                rollbacks.map((record) =>
                  h(
                    'div',
                    { className: 'pdb-feishu-row', key: record.id },
                    h('span', { className: 'pdb-kbd' }, record.kind === 'base' ? '表格' : '文档'),
                    h('span', { className: 'grow', title: record.title }, `${record.title || record.docKey} · ${record.action || record.command || ''}`),
                    h(Badge, { tone: record.status === 'reverted' ? 'muted' : 'ok' }, record.status === 'reverted' ? '已回滚' : '可回滚'),
                    record.kind === 'doc'
                      ? h(Button, { small: true, variant: 'ghost', disabled: record.status === 'reverted', onClick: () => revertRollback(record.id) }, '还原')
                      : h(Button, { small: true, variant: 'ghost', onClick: () => guard(async () => { setWriteResult(await call('/feishu/base/rollback', { rollbackId: record.id, confirm: true })); await refresh() }) }, '按快照反写'),
                  ),
                ),
              )
            : h('div', { className: 'pdb-hint' }, '还没有写入记录。文档写入成功后会登记可一键还原的凭据；表格写入会保存写前快照。'),
        ),
      )

      const auditPane = h(
        'div',
        { className: 'pdb-pane', style: { overflow: 'auto' } },
        h(
          'div',
          { className: 'pdb-feishu-card', style: { margin: 12 } },
          h('span', { className: 'pdb-section-title' }, '设置'),
          h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: Boolean(settings.enabled), onChange: (event) => saveSettings({ enabled: event.target.checked }) }), '启用飞书文档能力（关闭后读取与写入全部拒绝）'),
          h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: Boolean(settings.requireReadConfirm), onChange: (event) => saveSettings({ requireReadConfirm: event.target.checked }) }), '首次读取某个文档需要我确认'),
          h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: Boolean(settings.allowOverwrite), onChange: (event) => saveSettings({ allowOverwrite: event.target.checked }) }), '允许整篇覆盖（仍要求每次确认）'),
          h('label', { className: 'pdb-check' }, h('input', { type: 'checkbox', checked: Boolean(settings.secureLabelEnabled), onChange: (event) => saveSettings({ secureLabelEnabled: event.target.checked }) }), '启用企业密级标签检查'),
          h(
            'div',
            { className: 'pdb-inline' },
            h('span', { className: 'pdb-label' }, '密级阈值'),
            h('input', { className: 'pdb-input', style: { width: 90 }, type: 'number', value: String(settings.secureLabelMaxLevel ?? 0), onChange: (event) => saveSettings({ secureLabelMaxLevel: Number(event.target.value) || 0 }) }),
            h(
              'select',
              { className: 'pdb-select', value: settings.labelUnknownPolicy || 'allow', onChange: (event) => saveSettings({ labelUnknownPolicy: event.target.value }) },
              h('option', { value: 'allow' }, '读不到标签时放行（标注未知）'),
              h('option', { value: 'deny' }, '读不到标签时拒绝'),
            ),
          ),
          h('div', { className: 'pdb-hint' }, 'lark-cli 目前没有按文档读取密级标签的接口；启用后插件按“未知”策略处理并在审计里标注，不会伪称已知。'),
          h(
            'div',
            { className: 'pdb-inline' },
            h('input', { className: 'pdb-input', style: { flex: 1 }, placeholder: '自定义 lark-cli 可执行文件路径（可选）', value: settings.cliPath || '', onChange: (event) => saveSettings({ cliPath: event.target.value }) }),
          ),
        ),
        h(
          'div',
          { className: 'pdb-feishu-card', style: { margin: '0 12px 12px' } },
          h('span', { className: 'pdb-section-title' }, '最近审计'),
          audit.length
            ? h(
                'div',
                { className: 'pdb-feishu-list', style: { maxHeight: 320 } },
                audit.map((entry, index) =>
                  h(
                    'div',
                    { className: 'pdb-feishu-row', key: `${entry.ts}-${index}` },
                    h(Badge, { tone: entry.outcome === 'ok' ? 'ok' : entry.outcome === 'denied' ? 'warn' : 'err' }, entry.outcome),
                    h('span', { className: 'pdb-kbd' }, entry.action),
                    h('span', { className: 'grow', title: entry.reason || '' }, entry.details?.title || ''),
                    entry.details?.token ? h('span', { className: 'pdb-hint' }, `…${entry.details.token}`) : null,
                    entry.durationMs ? h('span', { className: 'pdb-hint' }, formatDuration(entry.durationMs)) : null,
                  ),
                ),
              )
            : h('div', { className: 'pdb-hint' }, '还没有飞书相关审计记录。审计只记录 token 后 6 位、动作、结果与耗时，不记录正文。'),
        ),
      )

      const flowHint =
        doc && ((doc.flow === 'base' && subtab !== 'base' && subtab !== 'write' && subtab !== 'audit') || (doc.flow === 'doc' && subtab === 'base'))
          ? h(
              'div',
              { className: 'pdb-feishu-card', style: { margin: '0 12px 8px' } },
              h(
                'span',
                { className: 'pdb-hint' },
                doc.flow === 'base'
                  ? `「${doc.title || doc.tokenSuffix}」是多维表格，没有正文可读；请用「多维表格」子页浏览数据表、字段与记录。`
                  : `「${doc.title || doc.tokenSuffix}」是飞书文档，不是多维表格。`,
              ),
              h(
                Button,
                { small: true, onClick: () => setSubtab(doc.flow === 'base' ? 'base' : 'read') },
                doc.flow === 'base' ? '去多维表格' : '去文档读取',
              ),
            )
          : null

      const panes = { read: readPane, base: basePane, write: writePane, audit: auditPane }

      return h(
        'div',
        { className: 'pdb-feishu' },
        h(
          'div',
          { className: 'pdb-feishu-form' },
          capabilityCard,
          linkCard,
          searchCard,
          grantsCard,
          recentCard,
        ),
        h(
          'div',
          { className: 'pdb-feishu-main' },
          docHeader,
          flowHint,
          panes[subtab] || readPane,
        ),
      )
    }

/* ============================== code analysis ============================== */

const CA_BROWSE_LIMIT = 300

const CA_ERROR_HINTS = {
  CODE_FOLDER_OUTSIDE_PROJECT: '请选择当前项目内的真实文件夹，不要选择符号链接或项目外路径。',
  CODE_FOLDER_IS_OUTPUT: '请选择源代码文件夹，而不是“代码分析”产物目录。',
  REQUIREMENT_FILE_INVALID: '支持 .md / .txt / .docx / .pdf；.doc 请另存为 .docx。',
  REQUIREMENT_TOO_LARGE: '需求文件超过 20 MiB，请拆分或精简后再试。',
  TASK_NOT_FOUND: '任务记录可能已被淘汰，请重新开始分析。',
  TASK_OUTPUT_MISSING: '产物目录已被删除，请重新开始分析。',
  MODULE_NOT_FOUND: '子功能目录已变化，请刷新状态后重试。',
  PROMPT_TOO_LARGE: '路径或需求名称过长，请缩短后重试。',
}

const CA_PHASE_LABELS = {
  idle: '已创建产物目录，待提交结构分析',
  preparing: '结构分析生成中，请稍后刷新',
  submitted: '已提交，等待生成功能模块目录',
  incomplete: '部分子功能未完成',
  ready: '全部分析完成',
  missing: '产物目录已被删除',
  failed: '结构分析未完成',
}

const CA_STATUS_LABELS = {
  unanalyzed: '未分析',
  pending: '生成中',
  stalled: '已停滞',
  done: '已完成',
  warning: '需检查',
}

const CA_SPECIAL_KIND_LABELS = {
  scheduled: '定时任务',
  workflow: '业务流程',
  mq: '消息队列',
  batch: '批处理',
  other: '其他',
}

function caPhaseLabel(phase) {
  return CA_PHASE_LABELS[phase] || CA_PHASE_LABELS.idle
}

function caStatusLabel(status) {
  return CA_STATUS_LABELS[status] || CA_STATUS_LABELS.unanalyzed
}

function caKindLabel(kind, specialKind) {
  if (kind === 'business') return '业务功能'
  const suffix = specialKind ? CA_SPECIAL_KIND_LABELS[specialKind] || specialKind : '特殊功能'
  return `特殊 · ${suffix}`
}

function caCountsSummary(counts) {
  const total = Number(counts?.total || 0)
  const done = Number(counts?.done || 0)
  if (!total) return '暂无子功能'
  return `${total} 个子功能，${done} 个已完成`
}

function caFilterSubfunctions(list, { filter = 'all', query = '' } = {}) {
  const source = Array.isArray(list) ? list : []
  const keyword = String(query || '').trim().toLowerCase()
  const pendingStatuses = new Set(['unanalyzed', 'pending', 'stalled', 'warning'])
  return source.filter((item) => {
    if (filter === 'business' && item.kind !== 'business') return false
    if (filter === 'special' && item.kind !== 'special') return false
    if (filter === 'pending' && !pendingStatuses.has(item.status)) return false
    if (filter === 'done' && item.status !== 'done') return false
    if (!keyword) return true
    return [item.name, item.domain, item.description, item.dir]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword))
  })
}

function caTaskTitle(task) {
  if (!task) return ''
  return `${task.requirementName || '未命名需求'} · ${task.createdAt || ''}`
}

function caShortPath(rel, max = 48) {
  const text = String(rel || '')
  if (text.length <= max) return text
  const keep = Math.max(8, Math.floor((max - 1) / 2))
  return `${text.slice(0, keep)}…${text.slice(-keep)}`
}

function caBytes(value) {
  const bytes = Number(value || 0)
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

function caJoinWindowsPath(projectPath, ...parts) {
  const base = String(projectPath || '').replace(/[\\/]+$/, '')
  const tail = parts
    .filter((part) => part !== undefined && part !== null && String(part) !== '')
    .map((part) => String(part).replace(/^[\\/]+|[\\/]+$/g, ''))
    .filter(Boolean)
    .join('/')
  const full = tail ? `${base}/${tail}` : base
  return full.replace(/\//g, '\\')
}

function caDirname(rel) {
  const text = String(rel || '')
  const index = text.lastIndexOf('/')
  return index > 0 ? text.slice(0, index) : ''
}

function PathPickerModal({ mode, sessionId, initialPath = '', onSelect, onClose }) {
  const [path, setPath] = useState(initialPath || '')
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)

  const load = useCallback(
    async (target) => {
      setBusy(true)
      setError('')
      setSelected(null)
      try {
        const payload = await request('/code-analysis/browse', {
          method: 'POST',
          body: { path: target || '', mode },
          sessionId,
        })
        setData(payload)
        setPath(payload.path || '')
      } catch (cause) {
        setError(errorMessage(cause))
      } finally {
        setBusy(false)
      }
    },
    [mode, sessionId],
  )

  useEffect(() => {
    load(initialPath || '')
  }, [load, initialPath])

  const crumbs = String(path || '')
    .split('/')
    .filter(Boolean)
  const entries = data?.entries || []
  const choose = () => {
    if (mode === 'file') {
      if (!selected) return
      onSelect({ rel: selected.path, name: selected.name, kind: 'file', bytes: selected.bytes, ext: selected.ext })
      return
    }
    const name = path ? path.slice(path.lastIndexOf('/') + 1) : '项目根'
    onSelect({ rel: path, name, kind: 'dir' })
  }

  const body = h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
    h(
      'div',
      { className: 'pdb-picker' },
      h(
        'div',
        { className: 'pdb-picker-crumbs' },
        h('button', { type: 'button', className: 'pdb-crumb', onClick: () => load('') }, '项目根'),
        crumbs.map((part, index) => {
          const target = crumbs.slice(0, index + 1).join('/')
          return h(
            'span',
            { key: target, style: { display: 'inline-flex', alignItems: 'center', gap: 2 } },
            h('span', { className: 'pdb-crumb-sep' }, '/'),
            h('button', { type: 'button', className: 'pdb-crumb', onClick: () => load(target) }, part),
          )
        }),
      ),
      busy
        ? h(Spinner, { label: '正在读取目录…' })
        : entries.length
          ? h(
              'div',
              { className: 'pdb-picker-list' },
              entries.map((entry) =>
                h(
                  'button',
                  {
                    key: `${entry.kind}:${entry.path}`,
                    type: 'button',
                    className: cx('pdb-picker-row', selected?.path === entry.path && 'is-selected'),
                    onClick: () => {
                      if (entry.kind === 'dir') load(entry.path)
                      else setSelected(entry)
                    },
                    title: entry.path,
                  },
                  entry.kind === 'dir' ? '📁' : '📄',
                  h('span', { className: 'grow' }, entry.name),
                  entry.kind === 'file' && entry.bytes != null
                    ? h('span', { className: 'pdb-ca-dir' }, caBytes(entry.bytes))
                    : null,
                ),
              ),
            )
          : h('div', { className: 'pdb-ca-empty' }, '此目录下没有可选内容'),
      data?.truncated
        ? h('div', { className: 'pdb-ca-warn' }, `子项过多，只列出前 ${CA_BROWSE_LIMIT} 个。`)
        : null,
    ),
    error ? h('div', { className: 'pdb-ca-error' }, error) : null,
    h(
      'div',
      { className: 'pdb-ca-summary' },
      h('span', null, '当前：'),
      h('span', { className: 'pdb-ca-dir' }, path || '项目根'),
      mode === 'file' && selected ? h('span', { className: 'pdb-ca-dir' }, `已选：${selected.name}`) : null,
    ),
  )

  return h(
    Modal,
    {
      title: mode === 'file' ? '选择需求详情文件' : '选择代码文件夹',
      width: 760,
      onClose,
      footer: h(
        'div',
        { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
        h(Button, { variant: 'ghost', onClick: onClose }, '取消'),
        h(
          Button,
          { onClick: choose, disabled: busy || (mode === 'file' && !selected) },
          mode === 'file' ? '选择此文件' : '选择此文件夹',
        ),
      ),
    },
    body,
  )
}

function TaskSummary({ task, state, prepared, busy, onRefresh, onOpen, onCopyPrompt, onCopyPath }) {
  const phase = state?.phase || (task?.structureSessionStatus === 'submitted' ? 'submitted' : 'idle')
  const counts = state?.counts || prepared?.counts
  return h(
    'div',
    { className: 'pdb-ca-card' },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
      h('strong', { style: { flex: 1, minWidth: 180 } }, caTaskTitle(task)),
      h(Badge, { tone: phase === 'ready' ? 'ok' : phase === 'failed' || phase === 'missing' ? 'err' : 'muted' }, caPhaseLabel(phase)),
    ),
    h(
      'div',
      { className: 'pdb-ca-path' },
      h('span', { className: 'pdb-ca-dir' }, task?.taskId || ''),
      h('span', { className: 'grow', title: task?.outputRel }, task?.outputRel || ''),
    ),
    h(
      'div',
      { className: 'pdb-ca-summary' },
      h('span', null, caCountsSummary(counts)),
      state?.structure?.exists ? h('span', null, `结构文件 ${caBytes(state.structure.bytes)}`) : null,
      state?.mode ? h('span', null, `发现方式：${state.mode === 'manifest' ? '清单' : state.mode === 'directory' ? '目录' : '无'}`) : null,
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
      h(Button, { small: true, variant: 'ghost', onClick: onRefresh, disabled: busy }, busy === 'state' ? '刷新中…' : '刷新状态'),
      task?.structureSessionId
        ? h(Button, { small: true, variant: 'ghost', onClick: onOpen, disabled: !task.structureSessionId }, '打开结构对话')
        : null,
      prepared?.taskCard ? h(Button, { small: true, variant: 'ghost', onClick: onCopyPrompt }, '复制提示词') : null,
      task?.outputRel ? h(Button, { small: true, variant: 'ghost', onClick: onCopyPath }, '复制产物路径') : null,
    ),
    (state?.warnings || []).length
      ? h(
          'div',
          { className: 'pdb-ca-warn' },
          state.warnings.map((item, index) => h('div', { key: `${item.code || 'w'}-${index}` }, item.message || String(item))),
        )
      : null,
  )
}

function SubfunctionRow({ sub, busy, onAnalyze, onOpen, onCopyPath }) {
  const session = sub.session?.sessionId
  return h(
    'div',
    { className: 'pdb-ca-row' },
    h(
      'div',
      { className: 'pdb-ca-row-main' },
      h(
        'div',
        { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
        h('strong', null, sub.name),
        h(Badge, { tone: sub.kind === 'special' ? 'warn' : 'muted' }, caKindLabel(sub.kind, sub.specialKind)),
        h(Badge, { tone: sub.status === 'done' ? 'ok' : sub.status === 'warning' || sub.status === 'stalled' ? 'err' : 'muted' }, caStatusLabel(sub.status)),
        sub.match === 'requirement_only' ? h(Badge, { tone: 'warn' }, '仅需求命中') : null,
      ),
      h(
        'div',
        { className: 'pdb-ca-row-meta' },
        sub.domain ? h('span', null, sub.domain) : null,
        sub.steps?.length ? h('span', null, `${sub.steps.length} 个步骤`) : null,
        sub.summary?.exists === false ? h('span', { className: 'pdb-ca-warn' }, '综述缺失') : null,
        sub.interface?.exists ? h('span', null, `接口分析 ${caBytes(sub.interface.bytes)}`) : null,
      ),
      h('div', { className: 'pdb-ca-dir', title: sub.dir }, sub.dir),
    ),
    h(
      'div',
      { className: 'pdb-ca-row-actions' },
      h(Button, { small: true, onClick: onAnalyze, disabled: busy }, busy ? '生成中…' : '分析模块'),
      session ? h(Button, { small: true, variant: 'ghost', onClick: onOpen }, '打开对话') : null,
      h(Button, { small: true, variant: 'ghost', onClick: onCopyPath }, '复制路径'),
    ),
  )
}

function SubfunctionList({ subfunctions, filter, query, onFilter, onQuery, onAnalyze, onOpen, onCopyPath, busyDir }) {
  const list = subfunctions || []
  const visible = caFilterSubfunctions(list, { filter, query })
  const chips = [
    ['all', '全部'],
    ['business', '业务'],
    ['special', '特殊'],
    ['pending', '待处理'],
    ['done', '已完成'],
  ]
  return h(
    'div',
    { className: 'pdb-ca-card' },
    h(
      'div',
      { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
      h(
        'div',
        { className: 'pdb-ca-chips' },
        chips.map(([key, label]) =>
          h(
            'button',
            { key, type: 'button', className: cx('pdb-ca-chip', filter === key && 'active'), onClick: () => onFilter(key) },
            label,
          ),
        ),
      ),
      h('span', { style: { flex: 1 } }),
      h('input', {
        className: 'pdb-input',
        style: { maxWidth: 220 },
        placeholder: '搜索子功能…',
        value: query,
        onChange: (event) => onQuery(event.target.value),
      }),
    ),
    visible.length
      ? visible.map((sub) =>
          h(SubfunctionRow, {
            key: sub.dir,
            sub,
            busy: busyDir === sub.dir,
            onAnalyze: () => onAnalyze(sub),
            onOpen: () => onOpen(sub),
            onCopyPath: () => onCopyPath(sub),
          }),
        )
      : h('div', { className: 'pdb-ca-empty' }, list.length ? '没有匹配的子功能' : '尚未发现子功能目录，结构分析完成后点「刷新状态」。'),
  )
}

function PromptPreviewModal({ preview, busy, confirmed, onConfirm, onSend, onClose }) {
  if (!preview) return null
  const warnings = preview.warnings || []
  return h(
    Modal,
    {
      title: `分析模块 · ${preview.sub?.name || preview.subfunction?.name || ''}`,
      width: 860,
      onClose,
      footer: h(
        'div',
        { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' } },
        preview.existing
          ? h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } },
              h('input', { type: 'checkbox', checked: confirmed, onChange: (event) => onConfirm(event.target.checked) }),
              '我确认覆盖已有的接口分析.md',
            )
          : null,
        h(Button, { variant: 'ghost', onClick: onClose }, '取消'),
        h(Button, { onClick: onSend, disabled: busy || (preview.existing && !confirmed) }, busy ? '提交中…' : '提交到新对话'),
      ),
    },
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
      preview.outputFile
        ? h('div', { className: 'pdb-ca-path' }, h('span', null, '输出文件：'), h('span', { className: 'grow' }, preview.outputFile.rel))
        : null,
      preview.summary?.exists === false ? h('div', { className: 'pdb-ca-warn' }, '该子功能缺少综述文件，提示词仍可生成，但范围判断可能不完整。') : null,
      warnings.length
        ? h('div', { className: 'pdb-ca-warn' }, warnings.map((item, index) => h('div', { key: index }, item.message || String(item))))
        : null,
      h('pre', { className: 'pdb-ca-prompt' }, preview.prompt || ''),
    ),
  )
}

function CodeAnalysisTab({ sessionId, project, notify, disabled }) {
  const [tabError, setTabError] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [codeFolder, setCodeFolder] = useState(null)
  const [requirementFile, setRequirementFile] = useState(null)
  const [picker, setPicker] = useState(null)
  const [scope, setScope] = useState(null)
  const [prepared, setPrepared] = useState(null)
  const [task, setTask] = useState(null)
  const [taskState, setTaskState] = useState(null)
  const [recent, setRecent] = useState([])
  const [busy, setBusy] = useState('')
  const [preview, setPreview] = useState(null)
  const [sendBusy, setSendBusy] = useState(false)
  const [confirmedOverwrite, setConfirmedOverwrite] = useState(false)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [busyDir, setBusyDir] = useState('')

  const projectPath = project?.path || ''

  const loadRecent = useCallback(async () => {
    if (!sessionId || !projectPath) return
    try {
      const payload = await request('/code-analysis/tasks', { method: 'POST', body: {}, sessionId })
      setRecent(payload.tasks || [])
    } catch {
      setRecent([])
    }
  }, [sessionId, projectPath])

  useEffect(() => {
    setTask(null)
    setTaskState(null)
    setPrepared(null)
    setScope(null)
    setPreview(null)
    setTabError('')
    setErrorCode('')
    setCodeFolder(null)
    setRequirementFile(null)
    loadRecent()
  }, [loadRecent])

  const fail = useCallback((cause) => {
    setTabError(errorMessage(cause))
    setErrorCode(cause?.error?.code || cause?.code || '')
  }, [])

  const loadState = useCallback(
    async (taskId) => {
      if (!taskId) return
      setBusy('state')
      try {
        const payload = await request('/code-analysis/state', { method: 'POST', body: { taskId }, sessionId })
        setTabError('')
        setErrorCode('')
        setTaskState(payload)
        setTask((previous) => payload.task || previous)
      } catch (cause) {
        const code = cause?.code || cause?.error?.code
        fail(cause)
        if (code === 'TASK_OUTPUT_MISSING' || code === 'TASK_NOT_FOUND') setTaskState({ phase: code === 'TASK_OUTPUT_MISSING' ? 'missing' : 'missing' })
      } finally {
        setBusy('')
      }
    },
    [sessionId, fail],
  )

  const setNoticeByHandoff = useCallback(
    (handoff, what) => {
      if (handoff.status === 'sent') notify(`已把${what}提交到新对话，可在侧栏查看进度。`, 'ok')
      else if (handoff.status === 'prefilled') notify(`已把${what}放入新会话草稿，请在侧栏手动发送。`, 'warn')
      else notify(`会话已创建，但提示词提交失败：${handoff.reason || '未知原因'}。可复制提示词手动发送。`, 'err')
    },
    [notify],
  )

  const runAnalysis = async () => {
    if (!codeFolder || !requirementFile) {
      setTabError('代码文件夹和需求详情文件缺一不可。')
      return
    }
    setTabError('')
    setBusy('inspect')
    try {
      const inspected = await request('/code-analysis/inspect', {
        method: 'POST',
        body: { codeFolder: codeFolder.rel, requirementFile: requirementFile.rel },
        sessionId,
      })
      setScope(inspected)
      setBusy('prepare')
      const payload = await request('/code-analysis/prepare', {
        method: 'POST',
        body: { codeFolder: codeFolder.rel, requirementFile: requirementFile.rel },
        sessionId,
      })
      setPrepared(payload)
      setTask(payload.task)
      const handoff = await startTaskCardConversation(payload.taskCard, {
        currentSessionId: sessionId,
        workspaceId: project?.workspaceId || undefined,
        title: `代码分析 · ${payload.task.requirementName}`,
      })
      if (handoff.sessionId) {
        try {
          await request('/code-analysis/tasks/session', {
            method: 'POST',
            body: { taskId: payload.task.taskId, scope: 'structure', sessionId: handoff.sessionId, status: handoff.status },
            sessionId,
          })
        } catch {
          notify('会话已创建，但状态回写失败；可稍后刷新状态。', 'warn')
        }
      }
      setNoticeByHandoff(handoff, '结构分析提示词')
      await loadState(payload.task.taskId)
      await loadRecent()
    } catch (cause) {
      fail(cause)
    } finally {
      setBusy('')
    }
  }

  const openModule = async (sub) => {
    setBusyDir(sub.dir)
    setTabError('')
    try {
      const payload = await request('/code-analysis/module-prompt', {
        method: 'POST',
        body: { taskId: task.taskId, dir: sub.dir },
        sessionId,
      })
      setPreview({ ...payload, sub })
      setConfirmedOverwrite(false)
    } catch (cause) {
      fail(cause)
    } finally {
      setBusyDir('')
    }
  }

  const sendModule = async () => {
    if (!preview) return
    if (preview.existing && !confirmedOverwrite) return
    setSendBusy(true)
    setTabError('')
    try {
      const handoff = await startTaskCardConversation(preview.prompt, {
        currentSessionId: sessionId,
        workspaceId: project?.workspaceId || undefined,
        title: `接口分析 · ${preview.sub?.name || ''}`,
      })
      if (handoff.sessionId) {
        try {
          await request('/code-analysis/tasks/session', {
            method: 'POST',
            body: { taskId: task.taskId, scope: 'module', dir: preview.sub.dir, sessionId: handoff.sessionId, status: handoff.status },
            sessionId,
          })
        } catch {
          notify('会话已创建，但状态回写失败；可稍后刷新状态。', 'warn')
        }
      }
      setNoticeByHandoff(handoff, `「${preview.sub?.name || ''}」接口分析提示词`)
      setPreview(null)
      await loadState(task.taskId)
    } catch (cause) {
      fail(cause)
    } finally {
      setSendBusy(false)
    }
  }

  const copyTextAndNotify = async (text, label) => {
    const ok = await copyText(text)
    notify(ok ? `已复制${label}。` : '复制失败，请手动选择文本复制。', ok ? 'ok' : 'warn')
  }

  const choose = (selection) => {
    if (picker?.field === 'code') setCodeFolder(selection)
    else setRequirementFile(selection)
    setPicker(null)
    setScope(null)
    setPrepared(null)
    setTask(null)
    setTaskState(null)
    setTabError('')
    setErrorCode('')
  }

  const errorHint = tabError ? CA_ERROR_HINTS[errorCode] : ''
  const subfunctions = taskState?.subfunctions || []
  const canAnalyze = Boolean(codeFolder && requirementFile && !disabled && !busy && projectPath)

  if (disabled || !projectPath) {
    return h('div', { className: 'pdb-ca' }, h(Empty, { title: '请先在顶部选择项目' }, '代码分析需要在当前项目目录内选择代码文件夹与需求文件。'))
  }

  return h(
    'div',
    { className: 'pdb-ca' },
    h(
      'div',
      { className: 'pdb-ca-card' },
      h('div', { className: 'pdb-section-title' }, '分析范围'),
      h(
        'div',
        { className: 'pdb-ca-inputs' },
        h(
          Field,
          { label: '代码文件夹（必选）', required: true },
          h(
            'div',
            { className: 'pdb-ca-path' },
            h('span', { className: 'grow', title: codeFolder?.rel }, codeFolder?.rel || '尚未选择'),
            h(Button, { small: true, variant: 'ghost', onClick: () => setPicker({ mode: 'dir', field: 'code', initialPath: codeFolder?.rel || '' }) }, '选择'),
          ),
        ),
        h(
          Field,
          { label: '需求详情文件（必选）', required: true },
          h(
            'div',
            { className: 'pdb-ca-path' },
            h('span', { className: 'grow', title: requirementFile?.rel }, requirementFile?.rel || '尚未选择'),
            h(Button, { small: true, variant: 'ghost', onClick: () => setPicker({ mode: 'file', field: 'req', initialPath: caDirname(requirementFile?.rel || '') }) }, '选择'),
          ),
        ),
      ),
      scope
        ? h(
            'div',
            { className: 'pdb-ca-summary' },
            h('span', null, `约 ${scope.scan?.files ?? 0} 个文件`),
            h('span', null, caBytes(scope.scan?.bytes)),
            h('span', null, `主要语言 ${(scope.scan?.languages || []).slice(0, 3).map((item) => item.name || item).join(' / ') || '未知'}`),
            h('span', null, scope.git?.git ? `基线 ${scope.git.head ? String(scope.git.head).slice(0, 12) : '未知'}${scope.git.dirty ? '（有未提交改动）' : ''}` : '无 Git 基线'),
            scope.outputs?.length ? h('span', { className: 'pdb-ca-warn' }, `该代码目录已有 ${scope.outputs.length} 次分析记录，本次会新建独立目录，不覆盖旧结果。`) : null,
          )
        : null,
      h(
        'div',
        { className: 'pdb-ca-actions' },
        h(Button, { variant: 'primary', onClick: runAnalysis, disabled: !canAnalyze }, busy === 'inspect' ? '正在检查范围…' : busy === 'prepare' ? '正在创建分析目录…' : '开始分析'),
        recent.length
          ? h(
              'select',
              {
                className: 'pdb-select',
                value: task?.taskId || '',
                onChange: (event) => {
                  const picked = recent.find((item) => item.taskId === event.target.value)
                  if (!picked) return
                  setTask(picked)
                  setPrepared(null)
                  loadState(picked.taskId)
                },
              },
              h('option', { value: '' }, `最近任务（${recent.length}）`),
              recent.map((item) => h('option', { key: item.taskId, value: item.taskId }, `${item.requirementName} · ${item.createdAt}`)),
            )
          : null,
      ),
      tabError
        ? h('div', { className: 'pdb-ca-error' }, tabError, errorHint ? h('div', null, errorHint) : null)
        : null,
    ),
    task ? h(TaskSummary, {
      task,
      state: taskState,
      prepared,
      busy,
      onRefresh: () => loadState(task.taskId),
      onOpen: () => {
        if (!openConversation(task.structureSessionId)) notify('无法定位该会话，请在侧栏会话列表中手动打开。', 'warn')
      },
      onCopyPrompt: () => copyTextAndNotify(prepared?.taskCard || '', '提示词'),
      onCopyPath: () => copyTextAndNotify(caJoinWindowsPath(projectPath, task.outputRel), '产物路径'),
    }) : null,
    task
      ? h(SubfunctionList, {
          subfunctions,
          filter,
          query,
          onFilter: setFilter,
          onQuery: setQuery,
          busyDir,
          onAnalyze: openModule,
          onOpen: (sub) => {
            if (!openConversation(sub.session?.sessionId)) notify('无法定位该会话，请在侧栏会话列表中手动打开。', 'warn')
          },
          onCopyPath: (sub) => copyTextAndNotify(caJoinWindowsPath(projectPath, task.outputRel, sub.dir), '模块路径'),
        })
      : h(Empty, { title: '还没有分析记录' }, '选择代码文件夹与需求文件后点「开始分析」，插件会创建分析目录并在新对话中生成结构与子功能文件。'),
    preview
      ? h(PromptPreviewModal, {
          preview,
          busy: sendBusy,
          confirmed: confirmedOverwrite,
          onConfirm: setConfirmedOverwrite,
          onSend: sendModule,
          onClose: () => setPreview(null),
        })
      : null,
    picker
      ? h(PathPickerModal, {
          mode: picker.mode,
          sessionId,
          initialPath: picker.initialPath,
          onSelect: choose,
          onClose: () => setPicker(null),
        })
      : null,
  )
}
    /* ============================== registration ============================== */

    const Glyph = () =>
      h(
        'svg',
        { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('ellipse', { cx: 12, cy: 6, rx: 7, ry: 3 }),
        h('path', { d: 'M5 6v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6' }),
        h('path', { d: 'M5 12v6c0 1.66 3.13 3 7 3 1.02 0 1.99-.1 2.85-.28' }),
        h('circle', { cx: 18.5, cy: 19.5, r: 2.2 }),
        h('path', { d: 'M18.5 15v2.3' }),
      )

    class PanelBoundary extends React.Component {
      constructor(properties) {
        super(properties)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-project-db] panel error', error)
      }

      render() {
        if (this.state.error) {
          return h(
            'div',
            { className: 'pdb-root' },
            h(Empty, { title: '面板渲染失败' }, String(this.state.error?.message || this.state.error)),
          )
        }
        return this.props.children
      }
    }

    const BoundedPanel = (props) => h(PanelBoundary, null, h(PanelRoot, props))

    function registerPanel(slots, ctx) {
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return () => {}
      const disposers = []
      disposers.push(slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, BoundedPanel)))
      disposers.push(
        slots.inject('sidebar.panellist', () =>
          slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 32, label: () => TITLE }, Glyph),
        ),
      )
      return () => {
        for (const dispose of disposers.reverse()) {
          try {
            if (typeof dispose === 'function') dispose()
          } catch {
            // single disposer failure should not block the rest
          }
        }
      }
    }

    function apply(ctx) {
      if (!ctx || typeof ctx.effect !== 'function') return
      hostContext = ctx
      ctx.effect(() => {
        let disposeScoped
        let disposeSlots = () => {}
        try {
          const slots = typeof ctx.get === 'function' ? ctx.get('slots') : undefined
          if (slots) disposeSlots = registerPanel(slots, ctx)
          else if (typeof ctx.inject === 'function') {
            disposeScoped = ctx.inject(['slots'], (scoped) => {
              disposeSlots = registerPanel(scoped?.slots, ctx)
            })
          }
        } catch (error) {
          if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-project-db] panel registration failed', error)
        }
        return () => {
          try {
            if (typeof disposeScoped === 'function') disposeScoped()
          } finally {
            disposeSlots()
          }
        }
      })
    }

    return {
      apply,
      inject: [],
      __components: { PanelRoot, DatabaseTab, GitTab, FeishuTab, CodeAnalysisTab, AssistantTab },
      __pure: { tokenizeSql, formatSql, sortRows, tsvFrom, cellText, connectionSubtitle, formatDuration, workspaceIdOfSession, recentWorkspaceId, startTaskCardConversation, openConversation, caPhaseLabel, caStatusLabel, caKindLabel, caCountsSummary, caFilterSubfunctions, caTaskTitle, caShortPath, assistantArgsText, assistantStatusLabel, assistantToolSummary, ASSISTANT_EMPTY_HINTS },
    }
  },
})