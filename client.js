/**
 * Browser half of @local/dsh-session-toolkit.
 *
 * Merges the former "hard delete" and "task alerts" bundle into one plugin:
 *   - context-menu permanent deletion of a Session or a Workspace;
 *   - a chime, Windows notification, stage/done/failed tinted sidebar row and
 *     desktop-pet shout when a Session finishes, fails, or pauses at a stage;
 *   - a settings panel in Settings and on the bundle page that reads and
 *     writes the Host Config form (volatile fields, live updates).
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-toolkit',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement

    const NS = 'sessionToolkit'
    const CHANNEL = '/session-toolkit'
    const PET_BASE = '/dsh-pet-7340'
    const CONFIG_NS_HINT = 'session-toolkit'
    const STAGE_KINDS = new Set(['review', 'approval', 'question'])
    const RECENT_TTL_MS = 30000
    const PET_COALESCE_MS = 140
    const PET_CONFIG_TTL_MS = 60000
    const highlightFamily = (kind) => kind == null ? null : (STAGE_KINDS.has(kind) ? 'stage' : (kind === 'failed' ? 'failed' : 'done'))

    const zh = {
      untitled: '未命名',
      untitledWorkspace: '未命名工作区',
      menuSession: '彻底删除会话…',
      menuWorkspace: '彻底删除工作区及其会话…',
      dialogSessionTitle: '彻底删除这个会话？',
      dialogWorkspaceTitle: '彻底删除这个工作区及其会话？',
      dialogSessionDescription: '将永久删除会话“{name}”的聊天记录，以及它在 DSH 中保存的日志和缓存。删除后无法恢复。',
      dialogWorkspaceDescription: '将永久删除工作区“{name}”在 DSH 中的注册记录，以及其名下全部 {count} 个会话。磁盘上的工作区文件夹和文件不会被删除。删除后无法恢复。',
      dialogSessionNote: '会话中的聊天记录将无法找回。',
      dialogWorkspaceNote: '不会删除磁盘上的工作区文件夹和其中的文件。',
      dialogWorkspaceEmpty: '这个工作区名下没有会话，只会删除工作区的注册记录；磁盘上的工作区文件夹不会被删除。',
      cancel: '取消',
      close: '关闭',
      deleting: '正在删除…',
      retry: '重试',
      confirmSession: '永久删除',
      confirmWorkspace: '永久删除工作区',
      errorSessionActive: '这个会话仍有正在运行的任务{detail}。请先停止它，再回来删除。',
      errorWorkspaceActive: '这个工作区还有 {count} 个会话正在运行：{names}。请先停止它们，再回来删除。',
      namesMore: ' 等另外 {count} 个',
      errorNotFound: '找不到这个会话或工作区，它可能已经被删除了。',
      errorPartial: '删除未完成：已删除 {deleted} 个会话，{failed} 个失败。工作区的注册记录已保留，请重试。',
      errorFailed: '删除失败：{message}',
      errorBusy: '删除仍在进行中，请稍候。',
      errorLiveNotClosable: '无法关闭仍驻留内存的会话，因此没有删除任何数据。请重启 DeepSeek Harness 后再试；如果问题持续，可能是版本不兼容。',
      errorUnsupportedSession: '只能删除普通会话。子代理或侧边对话不能通过这个入口删除。',
      errorUnsupportedBackend: '当前的会话存储没有逐个会话的文件，本插件无法安全删除。未删除任何数据。',
      errorUnsafePath: '存储返回的会话路径不安全，本插件拒绝删除。未删除任何数据。',
      errorStorage: '读取或删除会话存储时失败，未完成删除。请稍后重试。',
      errorBadRequest: '请求无效。请关闭对话框后再试。',
      errorInternal: '发生内部错误，未完成删除。请稍后重试。',
      toastSessionDeleted: '已永久删除会话“{name}”',
      toastWorkspaceDeleted: '已永久删除工作区“{name}”及 {count} 个会话',
      toastWorkspaceDeletedEmpty: '已永久删除工作区“{name}”',
      activeDetail: '（{families}）',
      activeTurn: '进行中的回合',
      activeSubagent: '子代理',
      activeJob: '后台任务',
      activeSchedule: '定时提醒',
      activeOther: '其它任务',
      'title.done': '任务已完成',
      'title.failed': '任务失败',
      'title.stage': '阶段任务',
      'title.stage.review': '阶段任务 · 待审查',
      'title.stage.approval': '阶段任务 · 待批准',
      'title.stage.question': '阶段任务 · 待回答',
      'badge.done': '已完成',
      'badge.failed': '失败',
      'badge.stage': '阶段任务',

      'hint.open': '点击查看会话',
      'pet.done': '任务已完成！',
      'pet.failed': '任务出错了…',
      'pet.review': '待审查！',
      'pet.approval': '待批准！',
      'pet.question': '待回答！',
      'settings.nav': '会话工具箱',
      'settings.lead': '「彻底删除」和「任务提醒」合在一个插件里。修改下面的选项后点“保存”，立即生效。',
      'settings.alertsTitle': '任务提醒',
      'settings.alertsHint': '任务完成、失败或停在阶段任务时：播放提示音、弹出 Windows 系统通知、给侧栏行上色，并让桌宠喊一句。',
      'settings.master': '启用任务提醒',
      'settings.masterDesc': '总开关。关闭后不播放提示音、不弹系统通知、不高亮，也不叫桌宠。',
      'settings.sound': '提示音',
      'settings.soundDesc': '任务完成、出错或待处理时，播放一段合成的提示音。',
      'settings.volume': '音量',
      'settings.volumeDesc': '提示音的音量（0–100%）。',
      'settings.popup': 'Windows 系统通知',
      'settings.popupDesc': '用 Windows 原生通知弹窗提醒，点击可直达对应会话（需允许通知权限）。',
      'settings.rowHighlight': '侧栏行高亮',
      'settings.rowHighlightDesc': '按阶段任务（蓝）/ 已完成（绿）/ 失败（红）给侧栏会话行着色并显示徽标。',
      'settings.notificationGranted': 'Windows 系统通知已授权。',
      'settings.notificationDenied': '系统通知权限被拒绝，请在 Windows 通知设置或站点权限中允许。',
      'settings.notificationPrompt': '首次提醒时会申请 Windows 系统通知权限。',
      'settings.requestPermission': '申请权限',
      'settings.notifyHint': '选择任务状态变化时如何提醒你',
      'settings.highlightLegend': '高亮图例 · 点击「测试」可试发对应 Windows 通知',
      'settings.dirty': '有未保存的更改',
      'settings.version': 'v1.3.0',
      'settings.testNotify': '发送测试通知',
      'settings.testNotifyBody': '这是会话工具箱的 Windows 通知测试',
      'settings.pet': '桌宠喊话',
      'settings.petDesc': '让 dsh-pet 桌宠跑到屏幕中间，喊出「任务已完成！」等提示（需安装 dsh-pet）。',
      'settings.deleteTitle': '彻底删除',
      'settings.deleteHint': '永久删除会话或工作区的入口。删除不可恢复；不会删除磁盘上的工作区文件夹。',
      'settings.deleteEnabled': '启用彻底删除菜单',
      'settings.deleteEnabledDesc': '在会话行和工作区的“…”菜单中显示「彻底删除会话…」和「彻底删除工作区及其会话…」。',
      'settings.deleteNote': '彻底删除前总会先弹出确认框；任务正在运行时会被阻止。',
      'settings.save': '保存',
      'settings.saving': '正在保存…',
      'settings.saved': '已保存，立即生效。',
      'settings.reset': '恢复默认',
      'settings.resetDone': '已恢复默认值，点“保存”后生效。',
      'settings.loading': '正在读取配置…',
      'settings.loadError': '读取配置失败：{message}',
      'settings.saveError': '保存失败：{message}',
      'settings.conflict': '配置已在别处被修改，请重试。',
      'settings.retry': '重试',
      menuMove: '移动到工作区…',
      moveTitle: '移动到工作区',
      moveDesc: '选择会话要归入的工作区。会话按创建时的工作目录归组，所以只有目录一致的工作区才能接收它。',
      moveCwd: '会话的工作目录：{path}',
      moveNoCwdText: '未记录',
      moveCurrent: '当前',
      moveMismatch: '目录不匹配',
      moveMatched: '可归入',
      moveConfirm: '移动到这里',
      moveMoving: '正在移动…',
      moveLoading: '正在读取可用工作区…',
      moveNone: '没有可用的工作区。先在侧栏添加工作区，再回来移动。',
      moveAllMatched: '没有目录一致的其它工作区。要让会话进入别的项目，只能在那个目录里新建会话。',
      moveLoadError: '读取工作区失败：{message}',
      moveError: '移动失败：{message}',
      moveCwdMismatch: '这个会话的工作目录与所选工作区不一致，无法移动。',
      moveCwdMissing: '这个会话的工作目录不存在或没有记录，无法归入项目。',
      moveUnsupported: '只能移动普通会话。',
      moveToast: '已把会话移动到“{name}”',
      moveAlready: '这个会话已经在该工作区中。',
      menuRelocate: '移动工作区目录…',
      relocTitle: '移动工作区目录',
      relocDesc: '把工作区“{name}”的文件夹，连同名下 {count} 个会话一起搬到新位置。会话的原始工作目录会同步改成新路径，工作区归属不变。',
      relocWarn: '搬移时会自动关闭这个工作区里已经打开的会话；正在运行的任务会阻止搬移。历史消息里出现的旧路径不会改写。',
      relocOldPath: '当前路径',
      relocNewPath: '新路径',
      relocPick: '选择父文件夹…',
      relocPickHint: '选择父文件夹后会自动在后面加上原来的文件夹名，也可以再手动修改。',
      relocPathHint: '目标必须是绝对路径，可以不存在或为空文件夹；不能放在当前工作区目录里面。',
      relocConfirm: '移动工作区',
      relocMoving: '正在搬移…',
      relocPicking: '正在选择…',
      relocSame: '新路径和当前路径相同。',
      relocInside: '新路径不能放在当前工作区目录里面。',
      relocInvalid: '请输入有效的绝对路径。',
      relocExists: '目标路径已存在且不是空文件夹，或者已经被另一个工作区占用。',
      relocBusy: '这些会话还打开着：{names}。请先关闭它们，或重启 DSH 后再搬。',
      relocActive: '有会话还有任务正在运行：{names}。请先停止后再搬。',
      relocCloseFailed: '无法关闭这个工作区里的会话，搬移已取消。',
      relocNestedWorkspace: '这个目录里还有嵌套的工作区：{names}。请先移出或删除它们。',
      relocNestedSessions: '这个目录里还有属于其它目录的会话，为了安全没有移动。',
      relocUnsupported: '这些会话的存储格式不支持搬移。',
      relocFailed: '搬移失败：{message}',
      relocCleanup: '工作区已搬到 {path}。旧副本清理未完成，请核对 {backup}，无需重复搬移。',
      relocRollback: '搬移失败且回滚未完成，请检查文件后再操作：{message}',
      relocSuccess: '已把工作区搬到：{path}',
      relocPickFailed: '打开目录选择器失败：{message}',
    }

    const en = {
      untitled: 'Untitled',
      untitledWorkspace: 'Untitled workspace',
      menuSession: 'Permanently delete session…',
      menuWorkspace: 'Permanently delete workspace and its sessions…',
      dialogSessionTitle: 'Permanently delete this session?',
      dialogWorkspaceTitle: 'Permanently delete this workspace and its sessions?',
      dialogSessionDescription: 'This permanently deletes the conversation in “{name}” and its stored log and cache in DSH. It cannot be undone.',
      dialogWorkspaceDescription: 'This permanently deletes “{name}” and all {count} of its sessions from DSH. The workspace folder and files on disk are not deleted. It cannot be undone.',
      dialogSessionNote: 'The conversation cannot be recovered.',
      dialogWorkspaceNote: 'The workspace folder and its files on disk are not deleted.',
      dialogWorkspaceEmpty: 'This workspace has no sessions. Only the workspace registration is removed; the workspace folder on disk is not deleted.',
      cancel: 'Cancel',
      close: 'Close',
      deleting: 'Deleting…',
      retry: 'Retry',
      confirmSession: 'Permanently delete',
      confirmWorkspace: 'Permanently delete workspace',
      errorSessionActive: 'This session still has running work{detail}. Stop it before deleting.',
      errorWorkspaceActive: 'This workspace still has {count} running session(s): {names}. Stop them before deleting.',
      namesMore: ' and {count} more',
      errorNotFound: 'The session or workspace could not be found. It may already have been deleted.',
      errorPartial: 'Deletion was incomplete: {deleted} session(s) were deleted and {failed} failed. The workspace registration was kept; retry to continue.',
      errorFailed: 'Deletion failed: {message}',
      errorBusy: 'Deletion is still in progress. Please wait.',
      errorLiveNotClosable: 'The live session could not be closed, so no data was deleted. Restart DeepSeek Harness and try again; if this keeps happening, the plugin may be incompatible with this version.',
      errorUnsupportedSession: 'Only ordinary conversations can be deleted here. Subagent and side conversations cannot be deleted from this entry.',
      errorUnsupportedBackend: 'The mounted session storage has no per-session file, so this plugin cannot safely delete it. Nothing was deleted.',
      errorUnsafePath: 'The stored path was not a safe session directory, so this plugin refused to delete it. Nothing was deleted.',
      errorStorage: 'Reading or removing the stored session failed. Nothing was completed; please retry.',
      errorBadRequest: 'The request was invalid. Close this dialog and try again.',
      errorInternal: 'An internal error occurred and the deletion did not complete. Please retry.',
      toastSessionDeleted: 'Permanently deleted session “{name}”',
      toastWorkspaceDeleted: 'Permanently deleted workspace “{name}” and {count} session(s)',
      toastWorkspaceDeletedEmpty: 'Permanently deleted workspace “{name}”',
      activeDetail: ' ({families})',
      activeTurn: 'active turn',
      activeSubagent: 'subagent',
      activeJob: 'background task',
      activeSchedule: 'scheduled reminder',
      activeOther: 'other work',
      'title.done': 'Task complete',
      'title.failed': 'Task failed',
      'title.stage': 'Stage task',
      'title.stage.review': 'Stage task · Review needed',
      'title.stage.approval': 'Stage task · Approval needed',
      'title.stage.question': 'Stage task · Answer needed',
      'badge.done': 'Done',
      'badge.failed': 'Failed',
      'badge.stage': 'Stage',
      'hint.open': 'Click to open the session',
      'pet.done': 'Task complete!',
      'pet.failed': 'The task failed…',
      'pet.review': 'Ready for review!',
      'pet.approval': 'Approval needed!',
      'pet.question': 'Waiting for your answer!',
      'settings.nav': 'Session toolkit',
      'settings.lead': 'Hard delete and task alerts live in one plugin. Change the options below and click Save — changes apply immediately.',
      'settings.alertsTitle': 'Task alerts',
      'settings.alertsHint': 'When a task finishes, fails, or pauses at a stage: play a chime, show a Windows notification, tint the sidebar row, and send the pet to shout.',
      'settings.master': 'Enable task alerts',
      'settings.masterDesc': 'Master switch. Off means no chime, Windows notification, sidebar highlight, or pet shout.',
      'settings.sound': 'Chime',
      'settings.soundDesc': 'Play a synthesized chime when a task completes, fails, or waits for you.',
      'settings.volume': 'Volume',
      'settings.volumeDesc': 'Chime volume (0–100%).',
      'settings.popup': 'Windows notification',
      'settings.popupDesc': 'Show a native Windows notification that opens the session when clicked (requires notification permission).',
      'settings.rowHighlight': 'Sidebar highlight',
      'settings.rowHighlightDesc': 'Tint the session row and show a Stage (blue) / Done (green) / Failed (red) badge.',
      'settings.notificationGranted': 'Windows notifications are allowed.',
      'settings.notificationDenied': 'Notification permission was denied; allow it in Windows or site settings.',
      'settings.notificationPrompt': 'Windows notification permission is requested on the first alert.',
      'settings.requestPermission': 'Grant permission',
      'settings.notifyHint': 'Choose how you are notified when a task changes state',
      'settings.highlightLegend': 'Highlight legend · click Test to preview the matching Windows notification',
      'settings.dirty': 'Unsaved changes',
      'settings.version': 'v1.3.0',
      'settings.testNotify': 'Send test notification',
      'settings.testNotifyBody': 'Windows notification test from Session toolkit',
      'settings.pet': 'Desktop-pet shout',
      'settings.petDesc': 'Send the dsh-pet companion to the screen centre to shout “Task complete!” etc. Requires dsh-pet.',
      'settings.deleteTitle': 'Hard delete',
      'settings.deleteHint': 'The permanent delete entry points. Deletions cannot be undone; workspace folders on disk are never deleted.',
      'settings.deleteEnabled': 'Enable hard-delete menus',
      'settings.deleteEnabledDesc': 'Show “Permanently delete session…” and “Permanently delete workspace and its sessions…” in the session and workspace “…” menus.',
      'settings.deleteNote': 'Hard delete always asks for confirmation first; running work blocks deletion.',
      'settings.save': 'Save',
      'settings.saving': 'Saving…',
      'settings.saved': 'Saved and active.',
      'settings.reset': 'Reset to defaults',
      'settings.resetDone': 'Defaults restored — click Save to apply.',
      'settings.loading': 'Loading settings…',
      'settings.loadError': 'Could not load settings: {message}',
      'settings.saveError': 'Save failed: {message}',
      'settings.conflict': 'Settings changed elsewhere. Please try again.',
      'settings.retry': 'Retry',
      menuMove: 'Move to workspace…',
      moveTitle: 'Move to workspace',
      moveDesc: 'Choose the workspace this session should join. A session is grouped by its recorded working directory, so only a workspace with the same directory can receive it.',
      moveCwd: 'Session working directory: {path}',
      moveNoCwdText: 'Not recorded',
      moveCurrent: 'Current',
      moveMismatch: 'Different directory',
      moveMatched: 'Available',
      moveConfirm: 'Move here',
      moveMoving: 'Moving…',
      moveLoading: 'Loading workspaces…',
      moveNone: 'No workspaces are available. Add a workspace in the sidebar first, then try again.',
      moveAllMatched: 'No other workspace has the same directory. To place a chat in another project, start a new session in that project.',
      moveLoadError: 'Could not load workspaces: {message}',
      moveError: 'Move failed: {message}',
      moveCwdMismatch: 'This session’s working directory does not match the selected workspace, so it cannot be moved.',
      moveCwdMissing: 'This session has no working directory recorded (or the directory is gone), so it cannot be grouped.',
      moveUnsupported: 'Only ordinary conversations can be moved.',
      moveToast: 'Moved the session to “{name}”',
      moveAlready: 'This session is already in that workspace.',
      menuRelocate: 'Move workspace folder…',
      relocTitle: 'Move workspace folder',
      relocDesc: 'Move the folder for “{name}” and its {count} session(s) together to a new location. Each session’s original working directory is updated to the new path; workspace membership is kept.',
      relocWarn: 'Open sessions in this workspace are closed automatically while moving; running work blocks the move. Old paths mentioned in message history are not rewritten.',
      relocOldPath: 'Current path',
      relocNewPath: 'New path',
      relocPick: 'Choose parent folder…',
      relocPickHint: 'The original folder name is appended automatically; you can edit it after choosing.',
      relocPathHint: 'Use an absolute path. It may not exist yet or be an empty folder; it cannot be inside the current workspace folder.',
      relocConfirm: 'Move workspace',
      relocMoving: 'Moving…',
      relocPicking: 'Choosing…',
      relocSame: 'The new path is the same as the current path.',
      relocInside: 'The new path cannot be inside the current workspace folder.',
      relocInvalid: 'Enter a valid absolute path.',
      relocExists: 'The destination already exists and is not empty, or is already used by another workspace.',
      relocBusy: 'These sessions are still open: {names}. Close them or restart DSH before moving.',
      relocActive: 'A session still has running work: {names}. Stop it before moving.',
      relocCloseFailed: 'Could not close a session in this workspace, so the move was cancelled.',
      relocNestedWorkspace: 'This folder contains nested workspaces: {names}. Move them out or delete them first.',
      relocNestedSessions: 'This folder contains sessions from another directory, so nothing was moved.',
      relocUnsupported: 'The storage format of these sessions cannot be moved.',
      relocFailed: 'Move failed: {message}',
      relocCleanup: 'Workspace moved to {path}. Check leftover files at {backup}. Do not repeat the move.',
      relocRollback: 'Move failed and rollback was incomplete. Check your files: {message}',
      relocSuccess: 'Moved the workspace to {path}',
      relocPickFailed: 'Could not open the directory picker: {message}',
    }

    /** pendingInteraction.kind -> our alert kind. Plan reviews and unknown domains use "review". */
    function normalizePendingKind(kind) {
      return kind === 'approval' || kind === 'question' ? kind : 'review'
    }

    const CSS = `
/* ---------- hard-delete dialog ---------- */
.dsh-hd-root {
  position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center;
  justify-content: center; padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px;
  pointer-events: auto; box-sizing: border-box;
}
.dsh-hd-mask {
  position: absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 0;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, .4));
  backdrop-filter: var(--dsw-mask-blur, blur(2px));
}
.dsh-hd-dialog {
  position: relative; z-index: 1; box-sizing: border-box; display: flex; flex-direction: column;
  width: min(420px, 100%); max-height: 100%; overflow: hidden;
  border-radius: var(--dsw-radius-panel, 16px); background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 40px rgba(0, 0, 0, .25));
  color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px;
  animation: dsh-hd-enter var(--ds-transition-duration, .16s) var(--ds-ease-in-out, ease-out);
}
.dsh-hd-dialog:focus { outline: none; }
@keyframes dsh-hd-enter { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .dsh-hd-dialog { animation: none; } }
.dsh-hd-header {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 22px 24px 8px;
}
.dsh-hd-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
.dsh-hd-close {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; border: none; background: transparent; cursor: pointer;
  border-radius: var(--dsw-radius-sm, 6px); color: var(--dsw-alias-label-secondary);
}
.dsh-hd-close:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }
.dsh-hd-close:disabled { opacity: .4; cursor: not-allowed; }
.dsh-hd-body { padding: 0 24px; display: flex; flex-direction: column; min-width: 0; }
.dsh-hd-desc { margin: 0; }
.dsh-hd-note {
  margin: 12px 0 0; color: var(--dsw-alias-label-secondary);
  display: flex; align-items: flex-start; gap: 8px;
}
.dsh-hd-note-icon { flex: none; margin-top: 3px; color: var(--dsw-alias-state-warn-primary); }
.dsh-hd-status { margin: 12px 0 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-hd-error {
  margin-top: 12px; padding: 8px 12px; border-radius: var(--dsw-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere;
}
.dsh-hd-error:focus { outline: none; }
.dsh-hd-footer { display: flex; justify-content: flex-end; gap: 8px; padding: 20px 24px 24px; }
.dsh-hd-btn {
  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
  height: 36px; padding: 0 14px; border-radius: var(--dsw-radius-md, 8px); border: none;
  background: transparent; cursor: pointer; font: inherit; color: var(--dsw-alias-label-primary);
}
.dsh-hd-btn:disabled { opacity: .4; cursor: not-allowed; }
.dsh-hd-btn:focus-visible, .dsh-hd-close:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;
}
.dsh-hd-btn-outline {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
}
.dsh-hd-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }
.dsh-hd-btn-danger {
  color: var(--dsw-alias-state-error-primary);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
}
.dsh-hd-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }

/* ---------- task-alert sidebar badges ---------- */
.dsh-ta-badge {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  height: 18px; padding: 0 7px; border-radius: 999px;
  font-size: 11px; font-weight: 700; line-height: 1; letter-spacing: .02em; white-space: nowrap;
}
.dsh-ta-badge--done { background: #16a34a; color: #fff; }
.dsh-ta-badge--failed { background: #dc2626; color: #fff; }
.dsh-ta-badge--stage { background: #2563eb; color: #fff; }

/* Row tint: the badge sits inside the host's session row, so :has() can light
   the whole row without touching the host component. Selected rows keep their
   own background; the badge still marks them. Three distinct families:
   stage = blue, done = green, failed = red. */
[role="treeitem"][data-row-key^="session:"]:has(.dsh-ta-badge--done):not([aria-selected="true"]) {
  background: linear-gradient(90deg, rgba(22, 163, 74, .34), rgba(22, 163, 74, .08));
  box-shadow: inset 3px 0 0 0 #16a34a;
}
[role="treeitem"][data-row-key^="session:"]:has(.dsh-ta-badge--failed):not([aria-selected="true"]) {
  background: linear-gradient(90deg, rgba(220, 38, 38, .34), rgba(220, 38, 38, .08));
  box-shadow: inset 3px 0 0 0 #dc2626;
}
[role="treeitem"][data-row-key^="session:"]:has(.dsh-ta-badge--stage):not([aria-selected="true"]) {
  background: linear-gradient(90deg, rgba(37, 99, 235, .34), rgba(37, 99, 235, .08));
  box-shadow: inset 3px 0 0 0 #2563eb;
}

/* ---------- settings panel ---------- */
.dsh-st-panel { display: flex; flex-direction: column; gap: 16px; width: 100%; max-width: 820px; box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }
.dsh-st-header { display: flex; align-items: center; gap: 12px; }
.dsh-st-header-icon { flex: none; width: 40px; height: 40px; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; background: linear-gradient(135deg, rgba(37, 99, 235, .24), rgba(22, 163, 74, .16)); color: var(--dsw-alias-brand-primary); }
.dsh-st-header-body { flex: 1 1 auto; min-width: 0; }
.dsh-st-header-title { margin: 0; font-size: 17px; line-height: 24px; font-weight: 650; }
.dsh-st-header-sub { margin: 0; font-size: 12.5px; line-height: 19px; color: var(--dsw-alias-label-secondary); }
.dsh-st-version { flex: none; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 18px; color: var(--dsw-alias-label-secondary); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2, rgba(128,128,128,.32)); }
.dsh-st-card { border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3)); border-radius: var(--dsw-radius-lg, 12px); padding: 16px 20px 18px; background: var(--dsh-alias-bg-layer-1, var(--dsw-alias-bg-layer-1, rgba(128,128,128,.06))); display: flex; flex-direction: column; gap: 4px; }
.dsh-st-card-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.dsh-st-card-icon { flex: none; width: 28px; height: 28px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); color: var(--dsw-alias-brand-primary); }
.dsh-st-card-title { margin: 0; font-size: 15.5px; line-height: 22px; font-weight: 600; }
.dsh-st-card-sub { margin: 0; font-size: 12.5px; line-height: 19px; color: var(--dsw-alias-label-secondary); }
.dsh-st-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; padding: 7px 0; }
.dsh-st-row--disabled { opacity: .55; }
.dsh-st-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dsh-st-row-label { font-weight: 500; }
.dsh-st-row-desc { font-size: 12.5px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-st-check { flex: none; width: 18px; height: 18px; margin: 3px 0 0; accent-color: var(--dsw-alias-brand-primary); cursor: pointer; }
.dsh-st-check:disabled { cursor: not-allowed; }
.dsh-st-slider-wrap { flex: none; display: flex; align-items: center; gap: 10px; }
.dsh-st-slider { width: 170px; accent-color: var(--dsw-alias-brand-primary); }
.dsh-st-slider-value { min-width: 42px; text-align: right; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.dsh-st-group { margin: 2px 0 0 14px; padding-left: 16px; border-left: 2px solid var(--dsw-alias-border-l2, rgba(128,128,128,.28)); display: flex; flex-direction: column; gap: 2px; }
.dsh-st-perm-row { display: flex; align-items: center; gap: 8px; padding: 0 0 8px; flex-wrap: wrap; }
.dsh-st-pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; line-height: 18px; white-space: nowrap; }
.dsh-st-pill::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dsh-st-pill--ok { color: #16a34a; background: rgba(22, 163, 74, .14); }
.dsh-st-pill--prompt { color: #d97706; background: rgba(245, 158, 11, .16); }
.dsh-st-pill--denied { color: #dc2626; background: rgba(220, 38, 38, .14); }
.dsh-st-inline-btn { height: 26px; padding: 0 10px; border-radius: 7px; border: none; font: inherit; font-size: 12px; cursor: pointer; background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); color: var(--dsw-alias-label-primary); }
.dsh-st-inline-btn:hover:not(:disabled) { filter: brightness(1.1); }
.dsh-st-inline-btn:disabled { opacity: .4; cursor: not-allowed; }
.dsh-st-legend { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 6px 0 8px; }
@media (max-width: 620px) { .dsh-st-legend { grid-template-columns: 1fr; } }
.dsh-st-legend-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 11px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.28)); background: linear-gradient(90deg, var(--st-tint), transparent 78%); box-sizing: border-box; }
.dsh-st-legend-item--stage { --st-color: #2563eb; --st-tint: rgba(37, 99, 235, .18); }
.dsh-st-legend-item--done { --st-color: #16a34a; --st-tint: rgba(22, 163, 74, .18); }
.dsh-st-legend-item--failed { --st-color: #dc2626; --st-tint: rgba(220, 38, 38, .18); }
.dsh-st-legend-label { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 550; white-space: nowrap; }
.dsh-st-legend-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--st-color); box-shadow: 0 0 0 3px rgba(255, 255, 255, .08); }
.dsh-st-legend-test { flex: none; height: 24px; padding: 0 9px; border-radius: 6px; border: none; background: var(--st-color); color: #fff; font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer; }
.dsh-st-legend-test:disabled { opacity: .4; cursor: not-allowed; }
.dsh-st-footer { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.2)); }
.dsh-st-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsh-st-actions-spacer { flex: 1 1 auto; }
.dsh-st-btn { height: 32px; padding: 0 14px; border-radius: var(--dsw-radius-md, 8px); border: none; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.dsh-st-btn:disabled { opacity: .4; cursor: not-allowed; }
.dsh-st-btn-outline { box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3); }
.dsh-st-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }
.dsh-st-btn-primary { background: var(--dsw-alias-brand-primary); color: #fff; }
.dsh-st-btn-primary:hover:not(:disabled) { filter: brightness(1.05); }
.dsh-st-btn:focus-visible, .dsh-st-inline-btn:focus-visible, .dsh-st-legend-test:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-st-message { font-size: 12.5px; line-height: 18px; }
.dsh-st-message--ok { color: var(--dsw-alias-state-success-primary); }
.dsh-st-message--error { color: var(--dsw-alias-state-error-primary); }
.dsh-st-muted { color: var(--dsw-alias-label-secondary); font-size: 12.5px; line-height: 19px; margin: 2px 0 0; }
.dsh-st-dirty { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-st-dirty::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-brand-primary); }
.dsh-st-divider { height: 1px; background: var(--dsw-alias-border-l1, rgba(128,128,128,.2)); margin: 5px 0; }

.dsh-hd-btn-primary { background: var(--dsw-alias-brand-primary); color: #fff; }
.dsh-hd-btn-primary:hover:not(:disabled) { filter: brightness(1.05); }
.dsh-hd-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }

/* ---------- relocate-workspace dialog ---------- */
.dsh-rl-field { display: flex; flex-direction: column; gap: 5px; margin-top: 12px; }
.dsh-rl-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-rl-path { font-size: 12px; line-height: 18px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.2)); overflow-wrap: anywhere; font-family: var(--dsw-font-mono, ui-monospace, Consolas, monospace); }
.dsh-rl-row { display: flex; align-items: center; gap: 8px; }
.dsh-rl-input { flex: 1 1 auto; min-width: 0; box-sizing: border-box; height: 34px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.32)); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12.5px; font-family: var(--dsw-font-mono, ui-monospace, Consolas, monospace); }
.dsh-rl-input:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsh-rl-input:disabled { opacity: .55; }
.dsh-rl-hint { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
`

    const DEFAULT_SETTINGS = Object.freeze({
      alertsEnabled: true,
      soundEnabled: true,
      soundVolume: 0.5,
      popupEnabled: true,
      rowHighlight: true,
      petEnabled: true,
      deleteEnabled: true,
    })

    // ===== merged from @beiwen/dsh-session-cleaner v0.2.4 (yuanxinbin520/dsh-session-cleaner) =====
    const installSessionCleanerClient = (() => {
      const React = require('react')
      const { useState, useEffect, useSyncExternalStore } = React
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      const MenuItemButton = primitives.MenuItemButton
      const h = React.createElement

      const API = '/session-cleaner/api'

      // ------------------------------------------------------------ request store
      // The dialog lives in a frame-level `shell.overlay` entry, so it outlives
      // the menu row that opened it (the row unmounts as the menu closes).
      let current = null
      let token = 0
      const listeners = new Set()
      const subscribe = listener => { listeners.add(listener); return () => { listeners.delete(listener) } }
      const getSnapshot = () => current
      const openDialog = request => {
        token += 1
        current = { ...request, token }
        for (const listener of [...listeners]) { try { listener() } catch { /* ignore */ } }
      }
      const closeDialog = () => {
        current = null
        for (const listener of [...listeners]) { try { listener() } catch { /* ignore */ } }
      }

      // ------------------------------------------------------------ host calls
      let clientCtx = null
      const request = async (path, options) => {
        const response = await fetch(API + path, options)
        let payload
        try { payload = await response.json() }
        catch { throw new Error(`接口返回了非 JSON 响应（HTTP ${response.status}）`) }
        if (!payload || payload.ok !== true) {
          const error = new Error(payload?.error || `请求失败（HTTP ${response.status}）`)
          error.code = payload?.code
          throw error
        }
        return payload.result
      }
      const callApi = (path, body) => request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {})
      })
      const refreshLists = () => {
        try { clientCtx?.sessions?.refresh?.() } catch { /* ignore */ }
        try { clientCtx?.workspaces?.refresh?.() } catch { /* ignore */ }
      }

      // ------------------------------------------------------------ menu rows
      const useDismiss = useMenuOpenState => {
        const hook = typeof useMenuOpenState === 'function' ? useMenuOpenState : null
        if (hook === null) return () => {}
        const [, setMenuOpen] = hook()
        return () => { try { setMenuOpen(false) } catch { /* ignore */ } }
      }

      const MoveRow = ({ sessionId, displayTitle, useMenuOpenState }) => {
        const dismiss = useDismiss(useMenuOpenState)
        return h(MenuItemButton, {
          separatorBefore: true,
          onSelect: () => { dismiss(); openDialog({ kind: 'move', sessionId, displayTitle }) }
        }, '移动到其他工作区…')
      }

      let deleteAllowed = () => true

      const DeleteRow = ({ sessionId, displayTitle, useMenuOpenState }) => {
        const dismiss = useDismiss(useMenuOpenState)
        if (!deleteAllowed()) return null
        return h(MenuItemButton, {
          onSelect: () => { dismiss(); openDialog({ kind: 'delete', sessionId, displayTitle }) }
        }, '彻底删除会话…')
      }

      // ------------------------------------------------------------ dialog pieces
      const overlayStyle = {
        position: 'fixed', inset: 0, zIndex: 3000, display: 'flex',
        alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.45)'
      }
      const panelStyle = {
        width: 'min(520px, calc(100vw - 48px))', maxHeight: 'calc(100vh - 96px)', overflow: 'auto',
        background: 'var(--dsw-alias-bg-overlay, #1f1f1f)', color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.12))', borderRadius: 12,
        padding: '18px 20px', boxShadow: '0 16px 48px rgba(0, 0, 0, 0.45)', fontSize: 13, lineHeight: 1.6
      }
      const buttonStyle = (variant, disabled) => ({
        height: 30, padding: '0 14px', borderRadius: 8, fontSize: 13, cursor: disabled ? 'default' : 'pointer',
        border: '1px solid ' + (variant === 'danger'
          ? 'var(--dsw-alias-state-error-primary, #e5534b)'
          : 'var(--dsw-alias-border-l1, rgba(255,255,255,.14))'),
        background: variant === 'danger'
          ? 'var(--dsw-alias-state-error-primary, #e5534b)'
          : 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.06))',
        color: variant === 'danger' ? '#fff' : 'var(--dsw-alias-label-primary)',
        opacity: disabled ? 0.55 : 1
      })
      const noteStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }
      const errorStyle = { color: 'var(--dsw-alias-state-error-primary, #e5534b)', fontSize: 12, whiteSpace: 'pre-wrap' }
      const listStyle = { margin: '8px 0 0', paddingLeft: 18, color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }
      const optionStyle = selected => ({
        display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, cursor: 'pointer',
        background: selected ? 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.08))' : 'transparent'
      })
      const footerStyle = { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }

      const Dialog = ({ dialog }) => {
        const [phase, setPhase] = useState('confirm')
        const [error, setError] = useState(null)
        const [result, setResult] = useState(null)
        const [workspaces, setWorkspaces] = useState(null)
        const [fromWorkspaceId, setFromWorkspaceId] = useState(null)
        const [targetId, setTargetId] = useState(null)
        const busy = phase === 'busy'
        const close = () => { if (!busy) closeDialog() }

        useEffect(() => {
          if (dialog.kind !== 'move') return undefined
          let alive = true
          request(`/workspaces?sessionId=${encodeURIComponent(dialog.sessionId)}`)
            .then(value => {
              if (!alive) return
              setWorkspaces(value?.workspaces ?? [])
              setFromWorkspaceId(value?.currentWorkspaceId ?? null)
            })
            .catch(caught => { if (alive) setError(caught.message) })
          return () => { alive = false }
        }, [dialog])

        useEffect(() => {
          const onKeyDown = event => { if (event.key === 'Escape') close() }
          document.addEventListener('keydown', onKeyDown, true)
          return () => document.removeEventListener('keydown', onKeyDown, true)
        })

        const runMove = async () => {
          if (targetId === null) return
          setPhase('busy'); setError(null)
          try {
            const value = await callApi('/move', { sessionId: dialog.sessionId, targetWorkspaceId: targetId })
            setResult(value)
            setPhase('done')
            refreshLists()
          } catch (caught) { setError(caught.message); setPhase('confirm') }
        }
        const runDelete = async () => {
          setPhase('busy'); setError(null)
          try {
            const value = await callApi('/delete', { sessionId: dialog.sessionId })
            setResult(value)
            setPhase('done')
            refreshLists()
          } catch (caught) { setError(caught.message); setPhase('confirm') }
        }

        const title = dialog.kind === 'delete' ? '彻底删除会话' : '移动到其他工作区'
        const body = []

        if (phase === 'done') {
          if (dialog.kind === 'delete') {
            body.push(h('p', { key: 'done', style: { margin: 0 } }, '会话已彻底删除。'))
            const removed = result?.artifactRemoved
            body.push(h('ul', { key: 'detail', style: listStyle },
              h('li', { key: 'log' }, removed ? `会话日志目录：${removed}` : '会话日志：磁盘上已无记录'),
              h('li', { key: 'gen' }, `日志代次：${result?.generationsRemoved?.length ?? 0} 个`),
              h('li', { key: 'ws' }, `已从 ${result?.detachedFromWorkspaces?.length ?? 0} 个工作区移除`),
              h('li', { key: 'flag' }, `归档标记：${result?.unarchived ? '已清理' : '无'}；收藏标记：${result?.unpinned ? '已清理' : '无'}`),
              h('li', { key: 'cache' },
                `投影缓存：${result?.projectionCache?.recordFiles?.length ?? 0} 个文件` +
                (result?.projectionCache?.aggregateRowPruned ? '，聚合记录 1 行' : ''))
            ))
            if (result?.warnings?.length) {
              body.push(h('p', { key: 'warn', style: errorStyle }, '警告：\n' + result.warnings.join('\n')))
            }
          } else if (result?.moved === false) {
            body.push(h('p', { key: 'done', style: { margin: 0 } }, result.message ?? '会话已属于目标工作区。'))
          } else {
            body.push(h('p', { key: 'done', style: { margin: 0 } }, `已移动到「${result?.toWorkspaceTitle ?? ''}」。`))
            body.push(h('p', { key: 'detail', style: noteStyle },
              `原路径：${result?.artifactFrom ?? ''}\n新路径：${result?.artifactTo ?? ''}`))
          }
          return h('div', { style: overlayStyle, onClick: close },
            h('div', { style: panelStyle, onClick: event => event.stopPropagation() },
              h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 10 } }, title),
              ...body,
              h('div', { style: footerStyle }, h('button', { type: 'button', style: buttonStyle('plain', false), onClick: close }, '完成'))
            ))
        }

        if (dialog.kind === 'delete') {
          body.push(h('p', { key: 'desc', style: { margin: 0 } },
            '将永久删除「', h('strong', { key: 't' }, dialog.displayTitle || dialog.sessionId), '」，此操作不可恢复。'))
          body.push(h('ul', { key: 'items', style: listStyle },
            h('li', { key: 'log' }, '会话日志文件（全部代次与临时文件）'),
            h('li', { key: 'ws' }, '工作区归属、归档与收藏标记'),
            h('li', { key: 'cache' }, '投影缓存等派生数据')
          ))
        } else {
          body.push(h('p', { key: 'desc', style: { margin: 0 } },
            '把「', h('strong', { key: 't' }, dialog.displayTitle || dialog.sessionId), '」移动到：'))
          if (workspaces === null && error === null) {
            body.push(h('p', { key: 'loading', style: noteStyle }, '正在读取工作区列表…'))
          } else if (workspaces !== null) {
            const options = workspaces.filter(workspace => workspace.id !== fromWorkspaceId)
            if (options.length === 0) {
              body.push(h('p', { key: 'empty', style: noteStyle }, '没有其他工作区可移动。'))
            } else {
              const rows = options.map(workspace => h('label', {
                key: workspace.id,
                style: optionStyle(targetId === workspace.id)
              },
              h('input', {
                type: 'radio',
                name: 'dsh-session-cleaner-target',
                checked: targetId === workspace.id,
                onChange: () => setTargetId(workspace.id)
              }),
              h('span', { key: 'label' }, workspace.title),
              h('span', { key: 'path', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 } }, workspace.path)
              ))
              body.push(h('div', {
                key: 'options',
                style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }
              }, ...rows))
            }
          }
          body.push(h('p', { key: 'note', style: noteStyle },
            '移动会重写会话日志里的工作目录并迁移文件，历史记录保持不变。'))
        }

        if (error !== null) body.push(h('p', { key: 'error', style: errorStyle }, error))

        const confirmDisabled = busy || (dialog.kind === 'move' && targetId === null)
        return h('div', { style: overlayStyle, onClick: close },
          h('div', { style: panelStyle, onClick: event => event.stopPropagation() },
            h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 10 } }, title),
            ...body,
            h('div', { style: footerStyle },
              h('button', { type: 'button', style: buttonStyle('plain', busy), onClick: close }, '取消'),
              h('button', {
                type: 'button',
                style: buttonStyle(dialog.kind === 'delete' ? 'danger' : 'plain', confirmDisabled),
                disabled: confirmDisabled,
                onClick: dialog.kind === 'delete' ? runDelete : runMove
              }, busy ? '处理中…' : (dialog.kind === 'delete' ? '彻底删除' : '移动'))
            )
          ))
      }

      const DialogHost = () => {
        const dialog = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
        if (dialog === null) return null
        return h(Dialog, { key: dialog.token, dialog })
      }

      // ------------------------------------------------------------ config switches
      // 设置 → 「MCP 开关」: a focused settings.section page with only MCP switches.
      // Everything edited here is the user patch layer, so the page talks to the
      // same same-origin route as the menu rows do — no new transport.
      const MCP_SECTION_NS = 'mcp-switches'
      const isMcpSwitch = item => /(?:^|[^a-z0-9])mcp(?:[^a-z0-9]|$)/i.test([
        item.id, item.name,
        ...(Array.isArray(item.rows) ? item.rows : []),
        item.insert
      ].filter(Boolean).join('\n'))

      const badgeStyle = enabled => ({
        fontSize: 11, lineHeight: '18px', padding: '0 8px', borderRadius: 999, whiteSpace: 'nowrap',
        background: enabled
          ? 'var(--dsw-alias-state-success-primary, #2ea043)'
          : 'var(--dsw-alias-bg-layer-3, rgba(255,255,255,.12))',
        color: enabled ? '#fff' : 'var(--dsw-alias-label-secondary)'
      })
      const cardRowStyle = {
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.1))',
        borderRadius: 10, padding: '10px 12px', marginTop: 8
      }
      const linkStyle = {
        padding: 0, border: 'none', background: 'transparent', fontSize: 11, cursor: 'pointer',
        color: 'var(--dsw-alias-brand-primary, #4d9fff)'
      }
      const inputStyle = {
        width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 8, fontSize: 12,
        background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.06))',
        color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14))'
      }
      const preStyle = {
        margin: '6px 0 0', padding: 8, borderRadius: 8, fontSize: 11, overflow: 'auto', maxHeight: 240,
        background: 'var(--dsw-alias-bg-layer-3, rgba(255,255,255,.06))',
        color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre'
      }

      const SwitchRow = ({ item, busy, onToggle, onRemove, onUpdate }) => {
        const [open, setOpen] = useState(false)
        const [editing, setEditing] = useState(false)
        const [draft, setDraft] = useState({ name: item.name, description: item.description ?? '', insert: item.insert })
        const [saving, setSaving] = useState(false)
        const [editError, setEditError] = useState(null)
        const startEdit = () => {
          setDraft({ name: item.name, description: item.description ?? '', insert: item.insert })
          setEditError(null)
          setEditing(true)
        }
        const saveEdit = async () => {
          setSaving(true); setEditError(null)
          try {
            await onUpdate(item, {
              name: draft.name.trim(),
              description: draft.description.trim(),
              insert: draft.insert.replace(/\r\n/g, '\n')
            })
            setEditing(false)
          } catch (caught) { setEditError(caught.message) } finally { setSaving(false) }
        }
        return h('div', { style: cardRowStyle },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: 13, fontWeight: 600 } }, item.name),
              item.description ? h('div', { style: { ...noteStyle, marginTop: 2 } }, item.description) : null),
            h('span', { style: badgeStyle(item.enabled) }, item.enabled ? '已开启' : '已关闭'),
            h('button', {
              type: 'button',
              style: buttonStyle('plain', busy),
              disabled: busy,
              onClick: () => onToggle(item)
            }, busy ? '处理中…' : (item.enabled ? '关闭' : '开启'))),
          h('div', { style: { display: 'flex', gap: 12, marginTop: 6 } },
            h('button', { type: 'button', style: linkStyle, onClick: () => setOpen(!open) }, open ? '收起片段' : '查看片段'),
            h('button', { type: 'button', style: linkStyle, onClick: editing ? () => setEditing(false) : startEdit }, editing ? '取消编辑' : '编辑'),
            h('button', { type: 'button', style: linkStyle, onClick: () => onRemove(item) }, '删除')),
          editing
            ? h('div', { style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 } },
                h('label', { style: { fontSize: 12 } }, '名称',
                  h('input', {
                    style: { ...inputStyle, marginTop: 4 },
                    value: draft.name,
                    onChange: event => setDraft({ ...draft, name: event.target.value })
                  })),
                h('label', { style: { fontSize: 12 } }, '说明（可留空）',
                  h('input', {
                    style: { ...inputStyle, marginTop: 4 },
                    value: draft.description,
                    onChange: event => setDraft({ ...draft, description: event.target.value })
                  })),
                h('label', { style: { fontSize: 12 } }, '片段（YAML 列表项；每段必须有 id）',
                  h('textarea', {
                    style: { ...inputStyle, marginTop: 4, minHeight: 120, fontFamily: 'ui-monospace, monospace' },
                    value: draft.insert,
                    onChange: event => setDraft({ ...draft, insert: event.target.value })
                  })),
                editError !== null ? h('p', { key: 'edit-error', style: errorStyle }, editError) : null,
                h('div', { key: 'edit-save' },
                  h('button', {
                    type: 'button',
                    style: buttonStyle('plain', saving),
                    disabled: saving,
                    onClick: saveEdit
                  }, saving ? '保存中…' : '保存并热加载')))
            : null,
          open && !editing ? h('pre', { style: preStyle }, item.insert) : null,
          Array.isArray(item.rows) && item.rows.length > 0
            ? h('div', { style: { ...noteStyle, marginTop: 6 } }, `开关行：${item.rows.join('、')}`)
            : null)
      }

      const SwitchesCard = () => {
        const [data, setData] = useState(null)
        const [error, setError] = useState(null)
        const [busyId, setBusyId] = useState(null)

        const load = () => {
          request('/switches')
            .then(value => { setData(value); setError(null) })
            .catch(caught => setError(caught.message))
        }
        useEffect(() => { load() }, [])

        const toggle = async item => {
          setBusyId(item.id); setError(null)
          try {
            await callApi('/switches/toggle', { id: item.id, enabled: !item.enabled })
            load()
          } catch (caught) { setError(caught.message) } finally { setBusyId(null) }
        }
        const remove = async item => {
          if (typeof window !== 'undefined' && !window.confirm(`删除开关「${item.name}」？它会从补丁文件里移除对应片段。`)) return
          setBusyId(item.id); setError(null)
          try {
            await callApi('/switches/remove', { id: item.id })
            load()
          } catch (caught) { setError(caught.message) } finally { setBusyId(null) }
        }
        const update = async (item, patch) => {
          setBusyId(item.id); setError(null)
          try {
            await callApi('/switches/update', { id: item.id, ...patch })
            load()
          } catch (caught) { setError(caught.message); throw caught } finally { setBusyId(null) }
        }

        const switches = (data?.switches ?? []).filter(isMcpSwitch)
        const body = []
        body.push(h('div', { key: 'intro', style: { fontSize: 12, lineHeight: 1.6 } },
          '这里只列出 MCP 相关的配置开关。开启或关闭后会热重载，约 1 秒内生效，不用重启。'))
        if (error !== null) body.push(h('p', { key: 'error', style: errorStyle }, error))
        if (data === null && error === null) {
          body.push(h('p', { key: 'loading', style: noteStyle }, '正在读取开关…'))
        }
        for (const item of switches) {
          body.push(h(SwitchRow, {
            key: item.id,
            item,
            busy: busyId === item.id,
            onToggle: toggle,
            onRemove: remove,
            onUpdate: update
          }))
        }
        if (data !== null && switches.length === 0) {
          body.push(h('p', { key: 'empty', style: noteStyle },
            '还没有 MCP 相关的开关。'))
        }
        return h('div', null, ...body)
      }

      // The Settings shell renders a section next to a shared 824×800 page layout;
      // mirror its title treatment (18px/28px, weight 500) so this page sits beside
      // the built-in sections naturally. SwitchRow keeps its own content contract.
      const settingsSectionStyle = {
        display: 'flex', flexDirection: 'column', gap: 28, width: '100%', minWidth: 0, padding: '8px 0',
        color: 'var(--dsw-alias-label-primary)'
      }
      const settingsTitleStyle = { margin: '0 0 -4px', fontSize: 18, lineHeight: '28px', fontWeight: 500 }
      const McpSettingsSection = () => h('div', { style: settingsSectionStyle },
        h('h2', { key: 'title', style: settingsTitleStyle }, 'MCP 开关'),
        h(SwitchesCard, { key: 'switches' }))

      // ------------------------------------------------------------ plugin
      const apply = (ctx, options = {}) => {
        clientCtx = ctx
        if (typeof options.deleteEnabled === 'function') deleteAllowed = options.deleteEnabled
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'session-cleaner.move',
          order: 500
        }, MoveRow))
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'session-cleaner.delete',
          order: 600
        }, DeleteRow))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-cleaner.dialog',
          order: 1000
        }, DialogHost))
        // A standalone Settings section: 设置 → 「MCP 开关」. The shell projects
        // every settings.section entry into its left navigation (label may be a
        // locale-following thunk); order 80 keeps it after the built-in sections.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: MCP_SECTION_NS,
          order: 80,
          label: () => 'MCP 开关'
        }, McpSettingsSection))
      }
      return apply
    })()


    return {
      inject: ['slots', 'locale', 'contextMenus', 'connection', 'sessions', 'workspaces', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace', 'remote', 'remote.settings'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        const ts = (key, params) => String(t(key, params))

        ctx.effect(() => ctx.locale.register(NS, 'zh', zh))
        ctx.effect(() => ctx.locale.register(NS, 'en', en))

        const localeSubscribe = (fn) => ctx.locale.subscribe(fn)
        const localeGetSnapshot = () => ctx.locale.getSnapshot()

        // ---------------------------------------------------------------
        // Shared alert/config store. `config` mirrors the Host volatile
        // Config form after a settings.describe read or settings.update.
        // ---------------------------------------------------------------
        const normalizeSettings = (value) => {
          const v = value && typeof value === 'object' ? value : {}
          const volume = typeof v.soundVolume === 'number' && Number.isFinite(v.soundVolume)
            ? Math.min(1, Math.max(0, v.soundVolume)) : DEFAULT_SETTINGS.soundVolume
          return {
            alertsEnabled: v.alertsEnabled !== false,
            soundEnabled: v.soundEnabled !== false,
            soundVolume: volume,
            popupEnabled: v.popupEnabled !== false,
            rowHighlight: v.rowHighlight !== false,
            petEnabled: v.petEnabled !== false,
            deleteEnabled: v.deleteEnabled !== false,
          }
        }

        let snapshot = { recent: {}, config: normalizeSettings(null), configMeta: null }
        const subscribers = new Set()
        const notify = () => {
          for (const fn of [...subscribers]) {
            try { fn() } catch (error) { console.warn('[session-toolkit] subscriber failed:', error) }
          }
        }
        const getShot = () => snapshot
        const subscribe = (fn) => {
          subscribers.add(fn)
          return () => { subscribers.delete(fn) }
        }
        const timers = new Set()
        const later = (fn, ms) => {
          const id = setTimeout(() => { timers.delete(id); fn() }, ms)
          timers.add(id)
          return id
        }
        const cancelLater = (id) => { if (id !== null) { clearTimeout(id); timers.delete(id) } }

        let configRequest = null
        const refreshConfig = () => {
          if (configRequest !== null) return configRequest
          const request = (async () => {
            const response = await ctx.remote.settings.describe()
            if (!response || response.ok !== true) {
              throw new Error(response && response.error ? response.error.message : 'settings describe failed')
            }
            const view = response.value || {}
            const spaces = Array.isArray(view.namespaces) ? view.namespaces : []
            const space = spaces.find((item) => item.ns === CONFIG_NS_HINT)
              || spaces.find((item) => item.value && typeof item.value === 'object' && Object.prototype.hasOwnProperty.call(item.value, 'soundVolume'))
            if (space === undefined) {
              throw new Error('settings namespace "session-toolkit" is not registered (is the Host plugin active?)')
            }
            snapshot = {
              ...snapshot,
              config: normalizeSettings(space.value),
              configMeta: { ns: space.ns, revision: space.revision },
            }
            notify()
            return snapshot.config
          })()
          configRequest = request
          request.then(() => { if (configRequest === request) configRequest = null }, () => { if (configRequest === request) configRequest = null })
          return request
        }

        const saveConfig = async (draft) => {
          const normalized = normalizeSettings(draft)
          let meta = snapshot.configMeta
          if (meta === null) {
            await refreshConfig()
            meta = snapshot.configMeta
          }
          if (meta === null) throw new Error('settings form is not loaded')
          const response = await ctx.remote.settings.update(meta.ns, normalized, meta.revision)
          if (!response || response.ok !== true) {
            const failure = response && response.error
            if (failure && failure.code === 'settings/conflict') throw new Error(ts('settings.conflict'))
            throw new Error(failure && failure.message ? failure.message : 'settings update failed')
          }
          const space = response.value
          snapshot = {
            ...snapshot,
            config: normalizeSettings(space.value),
            configMeta: { ns: space.ns, revision: space.revision },
          }
          notify()
          return snapshot.config
        }

        // ---------------------------------------------------------------
        // Alert list / row recent-flash helpers
        // ---------------------------------------------------------------

        const clearRecent = (sessionId) => {
          if (!Object.prototype.hasOwnProperty.call(snapshot.recent, sessionId)) return
          const rest = { ...snapshot.recent }
          delete rest[sessionId]
          snapshot = { ...snapshot, recent: rest }
          notify()
        }
        const markRecent = (sessionId, kind) => {
          snapshot = { ...snapshot, recent: { ...snapshot.recent, [sessionId]: { kind, at: Date.now() } } }
          notify()
          later(() => clearRecent(sessionId), RECENT_TTL_MS)
        }
        const titleOf = (sessionId) => {
          const row = ctx.sessions.list.getSnapshot().byId[sessionId]
          const title = row && typeof row.title === 'string' ? row.title.trim() : ''
          return title !== '' ? title : ts('untitled')
        }

        // ---------------------------------------------------------------
        // Sound: synthesized chimes via Web Audio (no audio asset needed).
        // Browsers suspend AudioContext until a user gesture, so the first
        // pointer/key interaction unlocks it; Electron usually runs at once.
        // ---------------------------------------------------------------
        let audioContext = null
        const getAudioContext = () => {
          if (audioContext !== null) return audioContext
          const Ctor = typeof window !== 'undefined'
            ? (window.AudioContext || window.webkitAudioContext)
            : undefined
          if (typeof Ctor !== 'function') return null
          try { audioContext = new Ctor() } catch (error) { console.warn('[session-toolkit] audio unavailable:', error); return null }
          return audioContext
        }
        const unlockAudio = () => {
          const ac = getAudioContext()
          if (ac !== null && ac.state === 'suspended') ac.resume().catch(() => {})
        }
        const note = (ac, freq, at, duration, volume) => {
          const osc = ac.createOscillator()
          const gain = ac.createGain()
          osc.type = 'sine'
          osc.frequency.setValueAtTime(freq, at)
          const peak = Math.max(0.0005, volume * 0.26)
          gain.gain.setValueAtTime(0.0001, at)
          gain.gain.exponentialRampToValueAtTime(peak, at + 0.018)
          gain.gain.exponentialRampToValueAtTime(0.0001, at + duration)
          osc.connect(gain)
          gain.connect(ac.destination)
          osc.start(at)
          osc.stop(at + duration + 0.05)
        }
        const playSound = (family, volume) => {
          try {
            const ac = getAudioContext()
            if (ac === null) return
            const render = () => {
              const at = ac.currentTime + 0.03
              const tones = family === 'done'
                ? [[659.25, 0, 0.42], [783.99, 0.115, 0.42], [1046.5, 0.23, 0.6]]
                : family === 'failed'
                  ? [[392, 0, 0.28], [311.13, 0.14, 0.28], [233.08, 0.28, 0.45]]
                  : [[587.33, 0, 0.24], [880, 0.2, 0.34]]
              for (const [freq, offset, length] of tones) note(ac, freq, at + offset, length, volume)
            }
            if (ac.state === 'suspended') {
              ac.resume().then(render).catch(() => {})
            } else {
              render()
            }
          } catch (error) {
            console.warn('[session-toolkit] could not play the chime:', error)
          }
        }

        // ---------------------------------------------------------------
        // Desktop pet (optional): dsh-pet's local HTTP API, same origin.
        // ---------------------------------------------------------------
        let petCache = null
        const petTargets = async () => {
          if (petCache !== null && Date.now() - petCache.at < PET_CONFIG_TTL_MS) return petCache.pets
          const response = await fetch(PET_BASE + '/config', { cache: 'no-store' })
          if (!response.ok) throw new Error('dsh-pet config HTTP ' + response.status)
          const body = await response.json()
          const pets = []
          if (body && typeof body === 'object') {
            for (const entryName of Object.keys(body)) {
              const entry = body[entryName]
              const list = entry && Array.isArray(entry.pets) ? entry.pets : []
              for (const pet of list) {
                if (!pet || typeof pet.id !== 'string') continue
                const display = pet.display
                if (display === 'desktop' || display === 'web' || display === 'both') {
                  pets.push({ id: pet.id, surface: display })
                }
              }
            }
          }
          petCache = { at: Date.now(), pets }
          return pets
        }
        let petShoutText = null
        let petShoutTimer = null
        const postPet = async (path, payload) => {
          const response = await fetch(PET_BASE + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (!response.ok) throw new Error('dsh-pet HTTP ' + response.status)
          const result = await response.json().catch(() => null)
          if (!result || result.ok !== true) {
            throw new Error('dsh-pet refused: ' + (result ? String(result.reason || result.message || 'unknown') : 'bad response'))
          }
          return result
        }
        const flushPetShout = async () => {
          petShoutTimer = null
          const text = petShoutText
          petShoutText = null
          if (text === null) return
          try {
            const pets = await petTargets()
            if (pets.length === 0) return
            const target = pets.find((pet) => pet.id === 'main') || pets[0]
            const query = `?pet=${encodeURIComponent(target.id)}&surface=${encodeURIComponent(target.surface)}`
            await postPet('/position' + query, { x: 0.5, y: 0.5, mode: 'line', duration: 900 })
            await postPet('/broadcast' + query, { text, duration: 7000, speak: true })
          } catch (error) {
            console.warn('[session-toolkit] desktop pet unavailable:', error instanceof Error ? error.message : String(error))
          }
        }
        const schedulePetShout = (kind) => {
          petShoutText = ts('pet.' + kind)
          if (petShoutTimer !== null) return
          petShoutTimer = later(() => { void flushPetShout() }, PET_COALESCE_MS)
        }

        // ---------------------------------------------------------------
        // Alert dispatch
        // ---------------------------------------------------------------
        // ---------------------------------------------------------------
        // Windows native notification (Web Notification API; Electron grants
        // the non-media "notifications" permission on this desktop session).
        // ---------------------------------------------------------------
        let notifyPermission = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
        const notifySubscribers = new Set()
        const notifyGetSnapshot = () => notifyPermission
        const notifySubscribe = (fn) => {
          notifySubscribers.add(fn)
          return () => { notifySubscribers.delete(fn) }
        }
        const setNotifyPermission = (value) => {
          if (notifyPermission === value) return
          notifyPermission = value
          for (const fn of [...notifySubscribers]) {
            try { fn() } catch (error) { console.warn('[session-toolkit] notify subscriber failed:', error) }
          }
        }
        const ensureNotificationPermission = async () => {
          if (typeof Notification === 'undefined') return 'unsupported'
          if (Notification.permission !== 'default') {
            setNotifyPermission(Notification.permission)
            return Notification.permission
          }
          try {
            const granted = await Notification.requestPermission()
            setNotifyPermission(granted)
            return granted
          } catch (error) {
            console.warn('[session-toolkit] notification permission failed:', error instanceof Error ? error.message : String(error))
            return 'denied'
          }
        }
        const openSession = (sessionId) => {
          try { ctx.uiWorkspace.openSession(sessionId) }
          catch (error) { console.warn('[session-toolkit] could not open the session:', error) }
        }
        const notificationTitle = (kind) => STAGE_KINDS.has(kind)
          ? ts('title.stage.' + kind)
          : ts('title.' + (kind === 'failed' ? 'failed' : 'done'))
        const showWindowsNotification = (kind, sessionId, title) => {
          if (typeof Notification === 'undefined') return
          const family = highlightFamily(kind)
          try {
            const toast = new Notification(notificationTitle(kind), {
              body: title + (sessionId === null ? '' : '\n' + ts('hint.open')),
              tag: 'session-toolkit:' + (sessionId === null ? 'test' : sessionId) + ':' + family,
              silent: true,
            })
            if (sessionId !== null) toast.onclick = () => {
              try { window.focus() } catch { /* ignore */ }
              openSession(sessionId)
              toast.close()
            }
            toast.onerror = () => console.warn('[session-toolkit] Windows notification failed')
          } catch (error) {
            console.warn('[session-toolkit] could not show Windows notification:', error instanceof Error ? error.message : String(error))
          }
        }

        // ---------------------------------------------------------------
        // Alert dispatch
        // ---------------------------------------------------------------
        const pushAlert = (kind, sessionId) => {
          const config = snapshot.config
          if (!config.alertsEnabled) return
          const family = highlightFamily(kind)
          if (config.popupEnabled) {
            const sessionTitle = titleOf(sessionId)
            void ensureNotificationPermission().then((permission) => {
              if (permission === 'granted') showWindowsNotification(kind, sessionId, sessionTitle)
            })
          }
          if (config.rowHighlight) markRecent(sessionId, family)
          if (config.soundEnabled) playSound(family, config.soundVolume)
          if (config.petEnabled) schedulePetShout(kind)
        }

        // ---------------------------------------------------------------
        // Session status watcher
        // ---------------------------------------------------------------
        const statusService = ctx.uiSession.sessionStatus
        const statusSubscribe = (fn) => statusService.subscribe(fn)
        const statusGetShot = () => statusService.getSnapshot()

        const toStatusMap = (table) => {
          const map = new Map()
          for (const [id, status] of table) {
            map.set(id, {
              running: status.running,
              pendingKey: status.pendingInteraction ? status.pendingInteraction.key : undefined,
            })
          }
          return map
        }
        let previousStatus = toStatusMap(statusService.getSnapshot())

        // completionFailed on the Client status table is only true for an
        // *unread* failed completion; the forwarded error event also marks a
        // failure while the session is being viewed.
        const errorAt = new Map()
        const runStartedAt = new Map()
        if (ctx.remote && typeof ctx.remote.$on === 'function') {
          ctx.remote.$on('api-session/error', (sessionId) => { errorAt.set(sessionId, Date.now()) })
          ctx.remote.$on('settings/document-updated', () => {
            void refreshConfig().catch((error) => console.warn('[session-toolkit] settings refresh failed:', error instanceof Error ? error.message : String(error)))
          })
        }

        const onStatusChange = () => {
          const table = statusService.getSnapshot()
          const next = toStatusMap(table)
          const list = ctx.sessions.list.getSnapshot()
          for (const [sessionId, status] of table) {
            const before = previousStatus.get(sessionId)
            if (before === undefined) continue
            // Hidden subagent rows share the status table; ordinary sidebar
            // sessions are the ones the list actually carries.
            if (list.byId === undefined || !Object.prototype.hasOwnProperty.call(list.byId, sessionId)) continue
            if (before.running !== true && status.running === true) runStartedAt.set(sessionId, Date.now())
            const pendingKey = status.pendingInteraction ? status.pendingInteraction.key : undefined
            const pendingAppeared = pendingKey !== undefined && pendingKey !== before.pendingKey
            if (pendingAppeared) {
              pushAlert(normalizePendingKind(status.pendingInteraction.kind), sessionId)
            }
            if (before.running === true && status.running === false) {
              if (pendingAppeared) continue
              if (status.pendingInteraction) {
                pushAlert(normalizePendingKind(status.pendingInteraction.kind), sessionId)
              } else {
                const started = runStartedAt.get(sessionId) ?? 0
                const failed = status.completionFailed || (errorAt.get(sessionId) ?? -1) >= started
                pushAlert(failed ? 'failed' : 'done', sessionId)
              }
              runStartedAt.delete(sessionId)
              errorAt.delete(sessionId)
            }
          }
          previousStatus = next
        }

        ctx.effect(() => {
          const unsubscribe = statusService.subscribe(onStatusChange)
          return () => { unsubscribe() }
        }, 'session-toolkit: session status watcher')

        ctx.effect(() => {
          const onFirstGesture = () => { unlockAudio() }
          window.addEventListener('pointerdown', onFirstGesture, true)
          window.addEventListener('keydown', onFirstGesture, true)
          return () => {
            window.removeEventListener('pointerdown', onFirstGesture, true)
            window.removeEventListener('keydown', onFirstGesture, true)
            for (const id of timers) clearTimeout(id)
            timers.clear()
            cancelLater(petShoutTimer)
            if (audioContext !== null) {
              const current = audioContext
              audioContext = null
              try { current.close().catch(() => {}) } catch { /* ignore */ }
            }
          }
        }, 'session-toolkit: audio unlock and timers')

        // Load the saved volatile Config form once at startup. The settings
        // descriptor can arrive a moment after the client plugin; retry once.
        void refreshConfig().then((cfg) => { if (cfg.popupEnabled) return ensureNotificationPermission() }).catch(() => {})
        const initialConfigLoad = refreshConfig().catch((error) => {
          console.warn('[session-toolkit] could not read settings:', error instanceof Error ? error.message : String(error))
          later(() => { void refreshConfig().catch(() => {}) }, 2000)
        })

        // ---------------------------------------------------------------
        // Hard-delete dialog state and helpers
        // ---------------------------------------------------------------
        let dialogSnapshot = { request: null, busy: false, error: null }
        const dialogSubscribers = new Set()
        const dialogGetSnapshot = () => dialogSnapshot
        const dialogSubscribe = (listener) => {
          dialogSubscribers.add(listener)
          return () => { dialogSubscribers.delete(listener) }
        }
        const dialogSetSnapshot = (next) => {
          dialogSnapshot = next
          for (const listener of [...dialogSubscribers]) listener()
        }

        const requestForSession = (target) => {
          const workspaceId = ctx.workspaces.list.getSnapshot().items
            .find((item) => item.sessionIds.includes(target.sessionId))?.workspaceId
          return {
            kind: 'session',
            id: target.sessionId,
            title: target.displayTitle || ts('untitled'),
            workspaceId,
          }
        }
        const requestForWorkspace = (target) => {
          const workspace = ctx.workspaces.list.getSnapshot().items
            .find((item) => item.workspaceId === target.workspaceId)
          const sessionIds = workspace === undefined ? [] : [...workspace.sessionIds]
          return {
            kind: 'workspace',
            id: target.workspaceId,
            title: target.displayTitle || ts('untitledWorkspace'),
            count: sessionIds.length,
            totalCount: sessionIds.length,
            sessionIds,
          }
        }
        const openDialog = (request) => {
          if (dialogSnapshot.busy) return
          dialogSetSnapshot({ request, busy: false, error: null })
        }
        const closeDialog = () => {
          if (dialogGetSnapshot().busy) return
          dialogSetSnapshot({ request: null, busy: false, error: null })
        }

        const ACTIVITY_KEYS = {
          turn: 'activeTurn',
          subagent: 'activeSubagent',
          job: 'activeJob',
          schedule: 'activeSchedule',
        }
        const activityText = (families) => (Array.isArray(families) ? families : [])
          .map((family) => ts(ACTIVITY_KEYS[family] || 'activeOther')).join('、')

        const describeFailure = (failure) => {
          if (!failure) return ts('errorFailed', { message: 'unknown' })
          const details = failure.details || {}
          switch (failure.code) {
            case 'session-toolkit/session-active': {
              const families = activityText(details.families)
              return ts('errorSessionActive', { detail: families === '' ? '' : ts('activeDetail', { families }) })
            }
            case 'session-toolkit/workspace-active': {
              const ids = Array.isArray(details.sessionIds) ? details.sessionIds : []
              const byId = ctx.sessions.list.getSnapshot().byId || {}
              const names = ids.slice(0, 3).map((id) => byId[id]?.title || ts('untitled')).join('、')
              const suffix = ids.length > 3 ? ts('namesMore', { count: String(ids.length - 3) }) : ''
              return ts('errorWorkspaceActive', { count: String(details.count ?? ids.length), names: names + suffix })
            }
            case 'session-toolkit/not-found':
            case 'session-toolkit/workspace-not-found':
              return ts('errorNotFound')
            case 'session-toolkit/partial':
              return ts('errorPartial', {
                deleted: String((details.deleted || []).length),
                failed: String((details.failed || []).length),
              })
            case 'session-toolkit/live-not-closable':
              return ts('errorLiveNotClosable')
            case 'session-toolkit/unsupported-session':
              return ts('errorUnsupportedSession')
            case 'session-toolkit/unsupported-backend':
              return ts('errorUnsupportedBackend')
            case 'session-toolkit/unsafe-path':
              return ts('errorUnsafePath')
            case 'session-toolkit/storage':
              return ts('errorStorage')
            case 'session-toolkit/bad-request':
              return ts('errorBadRequest')
            case 'session-toolkit/internal':
              return ts('errorInternal')
            default:
              return ts('errorFailed', { message: failure.message || String(failure.code || 'unknown') })
          }
        }

        const runConfirm = async () => {
          const current = dialogGetSnapshot()
          const request = current.request
          if (request === null || current.busy) return
          dialogSetSnapshot({ ...current, busy: true, error: null })

          const list = ctx.sessions.list.getSnapshot()
          const mainId = Object.values(list.byId || {})
            .find((row) => ((row.retainedBy && row.retainedBy.mainView) || 0) > 0)?.sessionId
          const wasMain = request.kind === 'session'
            ? mainId === request.id
            : Array.isArray(request.sessionIds) && request.sessionIds.includes(mainId)

          try {
            const payload = request.kind === 'session'
              ? { sessionId: request.id }
              : { workspaceId: request.id }
            const endpoint = request.kind === 'session' ? 'delete-session' : 'delete-workspace'
            const result = await ctx.connection.rpc.call(CHANNEL, endpoint, payload, undefined)
            if (!result || result.ok !== true) {
              const latest = dialogGetSnapshot()
              const failure = result && result.error
              let nextRequest = latest.request
              if (nextRequest !== null && nextRequest.kind === 'workspace' && failure && failure.code === 'session-toolkit/partial') {
                const details = failure.details || {}
                const remaining = Array.isArray(details.remaining) ? details.remaining : []
                nextRequest = { ...nextRequest, count: remaining.length, sessionIds: remaining }
              }
              // Keep the dialog open to show the failure and the narrowed retry target.
              dialogSetSnapshot({ ...latest, request: nextRequest, busy: false, error: describeFailure(failure) })
              return
            }

            // Reload the authoritative catalogue after the Host changed durable state.
            try { await ctx.sessions.refresh() } catch (error) { console.warn('[session-toolkit] session list refresh failed:', error) }
            dialogSetSnapshot({ request: null, busy: false, error: null })

            try {
              if (request.kind === 'session') {
                ctx.contextMenus.notify(ts('toastSessionDeleted', { name: request.title }), true)
              } else if (request.count === 0) {
                ctx.contextMenus.notify(ts('toastWorkspaceDeletedEmpty', { name: request.title }), true)
              } else {
                const total = request.totalCount === undefined ? request.count : request.totalCount
                ctx.contextMenus.notify(ts('toastWorkspaceDeleted', { name: request.title, count: String(total) }), true)
              }
            } catch (error) {
              console.warn('[session-toolkit] success notice failed:', error)
            }

            if (wasMain) {
              // The current view's Session is gone. Open a fresh blank Session in
              // the same Workspace when known; otherwise let navigation pick one.
              try {
                if (request.kind === 'session' && request.workspaceId !== undefined) {
                  ctx.uiWorkspace.startSession(request.workspaceId)
                } else {
                  ctx.uiWorkspace.startSession()
                }
              } catch (error) {
                console.warn('[session-toolkit] navigation after delete failed:', error)
              }
            }
          } catch (error) {
            dialogSetSnapshot({
              ...dialogGetSnapshot(),
              busy: false,
              error: ts('errorFailed', { message: error instanceof Error ? error.message : String(error) }),
            })
          }
        }

        // ---------------------------------------------------------------
        // Relocate-workspace dialog state
        // ---------------------------------------------------------------
        let relocateSnapshot = {
          open: false, workspaceId: null, title: '', oldPath: '', count: 0,
          newPath: '', busy: false, picking: false, error: null,
        }
        const relocateSubscribers = new Set()
        const relocateGetSnapshot = () => relocateSnapshot
        const relocateSubscribe = (listener) => {
          relocateSubscribers.add(listener)
          return () => { relocateSubscribers.delete(listener) }
        }
        const relocateSetSnapshot = (next) => {
          relocateSnapshot = next
          for (const listener of [...relocateSubscribers]) listener()
        }

        const relocateErrorText = (failure) => {
          const details = failure && failure.details ? failure.details : {}
          if (details.rollbackError || details.rollbackFailed) {
            return ts('relocRollback', { message: details.rollbackError || failure.message })
          }
          switch (failure && failure.code) {
            case 'session-toolkit/workspace-busy': {
              const ids = Array.isArray(details.sessionIds) ? details.sessionIds : []
              const names = ids.slice(0, 3).map((id) => titleOf(id)).join('、')
                + (ids.length > 3 ? ts('namesMore', { count: String(ids.length - 3) }) : '')
              return ts('relocBusy', { names })
            }
            case 'session-toolkit/destination-exists': return ts('relocExists')
            case 'session-toolkit/bad-destination':
              if (details.reason === 'same') return ts('relocSame')
              if (details.reason === 'inside-source') return ts('relocInside')
              return ts('relocInvalid')
            case 'session-toolkit/nested-workspace':
              return ts('relocNestedWorkspace', { names: Array.isArray(details.names) ? details.names.join('、') : '' })
            case 'session-toolkit/nested-sessions': return ts('relocNestedSessions')
            case 'session-toolkit/relocate-unsupported': return ts('relocUnsupported')
            case 'session-toolkit/session-active':
              return ts('relocActive', { names: details.sessionId ? titleOf(details.sessionId) : '' })
            case 'session-toolkit/live-not-closable': return ts('relocCloseFailed')
            case 'session-toolkit/workspace-not-found':
            case 'session-toolkit/not-found': return ts('errorNotFound')
            default: return ts('relocFailed', { message: failure && failure.message ? failure.message : 'unknown' })
          }
        }

        const openRelocate = (target) => {
          const item = ctx.workspaces.list.getSnapshot().items
            .find((entry) => entry.workspaceId === target.workspaceId)
          if (item === undefined) return
          relocateSetSnapshot({
            open: true, workspaceId: item.workspaceId,
            title: target.displayTitle || item.title || ts('untitledWorkspace'),
            oldPath: item.path, count: Array.isArray(item.sessionIds) ? item.sessionIds.length : 0,
            newPath: item.path, busy: false, picking: false, error: null,
          })
        }

        const closeRelocate = () => {
          if (relocateSnapshot.busy) return
          relocateSetSnapshot({ ...relocateSnapshot, open: false, error: null })
        }

        const pickRelocateParent = async () => {
          const current = relocateSnapshot
          if (!current.open || current.busy || current.picking) return
          relocateSetSnapshot({ ...current, picking: true, error: null })
          try {
            const chosen = await ctx.uiWorkspace.pickDirectory()
            if (!relocateSnapshot.open || relocateSnapshot.workspaceId !== current.workspaceId) return
            if (chosen === null || chosen === undefined || chosen === '') {
              relocateSetSnapshot({ ...relocateSnapshot, picking: false })
              return
            }
            const separator = chosen.includes('\\') ? '\\' : '/'
            const base = current.oldPath.split(/[\\/]/).filter(Boolean).pop() || 'workspace'
            const combined = chosen.replace(/[\\/]+$/, '') + separator + base
            relocateSetSnapshot({ ...relocateSnapshot, picking: false, newPath: combined })
          } catch (error) {
            if (relocateSnapshot.open && relocateSnapshot.workspaceId === current.workspaceId) {
              relocateSetSnapshot({
                ...relocateSnapshot, picking: false,
                error: ts('relocPickFailed', { message: error instanceof Error ? error.message : String(error) }),
              })
            }
          }
        }

        const confirmRelocate = async () => {
          const current = relocateSnapshot
          if (!current.open || current.busy || current.picking) return
          const targetPath = current.newPath.trim()
          if (targetPath === '') {
            relocateSetSnapshot({ ...current, error: ts('relocInvalid') })
            return
          }
          relocateSetSnapshot({ ...current, busy: true, error: null })
          try {
            const result = await ctx.connection.rpc.call(CHANNEL, 'relocate-workspace', {
              workspaceId: current.workspaceId, path: targetPath,
            }, undefined)
            if (!result || result.ok !== true) {
              if (relocateSnapshot.open && relocateSnapshot.workspaceId === current.workspaceId) {
                relocateSetSnapshot({ ...relocateSnapshot, busy: false, error: relocateErrorText(result && result.error) })
              }
              return
            }
            const moved = result.value
            relocateSetSnapshot({ ...relocateSnapshot, open: false, busy: false, error: null, newPath: '' })
            try { await ctx.sessions.refresh() } catch (error) { console.warn('[session-toolkit] session list refresh after workspace move failed:', error) }
            if (moved.cleanupPath) {
              ctx.contextMenus.notify(ts('relocCleanup', { path: moved.path, backup: moved.cleanupPath }), false)
            } else {
              ctx.contextMenus.notify(ts('relocSuccess', { path: moved.path }), true)
            }
          } catch (error) {
            if (relocateSnapshot.open && relocateSnapshot.workspaceId === current.workspaceId) {
              relocateSetSnapshot({
                ...relocateSnapshot, busy: false,
                error: ts('relocFailed', { message: error instanceof Error ? error.message : String(error) }),
              })
            }
          }
        }

        // ---------------------------------------------------------------
        // Components
        // ---------------------------------------------------------------
        function TrashIcon(props) {
          const size = (props && props.size) || 16
          return h('svg', {
            width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
          },
          h('path', { d: 'M4 7h16' }),
          h('path', { d: 'M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }),
          h('path', { d: 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12' }),
          h('path', { d: 'M10 11v5M14 11v5' }))
        }

        function MoveIcon(props) {
          const size = (props && props.size) || 16
          return h('svg', {
            width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
          },
          h('path', { d: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h5l2 2.2h8a1.5 1.5 0 0 1 1.5 1.5v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-11z' }),
          h('path', { d: 'M12 11.5v5.5M9.5 14.5L12 17l2.5-2.5' }))
        }

        function CloseIcon() {
          return h('svg', {
            width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': true,
          }, h('path', { d: 'M3.5 3.5l9 9M12.5 3.5l-9 9' }))
        }

        function WarningIcon() {
          return h('svg', {
            width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
          },
          h('path', { d: 'M8 1.8l6.4 11.2H1.6L8 1.8z' }),
          h('path', { d: 'M8 6.2v3.4M8 11.6v.2' }))
        }

        function ConfirmDialog() {
          const state = React.useSyncExternalStore(dialogSubscribe, dialogGetSnapshot, dialogGetSnapshot)
          const request = state.request
          const dialogRef = React.useRef(null)
          const restoreRef = React.useRef(null)
          const open = request !== null

          React.useEffect(() => {
            if (!open) return
            restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            const dialog = dialogRef.current
            if (dialog !== null) {
              const cancel = dialog.querySelector('.dsh-hd-btn-outline')
              if (cancel instanceof HTMLElement) cancel.focus()
              else dialog.focus()
            }
            const onKeyDown = (event) => {
              if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return
              if (event.key === 'Escape' && !event.shiftKey) {
                event.preventDefault()
                if (!event.repeat) closeDialog()
                return
              }
              if (event.key !== 'Tab') return
              const root = dialogRef.current
              if (root === null) return
              const items = [...root.querySelectorAll('button:not(:disabled)')]
              if (items.length === 0) { event.preventDefault(); return }
              const first = items[0]
              const last = items[items.length - 1]
              const active = document.activeElement
              const atEdge = event.shiftKey ? active === first : active === last
              if (!root.contains(active) || atEdge) {
                event.preventDefault()
                ;(event.shiftKey ? last : first).focus()
              }
            }
            document.addEventListener('keydown', onKeyDown)
            return () => {
              document.removeEventListener('keydown', onKeyDown)
              const previous = restoreRef.current
              restoreRef.current = null
              if (previous instanceof HTMLElement && previous.isConnected) {
                try { previous.focus({ preventScroll: true }) } catch { /* ignore */ }
              }
            }
          }, [open])

          // While busy every button is disabled: keep focus on the dialog itself
          // so keyboard users are not dropped onto the page behind the mask.
          React.useEffect(() => {
            if (state.busy && dialogRef.current !== null) dialogRef.current.focus()
          }, [state.busy])

          // On failure, move focus to the explanation the user must act on.
          React.useEffect(() => {
            if (state.error === null || dialogRef.current === null) return
            const alert = dialogRef.current.querySelector('.dsh-hd-error')
            if (alert instanceof HTMLElement) alert.focus()
          }, [state.error])

          if (!open) return null

          const isSession = request.kind === 'session'
          const title = isSession ? ts('dialogSessionTitle') : ts('dialogWorkspaceTitle')
          let description
          if (isSession) description = ts('dialogSessionDescription', { name: request.title })
          else if (request.count === 0) description = ts('dialogWorkspaceEmpty')
          else description = ts('dialogWorkspaceDescription', { name: request.title, count: String(request.count) })
          const note = isSession ? ts('dialogSessionNote') : (request.count === 0 ? '' : ts('dialogWorkspaceNote'))
          const confirmLabel = state.error !== null
            ? ts('retry')
            : (isSession ? ts('confirmSession') : ts('confirmWorkspace'))

          return createPortal(
            h('div', { className: 'dsh-hd-root', role: 'presentation' },
              h('div', { className: 'dsh-hd-mask', 'aria-hidden': 'true', onClick: closeDialog }),
              h('div', {
                ref: dialogRef, className: 'dsh-hd-dialog', tabIndex: -1, role: 'dialog',
                'aria-modal': 'true', 'aria-labelledby': 'dsh-hd-title',
                'aria-busy': state.busy,
              },
                h('div', { className: 'dsh-hd-header' },
                  h('h2', { id: 'dsh-hd-title', className: 'dsh-hd-title' }, title),
                  h('button', {
                    type: 'button', className: 'dsh-hd-close', 'aria-label': ts('close'),
                    onClick: closeDialog, disabled: state.busy,
                  }, h(CloseIcon)),
                ),
                h('div', { className: 'dsh-hd-body' },
                  h('p', { className: 'dsh-hd-desc' }, description),
                  note !== '' && h('p', { className: 'dsh-hd-note' },
                    h('span', { className: 'dsh-hd-note-icon' }, h(WarningIcon)),
                    h('span', null, note),
                  ),
                  state.busy && h('p', { className: 'dsh-hd-status', role: 'status' }, ts('deleting')),
                  state.error !== null && h('div', {
                    className: 'dsh-hd-error', role: 'alert', tabIndex: -1,
                  }, state.error),
                ),
                h('div', { className: 'dsh-hd-footer' },
                  h('button', {
                    type: 'button', className: 'dsh-hd-btn dsh-hd-btn-outline',
                    onClick: closeDialog, disabled: state.busy,
                  }, ts('cancel')),
                  h('button', {
                    type: 'button', className: 'dsh-hd-btn dsh-hd-btn-danger',
                    onClick: () => { void runConfirm() }, disabled: state.busy,
                  }, state.busy ? ts('deleting') : confirmLabel),
                ),
              ),
            ),
            document.body,
          )
        }

        function RelocateDialog() {
          React.useSyncExternalStore(localeSubscribe, localeGetSnapshot)
          const state = React.useSyncExternalStore(relocateSubscribe, relocateGetSnapshot, relocateGetSnapshot)
          const dialogRef = React.useRef(null)
          const restoreRef = React.useRef(null)
          const open = state.open

          React.useEffect(() => {
            if (!open) return
            restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            const dialog = dialogRef.current
            if (dialog !== null) {
              const input = dialog.querySelector('#dsh-rl-newpath')
              if (input instanceof HTMLElement) { input.focus() } else dialog.focus()
            }
            const onKeyDown = (event) => {
              if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return
              if (event.key === 'Escape' && !event.shiftKey) {
                event.preventDefault()
                if (!event.repeat) closeRelocate()
                return
              }
              if (event.key !== 'Tab') return
              const root = dialogRef.current
              if (root === null) return
              const items = [...root.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
              if (items.length === 0) { event.preventDefault(); return }
              const first = items[0]
              const last = items[items.length - 1]
              const active = document.activeElement
              const atEdge = event.shiftKey ? active === first : active === last
              if (!root.contains(active) || atEdge) {
                event.preventDefault()
                ;(event.shiftKey ? last : first).focus()
              }
            }
            document.addEventListener('keydown', onKeyDown)
            return () => {
              document.removeEventListener('keydown', onKeyDown)
              const previous = restoreRef.current
              restoreRef.current = null
              if (previous instanceof HTMLElement && previous.isConnected) {
                try { previous.focus({ preventScroll: true }) } catch { /* ignore */ }
              }
            }
          }, [open])

          React.useEffect(() => {
            if (state.busy && dialogRef.current !== null) dialogRef.current.focus()
          }, [state.busy])

          if (!open) return null

          const controlsDisabled = state.busy || state.picking
          const canConfirm = !controlsDisabled && state.newPath.trim() !== ''
          const setPath = (value) => {
            if (relocateSnapshot.open && relocateSnapshot.workspaceId === state.workspaceId) {
              relocateSetSnapshot({ ...relocateSnapshot, newPath: value, error: null })
            }
          }

          return createPortal(
            h('div', { className: 'dsh-hd-root', role: 'presentation' },
              h('div', { className: 'dsh-hd-mask', 'aria-hidden': 'true', onClick: closeRelocate }),
              h('div', {
                ref: dialogRef, className: 'dsh-hd-dialog', tabIndex: -1, role: 'dialog',
                'aria-modal': 'true', 'aria-labelledby': 'dsh-rl-title', 'aria-busy': state.busy,
              },
                h('div', { className: 'dsh-hd-header' },
                  h('h2', { id: 'dsh-rl-title', className: 'dsh-hd-title' }, ts('relocTitle')),
                  h('button', {
                    type: 'button', className: 'dsh-hd-close', 'aria-label': ts('close'),
                    onClick: closeRelocate, disabled: state.busy,
                  }, h(CloseIcon)),
                ),
                h('div', { className: 'dsh-hd-body' },
                  h('p', { className: 'dsh-hd-desc' },
                    ts('relocDesc', { name: state.title, count: String(state.count) })),
                  h('div', { className: 'dsh-hd-note' },
                    h('span', { className: 'dsh-hd-note-icon' }, h(WarningIcon)),
                    h('span', null, ts('relocWarn')),
                  ),
                  h('div', { className: 'dsh-rl-field' },
                    h('label', { className: 'dsh-rl-label', htmlFor: 'dsh-rl-newpath' }, ts('relocNewPath')),
                    h('div', { className: 'dsh-rl-row' },
                      h('input', {
                        id: 'dsh-rl-newpath', className: 'dsh-rl-input', type: 'text',
                        value: state.newPath, disabled: controlsDisabled,
                        spellCheck: false, autoComplete: 'off',
                        onChange: (event) => setPath(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault()
                            if (canConfirm) void confirmRelocate()
                          }
                        },
                      }),
                      h('button', {
                        type: 'button', className: 'dsh-hd-btn dsh-hd-btn-outline',
                        disabled: controlsDisabled, onClick: () => { void pickRelocateParent() },
                      }, state.picking ? ts('relocPicking') : ts('relocPick')),
                    ),
                  ),
                  h('p', { className: 'dsh-rl-hint' }, ts('relocPathHint')),
                  h('p', { className: 'dsh-rl-hint' }, ts('relocPickHint')),
                  state.error !== null && h('div', { className: 'dsh-hd-error', role: 'alert' }, state.error),
                ),
                h('div', { className: 'dsh-hd-footer' },
                  h('button', {
                    type: 'button', className: 'dsh-hd-btn dsh-hd-btn-outline',
                    disabled: state.busy, onClick: closeRelocate,
                  }, ts('cancel')),
                  h('button', {
                    type: 'button', className: 'dsh-hd-btn dsh-hd-btn-primary',
                    disabled: !canConfirm, onClick: () => { void confirmRelocate() },
                  }, state.busy ? ts('relocMoving') : ts('relocConfirm')),
                ),
              ),
            ),
            document.body,
          )
        }

        function RowBadge({ sessionId }) {
          const state = React.useSyncExternalStore(subscribe, getShot, getShot)
          const table = React.useSyncExternalStore(statusSubscribe, statusGetShot, statusGetShot)
          if (!state.config.alertsEnabled || !state.config.rowHighlight) return null
          const status = table.get(sessionId)
          const recent = state.recent[sessionId]
          let kind = null
          if (status !== undefined && status.pendingInteraction) kind = normalizePendingKind(status.pendingInteraction.kind)
          else if (status !== undefined && status.completionUnread) kind = status.completionFailed ? 'failed' : 'done'
          else if (recent !== undefined) kind = recent.kind
          const family = highlightFamily(kind)
          if (family === null) return null
          const title = kind !== null && STAGE_KINDS.has(kind) ? ts('title.stage.' + kind) : ts('title.' + family)
          return h('span', {
            className: 'dsh-ta-badge dsh-ta-badge--' + family,
            title,
          }, ts('badge.' + family))
        }

        function ToggleRow({ label, desc, checked, disabled, onChange }) {
          return h('label', { className: 'dsh-st-row' + (disabled ? ' dsh-st-row--disabled' : '') },
            h('span', { className: 'dsh-st-row-text' },
              h('span', { className: 'dsh-st-row-label' }, label),
              desc ? h('span', { className: 'dsh-st-row-desc' }, desc) : null,
            ),
            h('input', {
              type: 'checkbox', className: 'dsh-st-check', checked: Boolean(checked), disabled: Boolean(disabled),
              onChange: (event) => { onChange(event.target.checked) },
            }),
          )
        }

        function SliderRow({ label, desc, value, disabled, onChange }) {
          return h('div', { className: 'dsh-st-row' + (disabled ? ' dsh-st-row--disabled' : '') },
            h('span', { className: 'dsh-st-row-text' },
              h('span', { className: 'dsh-st-row-label' }, label),
              desc ? h('span', { className: 'dsh-st-row-desc' }, desc) : null,
            ),
            h('span', { className: 'dsh-st-slider-wrap' },
              h('input', {
                type: 'range', className: 'dsh-st-slider', min: 0, max: 100, step: 5,
                value: Math.round(value * 100), disabled: Boolean(disabled),
                'aria-label': label,
                onChange: (event) => { onChange(Number(event.target.value) / 100) },
              }),
              h('span', { className: 'dsh-st-slider-value' }, Math.round(value * 100) + '%'),
            ),
          )
        }

        function StIcon({ name }) {
          const common = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
          if (name === 'bell') return h('svg', common, h('path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9' }), h('path', { d: 'M13.7 21a2 2 0 0 1-3.4 0' }))
          if (name === 'trash') return h('svg', common, h('path', { d: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14' }))
          return h('svg', common, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 8v4l3 2' }))
        }

        function SettingsPanel() {
          React.useSyncExternalStore(localeSubscribe, localeGetSnapshot)
          const state = React.useSyncExternalStore(subscribe, getShot, getShot)
          const permission = React.useSyncExternalStore(notifySubscribe, notifyGetSnapshot, notifyGetSnapshot)
          const [draft, setDraft] = React.useState(null)
          const [loading, setLoading] = React.useState(true)
          const [saving, setSaving] = React.useState(false)
          const [loadError, setLoadError] = React.useState(null)
          const [message, setMessage] = React.useState(null)

          const loadFromHost = () => {
            setLoading(true); setLoadError(null); setMessage(null)
            refreshConfig().then((cfg) => {
              setDraft({ ...cfg }); setLoading(false)
            }).catch((error) => {
              setLoadError(error instanceof Error ? error.message : String(error)); setLoading(false)
            })
          }
          React.useEffect(() => { loadFromHost() }, [])

          const update = (key, value) => {
            setDraft((current) => current === null ? current : { ...current, [key]: value })
            setMessage(null)
          }
          const onSave = async () => {
            setSaving(true); setMessage(null)
            try {
              await saveConfig(draft)
              setMessage({ kind: 'ok', text: ts('settings.saved') })
            } catch (error) {
              setMessage({ kind: 'error', text: ts('settings.saveError', { message: error instanceof Error ? error.message : String(error) }) })
            } finally {
              setSaving(false)
            }
          }

          if (loading) return h('div', { className: 'dsh-st-panel' }, h('p', { className: 'dsh-st-lead', role: 'status' }, ts('settings.loading')))
          if (loadError !== null || draft === null) {
            return h('div', { className: 'dsh-st-panel' },
              h('p', { className: 'dsh-st-message dsh-st-message--error', role: 'alert' }, ts('settings.loadError', { message: loadError || 'unknown' })),
              h('div', { className: 'dsh-st-actions' },
                h('button', { type: 'button', className: 'dsh-st-btn dsh-st-btn-outline', onClick: loadFromHost }, ts('settings.retry')),
              ),
            )
          }

          const config = state.config
          const dirty = JSON.stringify(draft) !== JSON.stringify(config)
          const alertsOff = !draft.alertsEnabled
          const soundOff = alertsOff || !draft.soundEnabled
          const permissionPill = permission === 'granted'
            ? h('span', { className: 'dsh-st-pill dsh-st-pill--ok' }, ts('settings.notificationGranted'))
            : permission === 'denied'
              ? h('span', { className: 'dsh-st-pill dsh-st-pill--denied' }, ts('settings.notificationDenied'))
              : h('span', { className: 'dsh-st-pill dsh-st-pill--prompt' }, ts('settings.notificationPrompt'))
          const testNotification = (kind) => {
            void ensureNotificationPermission().then((p) => {
              if (p === 'granted') showWindowsNotification(kind, null, ts('settings.testNotifyBody'))
            })
          }
          const legend = [
            { family: 'stage', kind: 'question' },
            { family: 'done', kind: 'done' },
            { family: 'failed', kind: 'failed' },
          ]

          return h('div', { className: 'dsh-st-panel' },
            h('div', { className: 'dsh-st-header' },
              h('span', { className: 'dsh-st-header-icon' }, h(StIcon, { name: 'clock' })),
              h('div', { className: 'dsh-st-header-body' },
                h('h2', { className: 'dsh-st-header-title' }, ts('settings.nav')),
                h('p', { className: 'dsh-st-header-sub' }, ts('settings.alertsHint')),
              ),
              h('span', { className: 'dsh-st-version' }, ts('settings.version')),
            ),

            h('section', { className: 'dsh-st-card' },
              h('div', { className: 'dsh-st-card-head' },
                h('span', { className: 'dsh-st-card-icon' }, h(StIcon, { name: 'bell' })),
                h('div', {},
                  h('h3', { className: 'dsh-st-card-title' }, ts('settings.alertsTitle')),
                  h('p', { className: 'dsh-st-card-sub' }, ts('settings.notifyHint')),
                ),
              ),
              h(ToggleRow, {
                label: ts('settings.master'), desc: ts('settings.masterDesc'),
                checked: draft.alertsEnabled, disabled: saving,
                onChange: (checked) => update('alertsEnabled', checked),
              }),
              h('div', { className: 'dsh-st-group' },
                h(ToggleRow, {
                  label: ts('settings.sound'), desc: ts('settings.soundDesc'),
                  checked: draft.soundEnabled, disabled: alertsOff || saving,
                  onChange: (checked) => update('soundEnabled', checked),
                }),
                h(SliderRow, {
                  label: ts('settings.volume'), desc: ts('settings.volumeDesc'),
                  value: draft.soundVolume, disabled: soundOff || saving,
                  onChange: (value) => update('soundVolume', value),
                }),
                h(ToggleRow, {
                  label: ts('settings.popup'), desc: ts('settings.popupDesc'),
                  checked: draft.popupEnabled, disabled: alertsOff || saving,
                  onChange: (checked) => update('popupEnabled', checked),
                }),
                h('div', { className: 'dsh-st-perm-row' },
                  permissionPill,
                  permission === 'default' ? h('button', {
                    type: 'button', className: 'dsh-st-inline-btn',
                    disabled: alertsOff || saving,
                    onClick: () => { void ensureNotificationPermission() },
                  }, ts('settings.requestPermission')) : null,
                ),
                h(ToggleRow, {
                  label: ts('settings.rowHighlight'), desc: ts('settings.rowHighlightDesc'),
                  checked: draft.rowHighlight, disabled: alertsOff || saving,
                  onChange: (checked) => update('rowHighlight', checked),
                }),
                h('p', { className: 'dsh-st-muted' }, ts('settings.highlightLegend')),
                h('div', { className: 'dsh-st-legend' },
                  legend.map(({ family, kind }) => h('div', {
                    key: family,
                    className: 'dsh-st-legend-item dsh-st-legend-item--' + family,
                  },
                    h('span', { className: 'dsh-st-legend-label' },
                      h('span', { className: 'dsh-st-legend-dot' }),
                      ts('badge.' + family),
                    ),
                    h('button', {
                      type: 'button', className: 'dsh-st-legend-test',
                      disabled: alertsOff || saving || permission !== 'granted',
                      onClick: () => testNotification(kind),
                    }, ts('settings.testNotify')),
                  ))),
                h(ToggleRow, {
                  label: ts('settings.pet'), desc: ts('settings.petDesc'),
                  checked: draft.petEnabled, disabled: alertsOff || saving,
                  onChange: (checked) => update('petEnabled', checked),
                }),
              ),
            ),

            h('section', { className: 'dsh-st-card' },
              h('div', { className: 'dsh-st-card-head' },
                h('span', { className: 'dsh-st-card-icon' }, h(StIcon, { name: 'trash' })),
                h('div', {},
                  h('h3', { className: 'dsh-st-card-title' }, ts('settings.deleteTitle')),
                  h('p', { className: 'dsh-st-card-sub' }, ts('settings.deleteHint')),
                ),
              ),
              h(ToggleRow, {
                label: ts('settings.deleteEnabled'), desc: ts('settings.deleteEnabledDesc'),
                checked: draft.deleteEnabled, disabled: saving,
                onChange: (checked) => update('deleteEnabled', checked),
              }),
              h('p', { className: 'dsh-st-muted' }, ts('settings.deleteNote')),
            ),

            h('div', { className: 'dsh-st-footer' },
              h('button', {
                type: 'button', className: 'dsh-st-btn dsh-st-btn-outline', disabled: saving,
                onClick: () => { setDraft({ ...DEFAULT_SETTINGS }); setMessage({ kind: 'ok', text: ts('settings.resetDone') }) },
              }, ts('settings.reset')),
              message !== null && h('span', {
                className: 'dsh-st-message ' + (message.kind === 'error' ? 'dsh-st-message--error' : 'dsh-st-message--ok'),
                role: 'status',
              }, message.text),
              h('span', { className: 'dsh-st-actions-spacer' }),
              dirty ? h('span', { className: 'dsh-st-dirty' }, ts('settings.dirty')) : null,
              h('button', {
                type: 'button', className: 'dsh-st-btn dsh-st-btn-primary',
                disabled: saving || !dirty, onClick: () => { void onSave() },
              }, saving ? ts('settings.saving') : ts('settings.save')),
            ),
          )
        }

        // ---------------------------------------------------------------
        // Slot / menu registrations
        // ---------------------------------------------------------------
        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: 'session-toolkit.trash',
        }, TrashIcon))

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: 'session-toolkit.move',
        }, MoveIcon))

        function StyleHost() {
          return h('style', { 'data-session-toolkit': 'styles' }, CSS)
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-toolkit.styles', order: 8999,
        }, StyleHost))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-toolkit.confirm', order: 9000,
        }, ConfirmDialog))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-toolkit.relocate', order: 9000,
        }, RelocateDialog))


        ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
          name: 'sidebar.session.row.trailing', id: 'session-toolkit.row-badge', order: 10,
        }, RowBadge))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'session-toolkit', order: 45, label: () => ts('settings.nav'),
        }, SettingsPanel))

        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: '@local/dsh-session-toolkit',
        }, SettingsPanel))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session-toolkit.relocate.workspace', target: 'workspace', order: 390,
          resolve: (target) => {
            const item = ctx.workspaces.list.getSnapshot().items
              .find((entry) => entry.workspaceId === target.workspaceId)
            if (item === undefined) return []
            return [{
              id: 'relocate-workspace',
              label: ts('menuRelocate'),
              icon: { key: 'session-toolkit.move' },
              afterContent: true,
              separatorBefore: true,
              run: () => { openRelocate(target) },
            }]
          },
        }), 'session-toolkit: relocate workspace menu action')

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session-toolkit.delete.workspace', target: 'workspace', order: 400,
          resolve: (target) => snapshot.config.deleteEnabled ? [{
            id: 'delete-permanently',
            label: ts('menuWorkspace'),
            icon: { key: 'session-toolkit.trash' },
            danger: true,
            separatorBefore: true,
            run: () => { openDialog(requestForWorkspace(target)) },
          }] : [],
        }), 'session-toolkit: workspace menu action')

        installSessionCleanerClient(ctx, { deleteEnabled: () => snapshot.config.deleteEnabled })
      },
    }
  },
})
