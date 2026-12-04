/**
 * Módulo de visualização e controle da seção "Capacidade do Celular ou Aparelho Testado".
 * Controla apenas a seleção de marca (Etapa 1), orquestração de busca com cancelamento
 * de race condition e o painel comparativo de resultado (#deviceResultPanel).
 * O diálogo modal de modelo opera de forma desacoplada por contrato injetado.
 */

import { evaluateDeviceComparison } from '../diagnostics/capability-advisor.js';
import { clearElement, createEl } from '../utils/formatters.js';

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
  el.classList?.remove?.('hidden');
}

export function hideDeviceFeedback() {
  const el = document.getElementById('deviceFeedback');
  if (el) el.classList?.add?.('hidden');
  const linkEl = document.getElementById('deviceGoogleLink');
  if (linkEl) linkEl.classList?.remove?.('is-secondary-action');
}

/**
 * @param {import('../types.js').DeviceSpec} device
 * @param {import('../types.js').SpeedTestResult | null} [lastResult]
 * @param {{ onChangeModel?: ((triggerEl: HTMLElement | null) => void) | null }} [options]
 */
export function renderDeviceComparisonPanel(device, lastResult = null, options = {}) {
  const panel = document.getElementById('deviceResultPanel');
  if (!panel || !device) return;

  const comparison = evaluateDeviceComparison(device, lastResult);
  if (!comparison) return;

  clearElement(panel);
  panel.classList?.remove?.('hidden');

  // Cabeçalho do dispositivo com selo de categoria, status de teste e ação de troca de modelo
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

  const changeModelBtn = /** @type {HTMLButtonElement} */ (
    createEl('button', 'btn-secondary device-change-model-btn', 'Alterar modelo')
  );
  changeModelBtn.type = 'button';
  changeModelBtn.id = 'changeDeviceModelBtn';
  if (typeof options?.onChangeModel === 'function') {
    changeModelBtn.addEventListener?.('click', (ev) => {
      ev?.stopPropagation?.();
      options.onChangeModel?.(changeModelBtn);
    });
  }
  badgesWrap.appendChild(changeModelBtn);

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
 * @param {{ deviceService?: any, state?: any, modelDialog?: any }} [config]
 */
export function createDevicePanelController(config = {}) {
  const { deviceService = {}, state = {}, modelDialog = null } = config;
  if (!state.selectedBrandId) {
    state.selectedBrandId = null;
  }

  let lastInteractionWasPointer = false;
  /** @type {AbortController | null} */
  let activeLookupAbortController = null;

  const supportsDomBubbling = (el) =>
    typeof HTMLElement === 'function' && el instanceof HTMLElement;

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

  function buildBrandMeta(brand) {
    const { placeholderText } = getBrandPlaceholderExample(brand);
    return {
      id: brand.id,
      displayLabel: getBrandDisplayLabel(brand),
      placeholderText,
      searchBrand: getBrandSearchName(brand.id)
    };
  }

  function cancelPendingLookup() {
    state.deviceLookupSeq = (state.deviceLookupSeq || 0) + 1;
    if (activeLookupAbortController) {
      activeLookupAbortController.abort();
      activeLookupAbortController = null;
    }
    modelDialog?.setBusy?.(false, '');
  }

  function clearResultPanel() {
    state.selectedDevice = null;
    const panel = document.getElementById('deviceResultPanel');
    if (panel) {
      panel.classList?.add?.('hidden');
      clearElement(panel);
    }
  }

  function openModelDialogForCurrentBrand(triggerEl = null) {
    const brands = getBrandsList();
    const brand =
      brands.find((b) => b.id === state.selectedBrandId) ||
      brands.find((b) => b.id === 'samsung') ||
      brands[0];
    if (!brand) return;
    if (!state.selectedBrandId) {
      state.selectedBrandId = brand.id;
    }
    deviceService.warmBrand?.(brand.id);
    modelDialog?.openForBrand?.(buildBrandMeta(brand), {
      triggerEl,
      preserveInput: true,
      focusInput: true
    });
  }

  function renderResult(device, lastResult = state.lastResult) {
    renderDeviceComparisonPanel(device, lastResult, {
      onChangeModel: (triggerEl) => openModelDialogForCurrentBrand(triggerEl)
    });
  }

  function selectBrand(
    brandId,
    { focusInput = false, preserveInput = false, triggerEl = null, openDialog = focusInput } = {}
  ) {
    const brands = getBrandsList();
    const brand = brands.find((b) => b.id === brandId);
    if (!brand) return;

    deviceService.warmBrand?.(brand.id);

    // Cancela imediatamente qualquer consulta anterior em voo ao trocar de marca (correção P6 race condition)
    if (!preserveInput) {
      cancelPendingLookup();
      clearResultPanel();
    }

    const brandMeta = buildBrandMeta(brand);
    state.selectedBrandId = brand.id;

    // Atualiza opções da Etapa 1 (rádios nativos + labels estilizados)
    const brandGrid = document.getElementById('deviceBrandGrid');
    if (brandGrid) {
      brandGrid.querySelectorAll?.('.brand-option')?.forEach((cardEl) => {
        const isCurrent = cardEl.getAttribute?.('data-brand-id') === brand.id;
        cardEl.classList?.toggle?.('is-active', isCurrent);
      });
      brandGrid.querySelectorAll?.('.brand-radio')?.forEach((radioEl) => {
        const input = /** @type {HTMLInputElement} */ (radioEl);
        input.checked = input.value === brand.id;
      });
    }

    const brandStatus = document.getElementById('deviceBrandStatus');
    if (brandStatus) {
      brandStatus.textContent = `Marca selecionada: ${brandMeta.displayLabel}. Campo Modelo da ${brandMeta.displayLabel} disponível.`;
    }

    if (openDialog) {
      modelDialog?.openForBrand?.(brandMeta, {
        triggerEl,
        preserveInput,
        focusInput
      });
    } else {
      modelDialog?.prepareBrand?.(brandMeta, { preserveInput });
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

    const handleBrandRadioKeyDown = (ev, fallbackRadio = null) => {
      if (
        ev.key === 'ArrowLeft' ||
        ev.key === 'ArrowRight' ||
        ev.key === 'ArrowUp' ||
        ev.key === 'ArrowDown' ||
        ev.key === ' ' ||
        ev.key === 'Spacebar'
      ) {
        lastInteractionWasPointer = false;
        return;
      }
      if (ev.key === 'Enter') {
        ev.preventDefault?.();
        const targetEl = /** @type {HTMLInputElement | null} */ (
          ev?.target?.closest?.('.brand-radio') || fallbackRadio || null
        );
        const brandId = targetEl?.value || state.selectedBrandId;
        if (brandId) {
          selectBrand(brandId, {
            focusInput: true,
            openDialog: true,
            preserveInput: state.selectedBrandId === brandId,
            triggerEl: targetEl
          });
        }
      }
    };

    const handleBrandRadioClick = (ev) => {
      if (typeof ev.detail === 'number' && ev.detail > 0) {
        lastInteractionWasPointer = true;
      }
    };

    const handleBrandOptionClick = (brandId, triggerEl = null) => {
      // Ao tocar novamente na marca já selecionada, reabre a folha modal preservando o texto
      if (state.selectedBrandId === brandId) {
        openModelDialogForCurrentBrand(triggerEl);
      }
    };

    const handleBrandRadioChange = (radioEl) => {
      if (radioEl?.checked) {
        const shouldFocus = lastInteractionWasPointer;
        lastInteractionWasPointer = false;
        selectBrand(radioEl.value, {
          focusInput: shouldFocus,
          openDialog: shouldFocus,
          preserveInput: false,
          triggerEl: radioEl
        });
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
        const radioEl = /** @type {HTMLInputElement | null} */ (
          targetEl?.closest?.('.brand-radio') || null
        );
        if (radioEl) {
          handleBrandRadioKeyDown(ev, radioEl);
        }
      });
      brandGrid.addEventListener('click', (ev) => {
        // Impede que o listener global de clique externo feche o diálogo ao clicar em uma marca
        ev?.stopPropagation?.();
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        const radioEl = /** @type {HTMLInputElement | null} */ (
          targetEl?.closest?.('.brand-radio') || null
        );
        if (radioEl) {
          handleBrandRadioClick(ev);
          return;
        }
        const labelEl = /** @type {HTMLElement | null} */ (
          targetEl?.closest?.('.brand-option') || null
        );
        const brandId = labelEl?.getAttribute?.('data-brand-id');
        if (brandId) {
          const associatedRadio = /** @type {HTMLElement | null} */ (
            brandGrid.querySelector?.(`#device-brand-radio-${brandId}`) || labelEl
          );
          handleBrandOptionClick(brandId, associatedRadio);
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
        label.classList?.add?.('is-active');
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
        radio.addEventListener('keydown', (ev) => handleBrandRadioKeyDown(ev, radio));
        radio.addEventListener('click', (ev) => {
          ev?.stopPropagation?.();
          handleBrandRadioClick(ev);
        });
        label.addEventListener('click', (ev) => {
          ev?.stopPropagation?.();
          handleBrandOptionClick(brand.id, radio);
        });
        radio.addEventListener('change', () => handleBrandRadioChange(radio));
      }

      cell.appendChild(radio);
      cell.appendChild(label);
      targetParent.appendChild(cell);
    });

    if (frag) {
      brandGrid.appendChild(frag);
    }
  }

  async function handleDeviceLookup(rawQuery, options = {}) {
    if (activeLookupAbortController) {
      activeLookupAbortController.abort();
      activeLookupAbortController = null;
    }

    const abortController =
      typeof AbortController === 'function' ? new AbortController() : null;
    activeLookupAbortController = abortController;
    const seq = ++state.deviceLookupSeq;

    const trimmed = String(rawQuery || '').trim();
    const effectiveBrandId =
      options.brandId || state.selectedBrandId || inferBrandIdFromText(trimmed) || 'samsung';

    if (effectiveBrandId && effectiveBrandId !== state.selectedBrandId) {
      selectBrand(effectiveBrandId, {
        focusInput: false,
        preserveInput: true,
        openDialog: false
      });
    }

    if (trimmed) {
      modelDialog?.setBusy?.(true, trimmed);
    }

    let lookup;
    try {
      lookup = await deviceService.lookupDevice(rawQuery, {
        brandId: effectiveBrandId,
        signal: abortController?.signal || null
      });
    } catch (err) {
      if (
        (err && typeof err === 'object' && err.name === 'AbortError') ||
        abortController?.signal?.aborted ||
        seq !== state.deviceLookupSeq
      ) {
        return { status: 'aborted', device: null, origin: 'aborted', message: null };
      }
      lookup = {
        status: 'error',
        device: null,
        origin: 'online',
        message: 'Não foi possível consultar agora.'
      };
    } finally {
      if (activeLookupAbortController === abortController) {
        activeLookupAbortController = null;
      }
    }

    if (abortController?.signal?.aborted || seq !== state.deviceLookupSeq) {
      return { status: 'aborted', device: null, origin: 'aborted', message: null };
    }

    if (lookup.status === 'found' && lookup.device) {
      const wasDialogOpen = Boolean(modelDialog?.isOpen?.());
      state.selectedDevice = lookup.device;
      modelDialog?.applyLookupOutcome?.(lookup, trimmed);
      renderResult(lookup.device, state.lastResult);

      if (wasDialogOpen) {
        const changeBtn = document.getElementById('changeDeviceModelBtn');
        if (changeBtn && typeof changeBtn.focus === 'function') {
          try {
            changeBtn.focus({ preventScroll: true });
          } catch {
            changeBtn.focus();
          }
        }
      }
      return lookup;
    }

    clearResultPanel();
    modelDialog?.applyLookupOutcome?.(lookup, trimmed);
    return lookup;
  }

  return {
    handleDeviceLookup,
    renderBrandCards,
    selectBrand,
    renderResult,
    cancelPendingLookup
  };
}
