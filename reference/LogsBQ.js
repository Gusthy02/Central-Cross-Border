/**
 * TELEMETRIA E LOGS DE EXECUÇÃO BIGQUERY DO PROJETO
 * Registra: quando rodou, contexto, tempo decorrido, volume consumido (GB/TiB) e custo estimado (US$).
 */
const BQ_PRICE_PER_TIB_USD = 6.25;

function logQueryBigQuery_(opts) {
  const info = opts || {};
  const nowBr = Utilities.formatDate(new Date(), PANEL_TIMEZONE || 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm:ss');
  const elapsedSec = Number(info.elapsedSec || 0).toFixed(2);
  const jobId = info.jobId || 'sem-job-id';
  const contextLabel = info.context || 'QUERY_BQ';
  const statusLabel = info.status || 'OK';

  const stats = info.statistics || {};
  const queryStats = stats.query || {};
  const cacheHit = Boolean(queryStats.cacheHit);

  // Prioriza bytes faturados quando disponíveis; usa totalBytesProcessed como fallback
  const rawBytes = Number(
    stats.totalBytesBilled !== undefined && stats.totalBytesBilled !== null
      ? stats.totalBytesBilled
      : (stats.totalBytesProcessed || 0)
  );

  const gb = rawBytes / Math.pow(1024, 3);
  const tib = rawBytes / Math.pow(1024, 4);
  const costUsd = cacheHit ? 0 : (tib * BQ_PRICE_PER_TIB_USD);

  const gbFmt = gb.toFixed(3);
  const tibFmt = tib.toFixed(6);
  const costFmt = 'US$ ' + costUsd.toFixed(4);
  const cacheTag = cacheHit ? 'CACHE_BQ (US$ 0,0000)' : 'SCAN_FATURADO';

  Logger.log(
    `[BQ LOG] ${nowBr} | ${contextLabel} | Status: ${statusLabel} | Job: ${jobId} | ` +
    `Tempo: ${elapsedSec}s | Consumido: ${gbFmt} GB (${tibFmt} TiB) | Gasto est.: ${costFmt} | ${cacheTag}`
  );
}