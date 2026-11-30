/** Browser plugin owning ZIP download and Markdown copy state, plus feedback controls. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-message-feedback/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { IconCopyOutlineRegular, IconDownloadOutlineRegular, IconPaperPlaneOutlineRegular, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import { SessionLogDownloadController } from './controller.ts'
import { SessionMarkdownCopyController } from './copy-controller.ts'
import { SessionMarkdownCopyToast, type SessionMarkdownCopyToastInjected } from './CopyToast.tsx'
import { SessionLogDownloadDialog, type SessionLogDownloadDialogInjected } from './Dialog.tsx'
import { en, ja, es, fr, de, ru, pt, NS, zh, type SessionLogDownloadKey } from './locales.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionLogDownload: SessionLogDownloadController
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'session-log-download': SessionLogDownloadKey
  }
}

export type { SessionLogDownloadEntry, SessionLogDownloadState } from './controller.ts'

export const inject = ['slots', 'locale', 'contextMenus']

/**
 * Provide the download controller and mount its modal, the Markdown copy
 * controller and its root toast, and the shared Session menu actions.
 * @param ctx - browser context carrying slots and locale services.
 */
export function apply(ctx: ClientContext): void {
  const controller = new SessionLogDownloadController()
  const copyController = new SessionMarkdownCopyController()
  ctx.provide('sessionLogDownload', controller)
  ctx.effect(() => async () => { await controller.dispose() }, 'session-log-download: browser download lifecycle')
  ctx.effect(() => async () => { await copyController.dispose() }, 'session-log-download: browser Markdown copy lifecycle')
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'session-log-download: browser dictionaries')
  const feedbackAvailable = createSnapshotStore(false)
  ctx.inject(['feedbackUi'], (scope: ClientContext) => {
    scope.effect(() => {
      feedbackAvailable.set(true)
      return () => { feedbackAvailable.set(false) }
    }, 'session-log-download: feedback availability')
  })
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('contextMenu.icon', function* () {
    for (const [key, Icon] of Object.entries({
      'session-log-download.copy': IconCopyOutlineRegular,
      'session-log-download.download': IconDownloadOutlineRegular,
      'session-log-download.feedback': IconPaperPlaneOutlineRegular,
    })) yield ctx.slots.register({ name: 'contextMenu.icon', key }, Icon)
  })
  ctx.effect(() => ctx.contextMenus.register({
    id: 'session-log-download.export', target: 'sessionHeader', order: 100,
    observe: () => [controller.store, copyController.store, ctx.locale],
    resolve: ({ sessionId }) => [
      { id: 'copy', label: t('menu.copyMarkdown'), icon: { key: 'session-log-download.copy' },
        disabled: copyController.store.getSnapshot().copying, run: () => copyController.copy(sessionId) },
      { id: 'download', label: t('menu.download'), icon: { key: 'session-log-download.download' },
        disabled: controller.store.getSnapshot().bySession[sessionId]?.status === 'downloading',
        run: () => controller.download(sessionId) },
      { id: 'trim', label: '导出对话到桌面（精简·去工具过程）',
        icon: { key: 'session-log-download.download' },
        run: () => trimSessionToDesktop(sessionId) },
    ],
  }), 'session-log-download: Header exports')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'session-log-download.feedback', target: 'sessionHeader', order: 600,
    observe: () => [feedbackAvailable, ctx.locale],
    resolve: ({ sessionId }) => feedbackAvailable.getSnapshot() ? [{
      id: 'feedback', label: t('menu.feedback'), icon: { key: 'session-log-download.feedback' }, separatorBefore: true,
      // The feedback plugin can unload between menu preparation and selection.
      run: () => { ctx.get('feedbackUi')?.openSession(sessionId) },
    }] : [],
  }), 'session-log-download: Header feedback')
  ctx.on('command/executed', (sessionId, commandName, result) => {
    if (commandName === 'export' && result.kind === 'success') void controller.download(sessionId)
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'session-log-download.copy-toast',
    locale: NS,
    inject: (): SessionMarkdownCopyToastInjected => ({
      hooks: { sessionMarkdownCopy: copyController.store },
      dismiss: () => { copyController.dismiss() },
    }),
  }, SessionMarkdownCopyToast))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'session-log-download',
    locale: NS,
    inject: (): SessionLogDownloadDialogInjected => ({
      hooks: { sessionLogDownload: controller.store },
      dismiss: (sessionId: SessionId) => { controller.dismiss(sessionId) },
    }),
  }, SessionLogDownloadDialog))
}

/** One pending path copy started inside the menu click's user activation. */
interface PathClipboardWriter {
  /** Hand the settled export path to the clipboard; true when the host accepted it. */
  copy(path: string): Promise<boolean>
  /** Release a write whose export failed, so the browser does not hold it open. */
  release(): void
}

/**
 * Start a path copy from the click itself. Chromium only grants clipboard
 * writes inside the user activation window, and the export request outlives
 * it, so the deferred `ClipboardItem` keeps that activation alive; hosts
 * without the deferred API fall back to a plain write once the path is known.
 * @returns the writer for this export attempt.
 */
function startPathClipboard(): PathClipboardWriter {
  const clipboard: unknown = Reflect.get(navigator, 'clipboard')
  if (typeof globalThis.ClipboardItem !== 'function'
    || typeof clipboard !== 'object' || clipboard === null
    || typeof Reflect.get(clipboard, 'write') !== 'function') {
    return { copy: writeClipboard, release: () => {} }
  }
  let settle: ((path: string) => void) | undefined
  let reject: ((error: unknown) => void) | undefined
  const text = new Promise<string>((resolve, fail) => {
    settle = resolve
    reject = fail
  })
  const write = navigator.clipboard.write([
    new ClipboardItem({ 'text/plain': text.then((path) => new Blob([path], { type: 'text/plain' })) }),
  ])
  // A refused or released write must not surface as an unhandled rejection.
  write.catch(() => {})
  return {
    async copy(path) {
      settle?.(path)
      try {
        await write
        return true
      } catch {
        // The deferred write was refused; retry inside the same click context.
        return writeClipboard(path)
      }
    },
    release() {
      reject?.(new Error('trim export cancelled'))
    },
  }
}

/**
 * 把当前会话的精简对话（去掉工具过程块）导出到桌面，并把导出文件路径复制进剪贴板。
 * @param sessionId - the Session whose transcript is exported.
 */
async function trimSessionToDesktop(sessionId: SessionId): Promise<void> {
  const clipboard = startPathClipboard()
  try {
    const response = await fetch(`/api/session.trim?${new URLSearchParams({ sessionId: String(sessionId) }).toString()}`)
    const data = await response.json().catch(() => ({})) as {
      ok?: boolean, path?: string, bytes?: number, chars?: number, fullChars?: number, error?: string,
    }
    if (!response.ok || data.ok !== true) throw new Error(data.error ?? `HTTP ${String(response.status)}`)
    const path = String(data.path)
    const copied = await clipboard.copy(path)
    const hint = copied
      ? '文件路径已复制到剪贴板，可直接粘贴到资源管理器地址栏'
      : '文件路径复制失败，请手动复制上面的路径'
    window.alert(`已导出精简对话到桌面\n${path}\n${String(data.bytes)} 字节 / ${String(data.chars)} 字（原稿 ${String(data.fullChars)} 字）\n${hint}`)
  } catch (error: unknown) {
    clipboard.release()
    window.alert(`精简导出失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

export type { SessionLogDownloadDialogInjected, SessionLogDownloadDialogProps } from './Dialog.tsx'
