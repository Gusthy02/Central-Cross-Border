/**
 * CONTROLADOR WEB APP, CACHE COMPRIMIDO (GZIP) E MONTAGEM DE PAYLOAD
 * Depende de: Config.gs, QueriesPainel.gs, BigQueryClient.gs e LogsBQ.gs
 */

// =========================================================================
// 1. CONSTANTES DE CONFIGURAÇÃO E ENTRADA WEB APP
// =========================================================================
const MS_PER_DAY = 86400000;
const DEFAULT_WINDOW_DAYS = 30;
const PRESET_WARM_DAYS = [7, 15, 30, 90];
const LONG_RANGE_WARM_DAYS = [180, 365];

const CACHE_CONFIG = Object.freeze({
  VERSION: 'CBT_V5',
  CHUNK_CHARS: 85000,
  MAX_CHUNKS: 35,
  TTL_SECONDS: 21600
});

const GRANULARITY_THRESHOLDS = Object.freeze({
  MONTH_DAYS: 150,
  WEEK_DAYS: 45
})

function doGet(e) {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Painel de Performance — ' + GROUP_DISPLAY_NAME)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Hidrata os dados de 30D direto no HTML quando já estão em cache.
 * Em cache frio retorna 'null' para exibir o skeleton imediatamente no iframe
 * enquanto o frontend dispara loadData() de forma assíncrona.
 */
function getInitialDashboardJson() {
  return 'null';
}

function serializeForInlineScript_(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// =========================================================================
// 2. HELPERS DE DATA, PERÍODO E GRANULARIDADE
// =========================================================================
function getTodayIsoBr_() {
  return Utilities.formatDate(new Date(), PANEL_TIMEZONE, 'yyyy-MM-dd');
}

function shiftIsoDate_(isoDate, deltaDays) {
  const noonMs = new Date(isoDate + 'T12:00:00Z').getTime();
  return new Date(noonMs + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

function isValidIsoDate_(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function resolveDateRange_(startDate, endDate) {
  const todayBr = getTodayIsoBr_();
  const defaultStartBr = shiftIsoDate_(todayBr, -DEFAULT_WINDOW_DAYS);

  let finalStart = isValidIsoDate_(startDate) ? startDate : defaultStartBr;
  let finalEnd = isValidIsoDate_(endDate) ? endDate : todayBr;

  if (finalStart > finalEnd) {
    const tmp = finalStart;
    finalStart = finalEnd;
    finalEnd = tmp;
  }

  const startMs = new Date(finalStart + 'T12:00:00Z').getTime();
  const endMs = new Date(finalEnd + 'T12:00:00Z').getTime();
  const diffDays = Math.max(0, Math.round((endMs - startMs) / MS_PER_DAY));
  const inclusiveDays = diffDays + 1;

  const prevEndDate = shiftIsoDate_(finalStart, -1);
  const prevStartDate = shiftIsoDate_(prevEndDate, -diffDays);

  let granularity = 'DAY';
  if (diffDays > GRANULARITY_THRESHOLDS.MONTH_DAYS) {
    granularity = 'MONTH';
  } else if (diffDays > GRANULARITY_THRESHOLDS.WEEK_DAYS) {
    granularity = 'WEEK';
  }

  return {
    todayBr,
    startDate: finalStart,
    endDate: finalEnd,
    prevStartDate,
    prevEndDate,
    inclusiveDays,
    granularity
  };
}

// =========================================================================
// 3. CACHE COMPRIMIDO EM MEMÓRIA (GZIP + BASE64 + CHUNKING)
// =========================================================================
function hashShortMd5_(text) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8);
  return digest
    .map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2))
    .join('')
    .slice(0, 12);
}

function buildCacheKey_(startDate, endDate, granularity) {
  const sellersSignature = ALLOWED_SELLERS.slice().sort().join(',');
  const scopeHash = hashShortMd5_(sellersSignature);
  return `${CACHE_CONFIG.VERSION}_${granularity}_${startDate}_${endDate}_${scopeHash}`;
}

function readRawGzipBase64Cache_(cacheKey) {
  try {
    const cache = CacheService.getScriptCache();
    const metaRaw = cache.get(cacheKey + '_META');
    if (!metaRaw) return null;

    const meta = JSON.parse(metaRaw);
    if (!meta || !meta.chunks || meta.chunks < 1) return null;

    const keys = [];
    for (let i = 0; i < meta.chunks; i++) {
      keys.push(`${cacheKey}_C${i}`);
    }

    const chunkMap = cache.getAll(keys);
    let b64 = '';
    for (let i = 0; i < meta.chunks; i++) {
      const part = chunkMap[keys[i]];
      if (!part) return null;
      b64 += part;
    }
    return b64 || null;
  } catch (e) {
    return null;
  }
}

function readCompressedCache_(cacheKey) {
  try {
    const b64 = readRawGzipBase64Cache_(cacheKey);
    if (!b64) return null;
    const bytes = Utilities.base64Decode(b64);
    const unzipped = Utilities.ungzip(Utilities.newBlob(bytes, 'application/x-gzip'));
    return JSON.parse(unzipped.getDataAsString('UTF-8'));
  } catch (e) {
    return null;
  }
}

function writeCompressedCache_(cacheKey, payloadObj) {
  try {
    const jsonStr = JSON.stringify(payloadObj);
    const kb = (jsonStr.length / 1024).toFixed(0);
    const gzBlob = Utilities.gzip(Utilities.newBlob(jsonStr, 'application/json', 'payload.json'));
    const b64 = Utilities.base64Encode(gzBlob.getBytes());
    const chunksCount = Math.ceil(b64.length / CACHE_CONFIG.CHUNK_CHARS);

    if (chunksCount > CACHE_CONFIG.MAX_CHUNKS) {
      Logger.log(`[CACHE AVISO] ${cacheKey} | JSON: ${kb} KB | Excedeu chunks (${chunksCount}/${CACHE_CONFIG.MAX_CHUNKS}).`);
      return;
    }

    const putMap = {};
    for (let i = 0; i < chunksCount; i++) {
      const offset = i * CACHE_CONFIG.CHUNK_CHARS;
      putMap[`${cacheKey}_C${i}`] = b64.slice(offset, offset + CACHE_CONFIG.CHUNK_CHARS);
    }
    putMap[cacheKey + '_META'] = JSON.stringify({ chunks: chunksCount });

    CacheService.getScriptCache().putAll(putMap, CACHE_CONFIG.TTL_SECONDS);
    Logger.log(`[CACHE OK] ${cacheKey} | JSON: ${kb} KB | GZIP: ${chunksCount}/${CACHE_CONFIG.MAX_CHUNKS} chunks`);
    return b64;
  } catch (e) {
    Logger.log('Aviso cache: ' + e.message);
    return null;
  }
}

// =========================================================================
// 4. CONSTRUTORES DE PARÂMETROS, PAYLOAD E MAPEAMENTO DE SLICES BQ
// =========================================================================
function buildQueryParams_(range) {
  return [
    {
      name: 'seller_ids',
      parameterType: { type: 'ARRAY', arrayType: { type: 'STRING' } },
      parameterValue: { arrayValues: ALLOWED_SELLERS.map(id => ({ value: String(id) })) }
    },
    { name: 'start_date', parameterType: { type: 'DATE' }, parameterValue: { value: range.startDate } },
    { name: 'end_date', parameterType: { type: 'DATE' }, parameterValue: { value: range.endDate } },
    { name: 'prev_start_date', parameterType: { type: 'DATE' }, parameterValue: { value: range.prevStartDate } },
    { name: 'prev_end_date', parameterType: { type: 'DATE' }, parameterValue: { value: range.prevEndDate } },
    { name: 'granularity', parameterType: { type: 'STRING' }, parameterValue: { value: range.granularity } }
  ];
}

function createEmptyPayload_(range) {
  return {
    groupName: GROUP_DISPLAY_NAME,
    availableSellers: [],
    lastBatchUpdate: null,
    todayDate: range.todayBr,
    isEndDateToday: (range.endDate === range.todayBr),
    startDate: range.startDate,
    endDate: range.endDate,
    prevStartDate: range.prevStartDate,
    prevEndDate: range.prevEndDate,
    comparisonDays: range.inclusiveDays,
    prevCoveredDays: 0,
    prevAvailable: false,
    granularity: range.granularity,
    ordersCube: [],
    ordersProcCube: [],
    prevOrdersCube: [],
    prevOrdersProcCube: [],
    salesCatCube: [],
    topSoldSkus: [],
    trafficCube: [],
    prevTrafficCube: [],
    slaCube: [],
    prevSlaCube: [],
    cancelCube: [],
    prevCancelCube: [],
    cancelSkus: [],
    promoCube: [],
    prevPromoCube: [],
    promoSkus: [],
    promoAdhesion: [],
    catalogCategories: [],
    ruptureAlerts: [],
    forecastDailyCube: [],
    profitFxCube: [],
    prevProfitFxCube: [],
    targetPmtCube: []
  };
}

function buildOrderTuple_(r) {
  const macroCh = r.dim_3 || 'Outros';
  const subCh = r.seller_name || macroCh;
  return [
    r.ref_date, r.seller_id, r.dim_1 || 'Em Processamento', r.dim_2 || 'N/D', macroCh,
    r.i1 || 0, r.i2 || 0, r.f1 || 0, r.f2 || 0, r.f3 || 0,
    r.i3 || 0, r.i4 || 0, r.i5 || 0, r.i6 || 0, r.i7 || 0, subCh
  ];
}

function buildTrafficTuple_(r) {
  return [
    r.ref_date, r.seller_id, r.dim_1 || 'Direto / App', r.dim_2 || 'outros', r.i1 || 0, r.i2 || 0
  ];
}

function buildSlaTuple_(r) {
  return [
    r.ref_date, r.seller_id, r.dim_1 || 'N/D', r.dim_2 || '8. Em Aberto: No Prazo',
    r.i1 || 0, r.i2 || 0, r.i3 || 0, r.i4 || 0, r.i5 || 0, r.i6 || 0, r.i7 || 0, r.i8 || 0,
    r.f1 || 0, r.f2 || 0, r.f3 || 0, r.f4 || 0
  ];
}

function buildCancelTuple_(r) {
  return [
    r.ref_date, r.seller_id, r.dim_1 || '1. Pré-Postagem (Expedição)',
    r.dim_2 || 'N/D', r.dim_3 || 'Motivo Não Informado', r.seller_name || 'Sem Categoria',
    r.i1 || 0, r.i2 || 0, r.f1 || 0
  ];
}

function buildPromoTuple_(r) {
  const parts = String(r.dim_3 || 'N/D||Outros||Ativo').split('||');
  return [
    r.ref_date, r.seller_id, r.dim_1 || 'Campanha (% OFF)', r.dim_2 || 'Campanha Sem Nome',
    r.seller_name || 'Sem Categoria', parts[0] || 'N/D', parts[1] || 'Outros', parts[2] || 'Ativo',
    r.i1 || 0, r.i2 || 0, r.f1 || 0, r.f2 || 0, r.f3 || 0, r.f4 || 0
  ];
}

function buildProfitFxTuple_(r) {
  return [
    r.ref_date,
    r.seller_id,
    r.dim_1 || 'Ativo',
    r.dim_2 || 'N/D',
    r.seller_name || 'Outros',
    r.dim_3 || 'BRL',
    r.i1 || 0,
    r.i2 || 0,
    r.f1 || 0,
    r.f2 || 0,
    r.f3 || 0,
    Number(((r.i5 || 0) / 100).toFixed(2)),
    r.f4 || 0,
    Number(((r.i4 || 0) / 100).toFixed(2)),
    Number(((r.i3 || 0) / 100).toFixed(2))
  ];
}

const SLICE_HANDLERS_ = Object.freeze({
  META: (r, payload, sellerNamesMap) => {
    if (r.seller_id && r.seller_name) sellerNamesMap[r.seller_id] = r.seller_name;
    if (!payload.lastBatchUpdate && r.dim_1) payload.lastBatchUpdate = r.dim_1;
  },
  PREV_META: (r, payload) => {
    payload.prevCoveredDays = r.i1 || 0;
  },
  ORDERS_CUBE: (r, payload) => payload.ordersCube.push(buildOrderTuple_(r)),
  ORDERS_PROC_CUBE: (r, payload) => payload.ordersProcCube.push(buildOrderTuple_(r)),
  PREV_ORDERS_CUBE: (r, payload) => payload.prevOrdersCube.push(buildOrderTuple_(r)),
  PREV_ORDERS_PROC_CUBE: (r, payload) => payload.prevOrdersProcCube.push(buildOrderTuple_(r)),

  SALES_CAT_CUBE: (r, payload) => {
    payload.salesCatCube.push([
      r.ref_date, r.seller_id, r.seller_name || 'Sem Categoria',
      r.dim_1 || 'Outros', r.dim_2 || r.dim_1 || 'Outros', r.dim_3 || 'N/D',
      r.i1 || 0, r.i2 || 0, r.f1 || 0, r.f2 || 0
    ]);
  },
  SALES_SKU: (r, payload) => {
    payload.topSoldSkus.push({
      seller_id: r.seller_id,
      sales_channel: r.ref_date || 'Outros',
      category_name: r.seller_name || 'Sem Categoria',
      sku: r.dim_1 || 'sem-sku',
      product_title: r.dim_2 || 'Produto sem título',
      sub_channel: r.dim_3 || r.ref_date || 'Outros',
      orders: r.i1 || 0,
      units: r.i2 || 0,
      gmv_item: r.f1 || 0,
      valor_venda: r.f2 || 0
    });
  },

  TRAFFIC_CUBE: (r, payload) => payload.trafficCube.push(buildTrafficTuple_(r)),
  PREV_TRAFFIC_CUBE: (r, payload) => payload.prevTrafficCube.push(buildTrafficTuple_(r)),

  SLA_CUBE: (r, payload) => payload.slaCube.push(buildSlaTuple_(r)),
  PREV_SLA_CUBE: (r, payload) => payload.prevSlaCube.push(buildSlaTuple_(r)),

  CANCEL_CUBE: (r, payload) => payload.cancelCube.push(buildCancelTuple_(r)),
  PREV_CANCEL_CUBE: (r, payload) => payload.prevCancelCube.push(buildCancelTuple_(r)),
  CANCEL_SKU: (r, payload) => {
    payload.cancelSkus.push({
      seller_id: r.seller_id,
      cancel_stage: r.ref_date || '1. Pré-Postagem (Expedição)',
      category_name: r.seller_name || 'Sem Categoria',
      sku: r.dim_1 || 'sem-sku',
      product_title: r.dim_2 || 'Produto sem título',
      reason: r.dim_3 || 'Motivo Não Informado',
      tickets: r.i1 || 0,
      units: r.i2 || 0,
      est_gmv: r.f1 || 0
    });
  },

  PROMO_CUBE: (r, payload) => payload.promoCube.push(buildPromoTuple_(r)),
  PREV_PROMO_CUBE: (r, payload) => payload.prevPromoCube.push(buildPromoTuple_(r)),
  PROMO_SKU: (r, payload) => {
    const skParts = String(r.dim_3 || 'Campanha Sem Nome||Outros||Ativo').split('||');
    payload.promoSkus.push({
      seller_id: r.seller_id,
      promo_type: r.ref_date || 'Campanha (% OFF)',
      category_name: r.seller_name || 'Sem Categoria',
      sku: r.dim_1 || 'sem-sku',
      product_title: r.dim_2 || 'Produto sem título',
      campaign_name: skParts[0] || 'Campanha Sem Nome',
      sales_channel: skParts[1] || 'Outros',
      order_status: skParts[2] || 'Ativo',
      orders: r.i1 || 0,
      units: r.i2 || 0,
      promo_gmv: r.f1 || 0,
      discount: r.f2 || 0,
      rebate: r.f3 || 0,
      seller_cost: r.f4 || 0
    });
  },
  PROMO_ADHESION: (r, payload) => {
    const metaParts = String(r.seller_name || 'Manual||Campanha (% OFF)').split('||');
    payload.promoAdhesion.push({
      seller_id: r.seller_id,
      lifecycle: r.ref_date || '1. Ativa',
      entry_mode: metaParts[0] || 'Manual',
      promo_type: metaParts[1] || 'Campanha (% OFF)',
      campaign_name: r.dim_1 || 'Campanha Sem Nome',
      start_date: r.dim_2 || '',
      end_date: r.dim_3 || '',
      skus_count: r.i1 || 0,
      is_entered: (r.i2 || 0) === 1,
      max_discount_pct: r.f1 || 0,
      max_subsidy_pct: r.f2 || 0
    });
  },

  CATEGORY: (r, payload) => {
    payload.catalogCategories.push({
      seller_id: r.seller_id,
      category_name: r.dim_1,
      total_skus: r.i1 || 0,
      active_skus: r.i2 || 0,
      in_stock_skus: r.i3 || 0,
      out_of_stock_active_skus: r.i4 || 0,
      visited_skus: r.i5 || 0,
      total_stock_units: r.i6 || 0,
      sessions_period: r.i7 || 0,
      avg_review_score: r.f1
    });
  },
  ALERT_SKU: (r, payload) => {
    payload.ruptureAlerts.push({
      seller_id: r.seller_id,
      sku: r.dim_1,
      product_title: r.dim_2,
      category_name: r.dim_3,
      total_stock_units: r.i1 || 0,
      sessions_period: r.i2 || 0
    });
  },
  FORECAST_DAILY: (r, payload) => {
    payload.forecastDailyCube.push([
      r.ref_date, r.seller_id,
      r.i1 || 0, r.i2 || 0, r.i3 || 0,
      r.f1 || 0, r.f2 || 0, r.f3 || 0, r.f4 || 0,
      r.i4 || 0,
      Number(((r.i5 || 0) / 100).toFixed(2))
    ]);
  },
  PROFIT_FX_CUBE: (r, payload) => payload.profitFxCube.push(buildProfitFxTuple_(r)),
  PREV_PROFIT_FX_CUBE: (r, payload) => payload.prevProfitFxCube.push(buildProfitFxTuple_(r)),

  TARGET_PMT_CUBE: (r, payload) => {
    payload.targetPmtCube.push([
      r.ref_date,
      r.seller_id,
      r.dim_1 || 'Dia Regular',
      r.i1 || 0,
      r.i2 || 0,
      r.f1 || 0,
      r.f2 || 0,
      Number(((r.i3 || 0) / 100).toFixed(2)),
      r.f3 || 0,
      r.f4 || 0,
      r.dim_2 || 'Outros',
      r.dim_3 || 'OUTROS'
    ]);
  }
  
});

// =========================================================================
// 5. API PÚBLICA DO PAINEL E ROTINAS OPERACIONAIS
// =========================================================================
function getSellerData(startDate, endDate, forceRefresh) {
  if (!ALLOWED_SELLERS || ALLOWED_SELLERS.length === 0) {
    throw new Error('Nenhuma loja configurada em Config.gs para este painel.');
  }

  const range = resolveDateRange_(startDate, endDate);
  const cacheKey = buildCacheKey_(range.startDate, range.endDate, range.granularity);

  if (!forceRefresh) {
    const cachedPayload = readCompressedCache_(cacheKey);
    if (cachedPayload) return cachedPayload;
  }

  const params = buildQueryParams_(range);
  const payload = createEmptyPayload_(range);
  const sellerNamesMap = {};
  ALLOWED_SELLERS.forEach(id => { sellerNamesMap[id] = id; });

  streamBigQueryResults_(
    getCompactReadSql_(),
    params,
    (row) => {
      const handler = SLICE_HANDLERS_[row.slice_type];
      if (handler) handler(row, payload, sellerNamesMap);
    },
    `PAINEL_${range.granularity}_${range.startDate}_a_${range.endDate}`
  );

  payload.prevAvailable = payload.prevCoveredDays >= Math.max(1, Math.floor(range.inclusiveDays * 0.75));
  payload.availableSellers = ALLOWED_SELLERS.map(id => ({
    id: id,
    name: sellerNamesMap[id] || id
  }));

  writeCompressedCache_(cacheKey, payload);
  return payload;
}

/**
 * Transporte comprimido GZIP+Base64 para o navegador (~780 KB em vez de ~4.275 KB JSON).
 * Evita estouro/lentidão do google.script.run e cabe no localStorage do Chrome.
 */
function getSellerDataCompressed(startDate, endDate, forceRefresh) {
  if (!ALLOWED_SELLERS || ALLOWED_SELLERS.length === 0) {
    throw new Error('Nenhuma loja configurada em Config.gs para este painel.');
  }

  const range = resolveDateRange_(startDate, endDate);
  const cacheKey = buildCacheKey_(range.startDate, range.endDate, range.granularity);

  if (!forceRefresh) {
    const cachedB64 = readRawGzipBase64Cache_(cacheKey);
    if (cachedB64) {
      return { gzBase64: cachedB64, fromCache: true };
    }
  }

  const params = buildQueryParams_(range);
  const payload = createEmptyPayload_(range);
  const sellerNamesMap = {};
  ALLOWED_SELLERS.forEach(id => { sellerNamesMap[id] = id; });

  streamBigQueryResults_(
    getCompactReadSql_(),
    params,
    (row) => {
      const handler = SLICE_HANDLERS_[row.slice_type];
      if (handler) handler(row, payload, sellerNamesMap);
    },
    `PAINEL_${range.granularity}_${range.startDate}_a_${range.endDate}`
  );

  payload.prevAvailable = payload.prevCoveredDays >= Math.max(1, Math.floor(range.inclusiveDays * 0.75));
  payload.availableSellers = ALLOWED_SELLERS.map(id => ({
    id: id,
    name: sellerNamesMap[id] || id
  }));

  let b64 = writeCompressedCache_(cacheKey, payload);
  if (!b64) {
    const jsonStr = JSON.stringify(payload);
    const gzBlob = Utilities.gzip(Utilities.newBlob(jsonStr, 'application/json', 'payload.json'));
    b64 = Utilities.base64Encode(gzBlob.getBytes());
  }

  return { gzBase64: b64, fromCache: false };
}

function aquecerJanelasCache_(daysList, tag) {
  const todayBr = getTodayIsoBr_();
  const warmed = [];

  daysList.forEach(days => {
    try {
      const startBr = shiftIsoDate_(todayBr, -days);
      getSellerData(startBr, todayBr, true);
      warmed.push(`${days}D`);
    } catch (e) {
      Logger.log(`Aviso [${tag}]: falha ao aquecer cache de ${days}D: ${e.message}`);
    }
  });

  Logger.log(`Cache [${tag}] aquecido para: ${warmed.join(', ') || 'nenhuma janela'}.`);
}

function aquecerCachePainel() {
  aquecerJanelasCache_(PRESET_WARM_DAYS, 'CURTO_PRAZO');
}

function aquecerCacheLongoPrazo() {
  aquecerJanelasCache_(LONG_RANGE_WARM_DAYS, 'LONGO_PRAZO');
}

function testarGrupoNocNoc() {
  const t0 = Date.now();
  const res = getSellerData(null, null, true);
  const kb = (JSON.stringify(res).length / 1024).toFixed(1);
  Logger.log(`Tempo: ${((Date.now() - t0) / 1000).toFixed(2)}s | Payload JSON: ${kb} KB`);
  Logger.log(`Atual (${res.startDate}..${res.endDate}) vs Ant. (${res.prevStartDate}..${res.prevEndDate}) | PrevDisp: ${res.prevAvailable} (${res.prevCoveredDays}d)`);
}

// =========================================================================
// 6. API INTRADAY (CACHE LEVE 10 MIN — PACOTE C 1H + GIBA 2H)
// =========================================================================
function getIntradayData(forceRefresh) {
  if (!ALLOWED_SELLERS || ALLOWED_SELLERS.length === 0) {
    throw new Error('Nenhuma loja configurada em Config.gs para este painel.');
  }

  const todayBr = getTodayIsoBr_();
  const yesterdayBr = shiftIsoDate_(todayBr, -1);
  const currentHourBr = Number(Utilities.formatDate(new Date(), PANEL_TIMEZONE, 'H'));
  const scopeHash = hashShortMd5_(ALLOWED_SELLERS.slice().sort().join(','));
  const cacheKey = `CBT_INTRA_V1_${todayBr}_${scopeHash}`;

  if (!forceRefresh) {
    const cached = readCompressedCache_(cacheKey);
    if (cached) return cached;
  }

  const params = [{
    name: 'seller_ids',
    parameterType: { type: 'ARRAY', arrayType: { type: 'STRING' } },
    parameterValue: { arrayValues: ALLOWED_SELLERS.map(id => ({ value: String(id) })) }
  }];

  const payload = {
    todayDate: todayBr,
    yesterdayDate: yesterdayBr,
    currentHourBr: currentHourBr,
    lastUpdateBr: null,
    lastGibaUpdateBr: null,
    salesHourlyToday: [],
    salesDimToday: [],
    profitHourlyToday: [],
    promoHourlyToday: [],
    trafficHourlyToday: [],
    trafficCanalToday: [],
    gibaHourlyToday: [],
    baselineHourly: [],
    pmtToday: []
  };

  streamBigQueryResults_(
    getIntradayReadSql_(),
    params,
    (r) => {
      switch (r.slice_type) {
        case 'META_INTRADAY':
          if (r.dim_1) payload.lastUpdateBr = r.dim_1;
          if (r.dim_2) payload.lastGibaUpdateBr = r.dim_2;
          if (r.hour_br !== undefined && r.hour_br !== null) payload.currentHourBr = r.hour_br;
          break;
        case 'SALES_HOURLY':
          payload.salesHourlyToday.push([r.hour_br || 0, r.seller_id, r.i1 || 0, r.i2 || 0, r.i3 || 0, r.f1 || 0, r.f2 || 0, r.f3 || 0]);
          break;
        case 'SALES_DIM':
          payload.salesDimToday.push([r.seller_id, r.dim_1 || 'Outros', r.dim_2 || 'N/D', r.i1 || 0, r.i2 || 0, r.i3 || 0, r.f1 || 0, r.f2 || 0, r.f3 || 0]);
          break;
        case 'PROFIT_HOURLY':
          payload.profitHourlyToday.push([r.hour_br || 0, r.seller_id, r.i1 || 0, r.i2 || 0, r.f1 || 0, r.f2 || 0]);
          break;
        case 'PROMO_HOURLY':
          payload.promoHourlyToday.push([r.hour_br || 0, r.seller_id, r.i1 || 0, r.f2 || 0, r.f3 || 0, r.f4 || 0]);
          break;
        case 'TRAFFIC_HOURLY':
          payload.trafficHourlyToday.push([r.hour_br || 0, r.seller_id, r.dim_1 || 'outros', r.i1 || 0, r.i2 || 0, r.i3 || 0]);
          break;
        case 'TRAFFIC_CANAL':
          payload.trafficCanalToday.push([r.seller_id, r.dim_1 || 'Direto / App', r.i1 || 0]);
          break;
        case 'GIBA_HOURLY':
          payload.gibaHourlyToday.push([r.hour_br || 0, r.seller_id, r.dim_1 || 'Motivo Não Informado', r.i1 || 0, r.f1 || 0]);
          break;
        case 'BASELINE_HOURLY':
          payload.baselineHourly.push([r.ref_date, r.hour_br || 0, r.seller_id, r.i1 || 0, r.i2 || 0, r.f1 || 0, r.f2 || 0]);
          break;
        case 'PMT_TODAY':
          payload.pmtToday.push([r.seller_id, r.dim_1 || 'Outros', r.f1 || 0, r.f2 || 0, r.i1 || 0, r.i2 || 0, r.f3 || 0, r.f4 || 0]);
          break;
      }
    },
    `PAINEL_INTRADAY_${todayBr}`
  );

  // Cache dedicado de 10 minutos (600s)
  try {
    const jsonStr = JSON.stringify(payload);
    const gzBlob = Utilities.gzip(Utilities.newBlob(jsonStr, 'application/json', 'intraday.json'));
    const b64 = Utilities.base64Encode(gzBlob.getBytes());
    const chunksCount = Math.ceil(b64.length / CACHE_CONFIG.CHUNK_CHARS);
    if (chunksCount <= CACHE_CONFIG.MAX_CHUNKS) {
      const putMap = {};
      for (let i = 0; i < chunksCount; i++) {
        const offset = i * CACHE_CONFIG.CHUNK_CHARS;
        putMap[`${cacheKey}_C${i}`] = b64.slice(offset, offset + CACHE_CONFIG.CHUNK_CHARS);
      }
      putMap[cacheKey + '_META'] = JSON.stringify({ chunks: chunksCount });
      CacheService.getScriptCache().putAll(putMap, 600);
    }
  } catch (e) {
    Logger.log('Aviso cache intraday: ' + e.message);
  }

  return payload;
}

function testarIntradayPainel() {
  const t0 = Date.now();
  const res = getIntradayData(true);
  const kb = (JSON.stringify(res).length / 1024).toFixed(1);
  Logger.log(`Intraday OK em ${((Date.now() - t0) / 1000).toFixed(2)}s | JSON: ${kb} KB | Pacote C: ${res.lastUpdateBr} | Giba: ${res.lastGibaUpdateBr}`);
  Logger.log(`Linhas -> Sales: ${res.salesHourlyToday.length} | Traffic: ${res.trafficHourlyToday.length} | Profit: ${res.profitHourlyToday.length} | Promo: ${res.promoHourlyToday.length} | Giba: ${res.gibaHourlyToday.length} | Baseline: ${res.baselineHourly.length} | PMT: ${res.pmtToday.length}`);
}