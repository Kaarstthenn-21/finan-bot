// ============ LAMBDA: conversation-manager (ACTUALIZADO) ============

import * as https from 'https';

// Tipos unificados
interface UnifiedRecord {
  sessionId: string;
  timestamp: string;
  recordType: 'chat' | 'expense';
  
  // Chat fields
  userMessage?: string;
  agentResponse?: string;
  
  // Expense fields
  description?: string;
  category?: string;
  currency?: string;
  totalAmount?: number;
  items?: Array<{ name: string; price: number; quantity?: number }>;
  source?: 'manual' | 'receipt' | 'chat';
  receiptUrl?: string;
  tags?: string[];
  embedding?: number[];
}

interface QueryResult {
  hits: { 
    hits: Array<{ 
      _source: any;
      _score: number;  // ✅ AGREGAR ESTO
    }> 
  };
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
          reject(new Error(`Status: ${res.statusCode}, Body: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
};

// ============ GUARDAR MENSAJE DE CHAT =============
const saveChat = async (
  endpoint: string,
  index: string,
  sessionId: string,
  userMessage: string,
  agentResponse: string
): Promise<void> => {
  const timestamp = new Date().toISOString();

  const record: UnifiedRecord = {
    sessionId,
    timestamp,
    recordType: 'chat',
    userMessage,
    agentResponse,
  };

  await makeRequest(endpoint, `/${index}/_doc`, 'POST', record);
  console.log(`💬 [conversation-manager] Chat saved`);
};

// ============ GUARDAR GASTO =============
const saveExpense = async (
  endpoint: string,
  index: string,
  sessionId: string,
  expense: {
    description: string;
    category: string;
    currency: string;
    totalAmount: number;
    items: Array<{ name: string; price: number; quantity?: number }>;
    source: 'manual' | 'receipt' | 'chat';
    receiptUrl?: string;
    tags?: string[];
  }
): Promise<void> => {
  const timestamp = new Date().toISOString();

  const record: UnifiedRecord = {
    sessionId,
    timestamp,
    recordType: 'expense',
    description: expense.description,
    category: expense.category,
    currency: expense.currency,
    totalAmount: expense.totalAmount,
    items: expense.items,
    source: expense.source,
    receiptUrl: expense.receiptUrl,
    tags: expense.tags,
  };

  await makeRequest(endpoint, `/${index}/_doc`, 'POST', record);
  console.log(`💰 [conversation-manager] Expense saved: ${expense.totalAmount} ${expense.currency}`);
};

// OBTENER HISTORIAL DE CHAT - con _score opcional
const getChatHistory = async (
  endpoint: string,
  index: string,
  sessionId: string,
  limit: number = 50
): Promise<any[]> => {
  const query = {
    query: {
      bool: {
        must: [
          { match: { sessionId } },
          { term: { recordType: 'chat' } },
        ],
      },
    },
    sort: [{ timestamp: { order: 'asc' } }],
    size: limit,
  };

  try {
    const result = (await makeRequest(endpoint, `/${index}/_search`, 'POST', query)) as QueryResult;
    return result.hits.hits.map((hit) => ({
      ...hit._source,
      _score: hit._score,
    }));
  } catch (error) {
    console.error('❌ [getChatHistory] Error:', error);
    return [];
  }
};

// OBTENER GASTOS - con _score opcional
const getExpenses = async (
  endpoint: string,
  index: string,
  sessionId: string,
  limit: number = 100
): Promise<any[]> => {
  const query = {
    query: {
      bool: {
        must: [
          { match: { sessionId } },
          { term: { recordType: 'expense' } },
        ],
      },
    },
    sort: [{ timestamp: { order: 'desc' } }],
    size: limit,
  };

  try {
    const result = (await makeRequest(endpoint, `/${index}/_search`, 'POST', query)) as QueryResult;
    return result.hits.hits.map((hit) => ({
      ...hit._source,
      _score: hit._score,
    }));
  } catch (error) {
    console.error('❌ [getExpenses] Error:', error);
    return [];
  }
};

// ============ OBTENER GASTOS POR CATEGORÍA =============
const getExpensesByCategory = async (
  endpoint: string,
  index: string,
  sessionId: string
): Promise<any> => {
  const query = {
    query: {
      bool: {
        must: [
          { match: { sessionId } },
          { term: { recordType: 'expense' } },
        ],
      },
    },
    aggs: {
      by_category: {
        terms: { field: 'category', size: 50 },
        aggs: {
          total_amount: { sum: { field: 'totalAmount' } },
          count: { value_count: { field: '_id' } },
          avg_expense: { avg: { field: 'totalAmount' } },
        },
      },
    },
    size: 0,
  };

  const result = await makeRequest(endpoint, `/${index}/_search`, 'POST', query);
  return result.aggregations.by_category.buckets;
};

// ============ OBTENER RESUMEN FINANCIERO =============
const getFinancialSummary = async (
  endpoint: string,
  index: string,
  sessionId: string
): Promise<any> => {
  const query = {
    query: {
      bool: {
        must: [
          { match: { sessionId } },
          { term: { recordType: 'expense' } },
        ],
      },
    },
    aggs: {
      total_by_currency: {
        terms: { field: 'currency' },
        aggs: {
          total_spent: { sum: { field: 'totalAmount' } },
          num_expenses: { value_count: { field: '_id' } },
          avg_expense: { avg: { field: 'totalAmount' } },
          top_categories: {
            terms: { field: 'category', size: 3 },
            aggs: { subtotal: { sum: { field: 'totalAmount' } } },
          },
        },
      },
    },
    size: 0,
  };

  const result = await makeRequest(endpoint, `/${index}/_search`, 'POST', query);
  return result.aggregations.total_by_currency.buckets;
};

// ============ BÚSQUEDA HÍBRIDA (RAG) =============
const hybridSearch = async (
  endpoint: string,
  index: string,
  sessionId: string,
  query: string,
  recordType?: 'chat' | 'expense'
): Promise<any[]> => {
  const searchQuery = {
    query: {
      bool: {
        must: [{ match: { sessionId } }],
        filter: recordType ? [{ term: { recordType } }] : [],
        should: [
          { match: { userMessage: { query, boost: 2 } } },
          { match: { description: { query, boost: 1.5 } } },
          { match: { agentResponse: query } },
          { match: { tags: query } },
        ],
        minimum_should_match: 1,
      },
    },
    sort: [{ timestamp: { order: 'desc' } }],
    size: 20,
  };

  const result = (await makeRequest(endpoint, `/${index}/_search`, 'POST', searchQuery)) as QueryResult;
  return result.hits.hits.map((hit) => ({
    ...hit._source,
    _score: hit._score,
  }));
};

// ============ HANDLER =============
export const handler = async (event: any): Promise<any> => {
  const endpoint = process.env.OPENSEARCH_ENDPOINT;
  const index = process.env.CONVERSATION_INDEX;

  if (!endpoint || !index) {
    return { statusCode: 500, body: JSON.stringify({ error: 'Missing environment variables' }) };
  }

  try {
    const { action, sessionId } = event;

    // CHAT
    if (action === 'save-chat') {
      await saveChat(endpoint, index, sessionId, event.userMessage, event.agentResponse);
      return { statusCode: 200, body: JSON.stringify({ message: 'Chat saved' }) };
    }

    if (action === 'get-chat-history') {
      const history = await getChatHistory(endpoint, index, sessionId, event.limit || 50);
      return { statusCode: 200, body: JSON.stringify({ history }) };
    }

    // GASTOS
    if (action === 'save-expense') {
      await saveExpense(endpoint, index, sessionId, event.expense);
      return { statusCode: 200, body: JSON.stringify({ message: 'Expense saved' }) };
    }

    if (action === 'get-expenses') {
      const expenses = await getExpenses(endpoint, index, sessionId, event.limit || 100);
      return { statusCode: 200, body: JSON.stringify({ expenses }) };
    }

    if (action === 'get-expenses-by-category') {
      const categories = await getExpensesByCategory(endpoint, index, sessionId);
      return { statusCode: 200, body: JSON.stringify({ categories }) };
    }

    if (action === 'get-financial-summary') {
      const summary = await getFinancialSummary(endpoint, index, sessionId);
      return { statusCode: 200, body: JSON.stringify({ summary }) };
    }

    // BÚSQUEDA HÍBRIDA (RAG)
    if (action === 'hybrid-search') {
      const results = await hybridSearch(
        endpoint,
        index,
        sessionId,
        event.query,
        event.recordType
      );
      return { statusCode: 200, body: JSON.stringify({ results }) };
    }

    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid action' }) };
  } catch (error) {
    console.error('❌ [conversation-manager] Error:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
    };
  }
};