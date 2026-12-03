/**
 * Repositório seguro de preferências funcionais do usuário no navegador.
 * Armazena exclusivamente o valor numérico validado do plano contratado (`testai_contracted_mbps`),
 * sem persistir resultados de testes, IPs, diagnósticos ou metadados de rede.
 */

export const CONTRACTED_PLAN_STORAGE_KEY = 'testai_contracted_mbps';

/**
 * Resolve o objeto Storage disponível (ou o mock injetado em testes).
 *
 * @param {Storage | null} [storage]
 * @returns {Storage | null}
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== 'undefined' && window?.localStorage) {
      return window.localStorage;
    }
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Valida e normaliza o valor numérico do plano contratado em Mbps.
 * Aceita apenas números finitos > 0 e <= 100000 (ou strings numéricas válidas).
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseContractedMbpsValue(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object' || typeof raw === 'boolean') return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0 || num > 100000) return null;
    return num;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 100000) return null;
  return num;
}

/**
 * Lê a velocidade contratada salva em `localStorage`, retornando null se ausente ou adulterada.
 *
 * @param {Storage | null} [storage]
 * @returns {number | null}
 */
export function loadContractedPlanMbps(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') return null;
  try {
    return parseContractedMbpsValue(store.getItem(CONTRACTED_PLAN_STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * Persiste apenas o valor numérico validado do plano contratado em `testai_contracted_mbps`,
 * ou remove essa chave quando o campo é limpo ou inválido.
 *
 * @param {unknown} rawValue
 * @param {Storage | null} [storage]
 * @returns {number | null}
 */
export function saveContractedPlanMbps(rawValue, storage) {
  const parsed = parseContractedMbpsValue(rawValue);
  const store = resolveStorage(storage);
  if (!store) return parsed;
  try {
    if (parsed === null) {
      if (typeof store.removeItem === 'function') {
        store.removeItem(CONTRACTED_PLAN_STORAGE_KEY);
      }
    } else if (typeof store.setItem === 'function') {
      store.setItem(CONTRACTED_PLAN_STORAGE_KEY, String(parsed));
    }
  } catch {
    // Armazenamento pode estar indisponível em modo privado/embed
  }
  return parsed;
}
