# Arquitetura do TestAi (`testai-speedtest`)

Guia vivo para consulta rápida de módulos, contratos DOM, invariantes de design/telemetria e comandos de verificação.

---

## 1. Estrutura de Diretórios

```text
TestAi/
├─ docs/
│  └─ ARCHITECTURE.md               # Este mapa arquitetural
├─ tsconfig.json                    # Verificação estática JSDoc (checkJs: true) sobre src/
├─ scripts/
│  └─ benchmark-profiles.mjs        # Simulador offline de perfis de medição (TestAi Lab)
├─ src/
│  ├─ config/
│  │  └─ speedtest.config.js        # Perfis TEST_PROFILES (light/standard/multigig/stability) e thresholds
│  ├─ diagnostics/
│  │  ├─ capability-advisor.js      # Cards de uso, estabilidade simples, tier Básico/Médio/Alto, bandas Wi-Fi
│  │  ├─ connection-diagnostics.js  # Motor multidimensional (bufferbloat, upload local, inconclusivo etc.)
│  │  └─ gaming-analyzer.js         # Análise gaming com pilares e tone dinâmico por gênero
│  ├─ lab/
│  │  └─ profiles.js                # Perfis candidatos isolados para lab.html
│  ├─ services/
│  │  ├─ client-network.service.js  # IP de sessão, /meta On-Net, speed.cloudflare.com/meta e modos de privacidade
│  │  ├─ device-specs.service.js    # Catálogo sob demanda por marca, warmup ocioso, AbortSignal, Wikipedia + Google Play
│  │  ├─ history.service.js         # Camada de insights recentes comparativos em RAM
│  │  ├─ looking-glass.service.js   # Cliente TCP Looking Glass (/api/looking-glass)
│  │  ├─ pwa.js                     # Registro de Service Worker e prompt de instalação
│  │  ├─ runtime-config.js          # Detecção On-Net vs Off-Net a partir de /config.json
│  │  ├─ server-registry.service.js # Descoberta multi-servidor, Geo/RTT e validação Anti-SSRF de hosts customizados
│  │  ├─ share-card.js              # Card Canvas PNG 1080x1080 e resumo em texto
│  │  ├─ speedtest.service.js       # Motor multi-stream resiliente (/api/* On-Net ou Cloudflare Edge)
│  │  └─ usage-verdict.js           # Selos práticos de uso (FPS, Videochamadas, Streaming 4K)
│  ├─ storage/
│  │  ├─ history.storage.js         # Schema v2 unificado, comparação, JSON/CSV (ponto técnico) e laudo .TXT
│  │  └─ preferences.storage.js     # Persistência segura de plano contratado e preferências funcionais
│  ├─ styles/
│  │  ├─ main.css                   # Manifesto ordenado (@import — 8 folhas)
│  │  ├─ tokens.css                 # Variáveis CSS :root (único local com hex/#, rgba() e família --tint-*)
│  │  ├─ base.css                   # Reset, layout shell, topbar unificada 44px e bloqueio body.is-sheet-open
│  │  ├─ controls.css               # Control bar, barra única de status, botões, folhas modais e banners
│  │  ├─ simple-mode.css            # Hero, gauge SVG, stats simples, acordeões com content-visibility e modo ?embed=1
│  │  ├─ device-panel.css           # Seleção de marca, diálogo de modelo, botão Alterar modelo e comparativo Wi-Fi
│  │  ├─ advanced-mode.css          # Telemetria NOC, charts, abas, diagnóstico, tabela técnica e histórico
│  │  ├─ states-tooltips.css        # Skeletons (.is-empty), transições de folha reduzidas e tooltips [data-tip]
│  │  └─ responsive.css             # Breakpoints mobile/desktop (640px..1440px) e prefers-reduced-motion
│  ├─ ui/
│  │  ├─ sheet.js                   # Folha de foco única modal (focus trap, deferFocusOnOpen, scroll lock, voltar, Esc)
│  │  ├─ device-model-dialog.js     # Diálogo focado de modelo desacoplado sobre sheet.js (VisualViewport, Esc 2 níveis)
│  │  ├─ device-panel.js            # Grade de marcas, cancelamento de race via AbortController e painel de resultado
│  │  ├─ route-server-view.js       # Seletor de servidor, identidade IP e detalhes da conexão sobre sheet.js
│  │  ├─ telemetry-view.js          # Estado ao vivo, gauge SVG, marcador condicional, banners e progress bar
│  │  ├─ simple-view.js             # Veredito humanizado e grid "Ver mais usos"
│  │  ├─ insights-view.js           # Selos práticos de uso e histórico recente em RAM
│  │  ├─ looking-glass-view.js      # Painel Rota / Jogos (Looking Glass TCP)
│  │  ├─ diagnostics-view.js        # Diagnóstico, Gaming e tabela de Telemetria Técnica (pt-BR)
│  │  ├─ history-view.js            # Tabela de histórico local e comparação lado a lado (pt-BR)
│  │  └─ icons.js                   # Ícones SVG inline via createElementNS (zero fonte externa)
│  ├─ components/
│  │  ├─ charts.js                  # 3 gráficos Canvas HD lendo tokens CSS (--series-down / --series-up / --ok)
│  │  └─ thermometer.js             # Componente legado (oculto via .thermometer-box)
│  ├─ utils/
│  │  ├─ formatters.js              # Estatísticas, computeMeanMbps, computePeakMbps, resolvePrimaryAndPeakSpeed
│  │  └─ validators.js              # METRIC_STATUS e sanitização numérica
│  ├─ types.js                      # Contratos @typedef JSDoc centrais (SpeedTestResult, DiagnosisResult etc.)
│  ├─ main.js                       # Orquestrador principal e initApp() idempotente
│  └─ lab.js                        # Controlador isolado da bancada lab.html
├─ tests/
│  ├─ helpers.js                    # Mocks de DOM/localStorage e fixtures
│  ├─ testai.test.js                # Smoke tests dos contratos de exportação pública dos módulos
│  ├─ diagnostics.test.js           # Regras de diagnóstico, upload local, gaming e cards práticos
│  ├─ device-specs.test.js          # Catálogo por marca, debounce, desacoplamento S5, cancelamento AbortSignal e lookup
│  ├─ sheet.test.js                 # Contratos da folha única (focus trap, voltar, Esc 2 níveis, deferFocusOnOpen)
│  ├─ simple-hierarchy.test.js      # Hierarquia em 3 níveis e contratos dos 4 <details>
│  ├─ server-selector-ip.test.js    # Descoberta de servidores, Anti-SSRF e modos de privacidade de IP
│  ├─ speedtest-storage.test.js     # Perfis, mediana 0.5, média/pico, formatadores e histórico
│  ├─ ui-integrity.test.js          # Contratos HTML, CSS modular, tokens e inicialização de main.js
│  ├─ ux-clarity-icons.test.js      # Vírgula pt-BR vs CSV/JSON, marcador SVG ocioso e clareza visual
│  └─ ux-motion-postel.test.js      # Animações NOC, prefers-reduced-motion, staging focus e Postel's law
├─ index.html                       # Aplicação principal (Modo Simples + Modo Avançado)
├─ lab.html                         # Bancada isolada TestAi Lab (dev)
├─ vercel.json                      # Configuração de build estático e cabeçalhos HTTP de segurança
└─ vite.config.js                   # Configuração de build estático Vite (`base: './'`)
```

---

## 2. Onde Alterar Cada Coisa

| Necessidade | Arquivo(s) principal(is) |
| --- | --- |
| Cores, espaçamentos e fontes | [`src/styles/tokens.css`](../src/styles/tokens.css) |
| Hero, gauge SVG e "O que posso fazer?" | [`src/styles/simple-mode.css`](../src/styles/simple-mode.css), [`src/ui/simple-view.js`](../src/ui/simple-view.js) |
| Painel de smartphones e bandas Wi-Fi | [`src/styles/device-panel.css`](../src/styles/device-panel.css), [`src/ui/device-panel.js`](../src/ui/device-panel.js), [`src/ui/device-model-dialog.js`](../src/ui/device-model-dialog.js) |
| Folha de foco única modal e barra de rota/IP | [`src/ui/sheet.js`](../src/ui/sheet.js), [`src/ui/route-server-view.js`](../src/ui/route-server-view.js), [`src/styles/controls.css`](../src/styles/controls.css) |
| Classificação Básico/Médio/Alto e médias Wi-Fi | [`src/diagnostics/capability-advisor.js`](../src/diagnostics/capability-advisor.js) |
| Regras de diagnóstico e upload local | [`src/diagnostics/connection-diagnostics.js`](../src/diagnostics/connection-diagnostics.js) |
| Gráficos Canvas (cores, eixos, legendas) | [`src/components/charts.js`](../src/components/charts.js) |
| Perfis e blocos de medição Cloudflare | [`src/config/speedtest.config.js`](../src/config/speedtest.config.js) |
| Catálogo sob demanda, debounce e lookup Wikipedia/Google Play | [`src/services/device-specs.service.js`](../src/services/device-specs.service.js) |

---

## 3. Contratos Críticos de DOM (Não Quebrar)

- **Botões, barra única e folhas modais:** `#startBtnSimple`, `#startBtnAdv`, `#modeSimpleBtn`, `#modeAdvancedBtn`, `#routeStatusBar`, `#connectionDetailsTrigger`, `#serverSelectorPopover`, `#ipIdentityPopover`, `#connectionDetailsPopover`, `#deviceModelSheet`, `#routePopoverBackdrop`, `#profileSelect`, `#contextToggleBtn`, `#contextDrawer`, `#linkTypeSelect`, `#contractedInput`.
- **Modo Simples:** `#simpleSpeedStage` (`--pct` e `data-gauge-tone`), `#simpleCurrentSpeed`, `#simpleSpeedUnit`, `#simpleGaugeTargetMarker`, `#simpleUploadVal`, `#simpleUploadAvg`, `#simplePingVal`, `#simpleStabilityVal`, `#simpleStabilitySub`, `#simpleVerdictCard`, `#capabilitiesGrid`.
- **Modo Avançado:** `#currentSpeed`, `#advSpeedUnit`, `#avgSpeed` (`PICO OBSERVADO`), `#avgBreakdown`, `#uploadValue`, `#uploadPeakMeta`, `#pingValue`, `#jitterValue`, `#downloadLatencyValue`, `#uploadLatencyValue`, `#loadedJitterValue`, `#throughputChart`, `#latencyChart`, `#historyChart`, `#diagnosticCard`, `#gamingCard`, `#techMetricsBody`, `#historyTableBody`.
- **Dispositivos:** `#deviceLookupDisclosure`, `#deviceBrandStep`, `#deviceBrandGrid`, `#deviceModelStep`, `#deviceSearchForm`, `#deviceQueryInput`, `#deviceSearchBtn`, `#deviceFeedback`, `#deviceGoogleLink`, `#deviceLiveSuggestions`, `#deviceResultPanel`, `#changeDeviceModelBtn`.

---

## 4. Invariantes do Sistema

1. **Média principal / Pico secundário nos cards:** cards e destaques visuais exibem a métrica canônica (`resolvePrimaryAndPeakSpeed`) como principal e o pico pontual como secundário; exportações JSON/CSV/TXT preservam ponto decimal padrão, enquanto a interface visual dos Modos Simples e Avançado adota vírgula decimal `pt-BR`.
2. **Tokens CSS e Contraste WCAG 2.2 AA:**
   - Hexadecimais e `rgba()` residem **exclusivamente** em `src/styles/tokens.css` (incluindo a família `--tint-*`; `--text-3` nunca é usado sobre `--tint-bg*`).
   - `--brand` (`#00E5FF`) só aparece no logo (`.topbar h1 span`), botão primário (`.btn-primary`) e anel `:focus-visible`.
   - Apenas o arco do gauge (`.simple-gauge-arc`) possui glow.
   - Fontes nunca menores que `13px` (`0.8125rem`).
3. **Folha de foco única e desacoplamento de dispositivos:**
   - Todas as sub-telas modais (`#connectionDetailsPopover`, `#serverSelectorPopover`, `#ipIdentityPopover`, `#deviceModelSheet`) operam sobre [`src/ui/sheet.js`](../src/ui/sheet.js) com no máximo uma folha aberta por vez, backdrop único, `body.is-sheet-open` e armadilha `Tab`/`Shift+Tab`.
   - [`src/ui/device-model-dialog.js`](../src/ui/device-model-dialog.js) e [`src/ui/device-panel.js`](../src/ui/device-panel.js) são mutuamente desacoplados, com cancelamento de *race condition* via `AbortSignal` + `deviceLookupSeq` e catálogo construído sob demanda por marca com pré-aquecimento ocioso em [`src/services/device-specs.service.js`](../src/services/device-specs.service.js).
4. **Sem culpar provedor automaticamente no upload:** falhas parciais e upload baixo isolado informam primeiro possível limitação no envio deste dispositivo/rede local para a internet.
5. **Segurança e arquitetura estática:** aplicação segura sem `innerHTML` (toda renderização usa `textContent` / `createEl` / `createElementNS`), cabeçalhos CSP/HSTS/anti-framing em `vercel.json` e suporte opcional ao micro-servidor On-Net em `server/`.

---

## 5. Comandos de Validação

```bash
npm test                               # Executa todas as suítes em tests/*.test.js
npm run typecheck                      # Valida contratos e tipos JSDoc via tsc (checkJs: true)
npm run build                          # Build de produção Vite (resolução de CSS e bundle ES)
node scripts/benchmark-profiles.mjs    # Benchmark determinístico offline dos perfis (TestAi Lab)
```
