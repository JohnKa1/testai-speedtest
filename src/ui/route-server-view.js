/**
 * Controlador de interface para o Seletor de Servidores (proximidade + servidor customizado)
 * e para o Badge/Popover de Identidade IP do usuário.
 * Constrói todos os elementos exclusivamente via DOM API segura e ícones SVG inline.
 */

import { clearElement, createEl, setText } from '../utils/formatters.js';
import { copyTextToClipboard } from '../utils/embed-mode.js';
import { formatClientIpForDisplay } from '../services/client-network.service.js';
import { resolveColoLabel } from '../services/server-registry.service.js';
import { createSvgIcon } from './icons.js';
import { createSheetManager } from './sheet.js';

function getSignalLevel(server) {
  if (server?.reachable === false) return 0;
  const ping = server?.pingMs;
  if (typeof ping !== 'number' || !Number.isFinite(ping)) return 1;
  if (ping <= 35) return 3;
  if (ping <= 90) return 2;
  return 1;
}

function buildSignalBars(server) {
  const level = getSignalLevel(server);
  const tone = server?.reachable === false ? 'danger' : server?.tone || 'neutral';
  const wrap = createEl('span', `server-signal-bars tone-${tone}`);
  wrap.setAttribute('aria-hidden', 'true');

  for (let i = 1; i <= 3; i += 1) {
    const bar = createEl('span', `server-signal-bar bar-${i}${i <= level ? ' is-lit' : ''}`);
    wrap.appendChild(bar);
  }
  return wrap;
}

function formatServerSubtitle(server) {
  const parts = [];
  if (server.isCustom) {
    parts.push(`Custom · ${server.protocol.toUpperCase()}`);
  } else if (server.routeType === 'on-net') {
    parts.push('Rede Local do Provedor');
  } else {
    parts.push(server.region || server.provider || 'Borda Externa');
  }

  if (typeof server.distanceKm === 'number' && Number.isFinite(server.distanceKm)) {
    parts.push(`~${server.distanceKm.toLocaleString('pt-BR')} km`);
  } else if (server.colo) {
    parts.push(`PoP ${server.colo}`);
  }

  return parts.join(' • ');
}

function formatPingBadgeText(
  server,
  { isScanningServers = false, isOnNetBase = false, isScanningExternal = false } = {}
) {
  if (server?.reachable === false) return 'Offline';
  if (typeof server?.pingMs === 'number' && Number.isFinite(server.pingMs)) {
    return `${Math.round(server.pingMs)} ms`;
  }
  const isActivelyProbing =
    Boolean(isScanningServers) &&
    (server?.routeType === 'on-net' || !isOnNetBase || Boolean(isScanningExternal));
  if (isActivelyProbing) {
    return 'Sondando...';
  }
  if (isOnNetBase && server?.routeType !== 'on-net') {
    return 'Sob demanda';
  }
  return 'Não sondado';
}

/**
 * Renderiza a lista de servidores no popover `#serverList`.
 *
 * @param {import('../types.js').MeasurementServerInfo[]} servers
 * @param {{
 *   selectedServerId?: string | null,
 *   selectionMode?: 'auto' | 'manual',
 *   filterText?: string,
 *   isScanningServers?: boolean,
 *   isOnNetBase?: boolean,
 *   isScanningExternal?: boolean,
 *   onSelectServer?: (serverId: string) => void,
 *   onRemoveCustomServer?: (serverId: string) => void
 * }} [options]
 */
export function renderServerList(servers, options = {}) {
  if (typeof document === 'undefined' || !document) return;
  const listEl = document.getElementById('serverList');
  if (!listEl) return;

  clearElement(listEl);
  const query = typeof options.filterText === 'string' ? options.filterText.trim().toLowerCase() : '';
  const allServers = Array.isArray(servers) ? servers : [];

  const filtered = query
    ? allServers.filter((srv) => {
        const hay = `${srv.name} ${srv.shortName} ${srv.city} ${srv.region} ${srv.provider} ${srv.colo || ''}`.toLowerCase();
        return hay.includes(query);
      })
    : allServers;

  if (filtered.length === 0) {
    const emptyLi = createEl(
      'li',
      'server-list-empty',
      query
        ? 'Nenhum servidor da lista corresponde à busca. Pressione "Validar" para testar esse endereço como servidor customizado.'
        : 'Nenhum servidor disponível.'
    );
    listEl.appendChild(emptyLi);
    return;
  }

  for (const srv of filtered) {
    const li = createEl('li', 'server-item-row');
    const isActive = srv.id === options.selectedServerId;

    const btn = /** @type {HTMLButtonElement} */ (
      createEl('button', `server-option-btn${isActive ? ' active' : ''}`)
    );
    btn.type = 'button';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(isActive));
    btn.dataset.serverId = srv.id;

    const mainWrap = createEl('span', 'server-option-main');
    mainWrap.appendChild(createEl('span', 'server-option-name', srv.name));
    mainWrap.appendChild(createEl('span', 'server-option-sub', formatServerSubtitle(srv)));

    const rightWrap = createEl('span', 'server-option-right');
    const pingTone = srv.reachable === false ? 'danger' : srv.tone || 'neutral';
    rightWrap.appendChild(
      createEl(
        'span',
        `server-ping-pill tone-${pingTone}`,
        formatPingBadgeText(srv, {
          isScanningServers: Boolean(options.isScanningServers),
          isOnNetBase: Boolean(options.isOnNetBase),
          isScanningExternal: Boolean(options.isScanningExternal)
        })
      )
    );
    rightWrap.appendChild(buildSignalBars(srv));

    btn.appendChild(mainWrap);
    btn.appendChild(rightWrap);

    if (typeof options.onSelectServer === 'function') {
      btn.addEventListener('click', () => options.onSelectServer?.(srv.id));
    }

    li.appendChild(btn);

    if (srv.isCustom) {
      const rmBtn = /** @type {HTMLButtonElement} */ (createEl('button', 'server-remove-btn'));
      rmBtn.type = 'button';
      rmBtn.setAttribute('aria-label', `Remover servidor ${srv.shortName || srv.name}`);
      rmBtn.title = 'Remover servidor customizado';
      const icon = createSvgIcon('trash', { size: 15 });
      if (icon) {
        rmBtn.appendChild(icon);
      } else {
        rmBtn.textContent = '×';
      }
      if (typeof options.onRemoveCustomServer === 'function') {
        rmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          options.onRemoveCustomServer?.(srv.id);
        });
      }
      li.appendChild(rmBtn);
    }

    listEl.appendChild(li);
  }
}

/**
 * Atualiza o botão de IP e o popover de identidade da conexão.
 *
 * @param {import('../types.js').ClientNetworkInfo | null} clientNetwork
 * @param {'full' | 'masked' | 'hidden'} [ipShareMode]
 * @param {{ isLoading?: boolean }} [options]
 */
export function updateIpBadgeUI(clientNetwork, ipShareMode = 'masked', options = {}) {
  if (typeof document === 'undefined' || !document) return;
  const badgeBtn = document.getElementById('userIpBadge');
  const dotEl = document.getElementById('userIpDot');
  const copyBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('ipCopyBtn')
  );
  const refreshBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('ipRefreshBtn')
  );

  const syncPrivacyToggleButtons = () => {
    const privacyBtns = document.querySelectorAll?.('.ip-privacy-btn') || [];
    privacyBtns.forEach((btn) => {
      const mode = /** @type {HTMLElement} */ (btn).dataset?.ipShareMode;
      const isActive = mode === ipShareMode;
      btn.classList?.toggle('active', isActive);
      btn.setAttribute?.('aria-pressed', String(isActive));
    });
  };

  if (ipShareMode === 'hidden') {
    setText('userIpText', 'IP oculto');
    setText('ipAddressValue', 'Oculto pela privacidade');
    setText('ipIspValue', 'Oculto pela privacidade');
    setText('ipLocationValue', 'Oculto pela privacidade');
    setText('connDetailIp', 'Oculto pela privacidade');
    setText('connPopoverIp', 'Oculto pela privacidade');
    dotEl?.classList?.add('hidden');
    badgeBtn?.classList?.remove('is-offline');
    if (copyBtn) copyBtn.disabled = true;
    if (refreshBtn) refreshBtn.disabled = true;
    syncPrivacyToggleButtons();
    return;
  }

  if (refreshBtn) {
    refreshBtn.disabled = Boolean(options.isLoading);
  }

  if (options.isLoading) {
    setText('userIpText', 'Detectando...');
    setText('ipAddressValue', 'Detectando...');
    setText('connDetailIp', 'Detectando...');
    setText('connPopoverIp', 'Detectando...');
    dotEl?.classList?.add('hidden');
    badgeBtn?.classList?.remove('is-offline');
    if (copyBtn) copyBtn.disabled = true;
    syncPrivacyToggleButtons();
    return;
  }

  const rawIp = clientNetwork?.ip || null;
  const formattedIp = rawIp ? formatClientIpForDisplay(rawIp, ipShareMode) : null;

  if (formattedIp) {
    setText('userIpText', formattedIp);
    setText('ipAddressValue', formattedIp);
    setText('connDetailIp', formattedIp);
    setText('connPopoverIp', formattedIp);
    dotEl?.classList?.remove('hidden');
    badgeBtn?.classList?.remove('is-offline');
    if (copyBtn) copyBtn.disabled = false;
  } else {
    setText('userIpText', 'IP indisponível');
    setText('ipAddressValue', 'Não detectado');
    setText('connDetailIp', 'Indisponível');
    setText('connPopoverIp', 'Indisponível');
    dotEl?.classList?.add('hidden');
    badgeBtn?.classList?.add('is-offline');
    if (copyBtn) copyBtn.disabled = true;
  }

  const ispParts = [clientNetwork?.isp, clientNetwork?.asn].filter(Boolean);
  setText('ipIspValue', ispParts.length > 0 ? ispParts.join(' · ') : 'Não identificado');

  const coloLabel = resolveColoLabel(clientNetwork?.colo);
  const geoParts = [clientNetwork?.city, clientNetwork?.country].filter(Boolean);
  const locationDisplay =
    geoParts.length > 0
      ? coloLabel
        ? `${geoParts.join(', ')} · ${coloLabel}`
        : geoParts.join(', ')
      : coloLabel || 'Borda não informada';
  setText('ipLocationValue', locationDisplay);

  syncPrivacyToggleButtons();
}

/**
 * Bloqueia troca de servidor durante uma medição ativa.
 *
 * @param {boolean} isLocked
 */
export function setRouteControlsLocked(isLocked) {
  if (typeof document === 'undefined' || !document) return;
  const routeBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('routeOriginBadge')
  );
  const serverPopover = document.getElementById('serverSelectorPopover');

  if (routeBtn) {
    routeBtn.disabled = Boolean(isLocked);
    if (isLocked) {
      routeBtn.setAttribute('aria-expanded', 'false');
    }
  }
  if (isLocked && serverPopover) {
    serverPopover.classList?.add('hidden');
    serverPopover.classList?.remove('is-open', 'is-closing', 'is-viewport-anchored');
  }
}

/**
 * Inicializa os eventos e interações do seletor de servidores e popover de IP.
 *
 * @param {{
 *   getState: () => {
 *     servers: import('../types.js').MeasurementServerInfo[],
 *     selectedServerId: string | null,
 *     selectionMode: 'auto' | 'manual',
 *     clientNetwork: import('../types.js').ClientNetworkInfo | null,
 *     ipShareMode: 'full' | 'masked' | 'hidden',
 *     isLoadingClientNetwork?: boolean,
 *     isScanningServers?: boolean,
 *     isScanningExternal?: boolean,
 *     isOnNetBase?: boolean
 *   },
 *   isRunning: () => boolean,
 *   onSelectAuto: () => void,
 *   onSelectServer: (serverId: string) => void,
 *   onRescanServers: () => Promise<void>,
 *   onAddCustomServer: (rawInput: string) => Promise<{ ok: boolean, error?: string, server?: any }>,
 *   onRemoveCustomServer: (serverId: string) => void,
 *   onRefreshIp: () => Promise<void>,
 *   onChangeIpShareMode: (mode: 'full' | 'masked' | 'hidden') => void
 * }} deps
 */
export function createRouteServerController(deps) {
  let currentFilterText = '';
  let copyTimerId = null;

  const routeBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('routeOriginBadge')
  );
  const ipBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('userIpBadge')
  );
  const detailsTriggerBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('connectionDetailsTrigger')
  );
  const serverPopover = document.getElementById('serverSelectorPopover');
  const ipPopover = document.getElementById('ipIdentityPopover');
  const detailsPopover = document.getElementById('connectionDetailsPopover');
  const popoverBackdrop = document.getElementById('routePopoverBackdrop');
  const closeServerBtn = document.getElementById('closeServerPopoverBtn');
  const closeIpBtn = document.getElementById('closeIpPopoverBtn');
  const closeDetailsBtn = document.getElementById('closeConnectionDetailsPopoverBtn');
  const backFromServerBtn = document.getElementById('backFromServerSheetBtn');
  const backFromIpBtn = document.getElementById('backFromIpSheetBtn');
  const openServerFromPopoverBtn = document.getElementById('openServerFromPopoverBtn');
  const openIpFromPopoverBtn = document.getElementById('openIpFromPopoverBtn');
  const autoDetectBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('autoDetectServersBtn')
  );
  const autoSelectBtn = document.getElementById('autoSelectServerBtn');
  const customForm = document.getElementById('customServerForm');
  const customInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('customServerInput')
  );
  const customSubmitBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('customServerBtn')
  );
  const customFeedback = document.getElementById('customServerFeedback');
  const ipRefreshBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('ipRefreshBtn')
  );
  const ipCopyBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('ipCopyBtn')
  );

  const showCustomFeedback = (tone, message) => {
    if (!customFeedback) return;
    if (!message) {
      customFeedback.textContent = '';
      customFeedback.className = 'custom-server-feedback hidden';
      return;
    }
    customFeedback.textContent = message;
    customFeedback.className = `custom-server-feedback tone-${tone}`;
  };

  const sheetManager = createSheetManager({
    backdropEl: popoverBackdrop
  });

  sheetManager.registerSheet('details', {
    panelEl: detailsPopover,
    triggerEl: detailsTriggerBtn,
    initialFocusEl: closeDetailsBtn
  });

  sheetManager.registerSheet('server', {
    panelEl: serverPopover,
    triggerEl: routeBtn,
    initialFocusEl: closeServerBtn,
    backBtnEl: backFromServerBtn
  });

  sheetManager.registerSheet('ip', {
    panelEl: ipPopover,
    triggerEl: ipBtn,
    initialFocusEl: closeIpBtn,
    backBtnEl: backFromIpBtn
  });

  const closeAllPopovers = ({ restoreFocus = false } = {}) => {
    sheetManager.close({ restoreFocus });
  };

  const openPopover = (
    target,
    { forceOpen = false, fromSheet = null, triggerEl = null } = {}
  ) => {
    if (target !== 'details' && target !== 'server' && target !== 'ip') return;
    if (target === 'server' && deps.isRunning()) return;

    const opened = sheetManager.open(target, {
      forceOpen,
      fromSheet,
      triggerEl
    });
    if (opened) {
      syncUI();
    }
  };

  const syncUI = () => {
    const st = deps.getState();
    const servers = st.servers || [];
    const selected = servers.find((s) => s.id === st.selectedServerId) || null;
    const bestOnline =
      servers.find((s) => s.routeType === 'on-net' && s.reachable === true) ||
      servers.find((s) => s.reachable === true) ||
      servers[0] ||
      null;

    const isHiddenPrivacy = st.ipShareMode === 'hidden';
    const geoLabel = isHiddenPrivacy
      ? ''
      : [st.clientNetwork?.city, st.clientNetwork?.country].filter(Boolean).join(', ');
    const coloLabel = isHiddenPrivacy ? null : resolveColoLabel(st.clientNetwork?.colo);
    if (st.isScanningServers) {
      setText('serverRegionLabel', 'Sondando servidores próximos...');
    } else if (geoLabel || coloLabel) {
      setText(
        'serverRegionLabel',
        `Sua região: ${geoLabel || coloLabel}${coloLabel && geoLabel ? ` · ${coloLabel}` : ''}`
      );
    } else {
      setText('serverRegionLabel', 'Escolha por menor latência ou informe um host liberado');
    }

    autoSelectBtn?.classList?.toggle('active', st.selectionMode === 'auto');
    if (bestOnline) {
      const pingPart =
        typeof bestOnline.pingMs === 'number' ? ` (${Math.round(bestOnline.pingMs)} ms)` : '';
      setText('autoBestServerMeta', `${bestOnline.shortName || bestOnline.name}${pingPart}`);
    } else {
      setText('autoBestServerMeta', 'Cloudflare Edge');
    }

    if (autoDetectBtn) {
      autoDetectBtn.classList?.toggle('is-scanning', Boolean(st.isScanningServers));
      autoDetectBtn.disabled = Boolean(st.isScanningServers);
      const labelEl = autoDetectBtn.querySelector?.('.btn-label') || null;
      if (st.isOnNetBase) {
        if (labelEl) labelEl.textContent = 'Sondar (+ externas)';
        const onNetHint =
          'Sondar servidores On-Net, Cloudflare Edge e servidores externos adicionados';
        autoDetectBtn.setAttribute?.('title', onNetHint);
        autoDetectBtn.setAttribute?.('aria-label', onNetHint);
      } else {
        if (labelEl) labelEl.textContent = 'Mais próximo';
        const pubHint = 'Redetectar servidores mais próximos';
        autoDetectBtn.setAttribute?.('title', pubHint);
        autoDetectBtn.setAttribute?.('aria-label', pubHint);
      }
    }

    renderServerList(servers, {
      selectedServerId: selected?.id || st.selectedServerId,
      selectionMode: st.selectionMode,
      filterText: currentFilterText,
      isScanningServers: Boolean(st.isScanningServers),
      isOnNetBase: Boolean(st.isOnNetBase),
      isScanningExternal: Boolean(st.isScanningExternal),
      onSelectServer(serverId) {
        deps.onSelectServer(serverId);
        closeAllPopovers({ restoreFocus: true });
      },
      onRemoveCustomServer(serverId) {
        deps.onRemoveCustomServer(serverId);
        syncUI();
      }
    });

    updateIpBadgeUI(st.clientNetwork, st.ipShareMode, {
      isLoading: Boolean(st.isLoadingClientNetwork)
    });
  };

  routeBtn?.addEventListener?.('click', (e) => {
    e.stopPropagation?.();
    openPopover('server', { triggerEl: routeBtn });
  });

  ipBtn?.addEventListener?.('click', (e) => {
    e.stopPropagation?.();
    openPopover('ip', { triggerEl: ipBtn });
  });

  detailsTriggerBtn?.addEventListener?.('click', (e) => {
    e.stopPropagation?.();
    openPopover('details', { triggerEl: detailsTriggerBtn });
  });

  openServerFromPopoverBtn?.addEventListener?.('click', (e) => {
    e.stopPropagation?.();
    openPopover('server', {
      forceOpen: true,
      fromSheet: 'details',
      triggerEl: openServerFromPopoverBtn
    });
  });

  openIpFromPopoverBtn?.addEventListener?.('click', (e) => {
    e.stopPropagation?.();
    openPopover('ip', {
      forceOpen: true,
      fromSheet: 'details',
      triggerEl: openIpFromPopoverBtn
    });
  });

  backFromServerBtn?.addEventListener?.('click', (e) => {
    e?.stopPropagation?.();
    sheetManager.goBack();
  });

  backFromIpBtn?.addEventListener?.('click', (e) => {
    e?.stopPropagation?.();
    sheetManager.goBack();
  });

  closeServerBtn?.addEventListener?.('click', () => closeAllPopovers({ restoreFocus: true }));
  closeIpBtn?.addEventListener?.('click', () => closeAllPopovers({ restoreFocus: true }));
  closeDetailsBtn?.addEventListener?.('click', () => closeAllPopovers({ restoreFocus: true }));
  popoverBackdrop?.addEventListener?.('click', () => closeAllPopovers({ restoreFocus: true }));

  autoSelectBtn?.addEventListener?.('click', () => {
    deps.onSelectAuto();
    closeAllPopovers({ restoreFocus: true });
  });

  autoDetectBtn?.addEventListener?.('click', () => {
    showCustomFeedback(null, '');
    deps.onRescanServers().catch(() => {});
  });

  customInput?.addEventListener?.('input', () => {
    currentFilterText = customInput.value || '';
    showCustomFeedback(null, '');
    syncUI();
  });

  customForm?.addEventListener?.('submit', async (e) => {
    e.preventDefault?.();
    if (!customInput || !customSubmitBtn) return;
    const raw = customInput.value?.trim() || '';
    if (!raw) {
      showCustomFeedback('danger', 'Digite um domínio ou URL HTTPS para validar e testar.');
      return;
    }

    customSubmitBtn.disabled = true;
    customSubmitBtn.textContent = 'Validando...';
    showCustomFeedback('info', 'Verificando compatibilidade CORS e latência...');

    try {
      const outcome = await deps.onAddCustomServer(raw);
      if (outcome?.ok) {
        currentFilterText = '';
        customInput.value = '';
        const pingVal =
          typeof outcome.server?.pingMs === 'number'
            ? ` (${Math.round(outcome.server.pingMs)} ms)`
            : '';
        showCustomFeedback(
          'good',
          `Servidor ${outcome.server?.shortName || ''} conectado${pingVal}!`
        );
        syncUI();
      } else {
        showCustomFeedback(
          'danger',
          outcome?.error || 'Não foi possível validar o servidor informado.'
        );
      }
    } finally {
      customSubmitBtn.disabled = false;
      customSubmitBtn.textContent = 'Validar';
    }
  });

  ipRefreshBtn?.addEventListener?.('click', async () => {
    ipRefreshBtn.disabled = true;
    ipRefreshBtn.classList?.add('is-scanning');
    try {
      await deps.onRefreshIp();
    } finally {
      ipRefreshBtn.disabled = false;
      ipRefreshBtn.classList?.remove('is-scanning');
      syncUI();
    }
  });

  ipCopyBtn?.addEventListener?.('click', async () => {
    const st = deps.getState();
    const ipToCopy = formatClientIpForDisplay(st.clientNetwork?.ip, st.ipShareMode);
    if (!ipToCopy) return;
    const ok = await copyTextToClipboard(ipToCopy);
    if (copyTimerId !== null) clearTimeout(copyTimerId);
    ipCopyBtn.textContent = ok ? 'Copiado!' : 'Erro';
    copyTimerId = setTimeout(() => {
      copyTimerId = null;
      ipCopyBtn.textContent = 'Copiar';
    }, 1800);
  });

  const privacyBtns = document.querySelectorAll?.('.ip-privacy-btn') || [];
  privacyBtns.forEach((btn) => {
    btn.addEventListener?.('click', () => {
      const mode = /** @type {HTMLElement} */ (btn).dataset?.ipShareMode;
      if (mode === 'full' || mode === 'masked' || mode === 'hidden') {
        deps.onChangeIpShareMode(mode);
        syncUI();
      }
    });
  });

  document.addEventListener?.('click', (e) => {
    if (!sheetManager.isOpen()) return;
    const target = /** @type {Node | null} */ (e?.target || null);
    const bar = document.getElementById('routeStatusBar');
    if (bar && target && typeof bar.contains === 'function' && !bar.contains(target)) {
      closeAllPopovers({ restoreFocus: false });
    }
  });

  document.addEventListener?.('keydown', (e) => {
    if (sheetManager.isOpen()) {
      sheetManager.handleKeyDown(e);
    }
  });

  return {
    syncUI,
    closeAllPopovers,
    openPopover,
    isOpen: () => sheetManager.isOpen(),
    getSheetManager: () => sheetManager
  };
}
