/**
 * Módulo de visualização e controle da seção "Capacidade do Celular ou Aparelho Testado".
 */

import { evaluateDeviceComparison } from '../diagnostics/capability-advisor.js';
import { clearElement, createEl } from '../utils/formatters.js';
import { buildGoogleSearchUrl } from '../utils/google-search.js';

/** @type {Record<string, string>} */
const BRAND_SEARCH_NAME_BY_ID = Object.freeze({
  samsung: 'Samsung',
  apple: 'Apple',
  motorola: 'Motorola',
  xiaomi: 'Xiaomi',
  poco: 'POCO',
  realme: 'Realme',
  infinix: 'Infinix',
  outras: ''
});

/**
 * Retorna o nome de busca por brand.id para compor a consulta do Google (E9, E25).
 * Definido em um único ponto da UI; nunca passa brand.label ('xiaomi' -> 'Xiaomi', 'outras' -> '').
 *
 * @param {string | null | undefined} brandId
 * @returns {string}
 */
export function getBrandSearchName(brandId) {
  const key = String(brandId ?? '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(BRAND_SEARCH_NAME_BY_ID, key)
    ? BRAND_SEARCH_NAME_BY_ID[key]
    : '';
}

/**
 * @param {import('../types.js').SemanticTone | string} tone
 * @param {string} text
 */
export function showDeviceFeedback(tone, text) {
  const el = document.getElementById('deviceFeedback');
  if (!el) return;
  el.className = `device-feedback tone-${tone}`;
  clearElement(el);
  el.textContent = text;
  el.classList.remove('hidden');
}

export function hideDeviceFeedback() {
  const el = document.getElementById('deviceFeedback');
  if (el) el.classList.add('hidden');
  const linkEl = document.getElementById('deviceGoogleLink');
  if (linkEl) linkEl.classList.remove('is-secondary-action');
}

/**
 * @param {import('../types.js').DeviceSpec} device
 * @param {import('../types.js').SpeedTestResult | null} [lastResult]
 */
export function renderDeviceComparisonPanel(device, lastResult = null) {
  const panel = document.getElementById('deviceResultPanel');
  if (!panel || !device) return;

  const comparison = evaluateDeviceComparison(device, lastResult);
  if (!comparison) return;

  clearElement(panel);
  panel.classList.remove('hidden');

  // Cabeçalho do dispositivo com selo de categoria e status de teste
  const header = createEl('div', 'device-result-header');
  const titleBox = createEl('div', '');
  titleBox.appendChild(createEl('h3', 'device-result-title', comparison.deviceName));
  titleBox.appendChild(createEl('p', 'device-result-variant', comparison.regionalVariant));
  header.appendChild(titleBox);

  const badgesWrap = createEl('div', 'device-header-badges');
  if (comparison.category) {
    badgesWrap.appendChild(
      createEl('span', `capability-pill tone-${comparison.category.tone}`, comparison.category.badge)
    );
  }
  badgesWrap.appendChild(
    createEl('span', `capability-pill tone-${comparison.verdictTone}`, comparison.verdictBadge)
  );
  header.appendChild(badgesWrap);
  panel.appendChild(header);

  // Cards de Média Real por Banda Wi-Fi (2,4 GHz, 5 GHz e 6 GHz)
  const bandsSection = createEl('div', 'device-bands-section');
  const bandsHeader = createEl('div', 'device-bands-header');
  bandsHeader.appendChild(
    createEl('h4', 'device-bands-title', 'Média Real Esperada por Banda Wi-Fi')
  );
  bandsHeader.appendChild(
    createEl(
      'span',
      'device-bands-subtitle',
      comparison.wifiBandAverages.isInferredFromCategory
        ? 'Estimativa prática em Mbps pela categoria do aparelho'
        : 'Estimativa prática em Mbps conforme o padrão Wi-Fi do aparelho'
    )
  );
  bandsSection.appendChild(bandsHeader);

  const bandsGrid = createEl('div', 'device-bands-grid');
  const bandEntries = [
    comparison.wifiBandAverages.band24,
    comparison.wifiBandAverages.band5,
    comparison.wifiBandAverages.band6
  ];

  bandEntries.forEach((b) => {
    const card = createEl('div', `device-band-card ${b.supported ? 'supported' : 'unsupported'}`);
    const top = createEl('div', 'device-band-top');
    top.appendChild(createEl('span', 'device-band-label', b.label));
    top.appendChild(
      createEl('span', `device-band-pill ${b.supported ? 'tone-good' : 'tone-muted'}`, b.status)
    );
    card.appendChild(top);

    const valBox = createEl('div', 'device-band-val-box');
    valBox.appendChild(createEl('span', 'device-band-speed', b.speedRange));
    if (b.typicalSpeed && b.supported) {
      valBox.appendChild(
        createEl('span', 'device-band-typical', `(média típica ${b.typicalSpeed})`)
      );
    }
    card.appendChild(valBox);
    card.appendChild(createEl('p', 'device-band-note', b.note));
    bandsGrid.appendChild(card);
  });
  bandsSection.appendChild(bandsGrid);
  panel.appendChild(bandsSection);

  // Distinção obrigatória das 3 camadas: Teórico vs. Favorável vs. Medido
  const tiersGrid = createEl('div', 'device-tiers-grid');

  const tierItems = [
    {
      label: '1. Especificação Teórica Documentada',
      value: comparison.tiers.theoretical
    },
    {
      label: '2. Estimativa em Condições Favoráveis',
      value: comparison.tiers.favorableEstimate
    },
    {
      label: '3. Velocidade Medida Neste Navegador',
      value: comparison.tiers.measured,
      note: 'Reflete o aparelho em que este teste foi rodado (pode diferir do modelo pesquisado acima).'
    }
  ];

  tierItems.forEach((t) => {
    const box = createEl('div', 'device-tier-box');
    box.appendChild(createEl('span', 'device-tier-label', t.label));
    box.appendChild(createEl('strong', 'device-tier-val', t.value));
    if (t.note) {
      box.appendChild(createEl('span', 'device-tier-note', t.note));
    }
    tiersGrid.appendChild(box);
  });
  panel.appendChild(tiersGrid);

  // Ficha técnica resumida: Conectividade, Categoria e Hardware Detectado
  const specsGrid = createEl('div', 'device-specs-grid');
  const specRows = [
    ['Padrão Wi-Fi & Redes', comparison.compatibilitySummary],
    [
      'Classificação do Aparelho',
      `${comparison.category.tier} — ${comparison.category.summary}`
    ]
  ];
  if (comparison.hardwareSummary) {
    specRows.push(['Hardware Detectado', comparison.hardwareSummary]);
  }

  specRows.forEach(([k, v]) => {
    const item = createEl('div', 'tech-meta-item');
    item.appendChild(createEl('span', 'tech-meta-key', k));
    item.appendChild(createEl('span', 'tech-meta-val', v));
    specsGrid.appendChild(item);
  });
  panel.appendChild(specsGrid);

  // Análise técnica explicativa
  const analysisBox = createEl('div', 'method-disclaimer');
  analysisBox.appendChild(createEl('strong', '', 'Análise comparativa: '));
  analysisBox.appendChild(document.createTextNode(comparison.analysis));
  panel.appendChild(analysisBox);

  // Proveniência oficial dos dados
  panel.appendChild(
    createEl(
      'p',
      'device-provenance mono',
      `Fonte: ${comparison.source} · Revisão: ${comparison.dataVersion}`
    )
  );
}

/**
 * Ponto único de tradução do rótulo de exibição da marca na UI (E2).
 * Mantém o serviço inalterado e converte 'outras' em 'Outras marcas'.
 *
 * @param {{ id?: string, label?: string } | null | undefined} brand
 * @returns {string}
 */
export function getBrandDisplayLabel(brand) {
  if (!brand) return '';
  return brand.id === 'outras' ? 'Outras marcas' : String(brand.label || '');
}

/**
 * Extrai UM exemplo de modelo de brand.placeholder do serviço que resolva offline (E5, E10).
 *
 * @param {{ id?: string, placeholder?: string } | null | undefined} brand
 * @returns {{ exampleModel: string, placeholderText: string }}
 */
export function getBrandPlaceholderExample(brand) {
  const raw = String(brand?.placeholder || '')
    .replace(/^ex\.?:\s*/i, '')
    .replace(/\.{2,}$/, '');
  const firstExample = raw.split(',')[0]?.trim() || '';
  return {
    exampleModel: firstExample,
    placeholderText: firstExample ? `Ex.: ${firstExample}` : 'Digite o modelo...'
  };
}

/**
 * @param {{ deviceService?: any, state?: any, suggestionDebounceMs?: number }} [config]
 */
export function createDevicePanelController(config = {}) {
  const { deviceService = {}, state = {}, suggestionDebounceMs } = config;
  if (!state.selectedBrandId) {
    state.selectedBrandId = null;
  }

  let lastInteractionWasPointer = false;
  let suggestionTimerId = null;

  const win = typeof globalThis.window !== 'undefined' ? globalThis.window : undefined;
  const effectiveDebounceMs =
    typeof suggestionDebounceMs === 'number'
      ? Math.max(0, suggestionDebounceMs)
      : typeof win?.requestAnimationFrame === 'function'
        ? 90
        : 0;

  const supportsDomBubbling = (el) =>
    typeof HTMLElement === 'function' && el instanceof HTMLElement;

  const clearSuggestionTimer = () => {
    if (suggestionTimerId !== null) {
      clearTimeout(suggestionTimerId);
      suggestionTimerId = null;
    }
  };

  function getBrandsList() {
    return typeof deviceService.getSupportedBrands === 'function'
      ? deviceService.getSupportedBrands()
      : [];
  }

  function inferBrandIdFromText(text) {
    const lower = String(text || '').toLowerCase();
    if (/\b(?:samsung|galaxy)\b/.test(lower)) return 'samsung';
    if (/\b(?:apple|iphone|ipad)\b/.test(lower)) return 'apple';
    if (/\b(?:motorola|moto|edge|razr)\b/.test(lower)) return 'motorola';
    if (/\bpoco\b/.test(lower)) return 'poco';
    if (/\b(?:xiaomi|redmi|mi)\b/.test(lower)) return 'xiaomi';
    if (/\brealme\b/.test(lower)) return 'realme';
    if (/\binfinix\b/.test(lower)) return 'infinix';
    return null;
  }

  function clearSuggestions() {
    clearSuggestionTimer();
    const box = document.getElementById('deviceSuggestionsBox');
    const container = document.getElementById('deviceLiveSuggestions');
    if (box) box.classList?.add?.('hidden');
    if (container) clearElement(container);
  }

  function closeSuggestionsOnEscape(ev) {
    if (!ev || ev.key !== 'Escape') return;
    const box = document.getElementById('deviceSuggestionsBox');
    const wasOpen = Boolean(box && !box.classList.contains('hidden'));
    clearSuggestions();
    if (wasOpen && typeof ev.preventDefault === 'function') {
      ev.preventDefault();
    }
    const input = /** @type {HTMLInputElement | null} */ (
      document.getElementById('deviceQueryInput')
    );
    if (input && typeof input.focus === 'function') {
      input.focus();
    }
  }

  function clearResultPanel() {
    state.selectedDevice = null;
    const panel = document.getElementById('deviceResultPanel');
    if (panel) {
      panel.classList.add('hidden');
      clearElement(panel);
    }
  }

  function syncGoogleFallbackLink(rawModel = '', { highlightAsAction = false } = {}) {
    const linkEl = /** @type {HTMLAnchorElement | null} */ (
      document.getElementById('deviceGoogleLink')
    );
    const searchBrand = getBrandSearchName(state.selectedBrandId);
    const url = buildGoogleSearchUrl(searchBrand, rawModel);

    if (!linkEl) return url;

    if (!linkEl.dataset?.guardBound) {
      if (linkEl.dataset) linkEl.dataset.guardBound = 'true';
      linkEl.addEventListener('click', (ev) => {
        if (linkEl.getAttribute('aria-disabled') === 'true' || !linkEl.getAttribute('href')) {
          if (typeof ev?.preventDefault === 'function') ev.preventDefault();
        }
      });
    }

    if (!url) {
      if (typeof linkEl.removeAttribute === 'function') {
        linkEl.removeAttribute('href');
      }
      linkEl.setAttribute('aria-disabled', 'true');
      linkEl.classList.remove('is-secondary-action');
      return null;
    }

    linkEl.setAttribute('href', url);
    linkEl.setAttribute('aria-disabled', 'false');
    linkEl.classList.toggle('is-secondary-action', Boolean(highlightAsAction));
    return url;
  }

  function selectSuggestionChip(btn, container) {
    const model = btn?.dataset?.model || btn?.textContent || '';
    if (!model) return;
    container?.querySelectorAll?.('.chip-btn.is-active')?.forEach((el) => {
      el.classList?.remove?.('is-active');
    });
    btn.classList?.add?.('is-active');
    const input = /** @type {HTMLInputElement | null} */ (
      document.getElementById('deviceQueryInput')
    );
    if (input) {
      input.value = model;
    }
    handleDeviceLookup(model, { brandId: state.selectedBrandId });
  }

  function renderLiveSuggestions(rawInput = '') {
    const box = document.getElementById('deviceSuggestionsBox');
    const container = document.getElementById('deviceLiveSuggestions');
    const titleEl = document.getElementById('deviceSuggestionsTitle');
    if (!box || !container || typeof deviceService.getBrandSuggestions !== 'function') return;

    const brandId = state.selectedBrandId;
    const trimmed = String(rawInput || '').trim();
    if (!brandId || !trimmed) {
      box.classList?.add?.('hidden');
      clearElement(container);
      return;
    }

    const suggestions = deviceService.getBrandSuggestions(brandId, trimmed, 10);
    clearElement(container);

    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      box.classList?.add?.('hidden');
      return;
    }

    if (titleEl) {
      titleEl.textContent = 'Modelos correspondentes:';
    }

    const useDelegation = supportsDomBubbling(container);
    if (useDelegation && container.dataset && !container.dataset.delegatedBound) {
      container.dataset.delegatedBound = 'true';
      container.addEventListener('keydown', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        if (targetEl?.closest?.('.suggestion-chip')) {
          closeSuggestionsOnEscape(ev);
        }
      });
      container.addEventListener('click', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        const chipBtn = /** @type {HTMLElement | null} */ (
          targetEl?.closest?.('.suggestion-chip') || null
        );
        if (!chipBtn) return;
        selectSuggestionChip(chipBtn, container);
      });
    }

    const frag =
      typeof document.createDocumentFragment === 'function'
        ? document.createDocumentFragment()
        : null;
    const targetParent = frag || container;

    suggestions.forEach((item) => {
      const btn = createEl('button', 'chip-btn suggestion-chip', item.model);
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      if (btn.dataset) {
        btn.dataset.model = item.model;
      }

      if (!useDelegation) {
        btn.addEventListener('keydown', closeSuggestionsOnEscape);
        btn.addEventListener('click', () => selectSuggestionChip(btn, container));
      }

      targetParent.appendChild(btn);
    });

    if (frag) {
      container.appendChild(frag);
    }

    box.classList?.remove?.('hidden');
  }

  function selectBrand(brandId, { focusInput = false, preserveInput = false } = {}) {
    const brands = getBrandsList();
    const brand = brands.find((b) => b.id === brandId);
    if (!brand) return;

    deviceService.warmBrand?.(brand.id);
    clearSuggestionTimer();

    const displayLabel = getBrandDisplayLabel(brand);
    const { placeholderText } = getBrandPlaceholderExample(brand);
    state.selectedBrandId = brand.id;

    // Atualiza opções da Etapa 1 (rádios nativos + labels estilizados)
    const brandGrid = document.getElementById('deviceBrandGrid');
    if (brandGrid) {
      brandGrid.querySelectorAll('.brand-option').forEach((cardEl) => {
        const isCurrent = cardEl.getAttribute('data-brand-id') === brand.id;
        cardEl.classList.toggle('is-active', isCurrent);
      });
      brandGrid.querySelectorAll('.brand-radio').forEach((radioEl) => {
        const input = /** @type {HTMLInputElement} */ (radioEl);
        input.checked = input.value === brand.id;
      });
    }

    const brandStatus = document.getElementById('deviceBrandStatus');
    if (brandStatus) {
      brandStatus.textContent = `Marca selecionada: ${displayLabel}. Campo Modelo da ${displayLabel} disponível.`;
    }

    // Revela Passo 2 removendo .hidden (E4, E11)
    const step2 = document.getElementById('deviceModelStep');
    if (step2) {
      step2.classList.remove('hidden');
    }

    const labelEl = document.getElementById('deviceQueryLabel');
    if (labelEl) {
      labelEl.textContent = `Modelo da ${displayLabel}`;
    }

    const inputEl = /** @type {HTMLInputElement | null} */ (
      document.getElementById('deviceQueryInput')
    );
    const searchBtn = /** @type {HTMLButtonElement | null} */ (
      document.getElementById('deviceSearchBtn')
    );

    if (inputEl) {
      inputEl.disabled = false;
      inputEl.placeholder = placeholderText;
      if (!preserveInput) {
        inputEl.value = '';
      }
      if (focusInput && typeof inputEl.focus === 'function') {
        inputEl.focus();
      }
    }

    if (searchBtn) {
      searchBtn.disabled = false;
    }

    // Estado 5 (4.1): Troca de marca limpa a caixa, as opções coerentes, o resultado e o link do Google
    hideDeviceFeedback();
    if (!preserveInput) {
      clearSuggestions();
      clearResultPanel();
      syncGoogleFallbackLink('', { highlightAsAction: false });
    } else {
      const currentVal = inputEl ? inputEl.value : '';
      renderLiveSuggestions(currentVal);
      syncGoogleFallbackLink(currentVal, { highlightAsAction: false });
    }
  }

  function renderBrandCards() {
    const brandGrid = document.getElementById('deviceBrandGrid');
    if (!brandGrid) return;

    clearElement(brandGrid);
    const brands = getBrandsList();
    const useDelegation = supportsDomBubbling(brandGrid);

    const markPointerInteraction = () => {
      lastInteractionWasPointer = true;
    };

    const handleBrandRadioKeyDown = (ev) => {
      if (
        ev.key === 'ArrowLeft' ||
        ev.key === 'ArrowRight' ||
        ev.key === 'ArrowUp' ||
        ev.key === 'ArrowDown' ||
        ev.key === ' ' ||
        ev.key === 'Spacebar'
      ) {
        lastInteractionWasPointer = false;
      }
    };

    const handleBrandRadioClick = (ev) => {
      if (typeof ev.detail === 'number' && ev.detail > 0) {
        lastInteractionWasPointer = true;
      }
    };

    const handleBrandOptionClick = (brandId) => {
      // Caso o usuário clique novamente na marca que já estava selecionada, move o foco para a caixa
      if (state.selectedBrandId === brandId) {
        const inputEl = /** @type {HTMLInputElement | null} */ (
          document.getElementById('deviceQueryInput')
        );
        if (inputEl && typeof inputEl.focus === 'function') {
          inputEl.focus();
        }
      }
    };

    const handleBrandRadioChange = (radioEl) => {
      if (radioEl?.checked) {
        const shouldFocus = lastInteractionWasPointer;
        lastInteractionWasPointer = false;
        selectBrand(radioEl.value, { focusInput: shouldFocus, preserveInput: false });
      }
    };

    if (useDelegation && brandGrid.dataset && !brandGrid.dataset.delegatedBound) {
      brandGrid.dataset.delegatedBound = 'true';
      brandGrid.addEventListener('pointerdown', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        if (targetEl?.closest?.('.brand-option')) markPointerInteraction();
      });
      brandGrid.addEventListener('mousedown', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        if (targetEl?.closest?.('.brand-option')) markPointerInteraction();
      });
      brandGrid.addEventListener(
        'touchstart',
        (ev) => {
          const targetEl = /** @type {Element | null} */ (ev?.target || null);
          if (targetEl?.closest?.('.brand-option')) markPointerInteraction();
        },
        { passive: true }
      );
      brandGrid.addEventListener('keydown', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        if (targetEl?.closest?.('.brand-radio')) {
          handleBrandRadioKeyDown(ev);
        }
      });
      brandGrid.addEventListener('click', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        const radioEl = targetEl?.closest?.('.brand-radio');
        if (radioEl) {
          handleBrandRadioClick(ev);
          return;
        }
        const labelEl = targetEl?.closest?.('.brand-option');
        const brandId = labelEl?.getAttribute?.('data-brand-id');
        if (brandId) {
          handleBrandOptionClick(brandId);
        }
      });
      brandGrid.addEventListener('change', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        const radioEl = /** @type {HTMLInputElement | null} */ (
          targetEl?.closest?.('.brand-radio') || null
        );
        if (radioEl) {
          handleBrandRadioChange(radioEl);
        }
      });
    }

    const frag =
      typeof document.createDocumentFragment === 'function'
        ? document.createDocumentFragment()
        : null;
    const targetParent = frag || brandGrid;

    brands.forEach((brand) => {
      const displayLabel = getBrandDisplayLabel(brand);
      const isSelected = state.selectedBrandId === brand.id;
      const radioId = `device-brand-radio-${brand.id}`;

      const cell = createEl('div', 'brand-cell');
      const radio = /** @type {HTMLInputElement} */ (createEl('input', 'brand-radio sr-only'));
      radio.type = 'radio';
      radio.name = 'deviceBrand';
      radio.id = radioId;
      radio.value = brand.id;
      radio.checked = isSelected;

      const label = createEl('label', 'brand-option');
      label.setAttribute('for', radioId);
      label.setAttribute('data-brand-id', brand.id);
      if (isSelected) {
        label.classList.add('is-active');
      }

      const checkIcon = createEl('span', 'brand-option-check', '✓');
      checkIcon.setAttribute('aria-hidden', 'true');
      const textSpan = createEl('span', 'brand-option-label', displayLabel);

      label.appendChild(checkIcon);
      label.appendChild(textSpan);

      if (!useDelegation) {
        label.addEventListener('pointerdown', markPointerInteraction);
        label.addEventListener('mousedown', markPointerInteraction);
        label.addEventListener('touchstart', markPointerInteraction, { passive: true });
        radio.addEventListener('keydown', handleBrandRadioKeyDown);
        radio.addEventListener('click', handleBrandRadioClick);
        label.addEventListener('click', () => handleBrandOptionClick(brand.id));
        radio.addEventListener('change', () => handleBrandRadioChange(radio));
      }

      cell.appendChild(radio);
      cell.appendChild(label);
      targetParent.appendChild(cell);
    });

    if (frag) {
      brandGrid.appendChild(frag);
    }

    // Vincula listener de digitação em tempo real (com debounce leve no browser) e tecla Escape na Etapa 2
    const inputEl = /** @type {HTMLInputElement | null} */ (
      document.getElementById('deviceQueryInput')
    );
    if (inputEl && !inputEl.dataset.liveBound) {
      inputEl.dataset.liveBound = 'true';
      inputEl.addEventListener('input', () => {
        if (!state.selectedBrandId) {
          const inferred = inferBrandIdFromText(inputEl.value) || 'samsung';
          selectBrand(inferred, { focusInput: false, preserveInput: true });
        }
        syncGoogleFallbackLink(inputEl.value, { highlightAsAction: false });
        clearSuggestionTimer();
        if (effectiveDebounceMs > 0) {
          const snapshotValue = inputEl.value;
          suggestionTimerId = setTimeout(() => {
            suggestionTimerId = null;
            renderLiveSuggestions(snapshotValue);
          }, effectiveDebounceMs);
        } else {
          renderLiveSuggestions(inputEl.value);
        }
      });
      inputEl.addEventListener('keydown', closeSuggestionsOnEscape);
    }

    const suggestionsBox = document.getElementById('deviceSuggestionsBox');
    if (suggestionsBox && suggestionsBox.dataset && !suggestionsBox.dataset.escBound) {
      suggestionsBox.dataset.escBound = 'true';
      suggestionsBox.addEventListener('keydown', closeSuggestionsOnEscape);
    }
    syncGoogleFallbackLink(inputEl ? inputEl.value : '', { highlightAsAction: false });
  }

  async function handleDeviceLookup(rawQuery, options = {}) {
    const seq = ++state.deviceLookupSeq;
    const trimmed = String(rawQuery || '').trim();
    const effectiveBrandId =
      options.brandId || state.selectedBrandId || inferBrandIdFromText(trimmed);

    if (effectiveBrandId && effectiveBrandId !== state.selectedBrandId) {
      selectBrand(effectiveBrandId, { focusInput: false, preserveInput: true });
    }

    const btn = /** @type {HTMLButtonElement | null} */ (
      document.getElementById('deviceSearchBtn')
    );

    if (trimmed) {
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Consultando...';
      }
      syncGoogleFallbackLink(trimmed, { highlightAsAction: false });
      showDeviceFeedback('info', `Consultando especificações de "${trimmed}"...`);
    }

    let lookup;
    try {
      lookup = await deviceService.lookupDevice(rawQuery, {
        brandId: effectiveBrandId
      });
    } catch {
      lookup = {
        status: 'error',
        device: null,
        origin: 'online',
        message: 'Não foi possível consultar agora.'
      };
    }
    if (seq !== state.deviceLookupSeq) return;

    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Consultar';
    }

    if (lookup.status === 'found' && lookup.device) {
      state.selectedDevice = lookup.device;
      hideDeviceFeedback();
      syncGoogleFallbackLink(trimmed, { highlightAsAction: false });
      renderDeviceComparisonPanel(lookup.device, state.lastResult);
      return;
    }

    state.selectedDevice = null;
    const panel = document.getElementById('deviceResultPanel');
    if (panel) panel.classList.add('hidden');

    if (lookup.status === 'empty' || !trimmed) {
      syncGoogleFallbackLink('', { highlightAsAction: false });
      showDeviceFeedback('warning', lookup.message || 'Informe o modelo do aparelho.');
      return;
    }

    syncGoogleFallbackLink(trimmed, { highlightAsAction: true });

    if (lookup.status === 'error') {
      showDeviceFeedback('danger', 'Não foi possível consultar agora.');
      return;
    }

    showDeviceFeedback(
      'warning',
      `Não encontramos “${trimmed}” nas fontes consultadas.`
    );
  }

  return {
    handleDeviceLookup,
    renderBrandCards,
    selectBrand
  };
}
