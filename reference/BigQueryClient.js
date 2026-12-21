/**
 * CLIENTE DE EXECUÇÃO E STREAMING PAGINADO DO BIGQUERY (COM TELEMETRIA DE LOG)
 */
function streamBigQueryResults_(sql, queryParameters, onRowCallback, contextLabel) {
  const tStart = Date.now();
  const label = contextLabel || 'GET_SELLER_DATA';

  const request = {
    query: sql,
    useLegacySql: false,
    useQueryCache: true,
    maxResults: 15000,
    timeoutMs: 15000,
    parameterMode: 'NAMED',
    queryParameters: queryParameters
  };

  let queryResults = BigQuery.Jobs.query(request, GCP_PROJECT_ID);
  const jobId = queryResults.jobReference && queryResults.jobReference.jobId;
  const location = (queryResults.jobReference && queryResults.jobReference.location) || 'US';

  let sleepTimeMs = 200;
  const startWait = Date.now();

  while (!queryResults.jobComplete) {
    if (Date.now() - startWait > 25000) {
      logQueryBigQuery_({
        context: label,
        jobId: jobId,
        elapsedSec: (Date.now() - tStart) / 1000,
        status: 'TIMEOUT'
      });
      throw new Error('Timeout ao ler a tabela consolidada (Job: ' + jobId + ').');
    }
    Utilities.sleep(sleepTimeMs);
    sleepTimeMs = Math.min(sleepTimeMs * 1.5, 1500);
    queryResults = BigQuery.Jobs.getQueryResults(GCP_PROJECT_ID, jobId, {
      location: location,
      maxResults: 15000
    });
  }

  let finalStats = queryResults.statistics;
  try {
    const jobInfo = BigQuery.Jobs.get(GCP_PROJECT_ID, jobId, { location: location });
    if (jobInfo && jobInfo.statistics) finalStats = jobInfo.statistics;
  } catch (e) {
    // Mantém statistics retornadas por getQueryResults caso Jobs.get não seja necessário
  }

  logQueryBigQuery_({
    context: label,
    jobId: jobId,
    elapsedSec: (Date.now() - tStart) / 1000,
    statistics: finalStats,
    status: 'CONCLUIDO'
  });

  const fields = queryResults.schema ? queryResults.schema.fields : [];
  const numericTypes = new Set(['INTEGER', 'INT64', 'FLOAT', 'FLOAT64', 'NUMERIC', 'BIGNUMERIC']);

  const processPage = (rows) => {
    if (!rows) return;
    for (let r = 0; r < rows.length; r++) {
      const cells = rows[r].f;
      const obj = {};
      for (let c = 0; c < cells.length; c++) {
        const val = cells[c].v;
        if (val !== null && val !== undefined) {
          const field = fields[c];
          obj[field.name] = numericTypes.has(field.type) ? Number(val) : val;
        }
      }
      onRowCallback(obj);
    }
  };

  processPage(queryResults.rows);

  while (queryResults.pageToken) {
    const nextToken = queryResults.pageToken;
    queryResults = null;
    queryResults = BigQuery.Jobs.getQueryResults(GCP_PROJECT_ID, jobId, {
      pageToken: nextToken,
      location: location,
      maxResults: 15000
    });
    processPage(queryResults.rows);
  }
}