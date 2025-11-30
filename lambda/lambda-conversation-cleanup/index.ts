import * as https from 'https';

interface DeleteByQueryResponse {
  deleted: number;
  took: number;
  timed_out: boolean;
}

const makeRequest = (host: string, path: string, method: string, body: object): Promise<any> => {
  return new Promise((resolve, reject) => {
    const options: https.RequestOptions = {
      host,
      port: 443,
      path,
      method,
      headers: { 'Content-Type': 'application/json' },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve(JSON.parse(data));
        } else {
          reject(new Error(`Status: ${res.statusCode}: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
};

export const handler = async (event: any): Promise<any> => {
  const endpoint = process.env.OPENSEARCH_ENDPOINT;
  const index = process.env.CONVERSATION_INDEX;
  const retentionDays = parseInt(process.env.RETENTION_DAYS || '30');

  if (!endpoint || !index) {
    console.error('❌ [cleanup] Missing env vars');
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Missing environment variables' }),
    };
  }

  console.log(`🧹 [cleanup] Starting cleanup for data > ${retentionDays} days`);

  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - retentionDays);
  const cutoffTimestamp = cutoffDate.toISOString();

  console.log(`📅 [cleanup] Deleting records before: ${cutoffTimestamp}`);

  const deleteQuery = {
    query: {
      range: {
        timestamp: {
          lt: cutoffTimestamp,
        },
      },
    },
  };

  try {
    const result = (await makeRequest(endpoint, `/${index}/_delete_by_query`, 'POST', deleteQuery)) as DeleteByQueryResponse;
    
    // ✅ Validar que deleted existe
    const deletedCount = result.deleted || 0;
    console.log(`✓ [cleanup] Deleted ${deletedCount} old records`);

    return {
      statusCode: 200,
      body: JSON.stringify({
        success: true,
        deleted: deletedCount,
        message: `Cleanup completed - Removed ${deletedCount} records older than ${retentionDays} days`,
      }),
    };
  } catch (error) {
    console.error('❌ [cleanup] Error:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: error instanceof Error ? error.message : 'Unknown error',
      }),
    };
  }
};