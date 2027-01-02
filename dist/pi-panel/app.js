// Connects the isolated Pi panel UI (assistant-ui ThreadViewport + #94 draft composer + #99 status bar)
// to the native WebView2 host bridge (`channel: "pi-chat"`).

import { normalizeSteps } from './execution-timeline.js';
import { ContextMenu, ImageCardController } from './image-card.js';
import { MentionMenu } from './mention-menu.js';
import { SessionBar } from './session-bar.js';
import { LIMIT_NOTICE, SelectionChip } from './selection-chip.js';
import { readBuiltin, SlashMenu } from './slash-menu.js';
import { WorkspaceBar } from './workspace-bar.js';
import { StatusBar } from './status-bar.js';
import { ThreadViewport } from './thread.js';
import { WelcomeView } from './welcome.js';
import { applyTheme } from './theme.js';

const CHANNEL = 'pi-chat';
const SVG_NS = 'http://www.w3.org/2000/svg';
const DRAFT_STORAGE_PREFIX = 'myfigma-pi-draft:';
const NEW_SESSION_DRAFT_KEY = '__new__';

function sentSelectionPills(context) {
  return (context?.selection || []).slice(0, 30).map(node => ({
    nodeId: node.id,
    label: node.name || '未命名图层',
    fileKey: context.fileKey,
  }));
}

function createDraftStore() {
  const memory = new Map();
  const storageKey = sessionKey => `${DRAFT_STORAGE_PREFIX}${sessionKey}`;
  return {
    get(sessionKey) {
      const k = storageKey(sessionKey);
      try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
          const val = globalThis.localStorage.getItem(k);
          return typeof val === 'string' ? val : '';
        }
      } catch {
        // Fall back to in-memory map when localStorage is unavailable
      }
      return memory.get(k) || '';
    },
    set(sessionKey, value) {
      const k = storageKey(sessionKey);
      const text = typeof value === 'string' ? value : '';
      if (!text) {
        this.delete(sessionKey);
        return;
      }
      memory.set(k, text);
      try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
          globalThis.localStorage.setItem(k, text);
        }
      } catch {
        // Ignore storage quota or security errors
      }
    },
    delete(sessionKey) {
      const k = storageKey(sessionKey);
      memory.delete(k);
      try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
          globalThis.localStorage.removeItem(k);
        }
      } catch {
        // Ignore storage access errors
      }
    },
  };
}

function normalizeSessionKey(sessionId) {
  return typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : NEW_SESSION_DRAFT_KEY;
}

function isCaretOnFirstLine(input) {
  const val = String(input?.value ?? '');
  if (val.length === 0) return true;
  const start = typeof input?.selectionStart === 'number' ? input.selectionStart : val.length;
  const end = typeof input?.selectionEnd === 'number' ? input.selectionEnd : start;
  if (start !== end) return false;
  return !val.slice(0, start).includes('\n');
}

function isCaretOnLastLine(input) {
  const val = String(input?.value ?? '');
  if (val.length === 0) return true;
  const start = typeof input?.selectionStart === 'number' ? input.selectionStart : val.length;
  const end = typeof input?.selectionEnd === 'number' ? input.selectionEnd : start;
  if (start !== end) return false;
  return !val.slice(start).includes('\n');
}

function svgEl(doc, tag, attrs = {}) {
  const globalDoc = typeof document !== 'undefined' ? document : null;
  const el = typeof doc?.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : typeof globalDoc?.createElementNS === 'function'
      ? globalDoc.createElementNS(SVG_NS, tag)
      : (typeof doc?.createElement === 'function' ? doc : globalDoc).createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createSendIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'path', {
    d: 'M8 12.5V3.5M4.2 7.2L8 3.4L11.8 7.2',
    stroke: 'currentColor',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createQueueIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-action-icon pi-queue-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M3 4.5H13M3 8H9M3 11.5H7.5',
      stroke: 'currentColor',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
    }),
    svgEl(doc, 'path', {
      d: 'M11.5 8.5V13.5M9 11H14',
      stroke: 'currentColor',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

function createStopIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-action-icon',
    width: 12,
    height: 12,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'rect', {
    x: 2.25,
    y: 2.25,
    width: 7.5,
    height: 7.5,
    rx: 1.5,
    fill: 'currentColor',
  }));
  return svg;
}

function createSteerIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M3.5 12V8.2C3.5 6.8 4.6 5.7 6 5.7H12.5',
      stroke: 'currentColor',
      'stroke-width': '1.7',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svgEl(doc, 'path', {
      d: 'M9.5 2.8L12.6 5.7L9.5 8.6',
      stroke: 'currentColor',
      'stroke-width': '1.7',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createTogglePropertiesIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-header-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'rect', {
      x: 2,
      y: 2.5,
      width: 12,
      height: 11,
      rx: 2,
      stroke: 'currentColor',
      'stroke-width': '1.3',
    }),
    svgEl(doc, 'path', {
      d: 'M8.5 2.5v11',
      stroke: 'currentColor',
      'stroke-width': '1.3',
    }),
    svgEl(doc, 'path', {
      d: 'M10.5 5.75h2M10.5 8.25h2M10.5 10.75h1.5',
      stroke: 'currentColor',
      'stroke-width': '1.2',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

function formatSelectedLayerCount(count) {
  return `${count} 个图层`;
}

function createSelectionIcon(doc, path, className) {
  const icon = svgEl(doc, 'svg', {
    class: className,
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  icon.append(svgEl(doc, 'path', {
    d: path,
    stroke: 'currentColor',
    'stroke-width': '1.25',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return icon;
}

function createCollapsePanelIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-header-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'rect', {
      x: 2,
      y: 2.5,
      width: 12,
      height: 11,
      rx: 2,
      stroke: 'currentColor',
      'stroke-width': '1.3',
    }),
    svgEl(doc, 'path', {
      d: 'M10 2.5v11',
      stroke: 'currentColor',
      'stroke-width': '1.3',
    }),
    svgEl(doc, 'path', {
      d: 'M5.5 6l2 2-2 2',
      stroke: 'currentColor',
      'stroke-width': '1.3',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

if (typeof window !== 'undefined') {
  window.applyTheme = applyTheme;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      resolve(btoa(binary));
    };
    reader.onerror = () => reject(new Error('无法读取参考图内容'));
    reader.readAsArrayBuffer(file);
  });
}

export function mountPiPanel({
  headerRoot = null,
  threadRoot,
  welcomeRoot = null,
  sendButton,
  stopButton = null,
  steerButton = null,
  newSessionButton = null,
  togglePropertiesButton = null,
  collapseButton = null,
  selectionChip = null,
  contextWarningRoot = null,
  attachButton = null,
  draftInput,
  statusRoot = null,
  composerControls = null,
  composerStatus = null,
  slashRoot = null,
  mentionRoot = null,
  quoteChipsRoot = null,
  threadSearchRoot = null,
  queueRoot = null,
  draftApi,
  host = null,
  doc = typeof document !== 'undefined' ? document : null,
}) {
  if (!threadRoot || !sendButton || !draftInput || !draftApi) return null;

  const resolvedTogglePropertiesBtn = togglePropertiesButton
    || headerRoot?.querySelector?.('[data-role="toggle-properties"]')
    || null;
  const resolvedSelectionChip = selectionChip
    || draftInput.closest?.('.pi-composer')?.querySelector?.('[data-role="selection-chip"]')
    || null;
  const resolvedContextWarning = contextWarningRoot
    || draftInput.closest?.('.pi-composer')?.querySelector?.('[data-role="context-warning"]')
    || null;
  const resolvedMentionRoot = mentionRoot
    || draftInput.closest?.('.pi-composer')?.querySelector?.('[data-role="mention-menu"]')
    || null;
  const resolvedQuoteChips = quoteChipsRoot
    || draftInput.closest?.('.pi-composer')?.querySelector?.('[data-role="quote-chips"]')
    || null;
  const resolvedThreadSearch = threadSearchRoot
    || doc?.querySelector?.('[data-role="thread-search"]')
    || null;
  const resolvedComposerStatus = composerStatus
    || draftInput.closest?.('.pi-composer')?.querySelector?.('[data-role="composer-status"]')
    || null;

  let propertiesCoexist = false;
  let requestedInitialSessions = false;
  const syncTogglePropertiesButton = () => {
    if (!resolvedTogglePropertiesBtn) return;
    const label = propertiesCoexist ? '收起属性面板' : '展开属性面板并排';
    resolvedTogglePropertiesBtn.setAttribute('aria-pressed', String(propertiesCoexist));
    resolvedTogglePropertiesBtn.setAttribute('aria-label', label);
    resolvedTogglePropertiesBtn.setAttribute('title', label);
  };

  let busy = false;
  let sending = false;
  let steering = false;
  let switching = false;
  let pendingSwitch = null;
  let pendingWorkspace = null;
  let pendingSlash = null;
  let pendingPick = null;
  let hasMessages = false;
  let stopping = false;
  let resetting = false;
  let nextRequestId = 0;
  let pendingSend = null;
  let pendingSteer = null;
  let pendingForkEditor = null;
  let pendingContinueEdit = null;
  let pendingImageThread = null;
  let threadChip = null;
  let threadChipText = null;
  const selectionState = new SelectionChip();
  let attachCanvasItem = null;
  let closeAttachMenu = () => {};
  let selectionDetailsOpen = false;
  let pendingSelectionSnapshot = null;
  let renderedSelectionKey = null;
  let updateSelectionSnapshotButton = null;
  let lastContextPercent = 0;
  let contextWarningDismissedSession = null;
  let quoteChips = [];
  let queueing = false;
  let nextUserTurnIndex = 0;
  let currentUserTurnIndex = null;
  const draftStore = createDraftStore();
  let currentSessionKey = NEW_SESSION_DRAFT_KEY;
  let restoringDraft = false;
  let historyIndex = -1;
  let historyDraftStash = '';
  let navigatingHistory = false;
  const userTurnTexts = new Map();
  const messageQueue = [];
  const sentPrompts = [];
  const pendingCopies = new Map();
  const pendingImageCopies = new Map();
  const pendingClipboardFiles = new Map();
  const pendingReveals = new Set();

  const requestClipboardFiles = () => {
    if (!host) return Promise.resolve(null);
    const requestId = `clip-files-${++nextRequestId}`;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingClipboardFiles.delete(requestId);
        resolve(null);
      }, 4000);
      pendingClipboardFiles.set(requestId, result => {
        clearTimeout(timer);
        pendingClipboardFiles.delete(requestId);
        resolve(result);
      });
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'read_clipboard_files',
        requestId,
      }));
    });
  };
  draftApi._setClipboardFilesRequester?.(requestClipboardFiles);

  const copyReferenceImagePng = base64 => {
    if (!base64) return Promise.resolve({ ok: false, text: '图片数据为空。' });
    if (!host) return Promise.resolve({ ok: false, text: '当前环境不可复制图片。' });
    const requestId = `ref-copy-${++nextRequestId}`;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingImageCopies.delete(requestId);
        resolve({ ok: false, text: '复制图片超时。' });
      }, 4000);
      pendingImageCopies.set(requestId, result => {
        clearTimeout(timer);
        pendingImageCopies.delete(requestId);
        resolve(result);
      });
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'copy_image_png',
        requestId,
        data: base64,
      }));
    });
  };

  const copyText = async text => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall back to native host clipboard below when WebView clipboard API is blocked.
    }
    if (!host) return false;
    const requestId = `copy-${++nextRequestId}`;
    return await new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingCopies.delete(requestId);
        resolve(false);
      }, 2000);
      pendingCopies.set(requestId, ok => {
        clearTimeout(timer);
        pendingCopies.delete(requestId);
        resolve(Boolean(ok));
      });
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'copy_text',
        requestId,
        text,
      }));
    });
  };

  const contextMenu = new ContextMenu({
    doc,
    container: doc?.body || threadRoot,
  });

  const openExternalUrl = url => {
    if (!host || !url) return;
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'open_external_url',
      requestId: nextId('open-url'),
      url: String(url),
    }));
  };

  const exportText = (arg1, arg2) => {
    if (!host) return;
    const payload = typeof arg1 === 'object' && arg1 !== null
      ? arg1
      : { defaultName: arg1, content: arg2 };
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'export_text_file',
      requestId: nextId('export-txt'),
      defaultName: String(payload.defaultName || 'export.txt'),
      content: String(payload.content ?? ''),
    }));
  };

  const revealNode = ({ nodeId, fileKey }) => {
    if (!host || !nodeId) return;
    const requestId = nextId('reveal');
    pendingReveals.add(requestId);
    host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'reveal_node', requestId, nodeId,
      ...(fileKey ? { fileKey } : {}),
    }));
  };
  let imageCards = null;
  const thread = new ThreadViewport(threadRoot, {
    onCopy: copyText,
    onQuoteSelection: text => addQuoteChip(text),
    onOpenExternalUrl: openExternalUrl,
    onExportText: exportText,
    onRevealNode: revealNode,
    onRegenerateMessage: ({ userTurnIndex }) => {
      if (isLocked() || !host || typeof userTurnIndex !== 'number') return;
      const originalText = userTurnTexts.get(userTurnIndex) || '';
      const requestId = nextId('regen');
      switching = true;
      updateControls();
      draftApi.setStatus('正在分叉并重新生成…', false);
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'regenerate_turn',
        requestId,
        userTurnIndex,
        text: originalText,
      }));
    },
    onEditAndResend: ({ userTurnIndex, originalText, newText, closeEditor, setSubmitting }) => {
      if (isLocked() || !host || typeof userTurnIndex !== 'number') {
        setSubmitting?.(false);
        return;
      }
      const requestId = nextId('edit-resend');
      pendingForkEditor = { closeEditor, setSubmitting };
      switching = true;
      updateControls();
      draftApi.setStatus('正在分叉并重发消息…', false);
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'edit_and_resend',
        requestId,
        userTurnIndex,
        originalText,
        newText,
      }));
    },
    onAnswerQuestion: ({ dialogId, value, cancelled }) => {
      if (!host || !dialogId) return;
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'answer_question',
        dialogId,
        ...(cancelled ? { cancelled: true } : { value, cancelled: false }),
      }));
    },
    onSwitchBranch: ({ targetLeafId }) => {
      if (isLocked() || !host || !targetLeafId) return;
      const requestId = nextId('branch');
      switching = true;
      updateControls();
      draftApi.setStatus('正在切换分支…', false);
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'switch_branch',
        requestId,
        targetLeafId,
      }));
    },
    onForkToNewSession: ({ userTurnIndex }) => {
      if (isLocked() || !host || typeof userTurnIndex !== 'number') return;
      const originalText = userTurnTexts.get(userTurnIndex) || '';
      const requestId = nextId('fork-session');
      switching = true;
      updateControls();
      draftApi.setStatus('正在另存为新会话…', false);
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'fork_to_new_session',
        requestId,
        userTurnIndex,
        text: originalText,
      }));
    },
    onCopyImage: meta => {
      if (meta?.imageId !== undefined && meta?.imageId !== null && imageCards) {
        return imageCards.copyImage(meta.imageId);
      }
      if (meta?.base64) {
        return copyReferenceImagePng(meta.base64);
      }
      return Promise.resolve({ ok: false, text: '无法复制当前图片。' });
    },
    onImageDragStart: meta => {
      if (!host || !meta?.base64) return;
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'start_image_drag',
        data: meta.base64,
      }));
    },
    onImageContextMenu: (event, info) => {
      event?.preventDefault?.();
      contextMenu.open(event?.clientX ?? 0, event?.clientY ?? 0, [
        {
          label: '复制图片',
          requireTrusted: true,
          onSelect: () => {
            void copyReferenceImagePng(info.base64).then(res => {
              draftApi.setStatus(
                res?.text || (res?.ok ? '已复制图片，可在画布按 Ctrl+V 粘贴。' : '复制图片失败。'),
                !res?.ok,
              );
            });
          },
        },
        {
          label: '查看大图',
          requireTrusted: false,
          onSelect: () => {
            thread.openImagePreview(info.src, info.alt, { base64: info.base64 });
          },
        },
      ]);
    },
  });

  thread.viewport?.addEventListener('scroll', () => contextMenu.close());

  draftApi._setImagePreviewer?.(info => {
    if (!info?.url) return;
    thread.openImagePreview(
      info.url,
      '参考图预览',
      info.base64 ? { base64: info.base64 } : null,
    );
  });

  const ensureThreadChip = () => {
    if (threadChip || !doc) return threadChip;
    const composerBox = draftInput.closest?.('.pi-composer-box') || null;
    const tray = composerBox?.querySelector?.('[data-role="composer-tray"]') || null;
    const container = tray || composerBox?.parentNode || draftInput.closest?.('.pi-composer') || null;
    if (!container) return null;
    const chip = doc.createElement('div');
    chip.className = 'pi-thread-chip';
    chip.setAttribute('role', 'status');
    chip.hidden = true;
    const textEl = doc.createElement('span');
    textEl.className = 'pi-thread-chip-text';
    const clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'pi-thread-chip-clear';
    clearBtn.textContent = '解绑';
    clearBtn.setAttribute('aria-label', '解除生图线程绑定');
    clearBtn.addEventListener('click', () => {
      clearPendingImageThread();
      draftApi.setStatus('已解除生图线程绑定，当前图片仅作为普通参考图', false);
      draftInput.focus?.();
    });
    chip.append(textEl, clearBtn);
    if (tray) {
      tray.append(chip);
    } else if (composerBox && typeof container.insertBefore === 'function') {
      container.insertBefore(chip, composerBox);
    } else {
      container.append(chip);
    }
    threadChip = chip;
    threadChipText = textEl;
    return chip;
  };

  const renderThreadChip = () => {
    if (!pendingImageThread) {
      if (threadChip) threadChip.hidden = true;
      return;
    }
    const chip = ensureThreadChip();
    if (!chip || !threadChipText) return;
    threadChipText.textContent = pendingImageThread.usedPreview
      ? '已绑定生图线程（当前为预览图）'
      : '已绑定生图线程，继续输入即可微调';
    chip.hidden = false;
  };

  const clearPendingImageThread = () => {
    pendingImageThread = null;
    renderThreadChip();
  };

  const getActiveSelectionContext = () => selectionState.context();
  const refreshSelectionUi = () => {
    renderSelectionChip();
    if (attachCanvasItem) attachCanvasItem.disabled = !selectionState.source || selectionState.view().mode === 'picking';
    welcomeView?.setSelectionContext(getActiveSelectionContext());
  };
  const startCanvasPick = () => {
    const requestId = nextId('canvas');
    if (!host || !selectionState.start(requestId)) return;
    refreshSelectionUi();
    updateControls();
    host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'start_canvas_pick', requestId, ...selectionState.source }));
  };
  const finishCanvasPick = () => {
    const requestId = selectionState.requestFinish();
    if (!requestId) return;
    refreshSelectionUi();
    host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'finish_canvas_pick', requestId }));
  };
  const publishPickCount = () => {
    const { requestId, context, truncated } = selectionState.view();
    if (requestId) host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'canvas_pick_count',
      requestId, count: context.selectionCount, limited: truncated,
    }));
  };
  const sendSelection = context => {
    selectionState.sent(context);
    refreshSelectionUi();
  };
  const chipAction = (role, label, text, action) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'pi-selection-chip-button';
    button.setAttribute('data-role', role);
    button.setAttribute('aria-label', label);
    button.title = label;
    button.textContent = text;
    button.addEventListener('click', action);
    return button;
  };

  const renderSelectionChip = () => {
    if (!resolvedSelectionChip || !doc) return;
    const { context: active, mode, truncated, finishing } = selectionState.view();
    if (!active) {
      selectionDetailsOpen = false;
      renderedSelectionKey = null;
      updateSelectionSnapshotButton = null;
      resolvedSelectionChip.hidden = true;
      resolvedSelectionChip.replaceChildren();
      return;
    }

    const count = active.selectionCount;
    const names = active.selection.map(item => item.name || '未命名图层');
    const scope = selectionState.componentScope();
    const key = JSON.stringify([active, mode, truncated, finishing, selectionState.source, scope]);
    if (key === renderedSelectionKey) return;
    if (mode === 'live') selectionDetailsOpen = false;
    renderedSelectionKey = key;

    const row = doc.createElement('div');
    row.className = 'pi-selection-chip-row';

    const summary = doc.createElement('button');
    summary.type = 'button';
    summary.className = 'pi-selection-chip-button pi-selection-chip-summary';
    summary.setAttribute('aria-controls', 'pi-selection-details');
    summary.setAttribute('aria-expanded', String(selectionDetailsOpen));
    summary.title = count === 1 && names.length ? names[0] : '查看选中的图层';
    summary.append(createSelectionIcon(doc, 'M2 5.5L8 2l6 3.5L8 9zM2 8.5L8 12l6-3.5M2 11.5L8 15l6-3.5', 'pi-selection-chip-icon'));
    if (count > 1 || names.length === 0) {
      const total = doc.createElement('span');
      total.className = 'pi-selection-chip-count';
      total.textContent = formatSelectedLayerCount(count);
      summary.append(total);
    }
    if (names.length) {
      const preview = doc.createElement('span');
      preview.className = 'pi-selection-chip-preview';
      if (count > 1) preview.classList.add('pi-selection-chip-preview-multiple');
      preview.textContent = names.slice(0, 2).join('、') + (count > 2 ? '…' : '');
      summary.append(preview);
    }
    summary.append(createSelectionIcon(doc, 'M4.5 6.5L8 10l3.5-3.5', 'pi-selection-chip-chevron'));

    const details = doc.createElement('div');
    details.id = 'pi-selection-details';
    details.className = 'pi-selection-chip-details';
    details.hidden = !selectionDetailsOpen;
    if (names.length) {
      const list = doc.createElement('ol');
      list.className = 'pi-selection-chip-list';
      list.setAttribute('aria-label', '选中的图层');
      list.tabIndex = 0;
      for (const [index, node] of active.selection.entries()) {
        const name = names[index];
        const item = doc.createElement('li');
        const reveal = chipAction('selection-layer', `在画布中定位：${name}`, '',
          () => revealNode({ nodeId: node.id, fileKey: active.fileKey }));
        const path = node.type === 'TEXT' ? 'M3 4h10M8 4v8M6 12h4'
          : ['COMPONENT', 'COMPONENT_SET', 'INSTANCE'].includes(node.type) ? 'M8 2l6 6-6 6-6-6z'
            : 'M3 3h10v10H3z';
        reveal.append(createSelectionIcon(doc, path), doc.createTextNode(name));
        if (node.type) reveal.title = [name, node.type, node.pageName].filter(Boolean).join(' · ');
        item.append(reveal);
        if (node.isRemoteComponent === true) {
          const tag = doc.createElement('span');
          tag.className = 'pi-selection-readonly';
          tag.textContent = '外部库·只读';
          item.append(tag);
        }
        const remove = chipAction('selection-remove', `移除 ${name}`, '', () => {
          selectionState.remove(node.id);
          refreshSelectionUi();
          publishPickCount();
        });
        remove.append(createSelectionIcon(doc, 'M5 5l6 6M11 5l-6 6'));
        item.append(remove);
        list.append(item);
      }
      details.append(list);
    }
    if (count > names.length) {
      const note = doc.createElement('div');
      note.className = 'pi-selection-chip-note';
      note.textContent = names.length ? `另有 ${count - names.length} 个图层未列出` : '未获取到图层名称';
      details.append(note);
    }
    summary.addEventListener('click', () => {
      selectionDetailsOpen = details.hidden;
      details.hidden = !selectionDetailsOpen;
      summary.setAttribute('aria-expanded', String(selectionDetailsOpen));
    });

    const snapBtn = doc.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'pi-selection-chip-button pi-selection-chip-snapshot';
    snapBtn.setAttribute('data-role', 'selection-snapshot');
    snapBtn.title = '截取当前选中图层作为参考图';
    const snapshotLabel = doc.createElement('span');
    snapshotLabel.className = 'pi-selection-chip-snapshot-label';
    snapBtn.append(createSelectionIcon(doc, 'M5.5 2.5h5l1 2H14v8.75H2V4.5h2.5zM10.25 8.75a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 0 1 4.5 0z'), snapshotLabel);
    updateSelectionSnapshotButton = () => {
      snapBtn.disabled = Boolean(pendingSelectionSnapshot) || !host || !selectionState.source || !active.selection.length;
      snapshotLabel.textContent = pendingSelectionSnapshot ? '截图中…' : '附加截图';
      snapBtn.setAttribute('aria-label', pendingSelectionSnapshot ? '正在截取选区' : '附加当前选区截图');
    };
    updateSelectionSnapshotButton();
    snapBtn.addEventListener('click', () => {
      const context = getActiveSelectionContext();
      const source = selectionState.source;
      if (!host || pendingSelectionSnapshot || !source || !context?.selection.length) return;
      const remainingImageSlots = draftApi.getRemainingImageSlots();
      if (!remainingImageSlots) {
        draftApi.setStatus('参考图已满 4 张，请先移除一张再附加截图', true);
        return;
      }
      const requestId = nextId('sel-snap');
      pendingSelectionSnapshot = {
        requestId,
        truncated: context.selection.length > remainingImageSlots,
      };
      updateSelectionSnapshotButton();
      draftApi.setStatus('正在截取选中图层…', false);
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'capture_selection_snapshot',
        requestId,
        ...source,
        nodeIds: context.selection.slice(0, remainingImageSlots).map(node => node.id),
        remainingImageSlots,
      }));
    });

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'pi-selection-chip-button pi-selection-chip-dismiss';
    dismissBtn.setAttribute('data-role', 'selection-dismiss');
    dismissBtn.setAttribute('aria-label', '不附带当前选区');
    dismissBtn.title = '不附带当前选区';
    dismissBtn.append(createSelectionIcon(doc, 'M5 5l6 6M11 5l-6 6'));
    dismissBtn.addEventListener('click', () => {
      selectionState.dismiss();
      refreshSelectionUi();
      draftInput.focus();
    });

    row.append(summary);
    if (mode === 'picking') {
      const finish = chipAction('selection-finish', '完成选择', '✓ 完成', finishCanvasPick);
      finish.disabled = finishing;
      row.append(finish);
    } else {
      if (selectionState.source && mode === 'live') {
        row.append(chipAction('selection-pin', '固定当前选区', '📌', () => {
          selectionState.pin();
          refreshSelectionUi();
        }));
      } else if (mode === 'locked' && selectionState.source) {
        row.append(chipAction('selection-continue', '继续加选', '+ 继续加选', startCanvasPick));
      }
      if (scope) {
        const label = scope.main
          ? (scope.count == null ? '同步改主组件' : `同步改主组件（当前页 ${scope.count} 处）`)
          : '仅改实例';
        const toggle = chipAction('component-scope', label, label, () => {
          selectionState.toggleComponentScope();
          refreshSelectionUi();
          resolvedSelectionChip.querySelector('[data-role="component-scope"]')?.focus();
        });
        toggle.setAttribute('aria-pressed', String(scope.main));
        row.append(toggle);
      }
      if (count > 0) row.append(snapBtn);
      row.append(dismissBtn);
    }
    resolvedSelectionChip.replaceChildren(row, details);
    if (truncated) {
      const notice = doc.createElement('div');
      notice.className = 'pi-selection-chip-note';
      notice.setAttribute('role', 'status');
      notice.textContent = LIMIT_NOTICE;
      resolvedSelectionChip.append(notice);
    }
    resolvedSelectionChip.hidden = false;
  };


  const renderContextWarning = () => {
    if (!resolvedContextWarning || !doc) return;
    const shouldShow = lastContextPercent >= 80 && contextWarningDismissedSession !== currentSessionKey;
    if (!shouldShow) {
      resolvedContextWarning.hidden = true;
      resolvedContextWarning.replaceChildren();
      return;
    }

    const pct = Math.round(lastContextPercent);
    const textEl = doc.createElement('span');
    textEl.className = 'pi-context-warning-text';
    textEl.textContent = `上下文使用率 ${pct}%，建议压缩对话`;

    const actionsEl = doc.createElement('div');
    actionsEl.className = 'pi-context-warning-actions';

    const compactBtn = doc.createElement('button');
    compactBtn.type = 'button';
    compactBtn.className = 'pi-context-warning-compact';
    compactBtn.setAttribute('data-action', 'compact');
    compactBtn.textContent = '立即压缩';
    compactBtn.disabled = isLocked() || !host;
    compactBtn.addEventListener('click', () => {
      if (isLocked() || !host) return;
      dispatchPayload({ text: '/compact', encodedImages: [], encodedFiles: [], displayFiles: [] });
    });

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'pi-context-warning-dismiss';
    dismissBtn.setAttribute('data-action', 'dismiss');
    dismissBtn.setAttribute('aria-label', '关闭上下文预警');
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', () => {
      contextWarningDismissedSession = currentSessionKey;
      renderContextWarning();
    });

    actionsEl.append(compactBtn, dismissBtn);
    resolvedContextWarning.replaceChildren(textEl, actionsEl);
    resolvedContextWarning.hidden = false;
  };

  const resetContextWarning = () => {
    lastContextPercent = 0;
    contextWarningDismissedSession = null;
    renderContextWarning();
  };

  const formatQuotedText = (chips, draftText) => {
    const blocks = chips
      .map(chip => String(chip.text || '').split(/\r?\n/).map(line => `> ${line}`).join('\n'))
      .join('\n\n');
    const body = String(draftText ?? '');
    if (!blocks) return body;
    return body.trim().length > 0 ? `${blocks}\n\n${body}` : blocks;
  };

  const renderQuoteChips = () => {
    if (!resolvedQuoteChips || !doc) return;
    if (quoteChips.length === 0) {
      resolvedQuoteChips.hidden = true;
      resolvedQuoteChips.replaceChildren();
      return;
    }
    const nodes = quoteChips.map(chip => {
      const el = doc.createElement('div');
      el.className = 'pi-quote-chip';
      el.dataset.quoteId = chip.id;

      const textEl = doc.createElement('span');
      textEl.className = 'pi-quote-chip-text';
      const singleLine = chip.text.replace(/\s+/g, ' ').trim();
      textEl.textContent = singleLine;
      textEl.title = chip.text;

      const removeBtn = doc.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'pi-quote-chip-remove';
      removeBtn.setAttribute('aria-label', '移除引用');
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        quoteChips = quoteChips.filter(item => item.id !== chip.id);
        renderQuoteChips();
        updateControls();
      });

      el.append(textEl, removeBtn);
      return el;
    });
    resolvedQuoteChips.replaceChildren(...nodes);
    resolvedQuoteChips.hidden = false;
  };

  const addQuoteChip = text => {
    const cleaned = String(text ?? '').trim();
    if (!cleaned) return;
    quoteChips.push({ id: nextId('quote'), text: cleaned });
    renderQuoteChips();
    updateControls();
    draftInput.focus?.();
  };

  const clearQuoteChips = () => {
    if (quoteChips.length === 0) return;
    quoteChips = [];
    renderQuoteChips();
    updateControls();
  };

  const snapshotImageThread = () => (
    pendingImageThread
      ? {
        threadId: pendingImageThread.threadId,
        sourcePath: pendingImageThread.sourcePath,
        threadTurn: pendingImageThread.threadTurn,
        usedPreview: pendingImageThread.usedPreview,
      }
      : null
  );

  const requestContinueEdit = imageId => {
    if (isLocked()) {
      draftApi.setStatus('当前有任务正在运行，请稍后再基于此图继续改', true);
      return;
    }
    if (!host) {
      draftApi.setStatus('当前环境不可基于此图继续改', true);
      return;
    }
    if (draftApi.getAttachments().length >= 4) {
      draftApi.setStatus('参考图已满 4 张，请先移除一张再继续改', true);
      return;
    }
    const requestId = nextId('cont-edit');
    pendingContinueEdit = { requestId, imageId };
    draftApi.setStatus('正在准备原图用于继续改…', false);
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'prepare_continue_edit',
      requestId,
      imageId,
    }));
  };

  imageCards = new ImageCardController({
    host,
    channel: CHANNEL,
    doc,
    onPreview: (src, alt, meta) => thread.openImagePreview(src, alt, meta),
    onOriginal: data => thread.setOriginalPreview(data),
    onContinueEdit: requestContinueEdit,
    onContextMenu: (event, info) => {
      event?.preventDefault?.();
      contextMenu.open(event?.clientX ?? 0, event?.clientY ?? 0, [
        {
          label: '插入画布',
          requireTrusted: true,
          onSelect: () => imageCards.proposeInsert(info.imageId),
        },
        {
          label: '基于此图继续改',
          requireTrusted: true,
          onSelect: () => requestContinueEdit(info.imageId),
        },
        {
          label: '复制图片',
          requireTrusted: true,
          onSelect: () => { void imageCards.copyImage(info.imageId); },
        },
        {
          label: '查看大图',
          requireTrusted: false,
          onSelect: () => imageCards.viewImage(info.imageId),
        },
        ...(info.original ? [{
          label: info.original.available ? '保存原图' : '保存预览',
          requireTrusted: true,
          onSelect: () => imageCards.saveImage(info.imageId),
        }] : []),
      ]);
    },
  });
  // Maps turnKey -> { container, messageId } so generated image cards in a turn
  // render immediately and relocate beneath the turn's latest assistant reply text.
  const turnResultContainers = new Map();
  const messageTurnIds = new Map();

  const isGenerateImageTool = name => String(name || '').trim() === 'generate_image';
  const isReadTool = name => String(name || '').trim().split(/[/:]/).pop().toLowerCase() === 'read';

  const resolveToolTarget = data => {
    const targetMsgId = data.messageId ?? thread.lastAssistantId() ?? `gen-${data.id}`;
    const turnId = messageTurnIds.get(String(targetMsgId)) ?? null;
    const slot = getOrCreateTurnContainer(turnKeyFor(turnId, targetMsgId), targetMsgId);
    return { targetMsgId, turnId, slot };
  };

  const extractAspectRatio = data => {
    if (typeof data?.aspectRatio === 'string' && data.aspectRatio.trim()) {
      return data.aspectRatio.trim();
    }
    if (typeof data?.details?.aspectRatio === 'string' && data.details.aspectRatio.trim()) {
      return data.details.aspectRatio.trim();
    }
    if (typeof data?.args === 'string' && data.args.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(data.args);
        if (typeof parsed?.aspectRatio === 'string' && parsed.aspectRatio.trim()) {
          return parsed.aspectRatio.trim();
        }
      } catch {
        // Ignore truncated args JSON
      }
    }
    return '';
  };

  let sessionBar = null;
  let workspaceBar = null;
  let slashMenu = null;
  let mentionMenu = null;
  let statusBar = null;
  let welcomeView = null;
  let lastActionMode = null;

  const setHasMessages = value => {
    hasMessages = Boolean(value);
    welcomeView?.setVisible(!hasMessages);
  };

  if (welcomeRoot && doc) {
    welcomeView = new WelcomeView(welcomeRoot, {
      doc,
      onSelectPrompt: template => {
        replaceDraftText(template, template.length);
        draftInput.focus?.();
      },
    });
    welcomeView.setVisible(!hasMessages);
  }

  const clearConversationUi = () => {
    contextMenu.close();
    imageCards.clear();
    turnResultContainers.clear();
    messageTurnIds.clear();
    userTurnTexts.clear();
    pendingForkEditor = null;
    nextUserTurnIndex = 0;
    currentUserTurnIndex = null;
    thread.clear();
    setHasMessages(false);
  };

  const turnKeyFor = (turnId, messageId) => {
    if (turnId !== undefined && turnId !== null) return `turn:${turnId}`;
    return `msg:${messageId ?? thread.lastAssistantId() ?? 'result'}`;
  };

  const getOrCreateTurnContainer = (turnKey, targetMessageId) => {
    let slot = turnResultContainers.get(turnKey);
    if (!slot) {
      const container = doc.createElement('div');
      container.className = 'pi-image-results';
      container.dataset.turnKey = turnKey;
      slot = { container, messageId: targetMessageId };
      turnResultContainers.set(turnKey, slot);
    }
    slot.messageId = targetMessageId;
    thread.attachResultElement(targetMessageId, slot.container);
    return slot;
  };

  const nextId = prefix => `${prefix}-${++nextRequestId}`;

  const isLocked = () => busy || sending || stopping || resetting || switching || Boolean(pendingWorkspace || pendingSlash);
  const canComposeSlash = () => !(resetting || switching || Boolean(pendingWorkspace || pendingSlash));
  const canQueueWhileBusy = () => Boolean(host && !stopping && !resetting && !switching && !pendingWorkspace && !pendingSlash && !queueing && !steering);
  const canSteerWhileBusy = () => Boolean(host && (busy || sending) && !stopping && !resetting && !switching && !pendingWorkspace && !pendingSlash && !queueing && !steering);

  const resetHistoryNav = () => {
    historyIndex = -1;
    historyDraftStash = '';
  };

  const saveCurrentDraft = () => {
    if (restoringDraft) return;
    draftStore.set(currentSessionKey, draftApi.getDraftText());
  };

  const clearSavedDraft = (key = currentSessionKey) => {
    draftStore.delete(key);
  };

  const summarizeQueueItem = item => {
    const text = String(item.text || '').replace(/\s+/g, ' ').trim();
    const parts = [];
    if (text) parts.push(text);
    if (item.encodedImages?.length) parts.push(`[${item.encodedImages.length} 张图片]`);
    if (item.displayFiles?.length) parts.push(`[${item.displayFiles.length} 个文件]`);
    return parts.join(' ') || '[空消息]';
  };

  const renderQueue = () => {
    if (!queueRoot || !doc) return;
    if (messageQueue.length === 0) {
      queueRoot.hidden = true;
      queueRoot.replaceChildren();
      return;
    }
    queueRoot.hidden = false;
    const header = doc.createElement('div');
    header.className = 'pi-queue-header';
    const title = doc.createElement('span');
    title.className = 'pi-queue-title';
    title.textContent = `待发送（${messageQueue.length}）`;
    const clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'pi-queue-clear';
    clearBtn.textContent = '清空';
    clearBtn.setAttribute('aria-label', '清空排队消息');
    clearBtn.addEventListener('click', () => {
      messageQueue.length = 0;
      renderQueue();
      draftApi.setStatus(busy ? 'Pi 正在回复…' : '就绪', false);
      updateControls();
    });
    header.append(title, clearBtn);

    const list = doc.createElement('div');
    list.className = 'pi-queue-list';
    for (let i = 0; i < messageQueue.length; i++) {
      const entry = messageQueue[i];
      const row = doc.createElement('div');
      row.className = 'pi-queue-item';
      const idx = doc.createElement('span');
      idx.className = 'pi-queue-index';
      idx.textContent = String(i + 1);
      const preview = doc.createElement('span');
      preview.className = 'pi-queue-text';
      const summary = summarizeQueueItem(entry);
      preview.textContent = summary;
      preview.title = entry.text || summary;

      const actions = doc.createElement('div');
      actions.className = 'pi-queue-actions';

      const editBtn = doc.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'pi-queue-btn';
      editBtn.textContent = '编辑';
      editBtn.setAttribute('aria-label', '编辑这条排队消息');
      editBtn.addEventListener('click', () => {
        const pos = messageQueue.indexOf(entry);
        if (pos < 0) return;
        messageQueue.splice(pos, 1);
        renderQueue();
        const existingText = draftApi.getDraftText();
        const nextText = existingText.trim()
          ? `${entry.text}\n${existingText}`
          : entry.text;
        replaceDraftText(nextText);
        if (entry.encodedImages?.length || entry.encodedFiles?.length) {
          const restoredToken = entry.imageThread ? nextId('cont-att') : null;
          const restoreItems = [
            ...(entry.encodedImages || []).map((img, idx) => ({
              kind: 'image',
              data: img.data,
              mimeType: img.mimeType,
              ...(restoredToken && idx === entry.imageThreadAttachmentIndex
                ? { continueEditId: restoredToken }
                : {}),
            })),
            ...(entry.encodedFiles || []).map(f => ({ kind: 'file', name: f.name, size: f.size, mimeType: f.mimeType, data: f.data })),
          ];
          draftApi.addExternalAttachments?.(restoreItems);
          if (entry.imageThread && restoredToken) {
            pendingImageThread = {
              ...entry.imageThread,
              attachmentToken: restoredToken,
            };
            renderThreadChip();
          }
        }
        draftInput.focus?.();
        updateControls();
      });

      const removeBtn = doc.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'pi-queue-btn';
      removeBtn.textContent = '移除';
      removeBtn.setAttribute('aria-label', '移除这条排队消息');
      removeBtn.addEventListener('click', () => {
        const pos = messageQueue.indexOf(entry);
        if (pos < 0) return;
        messageQueue.splice(pos, 1);
        renderQueue();
        updateControls();
      });

      actions.append(editBtn, removeBtn);
      row.append(idx, preview, actions);
      list.append(row);
    }
    queueRoot.replaceChildren(header, list);
  };

  const updateControls = () => {
    const active = busy || sending || stopping;
    const locked = isLocked();
    const picking = selectionState.view().mode === 'picking';
    const fileCount = typeof draftApi.getFileAttachments === 'function' ? draftApi.getFileAttachments().length : 0;
    const hasContent = draftApi.getDraftText().trim().length > 0
      || quoteChips.length > 0
      || draftApi.getAttachments().length > 0
      || fileCount > 0;
    const useSeparateStop = Boolean(stopButton && stopButton !== sendButton);

    if (useSeparateStop) {
      const mode = active ? 'queue' : 'send';
      sendButton.dataset.mode = mode;
      if (active) {
        sendButton.disabled = picking || !hasContent || !canQueueWhileBusy();
        sendButton.setAttribute('aria-label', '加入排队');
        sendButton.setAttribute('title', '加入排队（Enter）');
      } else {
        sendButton.disabled = picking || locked || !hasContent;
        sendButton.setAttribute('aria-label', '发送');
        sendButton.setAttribute('title', '发送（Enter）');
      }
      if (lastActionMode !== mode) {
        sendButton.replaceChildren(mode === 'queue' ? createQueueIcon(doc) : createSendIcon(doc));
        lastActionMode = mode;
      }
      stopButton.hidden = !active;
      stopButton.disabled = !active || stopping;
      stopButton.setAttribute('aria-label', '停止');
      stopButton.setAttribute('title', stopping ? '正在停止…' : '停止当前任务');
      stopButton.replaceChildren(createStopIcon(doc));
    } else if (active) {
      sendButton.dataset.mode = 'stop';
      sendButton.setAttribute('aria-label', '停止');
      sendButton.setAttribute('title', stopping ? '正在停止…' : '停止当前任务');
      sendButton.disabled = stopping;
      if (lastActionMode !== 'stop') {
        sendButton.replaceChildren(createStopIcon(doc));
        lastActionMode = 'stop';
      }
    } else {
      sendButton.dataset.mode = 'send';
      sendButton.setAttribute('aria-label', '发送');
      sendButton.setAttribute('title', '发送（Enter）');
      sendButton.disabled = picking || locked || !hasContent;
      if (lastActionMode !== 'send') {
        sendButton.replaceChildren(createSendIcon(doc));
        lastActionMode = 'send';
      }
    }

    if (steerButton) {
      const showSteer = Boolean((busy || sending) && !stopping && hasContent);
      steerButton.hidden = !showSteer;
      steerButton.disabled = picking || !showSteer || !canSteerWhileBusy();
      steerButton.setAttribute('aria-label', '立即转向');
      steerButton.setAttribute('title', '立即转向（Alt+Enter）');
      if (steerButton.children.length === 0 && !steerButton.textContent?.trim()) {
        steerButton.replaceChildren(createSteerIcon(doc));
      }
    }

    statusBar?.setInteractionState({ busy: locked, sending, switching });
    thread.setActionsDisabled?.(locked);
    sessionBar?.setDisabled(locked);
    workspaceBar?.setDisabled(locked || !host);
    slashMenu?.setDisabled(!canComposeSlash());
    mentionMenu?.setDisabled(!canComposeSlash());
    if (attachButton) {
      attachButton.disabled = !host || !canComposeSlash() || stopping || Boolean(pendingPick);
      if (attachButton.disabled) closeAttachMenu();
    }

    if (newSessionButton) {
      newSessionButton.disabled = locked;
      const isIconBtn = newSessionButton.className.split(/\s+/).includes('pi-icon-btn');
      if (isIconBtn) {
        newSessionButton.setAttribute('title', resetting ? '正在新建会话…' : '新建会话');
      } else {
        newSessionButton.textContent = resetting ? '新建中…' : '新建会话';
      }
    }

    renderContextWarning();
  };

  const workspaceHost = statusRoot?.querySelector?.('[data-role="workspace-btn"]')
    ? statusRoot
    : headerRoot?.querySelector?.('[data-role="workspace-btn"]')
      ? headerRoot
      : null;
  const workspaceButton = workspaceHost?.querySelector?.('[data-role="workspace-btn"]') || null;
  const workspacePopover = workspaceHost?.querySelector?.('[data-role="workspace-popover"]') || null;
  if (workspaceHost) {
    workspaceBar = new WorkspaceBar(workspaceHost, {
      doc,
      onOpen: () => {
        sessionBar?.closePopover();
        statusBar?.closePicker();
        statusBar?.closeDetails();
        host?.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'list_workspaces' }));
      },
      onAction: (cmd, fields) => {
        if (!host || isLocked()) return;
        pendingWorkspace = nextId('workspace');
        updateControls();
        draftApi.setStatus('正在选择项目工作区…', false);
        host.postMessage(JSON.stringify({ channel: CHANNEL, cmd, requestId: pendingWorkspace, ...fields }));
      },
    });
  }

  const requestSwitchSession = key => {
    if (isLocked()) {
      draftApi.setStatus('当前有任务正在运行，请先停止后再切换会话', true);
      return;
    }
    if (!host || !key) return;
    const requestId = nextId('switch-sess');
    switching = true;
    updateControls();
    draftApi.setStatus('正在切换历史会话…', false);
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'switch_session',
      requestId,
      key,
    }));
  };

  if (headerRoot) {
    sessionBar = new SessionBar(headerRoot, {
      doc,
      onOpenHistory: () => {
        workspaceBar?.close();
        statusBar?.closePicker();
        statusBar?.closeDetails();
        if (!host) return;
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'list_sessions',
          requestId: nextId('sessions'),
        }));
      },
      onRenameSession: name => {
        if (isLocked()) {
          draftApi.setStatus('任务运行中，暂时不能重命名会话。', true);
          return;
        }
        if (!host) {
          sessionBar.updateCurrentSession({ sessionName: name });
          draftApi.setStatus(`已重命名会话：${name}`, false);
          return;
        }
        const requestId = nextId('rename');
        draftApi.setStatus('正在重命名会话…', false);
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'rename_session',
          requestId,
          name,
        }));
      },
      onInvalidRename: msg => {
        draftApi.setStatus(msg || '会话名称不能为空。', true);
      },
      onSelectSession: requestSwitchSession,
      onPinSession: (key, pinned) => {
        if (isLocked()) {
          draftApi.setStatus('当前有任务正在运行，暂时不能置顶会话', true);
          return;
        }
        if (!host || !key) return;
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'pin_session',
          requestId: nextId('pin-sess'),
          key,
          pinned: Boolean(pinned),
        }));
      },
      onDeleteSession: key => {
        if (isLocked()) {
          draftApi.setStatus('当前有任务正在运行，暂时不能删除会话', true);
          return;
        }
        if (!host || !key) return;
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'delete_session',
          requestId: nextId('del-sess'),
          key,
        }));
      },
    });
  }

  const completePendingSwitch = () => {
    if (!pendingSwitch || !pendingSwitch.acked || !pendingSwitch.finalStateSeen) return false;
    pendingSwitch = null;
    switching = false;
    return true;
  };

  if (statusRoot) {
    statusBar = new StatusBar(statusRoot, {
      controlsSlot: composerControls,
      statusSlot: resolvedComposerStatus,
      workspaceButton: workspaceHost === statusRoot ? workspaceButton : null,
      workspacePopover: workspaceHost === statusRoot ? workspacePopover : null,
      onBeforeOpen: () => {
        workspaceBar?.close();
        sessionBar?.closePopover();
      },
      onOpenPicker: () => {
        if (!host) return;
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'refresh_status',
          requestId: nextId('refresh'),
          includeModels: true,
        }));
      },
      onToggleDetails: open => {
        if (open && host) {
          host.postMessage(JSON.stringify({
            channel: CHANNEL,
            cmd: 'refresh_status',
            includeModels: false,
          }));
        }
      },
      onSelectModel: (provider, modelId) => {
        if (isLocked()) {
          draftApi.setStatus('任务运行中，暂时不能切换模型。', true);
          return;
        }
        if (!host) {
          draftApi.setStatus('Pi 会话仅在 Pigma 本地面板中可用。', true);
          return;
        }
        const requestId = nextId('model');
        pendingSwitch = {
          requestId,
          kind: 'model',
          acked: false,
          sawSwitchingTrue: false,
          finalStateSeen: false,
        };
        switching = true;
        updateControls();
        draftApi.setStatus(`正在切换模型：${modelId}…`, false);
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'set_model',
          requestId,
          provider,
          modelId,
        }));
      },
      onSelectThinkingLevel: level => {
        if (isLocked()) {
          draftApi.setStatus('任务运行中，暂时不能切换推理档位。', true);
          return;
        }
        if (!host) {
          draftApi.setStatus('Pi 会话仅在 Pigma 本地面板中可用。', true);
          return;
        }
        const requestId = nextId('thinking');
        pendingSwitch = {
          requestId,
          kind: 'thinking',
          acked: false,
          sawSwitchingTrue: false,
          finalStateSeen: false,
        };
        switching = true;
        updateControls();
        draftApi.setStatus(`正在切换推理档位：${level}…`, false);
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'set_thinking_level',
          requestId,
          level,
        }));
      },
    });
  }

  const replaceDraftText = (text, caretPos = null, { suppressPersist = false, fromHistory = false } = {}) => {
    const prevRestoring = restoringDraft;
    const prevNavigating = navigatingHistory;
    if (suppressPersist) restoringDraft = true;
    if (fromHistory) navigatingHistory = true;
    try {
      draftInput.value = text;
      if (typeof caretPos === 'number' && typeof draftInput.setSelectionRange === 'function') {
        draftInput.setSelectionRange(caretPos, caretPos);
      }
      draftInput.dispatchEvent?.(new Event('input', { bubbles: true }));
      draftApi.syncHeight?.();
      updateControls();
    } finally {
      restoringDraft = prevRestoring;
      navigatingHistory = prevNavigating;
    }
  };

  const restoreDraftForSession = sessionKey => {
    const saved = draftStore.get(sessionKey);
    resetHistoryNav();
    replaceDraftText(saved, saved.length, { suppressPersist: true });
  };

  const handleDraftChanged = () => {
    if (!navigatingHistory) {
      resetHistoryNav();
    }
    if (pendingImageThread) {
      const stillAttached = draftApi.getAttachments()
        .some(att => att?.continueEditId === pendingImageThread.attachmentToken);
      if (!stillAttached) {
        clearPendingImageThread();
      }
    }
    saveCurrentDraft();
    updateControls();
  };

  draftApi.onChange(handleDraftChanged);
  draftInput.addEventListener('input', handleDraftChanged);
  if (draftApi.getDraftText() === '') {
    const initialSaved = draftStore.get(currentSessionKey);
    if (initialSaved) {
      replaceDraftText(initialSaved, initialSaved.length, { suppressPersist: true });
    }
  }
  updateControls();

  const finishSlash = data => {
    if (pendingSlash?.requestId !== data.requestId) return;
    const { text, fromQueue } = pendingSlash;
    pendingSlash = null;
    if (!fromQueue && data.ok && !data.cancelled && draftApi.getDraftText() === text) replaceDraftText('');
    updateControls();
    if (data.ok && !data.cancelled && !isLocked() && messageQueue.length > 0) {
      drainQueue();
    }
  };

  const encodeDraftAttachments = async (attachments, fileAttachments) => {
    const encodedImages = [];
    for (const att of attachments) {
      const data = att.dataBase64 || await fileToBase64(att.file);
      encodedImages.push({ data, mimeType: att.mimeType || att.file?.type || 'image/png' });
    }
    const encodedFiles = [];
    for (const att of fileAttachments) {
      const data = att.dataBase64 || await fileToBase64(att.file);
      encodedFiles.push({
        name: att.name || att.file?.name || '附件.txt',
        mimeType: att.mimeType || att.file?.type || 'application/octet-stream',
        size: att.size ?? att.file?.size ?? 0,
        ext: att.ext || '',
        data,
      });
    }
    return {
      encodedImages,
      encodedFiles,
      displayFiles: encodedFiles.map(({ name, size, ext }) => ({ name, size, ext })),
    };
  };

  const dispatchPayload = (payload, { fromQueue = false } = {}) => {
    const { text, encodedImages, encodedFiles, displayFiles, imageThread = null, selectionContext = null } = payload;
    const builtin = readBuiltin(text);
    if (builtin) {
      if (builtin.name === 'new' || builtin.name === 'clear') {
        if (builtin.arg) {
          draftApi.setStatus('新建会话指令不需要参数。', true);
        } else {
          requestNewSession(fromQueue ? null : text);
        }
        return;
      }
      if (builtin.name === 'name' && !builtin.arg) {
        draftApi.setStatus('请在 /name 后输入会话名称。', true);
        return;
      }
      const requestId = nextId(builtin.name);
      const compact = builtin.name === 'compact';
      pendingSlash = { text, requestId, fromQueue };
      updateControls();
      draftApi.setStatus(compact ? '正在压缩会话上下文…' : '正在重命名会话…', false);
      host.postMessage(JSON.stringify({
        channel: CHANNEL, requestId,
        ...(compact ? { cmd: 'compact', text: builtin.arg } : { cmd: 'rename_session', name: builtin.arg }),
      }));
      return;
    }

    sending = true;
    updateControls();
    draftApi.setStatus('正在发送给 Pi…', false);
    const requestId = nextId('req');
    pendingSend = {
      requestId,
      text,
      images: encodedImages,
      files: displayFiles,
      selectionContext,
      nodePills: sentSelectionPills(selectionContext),
      fromQueue,
      queueEntry: fromQueue ? payload : null,
    };
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'send',
      requestId,
      text,
      images: encodedImages,
      ...(encodedFiles.length > 0 ? { files: encodedFiles.map(({ name, mimeType, data }) => ({ name, mimeType, data })) } : {}),
      ...(selectionContext ? { selectionContext } : {}),
      ...(imageThread?.threadId ? {
        imageThreadId: imageThread.threadId,
        ...(imageThread.sourcePath ? { imageThreadPath: imageThread.sourcePath } : {}),
        ...(typeof imageThread.threadTurn === 'number' ? { imageThreadTurn: imageThread.threadTurn } : {}),
      } : {}),
    }));
  };

  const drainQueue = () => {
    if (isLocked() || !host || messageQueue.length === 0) return;
    const next = messageQueue.shift();
    renderQueue();
    dispatchPayload(next, { fromQueue: true });
  };

  const submit = async () => {
    if (resetting || switching || pendingWorkspace || pendingSlash || stopping || queueing || selectionState.view().mode === 'picking') return;
    const rawText = draftApi.getDraftText();
    const attachments = draftApi.getAttachments();
    const fileAttachments = typeof draftApi.getFileAttachments === 'function' ? draftApi.getFileAttachments() : [];
    if (!rawText.trim() && quoteChips.length === 0 && attachments.length === 0 && fileAttachments.length === 0) return;
    if (!host) {
      draftApi.setStatus('Pi 会话仅在 Pigma 本地面板中可用。', true);
      return;
    }

    const builtin = quoteChips.length === 0 ? readBuiltin(rawText) : null;
    const text = quoteChips.length > 0 ? formatQuotedText(quoteChips, rawText) : rawText;
    const imageThread = snapshotImageThread();
    const selectionContext = getActiveSelectionContext();
    const imageThreadAttachmentIndex = pendingImageThread
      ? attachments.findIndex(att => att?.continueEditId === pendingImageThread.attachmentToken)
      : -1;
    if (busy || sending) {
      if (builtin && (builtin.name === 'new' || builtin.name === 'clear')) {
        draftApi.setStatus('任务运行中，请先停止后再开启新会话', true);
        return;
      }
      if (builtin && builtin.name === 'name' && !builtin.arg) {
        draftApi.setStatus('请在 /name 后输入会话名称。', true);
        return;
      }
      queueing = true;
      updateControls();
      let encoded;
      try {
        encoded = await encodeDraftAttachments(attachments, fileAttachments);
      } catch (error) {
        queueing = false;
        updateControls();
        draftApi.setStatus(error?.message || '读取附件失败，草稿已保留。', true);
        return;
      }
      queueing = false;
      messageQueue.push({
        id: nextId('queue'),
        text,
        imageThread,
        imageThreadAttachmentIndex,
        selectionContext,
        ...encoded,
      });
      draftApi.clearDraft();
      clearQuoteChips();
      clearSavedDraft(currentSessionKey);
      resetHistoryNav();
      clearPendingImageThread();
      renderQueue();
      draftApi.setStatus(`已加入排队（共 ${messageQueue.length} 条）`, false);
      updateControls();
      return;
    }

    if (builtin) {
      dispatchPayload({ text, encodedImages: [], encodedFiles: [], displayFiles: [] });
      return;
    }

    sending = true;
    updateControls();
    draftApi.setStatus('正在发送给 Pi…', false);

    let encoded;
    try {
      encoded = await encodeDraftAttachments(attachments, fileAttachments);
    } catch (error) {
      sending = false;
      updateControls();
      draftApi.setStatus(error?.message || '读取附件失败，草稿已保留。', true);
      return;
    }

    dispatchPayload({ text, imageThread, selectionContext, ...encoded });
  };

  const submitSteer = async () => {
    if (!canSteerWhileBusy() || selectionState.view().mode === 'picking') return;
    const rawText = draftApi.getDraftText();
    const attachments = draftApi.getAttachments();
    const fileAttachments = typeof draftApi.getFileAttachments === 'function' ? draftApi.getFileAttachments() : [];
    if (!rawText.trim() && quoteChips.length === 0 && attachments.length === 0 && fileAttachments.length === 0) return;
    if (!host) {
      draftApi.setStatus('Pi 会话仅在 Pigma 本地面板中可用', true);
      return;
    }
    const builtin = quoteChips.length === 0 ? readBuiltin(rawText) : null;
    if (builtin) {
      draftApi.setStatus('任务运行中不支持通过转向执行斜杠指令', true);
      return;
    }
    const text = quoteChips.length > 0 ? formatQuotedText(quoteChips, rawText) : rawText;
    const imageThread = snapshotImageThread();
    const selectionContext = getActiveSelectionContext();
    steering = true;
    updateControls();
    draftApi.setStatus('正在发送转向指令…', false);

    let encoded;
    try {
      encoded = await encodeDraftAttachments(attachments, fileAttachments);
    } catch (error) {
      steering = false;
      updateControls();
      draftApi.setStatus(error?.message || '读取附件失败，草稿已保留', true);
      return;
    }

    const requestId = nextId('steer');
    pendingSteer = {
      requestId,
      text,
      images: encoded.encodedImages,
      files: encoded.displayFiles,
      selectionContext,
      nodePills: sentSelectionPills(selectionContext),
    };
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'steer',
      requestId,
      text,
      images: encoded.encodedImages,
      ...(encoded.encodedFiles.length > 0 ? { files: encoded.encodedFiles.map(({ name, mimeType, data }) => ({ name, mimeType, data })) } : {}),
      ...(selectionContext ? { selectionContext } : {}),
      ...(imageThread?.threadId ? {
        imageThreadId: imageThread.threadId,
        ...(imageThread.sourcePath ? { imageThreadPath: imageThread.sourcePath } : {}),
        ...(typeof imageThread.threadTurn === 'number' ? { imageThreadTurn: imageThread.threadTurn } : {}),
      } : {}),
    }));
  };

  const requestAbort = () => {
    if (!(busy || sending) || stopping) return;
    if (!host) return;
    stopping = true;
    updateControls();
    draftApi.setStatus('正在停止当前任务…', false);
    const requestId = `abort-${++nextRequestId}`;
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'abort',
      requestId,
    }));
  };

  const requestNewSession = (commandText = null) => {
    if (isLocked()) return;
    if (!host) {
      clearQuoteChips();
      clearConversationUi();
      draftApi.setStatus('已开启新会话，可继续对话。', false);
      return;
    }
    const requestId = nextId('new-session');
    if (commandText !== null) pendingSlash = { requestId, text: commandText };
    resetting = true;
    updateControls();
    draftApi.setStatus('正在开启新会话…', false);
    host.postMessage(JSON.stringify({
      channel: CHANNEL,
      cmd: 'new_session',
      requestId,
    }));
  };

  sendButton.addEventListener('click', () => {
    if (sendButton.dataset.mode === 'stop') {
      requestAbort();
    } else {
      void submit();
    }
  });
  if (stopButton && stopButton !== sendButton) {
    stopButton.addEventListener('click', requestAbort);
  }
  steerButton?.addEventListener('click', () => {
    void submitSteer();
  });
  newSessionButton?.addEventListener('click', () => requestNewSession());
  if (resolvedTogglePropertiesBtn) {
    if (resolvedTogglePropertiesBtn.children.length === 0 && !resolvedTogglePropertiesBtn.textContent?.trim()) {
      resolvedTogglePropertiesBtn.append(createTogglePropertiesIcon(doc));
    }
    syncTogglePropertiesButton();
    resolvedTogglePropertiesBtn.addEventListener('click', () => {
      if (!host) return;
      propertiesCoexist = !propertiesCoexist;
      syncTogglePropertiesButton();
      host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'toggle_properties_panel' }));
    });
  }
  if (collapseButton) {
    if (collapseButton.children.length === 0 && !collapseButton.textContent?.trim()) {
      collapseButton.append(createCollapsePanelIcon(doc));
    }
    collapseButton.addEventListener('click', () => {
      if (!host) return;
      propertiesCoexist = false;
      syncTogglePropertiesButton();
      host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'hide_panel' }));
    });
  }
  if (attachButton?.parentElement && doc) {
    const menu = doc.createElement('div');
    menu.className = 'pi-attach-menu';
    menu.id = 'pi-attach-options';
    menu.hidden = true;
    attachButton.setAttribute('aria-controls', menu.id);
    attachButton.setAttribute('aria-expanded', 'false');
    const upload = doc.createElement('button');
    upload.type = 'button';
    upload.textContent = '上传图片或文档…';
    attachCanvasItem = doc.createElement('button');
    attachCanvasItem.type = 'button';
    attachCanvasItem.textContent = '从画布选择';
    attachCanvasItem.disabled = true;
    attachCanvasItem.addEventListener('click', () => {
      if (attachCanvasItem.disabled || attachButton.disabled) return;
      closeAttachMenu();
      startCanvasPick();
    });
    menu.append(upload, attachCanvasItem);
    attachButton.parentElement.append(menu);
    closeAttachMenu = () => {
      menu.hidden = true;
      attachButton.setAttribute('aria-expanded', 'false');
    };
    attachButton.addEventListener('click', () => {
      if (attachButton.disabled) return;
      if (menu.hidden) {
        menu.hidden = false;
        attachButton.setAttribute('aria-expanded', 'true');
        upload.focus();
      } else closeAttachMenu();
    });
    upload.addEventListener('click', () => {
      if (attachButton.disabled) return;
      closeAttachMenu();
      const requestId = nextId('pick');
      pendingPick = requestId;
      updateControls();
      host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'pick_attachments', requestId }));
    });
    doc.addEventListener('pointerdown', event => {
      if (!menu.hidden && !menu.contains(event.target) && !attachButton.contains(event.target)) closeAttachMenu();
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAttachMenu();
        attachButton.focus();
      }
    });
  }
  if (slashRoot && host) {
    slashMenu = new SlashMenu(draftInput, slashRoot, {
      doc,
      onLoad: () => {
        const requestId = nextId('commands');
        host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'list_commands', requestId }));
        return requestId;
      },
      onSelect: (item, range) => {
        if (!canComposeSlash()) return;
        if (item.immediate) {
          if (isLocked()) {
            draftApi.setStatus('任务运行中，请先停止后再开启新会话', true);
            return;
          }
          requestNewSession(draftApi.getDraftText());
          return;
        }
        const value = draftApi.getDraftText();
        const end = typeof range?.end === 'number' ? range.end : value.length;
        const rest = value.slice(end);
        const hasLeadingSpace = rest.length > 0 && /^\s/.test(rest);
        const prefix = hasLeadingSpace ? `/${item.name}` : `/${item.name} `;
        const caret = hasLeadingSpace ? prefix.length + 1 : prefix.length;
        replaceDraftText(prefix + rest, caret);
        draftInput.focus?.();
      },
    });
    updateControls();
  }
  if (resolvedMentionRoot && doc) {
    mentionMenu = new MentionMenu(draftInput, resolvedMentionRoot, {
      doc,
      onLoad: query => {
        if (!host) return null;
        const requestId = nextId('mention');
        host.postMessage(JSON.stringify({
          channel: CHANNEL,
          cmd: 'list_mention_targets',
          requestId,
          ...(query ? { query } : {}),
        }));
        return requestId;
      },
      onSelect: range => {
        if (!canComposeSlash()) return;
        const value = draftApi.getDraftText();
        const start = typeof range?.start === 'number' ? range.start : 0;
        const end = typeof range?.end === 'number' ? range.end : value.length;
        const replacement = String(range?.replacement || '');
        const nextText = value.slice(0, start) + replacement + value.slice(end);
        const caret = start + replacement.length;
        replaceDraftText(nextText, caret);
        draftInput.focus?.();
      },
    });
    updateControls();
  }

  const searchInput = resolvedThreadSearch?.querySelector?.('[data-role="thread-search-input"]') || null;
  const searchCountEl = resolvedThreadSearch?.querySelector?.('[data-role="thread-search-count"]') || null;
  const searchPrevBtn = resolvedThreadSearch?.querySelector?.('[data-role="thread-search-prev"]') || null;
  const searchNextBtn = resolvedThreadSearch?.querySelector?.('[data-role="thread-search-next"]') || null;
  const searchCloseBtn = resolvedThreadSearch?.querySelector?.('[data-role="thread-search-close"]') || null;

  const updateSearchCount = result => {
    const total = Number(result?.total ?? result?.count ?? 0);
    let current = 0;
    if (total > 0) {
      if (typeof result?.current === 'number') {
        current = result.current;
      } else if (typeof result?.index === 'number') {
        current = result.index + 1;
      } else if (typeof result?.activeIndex === 'number') {
        current = result.activeIndex + 1;
      } else {
        current = 1;
      }
      current = Math.min(Math.max(current, 1), total);
    }
    if (searchCountEl) {
      searchCountEl.textContent = `${current}/${total}`;
    }
    if (searchPrevBtn) searchPrevBtn.disabled = total <= 0;
    if (searchNextBtn) searchNextBtn.disabled = total <= 0;
  };

  const openThreadSearch = () => {
    if (!resolvedThreadSearch) return;
    resolvedThreadSearch.hidden = false;
    searchInput?.focus?.();
    searchInput?.select?.();
    const res = thread.searchMessages?.(searchInput?.value || '');
    updateSearchCount(res);
  };

  const closeThreadSearch = () => {
    if (!resolvedThreadSearch) return;
    resolvedThreadSearch.hidden = true;
    thread.clearSearch?.();
    updateSearchCount({ total: 0, current: 0 });
  };

  if (resolvedThreadSearch) {
    updateSearchCount({ total: 0, current: 0 });
    searchInput?.addEventListener('input', () => {
      updateSearchCount(thread.searchMessages?.(searchInput.value || ''));
    });
    searchInput?.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault?.();
        event.stopPropagation?.();
        updateSearchCount(thread.stepSearchMatch?.(event.shiftKey ? -1 : 1));
      } else if (event.key === 'Escape') {
        event.preventDefault?.();
        event.stopPropagation?.();
        closeThreadSearch();
        draftInput.focus?.();
      }
    });
    searchPrevBtn?.addEventListener('click', () => {
      updateSearchCount(thread.stepSearchMatch?.(-1));
    });
    searchNextBtn?.addEventListener('click', () => {
      updateSearchCount(thread.stepSearchMatch?.(1));
    });
    searchCloseBtn?.addEventListener('click', () => {
      closeThreadSearch();
      draftInput.focus?.();
    });
  }

  draftInput.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (slashMenu?.isOpen?.() || mentionMenu?.isOpen?.()) return;
    if (
      event.key === 'Tab'
      && event.shiftKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
    ) {
      if (!isLocked() && statusBar?.cycleThinkingLevel?.()) {
        event.preventDefault?.();
      }
      return;
    }
    if (event.key === 'ArrowUp' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (sentPrompts.length === 0 || !isCaretOnFirstLine(draftInput)) return;
      if (historyIndex === -1) {
        historyDraftStash = draftApi.getDraftText();
        historyIndex = sentPrompts.length - 1;
      } else if (historyIndex > 0) {
        historyIndex -= 1;
      } else {
        return;
      }
      event.preventDefault();
      const prev = sentPrompts[historyIndex];
      const caret = prev.includes('\n') ? 0 : prev.length;
      replaceDraftText(prev, caret, { fromHistory: true });
      return;
    }
    if (event.key === 'ArrowDown' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (historyIndex === -1 || !isCaretOnLastLine(draftInput)) return;
      event.preventDefault();
      if (historyIndex < sentPrompts.length - 1) {
        historyIndex += 1;
        const next = sentPrompts[historyIndex];
        replaceDraftText(next, next.length, { fromHistory: true });
      } else {
        const stashed = historyDraftStash;
        resetHistoryNav();
        replaceDraftText(stashed, stashed.length, { fromHistory: true });
      }
      return;
    }
    if (event.key !== 'Enter') return;
    if (event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (busy || sending) {
        void submitSteer();
      } else {
        void submit();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      void submit();
      return;
    }
    if (!event.shiftKey && !event.altKey) {
      event.preventDefault();
      void submit();
    }
  });
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', event => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      const lockKey = event.code === 'Backquote' && event.shiftKey;
      const picking = selectionState.view().mode === 'picking';
      const source = selectionState.source;
      if (!(picking && (lockKey || event.key === 'Enter' && !event.shiftKey) || lockKey && source && host)) return;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      if (event.repeat) return;
      if (picking) {
        finishCanvasPick();
      } else {
        host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'lock_canvas_selection', ...source }));
        draftInput.focus();
      }
    }, true);
    doc.addEventListener('keydown', event => {
      if (
        !event.defaultPrevented
        && !event.isComposing
        && event.keyCode !== 229
        && event.key === 'Tab'
        && event.shiftKey
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey
        && !slashMenu?.isOpen?.()
        && !mentionMenu?.isOpen?.()
        && !isLocked()
      ) {
        if (statusBar?.cycleThinkingLevel?.()) {
          event.preventDefault?.();
          return;
        }
      }
      if (
        (event.ctrlKey || event.metaKey)
        && !event.altKey
        && !event.shiftKey
        && String(event.key || '').toLowerCase() === 'f'
      ) {
        if (resolvedThreadSearch) {
          event.preventDefault?.();
          openThreadSearch();
          return;
        }
      }
      if (event.key === 'Escape') {
        if (thread.isImagePreviewOpen?.()) return;
        if (resolvedThreadSearch && !resolvedThreadSearch.hidden) {
          closeThreadSearch();
        }
        statusBar?.closePicker();
        statusBar?.closeDetails();
        sessionBar?.closePopover();
        sessionBar?.cancelRename();
      }
    });
  }

  if (host) {
    host.addEventListener('message', ({ data }) => {
      if (!data || data.channel !== CHANNEL) return;
      switch (data.event) {
        case 'theme':
          applyTheme(data.theme);
          break;
        case 'selection_changed': {
          selectionState.update(data);
          refreshSelectionUi();
          updateControls();
          break;
        }
        case 'canvas_pick_update': {
          if (selectionState.sample(data)) {
            refreshSelectionUi();
            publishPickCount();
          }
          break;
        }
        case 'canvas_pick_result': {
          if (selectionState.end(data)) {
            refreshSelectionUi();
            updateControls();
            if (data.error) draftApi.setStatus(data.error, true);
          }
          break;
        }
        case 'selection_snapshot_result': {
          if (!pendingSelectionSnapshot || data.requestId !== pendingSelectionSnapshot.requestId) break;
          const { truncated } = pendingSelectionSnapshot;
          pendingSelectionSnapshot = null;
          updateSelectionSnapshotButton?.();
          if (data.ok && data.images?.length) {
            const added = draftApi.addExternalAttachments(data.images.map(image => ({ ...image, kind: 'image' })));
            if (added) {
              draftApi.setStatus(
                truncated
                  ? `已导出前 ${added} 个图层为参考图（最多 4 张）；如需整体画面请选中外层画框截图`
                  : `已附加 ${added} 张参考图`,
                false,
              );
            }
            updateControls();
          } else {
            draftApi.setStatus(data.error || '截取当前选区失败', true);
          }
          break;
        }
        case 'reveal_node_result': {
          if (data.requestId) pendingReveals.delete(data.requestId);
          if (!data.ok) {
            draftApi.setStatus(data.error || '该图层在当前画布中已不存在', true);
          } else if (data.switchedPage) {
            draftApi.setStatus('已切换页面并定位到目标图层', false);
          }
          break;
        }
        case 'copy_result':
          pendingCopies.get(data.requestId)?.(Boolean(data.ok));
          break;
        case 'copy_image_result':
          pendingImageCopies.get(data.requestId)?.({
            ok: Boolean(data.ok),
            text: data.text || (data.ok ? '已复制图片，可在画布按 Ctrl+V 粘贴。' : '复制图片失败。'),
          });
          break;
        case 'state':
          busy = Boolean(data.busy);
          sending = Boolean(data.sending);
          stopping = Boolean(data.stopping);
          resetting = Boolean(data.resetting);
          if (pendingSwitch) {
            if (data.switching === true) {
              pendingSwitch.sawSwitchingTrue = true;
            } else if (
              data.switching === false &&
              (pendingSwitch.sawSwitchingTrue || pendingSwitch.acked)
            ) {
              pendingSwitch.finalStateSeen = true;
            }
            // Stay locked until the matching ack and final state both arrive; stale state must not unlock.
            switching = true;
            completePendingSwitch();
          } else if (typeof data.switching === 'boolean') {
            switching = data.switching;
          }
          updateControls();
          break;
        case 'workspaces': {
          const entries = data.entries || [];
          workspaceBar?.update(entries);
          const current = entries.find(entry => entry.current);
          if (current?.name) welcomeView?.setWorkspaceName(current.name);
          break;
        }
        case 'workspace_result':
          if (data.requestId !== pendingWorkspace) break;
          pendingWorkspace = null;
          if (data.ok && !data.cancelled) {
            slashMenu?.invalidate();
            mentionMenu?.invalidate();
            sentPrompts.length = 0;
            resetHistoryNav();
            pendingContinueEdit = null;
            clearPendingImageThread();
            clearQuoteChips();
            resetContextWarning();
          }
          draftApi.setStatus(data.ok
            ? (data.cancelled ? '已取消选择工作区' : '项目工作区已就绪')
            : (data.error || '无法切换工作区，当前工作区已保留'), !data.ok);
          updateControls();
          break;
        case 'commands_list':
          slashMenu?.update(data);
          break;
        case 'mention_targets_result':
          mentionMenu?.update(data);
          break;
        case 'open_external_url_result':
          if (!data.ok) {
            draftApi.setStatus(data.error || '无法打开外部链接', true);
          }
          break;
        case 'export_text_result':
          if (data.cancelled) {
            draftApi.setStatus('已取消导出', false);
          } else if (data.ok) {
            draftApi.setStatus(data.path ? `已导出到 ${data.path}` : '导出成功', false);
          } else {
            draftApi.setStatus(data.error || '导出失败', true);
          }
          break;
        case 'pin_session_result':
          if (data.ok) {
            draftApi.setStatus(data.pinned ? '已置顶会话' : '已取消置顶', false);
          } else {
            draftApi.setStatus(data.error || '更新置顶状态失败', true);
          }
          break;
        case 'delete_session_result':
          if (data.ok) {
            draftApi.setStatus(data.wasCurrent ? '已删除当前会话并开启新会话' : '已删除历史会话', false);
          } else {
            draftApi.setStatus(data.error || '删除会话失败', true);
          }
          break;
        case 'compact_result':
          finishSlash(data);
          if (data.ok) {
            lastContextPercent = 0;
            renderContextWarning();
          }
          draftApi.setStatus(data.ok ? '已压缩会话上下文' : (data.error || '压缩上下文失败'), !data.ok);
          break;
        case 'compaction_event':
          setHasMessages(true);
          thread.appendCompactionDivider({
            tokensBefore: data.tokensBefore,
            estimatedTokensAfter: data.estimatedTokensAfter,
            summary: data.summary,
            auto: Boolean(data.auto),
          });
          lastContextPercent = 0;
          renderContextWarning();
          break;
        case 'steps_updated':
          thread.setExecutionSteps(normalizeSteps(data.steps), Boolean(pendingSend || busy));
          break;
        case 'question_prompt':
          setHasMessages(true);
          thread.renderQuestionCard(data.dialogId, data.payload, { messageId: data.messageId ?? null });
          break;
        case 'question_answered':
          thread.resolveQuestionCard(data.dialogId, { cancelled: Boolean(data.cancelled) });
          break;
        case 'switch_branch_result':
          switching = false;
          if (data.ok) {
            draftApi.setStatus('已切换分支', false);
          } else {
            draftApi.setStatus(data.error || '切换分支失败', true);
          }
          updateControls();
          break;
        case 'terminal_dialog_cancelled':
          draftApi.setStatus('此扩展指令需要在终端中使用', true);
          break;
        case 'session_status': {
          statusBar?.updateStatus(data.status);
          sessionBar?.updateCurrentSession({
            sessionId: data.status?.sessionId,
            sessionName: data.status?.sessionName,
          });
          if (data.status?.workspace) welcomeView?.setWorkspaceName(data.status.workspace);
          if (typeof data.status?.sessionId === 'string' && data.status.sessionId.trim()) {
            const nextKey = normalizeSessionKey(data.status.sessionId);
            if (nextKey !== currentSessionKey) {
              const currentText = draftApi.getDraftText();
              if (currentSessionKey === NEW_SESSION_DRAFT_KEY) {
                currentSessionKey = nextKey;
                if (currentText.length > 0) {
                  draftStore.set(nextKey, currentText);
                  clearSavedDraft(NEW_SESSION_DRAFT_KEY);
                } else {
                  const saved = draftStore.get(nextKey);
                  if (saved) restoreDraftForSession(nextKey);
                }
              } else {
                saveCurrentDraft();
                currentSessionKey = nextKey;
                restoreDraftForSession(nextKey);
              }
            }
          }
          const ctxPercent = data.status?.stats?.contextUsage?.percent;
          if (typeof ctxPercent === 'number' && Number.isFinite(ctxPercent)) {
            lastContextPercent = ctxPercent;
            renderContextWarning();
          }
          break;
        }
        case 'sessions_list':
          if (data.ok) {
            const list = data.sessions || [];
            sessionBar?.updateSessions(list);
            welcomeView?.setRecentSessions(list, requestSwitchSession);
          } else if (data.error) {
            draftApi.setStatus(data.error, true);
          }
          break;
        case 'rename_session_result':
          finishSlash(data);
          if (data.ok) {
            sessionBar?.updateCurrentSession({ sessionName: data.name });
            draftApi.setStatus(`已重命名会话：${data.name}`, false);
          } else {
            draftApi.setStatus(data.error || '重命名会话失败。', true);
          }
          break;
        case 'switch_session_result':
          switching = false;
          if (data.ok && !data.cancelled) {
            draftApi.setStatus('已切换历史会话', false);
          } else {
            draftApi.setStatus(data.error || '切换会话已取消，当前对话已保留。', !data.cancelled);
          }
          updateControls();
          break;
        case 'session_hydrated': {
          const nextSessionKey = normalizeSessionKey(data.sessionId);
          const sessionChanged = nextSessionKey !== currentSessionKey;
          if (sessionChanged) {
            saveCurrentDraft();
            currentSessionKey = nextSessionKey;
            restoreDraftForSession(nextSessionKey);
            resetContextWarning();
          } else if (draftApi.getDraftText() === '') {
            const saved = draftStore.get(nextSessionKey);
            if (saved) restoreDraftForSession(nextSessionKey);
          }
          messageQueue.length = 0;
          sentPrompts.length = 0;
          resetHistoryNav();
          pendingContinueEdit = null;
          clearPendingImageThread();
          clearQuoteChips();
          renderQueue();
          clearConversationUi();
          const messages = Array.isArray(data.messages) ? data.messages : [];
          const branches = data.branches && typeof data.branches === 'object' ? data.branches : null;
          let firstUserPreview = null;
          let userTurnCounter = 0;
          let hydratedTurnIndex = null;
          thread.beginBatch();
          try {
            for (const msg of messages) {
              if (!msg || typeof msg !== 'object') continue;
              if (msg.role === 'compaction') {
                thread.appendCompactionDivider({
                  tokensBefore: msg.tokensBefore,
                  estimatedTokensAfter: msg.estimatedTokensAfter,
                  summary: msg.summary,
                  auto: Boolean(msg.auto),
                });
              } else if (msg.role === 'user') {
                const userText = typeof msg.text === 'string' ? msg.text : '';
                const userImages = Array.isArray(msg.images) ? msg.images : [];
                const turnIdx = typeof msg.userTurnIndex === 'number' ? msg.userTurnIndex : userTurnCounter;
                userTurnCounter = Math.max(userTurnCounter, turnIdx + 1);
                hydratedTurnIndex = turnIdx;
                userTurnTexts.set(turnIdx, userText);
                if (userText.trim()) sentPrompts.push(userText);
                if (!firstUserPreview) {
                  firstUserPreview = userText.trim() || (userImages.length > 0 ? '[参考图]' : null);
                }
                const branchInfo = branches ? (branches[turnIdx] ?? branches[String(turnIdx)] ?? null) : null;
                thread.appendUserMessage({
                  text: userText,
                  images: userImages,
                  nodePills: Array.isArray(msg.nodePills) ? msg.nodePills : [],
                  userTurnIndex: turnIdx,
                  branch: branchInfo,
                });
              } else if (msg.role === 'assistant') {
                const msgId = msg.messageId;
                const turnIdx = typeof msg.userTurnIndex === 'number' ? msg.userTurnIndex : hydratedTurnIndex;
                thread.ensureAssistantMessage(msgId, { userTurnIndex: turnIdx, turnId: msg.turnId, execution: 'history' });
                thread.finishAssistantMessage(msgId, {
                  text: msg.text || '',
                  thinking: msg.thinking || '',
                  stopReason: msg.stopReason || 'stop',
                  errorMessage: msg.errorMessage || null,
                  images: [],
                });
                if (msg.turnId !== undefined && msg.turnId !== null) {
                  const key = turnKeyFor(msg.turnId, msgId);
                  const existingSlot = turnResultContainers.get(key);
                  if (existingSlot && existingSlot.messageId !== msgId) {
                    existingSlot.messageId = msgId;
                    thread.attachResultElement(msgId, existingSlot.container);
                  }
                }
                if (Array.isArray(msg.tools)) {
                  for (const tool of msg.tools) {
                    thread.upsertToolEvent(msgId, {
                      id: tool.id,
                      name: tool.name,
                      status: tool.status || (tool.isError ? '失败' : '完成'),
                      args: tool.args,
                      detail: tool.detail,
                      isError: Boolean(tool.isError),
                    });
                  }
                }
                if (Array.isArray(msg.generatedImages) && msg.generatedImages.length > 0) {
                  const key = turnKeyFor(msg.turnId, msgId);
                  const slot = getOrCreateTurnContainer(key, msgId);
                  for (const img of msg.generatedImages) {
                    imageCards.renderCard(slot.container, {
                      imageId: img.imageId,
                      width: img.width,
                      height: img.height,
                      mimeType: img.mimeType || 'image/png',
                      data: img.data,
                      original: img.original,
                    });
                  }
                }
              }
            }
          } finally {
            thread.finishHistoricalExecutions();
            thread.endBatch();
          }
          nextUserTurnIndex = userTurnCounter;
          sessionBar?.updateCurrentSession({
            sessionId: data.sessionId ?? null,
            sessionName: data.sessionName ?? null,
            fallbackPreview: firstUserPreview,
          });
          setHasMessages(messages.length > 0);
          break;
        }
        case 'fork_action_result': {
          const editor = pendingForkEditor;
          pendingForkEditor = null;
          switching = false;
          if (data.ok) {
            editor?.closeEditor?.();
            if (data.action === 'fork_to_new_session') {
              draftApi.setStatus('已另存为新会话', false);
            } else {
              sending = true;
              pendingSend = {
                requestId: data.requestId,
                text: typeof data.text === 'string' ? data.text : '',
                images: [],
                files: [],
                fromQueue: false,
                preserveDraft: true,
                queueEntry: null,
              };
              draftApi.setStatus(
                data.action === 'edit_and_resend' ? '正在编辑并重发…' : '正在重新生成…',
                false,
              );
            }
          } else {
            if (data.fallback) {
              editor?.closeEditor?.();
              if (typeof data.text === 'string' && data.text.length > 0) {
                replaceDraftText(data.text, data.text.length);
                draftInput.focus?.();
              }
            } else {
              editor?.setSubmitting?.(false);
            }
            draftApi.setStatus(data.error || '分叉操作失败，请重试', true);
          }
          updateControls();
          break;
        }
        case 'switch_result':
          if (!pendingSwitch || pendingSwitch.requestId !== data.requestId) {
            break;
          }
          pendingSwitch.acked = true;
          if (data.ok) {
            const st = statusBar?.getStatus();
            if (data.kind === 'model') {
              draftApi.setStatus(`已切换模型：${st?.model?.id || '—'}`, false);
            } else {
              draftApi.setStatus(`推理档位：${st?.thinkingLevel || '—'}`, false);
            }
          } else {
            // Preserve previous model/thinking selection, conversation, draft text, and attachments.
            draftApi.setStatus(data.error || '切换失败，当前选择保持不变。', true);
          }
          completePendingSwitch();
          updateControls();
          break;
        case 'refresh_result':
          if (!data.ok && data.error) {
            draftApi.setStatus(data.error, true);
          }
          break;
        case 'clipboard_files_result': {
          const resolve = pendingClipboardFiles.get(data.requestId);
          if (resolve) resolve({ items: data.items || [], error: data.error || '' });
          break;
        }
        case 'pick_attachments_result': {
          if (data.requestId !== pendingPick) break;
          pendingPick = null;
          updateControls();
          if (data.cancelled) break;
          if (Array.isArray(data.items) && data.items.length > 0) {
            draftApi.addExternalAttachments?.(data.items);
          }
          if (data.error) {
            draftApi.setStatus(data.error, true);
          }
          break;
        }
        case 'send_result': {
          sending = false;
          const current = pendingSend && pendingSend.requestId === data.requestId ? pendingSend : null;
          pendingSend = null;
          if (data.ok) {
            if (current) {
              setHasMessages(true);
              const turnIdx = nextUserTurnIndex++;
              currentUserTurnIndex = turnIdx;
              if (data.disposition !== 'handled') thread.beginExecutionRequest(turnIdx);
              else thread.discardPendingExecutionSteps();
              sendSelection(current.selectionContext);
              userTurnTexts.set(turnIdx, current.text || '');
              if (current.text?.trim()) sentPrompts.push(current.text);
              thread.appendUserMessage({
                text: current.text,
                images: current.images,
                files: current.files || [],
                nodePills: current.nodePills,
                userTurnIndex: turnIdx,
              });
              const fallback = current.text?.trim()
                || (current.files?.length ? `[文件] ${current.files[0].name}` : '')
                || (current.images?.length ? '[参考图]' : '');
              sessionBar?.setFallbackPreviewIfEmpty(fallback);
            }
            if (!current?.fromQueue && !current?.preserveDraft) {
              draftApi.clearDraft();
              clearQuoteChips();
              clearSavedDraft(currentSessionKey);
              resetHistoryNav();
              clearPendingImageThread();
            }
            busy = data.disposition !== 'handled';
            draftApi.setStatus(busy ? '就绪' : '已发送', false);
          } else {
            thread.discardPendingExecutionSteps();
            if (current?.fromQueue && current.queueEntry) {
              messageQueue.unshift(current.queueEntry);
              renderQueue();
              draftApi.setStatus(data.error || '排队消息发送失败，已放回队列。', true);
            } else {
              // Preserve draft text and attachments on rejection or failure!
              draftApi.setStatus(data.error || '发送失败，草稿和附件已保留。', true);
            }
          }
          updateControls();
          if (data.ok && !busy && !isLocked() && messageQueue.length > 0) {
            drainQueue();
          }
          break;
        }
        case 'steer_result': {
          steering = false;
          const current = pendingSteer && pendingSteer.requestId === data.requestId ? pendingSteer : null;
          pendingSteer = null;
          if (data.ok) {
            if (current) {
              setHasMessages(true);
              const turnIdx = nextUserTurnIndex++;
              currentUserTurnIndex = turnIdx;
              thread.beginExecutionRequest(turnIdx);
              sendSelection(current.selectionContext);
              userTurnTexts.set(turnIdx, current.text || '');
              if (current.text?.trim()) sentPrompts.push(current.text);
              thread.appendUserMessage({
                text: current.text,
                images: current.images,
                files: current.files || [],
                nodePills: current.nodePills,
                userTurnIndex: turnIdx,
              });
              const fallback = current.text?.trim()
                || (current.files?.length ? `[文件] ${current.files[0].name}` : '')
                || (current.images?.length ? '[参考图]' : '');
              sessionBar?.setFallbackPreviewIfEmpty(fallback);
            }
            draftApi.clearDraft();
            clearQuoteChips();
            clearSavedDraft(currentSessionKey);
            resetHistoryNav();
            clearPendingImageThread();
            draftApi.setStatus('已发送转向指令，将在当前步骤后生效', false);
          } else {
            draftApi.setStatus(data.error || '转向失败，草稿和附件已保留', true);
          }
          updateControls();
          break;
        }
        case 'abort_result':
          stopping = false;
          if (!data.ok && data.error) {
            draftApi.setStatus(data.error, true);
          } else if (data.alreadyIdle) {
            busy = false;
            sending = false;
            draftApi.setStatus('当前无运行中的任务。', false);
          }
          updateControls();
          break;
        case 'new_session_result':
          resetting = false;
          finishSlash(data);
          if (data.ok && !data.cancelled) {
            if (currentSessionKey !== NEW_SESSION_DRAFT_KEY) {
              saveCurrentDraft();
              currentSessionKey = NEW_SESSION_DRAFT_KEY;
              restoreDraftForSession(NEW_SESSION_DRAFT_KEY);
            }
            messageQueue.length = 0;
            sentPrompts.length = 0;
            resetHistoryNav();
            pendingContinueEdit = null;
            clearPendingImageThread();
            clearQuoteChips();
            renderQueue();
            clearConversationUi();
            resetContextWarning();
            sessionBar?.resetForNewSession();
            draftApi.setStatus('已开启新会话，可继续对话。', false);
          } else {
            draftApi.setStatus(data.error || '新建会话已取消，当前对话已保留。', !data.cancelled);
          }
          updateControls();
          break;
        case 'assistant_start': {
          busy = true;
          setHasMessages(true);
          const turnIdx = typeof data.userTurnIndex === 'number' ? data.userTurnIndex : currentUserTurnIndex;
          thread.ensureAssistantMessage(data.messageId, { userTurnIndex: turnIdx, turnId: data.turnId, execution: 'live' });
          if (data.turnId !== undefined && data.turnId !== null) {
            messageTurnIds.set(String(data.messageId), data.turnId);
            const key = turnKeyFor(data.turnId, data.messageId);
            const existingSlot = turnResultContainers.get(key);
            if (existingSlot && existingSlot.messageId !== data.messageId) {
              existingSlot.messageId = data.messageId;
              thread.attachResultElement(data.messageId, existingSlot.container);
            }
          }
          updateControls();
          break;
        }
        case 'text_delta':
          thread.appendAssistantTextDelta(data.messageId, data.delta || '');
          break;
        case 'thinking_delta':
          thread.appendAssistantThinkingDelta(data.messageId, data.delta || '');
          break;
        case 'tool_call':
          thread.upsertToolEvent(data.messageId, {
            id: data.id,
            name: data.name,
            status: '准备执行',
            args: data.arguments,
            newCall: true,
          });
          break;
        case 'tool_start': {
          const stage = data.stage || data.details?.stage || 'connecting';
          const stageStatus = data.status || data.details?.status || '';
          thread.upsertToolEvent(data.messageId, {
            id: data.id,
            name: data.name,
            status: '运行中',
            args: data.args,
            stage,
            stageStatus,
          });
          if (isGenerateImageTool(data.name)) {
            const { targetMsgId, turnId, slot } = resolveToolTarget(data);
            thread.startImagePlaceholder(targetMsgId, {
              id: data.id,
              turnId,
              aspectRatio: extractAspectRatio(data) || '1:1',
              stage,
              status: stageStatus,
              container: slot.container,
            });
          } else if (isReadTool(data.name)) {
            const targetMsgId = data.messageId ?? thread.lastAssistantId();
            const turnId = targetMsgId !== null && targetMsgId !== undefined
              ? (messageTurnIds.get(String(targetMsgId)) ?? null)
              : null;
            const active = thread.findActiveImagePlaceholder({ messageId: targetMsgId, turnId });
            if (active) {
              thread.updateImagePlaceholder(active.messageId, {
                id: active.id,
                stage: 'inspecting',
                status: '视觉自检中…',
              });
            }
          }
          break;
        }
        case 'tool_update': {
          const stage = data.stage || data.details?.stage || '';
          const stageStatus = data.status || data.details?.status || data.text || '';
          thread.upsertToolEvent(data.messageId, {
            id: data.id,
            name: data.name,
            status: '运行中',
            args: data.args,
            detail: data.text,
            stage,
            stageStatus,
          });
          if (isGenerateImageTool(data.name)) {
            const { targetMsgId, turnId, slot } = resolveToolTarget(data);
            thread.updateImagePlaceholder(targetMsgId, {
              id: data.id,
              turnId,
              aspectRatio: extractAspectRatio(data) || undefined,
              stage: stage || undefined,
              status: stageStatus || undefined,
              container: slot.container,
            });
          }
          break;
        }
        case 'tool_end':
          thread.upsertToolEvent(data.messageId, {
            id: data.id,
            name: data.name,
            status: data.isError ? '失败' : '完成',
            args: data.args,
            detail: data.text,
            durationMs: data.durationMs,
            isError: Boolean(data.isError),
          });
          if (isGenerateImageTool(data.name)) {
            if (data.isError) {
              thread.settleImagePlaceholder({
                id: data.id,
                state: stopping ? 'aborted' : 'error',
                text: stopping ? '已取消生图' : '生图失败',
              });
            } else {
              thread.updateImagePlaceholder(data.messageId, {
                id: data.id,
                stage: 'publishing',
                status: '正在交付原图…',
              });
            }
          }
          break;
        case 'tool_result':
          thread.upsertToolEvent(data.messageId, {
            id: data.toolCallId,
            name: data.toolName,
            status: data.isError ? '失败' : '完成',
            detail: data.text,
            isError: Boolean(data.isError),
          });
          if (isGenerateImageTool(data.toolName) && data.isError) {
            thread.settleImagePlaceholder({
              id: data.toolCallId,
              state: stopping ? 'aborted' : 'error',
              text: stopping ? '已取消生图' : '生图失败',
            });
          }
          break;
        case 'assistant_end':
          thread.finishAssistantMessage(data.messageId, {
            text: data.text,
            thinking: data.thinking,
            stopReason: data.stopReason,
            errorMessage: data.errorMessage,
            images: [],
          });
          break;
        case 'generated_image': {
          setHasMessages(true);
          const targetMsgId = data.messageId ?? thread.lastAssistantId() ?? `gen-${data.imageId}`;
          const turnId = data.turnId ?? messageTurnIds.get(String(targetMsgId)) ?? null;
          const key = turnKeyFor(turnId, targetMsgId);
          const slot = getOrCreateTurnContainer(key, targetMsgId);
          thread.resolveImagePlaceholder({ messageId: targetMsgId, turnId });
          imageCards.renderCard(slot.container, {
            imageId: data.imageId,
            width: data.width,
            height: data.height,
            mimeType: data.mimeType || 'image/png',
            data: data.data,
            original: data.original,
          });
          thread.scrollToBottom();
          break;
        }
        case 'remove_generated_image':
          imageCards.removeCard(data.imageId);
          break;
        case 'continue_edit_prepared': {
          if (!pendingContinueEdit || data.requestId !== pendingContinueEdit.requestId) break;
          pendingContinueEdit = null;
          if (!data.ok || !data.image?.data) {
            draftApi.setStatus(data.error || '无法基于此图继续改', true);
            break;
          }
          const attachmentToken = nextId('cont-att');
          const added = draftApi.addExternalAttachments?.([{
            kind: 'image',
            data: data.image.data,
            mimeType: data.image.mimeType || 'image/png',
            continueEditId: attachmentToken,
          }]);
          if (!added) break;
          clearPendingImageThread();
          if (typeof data.threadId === 'string' && data.threadId.trim()) {
            pendingImageThread = {
              threadId: data.threadId.trim(),
              sourcePath: typeof data.sourcePath === 'string' && data.sourcePath.trim() ? data.sourcePath.trim() : null,
              threadTurn: typeof data.threadTurn === 'number' ? data.threadTurn : null,
              attachmentToken,
              usedPreview: Boolean(data.usedPreview),
            };
            renderThreadChip();
          }
          if (data.usedPreview && data.note) {
            draftApi.setStatus(data.note, false);
          } else if (pendingImageThread) {
            draftApi.setStatus('已挂载原图并绑定生图线程，继续输入即可微调', false);
          } else {
            draftApi.setStatus('已挂载图片，继续输入即可修改', false);
          }
          draftInput.focus?.();
          updateControls();
          break;
        }
        case 'generated_original_result':
          imageCards.handleHostEvent(data);
          break;
        case 'generated_insert_confirm':
        case 'generated_insert_status':
        case 'generated_copy_result':
          imageCards.handleHostEvent(data);
          thread.scrollToBottom();
          break;
        case 'agent_settled':
          busy = false;
          sending = false;
          stopping = false;
          currentUserTurnIndex = null;
          thread.settleAll({ aborted: Boolean(data.aborted) });
          if (!data.terminalDialogCancelled) {
            if (data.aborted) {
              draftApi.setStatus(
                messageQueue.length > 0 ? '已停止当前任务，排队消息已保留' : '已停止当前任务，可继续对话。',
                false,
              );
            } else {
              draftApi.setStatus('就绪', false);
            }
          }
          updateControls();
          if (!data.aborted && !isLocked() && messageQueue.length > 0) {
            drainQueue();
          }
          break;
        case 'status':
          draftApi.setStatus(data.text || '', Boolean(data.isError));
          break;
        case 'process_exited': {
          busy = false;
          sending = false;
          steering = false;
          switching = false;
          pendingSwitch = null;
          pendingSlash = null;
          slashMenu?.invalidate();
          mentionMenu?.invalidate();
          stopping = false;
          resetting = false;
          pendingSend = null;
          pendingSteer = null;
          pendingForkEditor = null;
          pendingContinueEdit = null;
          currentUserTurnIndex = null;
          imageCards.resetInteractionState();
          const interruptionShown = thread.settleAll({ interrupted: true, error: data.error });
          draftApi.setStatus(interruptionShown ? '' : 'Pi 进程已退出', !interruptionShown);
          updateControls();
          break;
        }
      }
    });
    const requestSelection = () => {
      host.postMessage(JSON.stringify({
        channel: CHANNEL,
        cmd: 'get_selection',
        requestId: nextId('sel'),
      }));
    };
    const notifyReady = () => {
      if (!doc || !doc.hidden) {
        host.postMessage(JSON.stringify({ channel: CHANNEL, cmd: 'ready' }));
        requestSelection();
        if (!requestedInitialSessions && !hasMessages && welcomeView) {
          requestedInitialSessions = true;
          host.postMessage(JSON.stringify({
            channel: CHANNEL,
            cmd: 'list_sessions',
            requestId: nextId('sessions'),
          }));
        }
      }
    };
    notifyReady();
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', notifyReady);
    }
  }

  return { thread, statusBar, imageCards, sessionBar, mentionMenu, addQuoteChip, openExternalUrl, exportText };
}

function init() {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
  mountPiPanel({
    headerRoot: document.querySelector('[data-role="session-bar"]') || document.querySelector('.pi-header'),
    threadRoot: document.querySelector('.aui-thread-root'),
    welcomeRoot: document.querySelector('[data-role="welcome"]'),
    sendButton: document.querySelector('.pi-send') || document.querySelector('button[aria-label="发送"]'),
    stopButton: document.querySelector('.pi-stop'),
    steerButton: document.querySelector('.pi-steer'),
    newSessionButton: document.querySelector('button[aria-label="新建会话"]'),
    togglePropertiesButton: document.querySelector('[data-role="toggle-properties"]'),
    collapseButton: document.querySelector('[data-role="collapse-panel"]') || document.querySelector('button[aria-label="收起 Pi 面板"]'),
    selectionChip: document.querySelector('[data-role="selection-chip"]'),
    contextWarningRoot: document.querySelector('[data-role="context-warning"]'),
    attachButton: document.querySelector('[data-role="attach-btn"]'),
    draftInput: document.querySelector('textarea[aria-label="Pi 草稿"]'),
    statusRoot: document.querySelector('.pi-status-bar'),
    composerControls: document.querySelector('[data-role="composer-controls"]'),
    composerStatus: document.querySelector('[data-role="composer-status"]'),
    slashRoot: document.querySelector('[data-role="slash-menu"]'),
    mentionRoot: document.querySelector('[data-role="mention-menu"]'),
    quoteChipsRoot: document.querySelector('[data-role="quote-chips"]'),
    threadSearchRoot: document.querySelector('[data-role="thread-search"]'),
    queueRoot: document.querySelector('[data-role="queue"]'),
    draftApi: typeof window !== 'undefined' ? window.MyFigmaPiDraft : null,
    host: typeof window !== 'undefined' ? window.chrome?.webview : null,
    doc: document,
  });
}

if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
}
