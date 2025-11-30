import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { Client } from '@opensearch-project/opensearch';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

// ===== CONFIGURACIÓN =====
const EXPENSES_TABLE = process.env.EXPENSES_TABLE!;
const DATE_INDEX = process.env.DATE_INDEX || 'DateIndex';
const REGION = process.env.REGION || 'us-east-1';
const CONVERSATION_INDEX = process.env.CONVERSATION_INDEX || 'conversation-index';
const OPENSEARCH_ENDPOINT = process.env.OPENSEARCH_ENDPOINT;
const TIMEZONE = 'America/Lima';

// ===== CLIENTES =====
const ddbClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const bedrockClient = new BedrockRuntimeClient({ region: REGION });

// Cliente OpenSearch (Configurado para EC2)
let osClient: Client | null = null;
if (OPENSEARCH_ENDPOINT) {
  osClient = new Client({
    node: OPENSEARCH_ENDPOINT.startsWith('http') ? OPENSEARCH_ENDPOINT : `https://${OPENSEARCH_ENDPOINT}`,
    auth: {
      username: process.env.OS_USER || 'admin',
      password: process.env.OS_PASSWORD || 'admin',
    },
    ssl: {
      rejectUnauthorized: false, // CRÍTICO para EC2 con certificados propios
    },
  });
}

// ===== TIPOS =====
interface ActionGroupEvent {
  actionGroup: string;
  function: string;
  parameters: Array<{ name: string; value: string }>;
  sessionAttributes?: Record<string, string>;
}

interface Expense {
  expenseId: string;
  userId: string;
  amount: number;
  category: string;
  description: string;
  date: string;
}

interface SearchParams {
  userId: string;
  startDate: string;
  endDate: string;
  category?: string; // Comida, Transporte...
  searchQuery?: string; // "Chifita", "Taxi"
  limit?: number;
}

interface Summary {
  totalAmount: number;
  count: number;
  byCategory: Record<string, number>;
}

// ===== UTILS =====

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: TIMEZONE }); // YYYY-MM-DD
}

function getEffectiveDate(event: ActionGroupEvent): Date {
  const injectedDate = event.sessionAttributes?.['currentDate'];
  if (injectedDate && /^\d{4}-\d{2}-\d{2}$/.test(injectedDate)) {
    return new Date(`${injectedDate}T12:00:00-05:00`);
  }
  return new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
}

async function generateEmbedding(text: string): Promise<number[]> {
  try {
    const response = await bedrockClient.send(
      new InvokeModelCommand({
        modelId: 'amazon.titan-embed-text-v2:0',
        body: JSON.stringify({ inputText: text }),
      })
    );
    const result = JSON.parse(new TextDecoder().decode(response.body));
    return result.embedding;
  } catch (error) {
    console.error('⚠️ Error embedding:', error);
    return [];
  }
}

// ===== ESTRATEGIAS DE BÚSQUEDA =====

// 1. Búsqueda Estructurada (DynamoDB) - Para fechas y categorías
async function searchDynamoDB(params: SearchParams): Promise<Expense[]> {
  const { userId, startDate, endDate, category, limit = 50 } = params;
  console.log('🔍 DynamoDB Strategy:', { startDate, endDate, category });

  try {
    const command = new QueryCommand({
      TableName: EXPENSES_TABLE,
      IndexName: DATE_INDEX,
      KeyConditionExpression: 'userId = :userId AND #date BETWEEN :startDate AND :endDate',
      // Optimizacion: Usamos FilterExpression en lugar de Scan si hay categoría
      FilterExpression: category ? 'category = :category' : undefined,
      ExpressionAttributeNames: { '#date': 'date' },
      ExpressionAttributeValues: {
        ':userId': userId,
        ':startDate': startDate,
        ':endDate': endDate,
        ...(category ? { ':category': category.toLowerCase() } : {}),
      },
      Limit: limit,
      ScanIndexForward: false, // Más recientes primero
    });

    const response = await ddbClient.send(command);
    return (response.Items || []) as Expense[];
  } catch (error) {
    console.error('❌ DynamoDB Error:', error);
    return [];
  }
}

// 2. Búsqueda Semántica (OpenSearch) - Para descripciones (ej. "Chifita")
async function searchOpenSearch(params: SearchParams): Promise<Expense[]> {
  if (!osClient || !params.searchQuery) return [];
  console.log('🔍 OpenSearch Strategy (Vector):', params.searchQuery);

  try {
    const vector = await generateEmbedding(params.searchQuery);
    if (vector.length === 0) return [];

    const response = await osClient.search({
      index: CONVERSATION_INDEX,
      body: {
        size: params.limit || 20,
        query: {
          script_score: {
            query: {
              bool: {
                filter: [
                  { term: { 'userId.keyword': params.userId } }, // Filtro de seguridad por usuario
                   // Opcional: restringir por fecha en OpenSearch tambien
                   // { range: { 'expense.date': { gte: params.startDate, lte: params.endDate } } }
                ]
              }
            },
            script: {
              source: "knn_score", // O cosineSimilarity si usas versiones anteriores
              lang: "knn",
              params: {
                field: "embedding",
                query_value: vector,
                space_type: "cosinesimil"
              }
            }
          }
        }
      }
    });

    // Mapeamos la respuesta de OpenSearch al formato Expense estándar
    const hits = response.body.hits.hits;
    return hits.map((hit: any) => ({
        ...hit._source.expense,
        source: 'opensearch' // Flag para saber de donde vino
    }));

  } catch (error) {
    console.error('⚠️ OpenSearch Error (Fallback to Dynamo):', error);
    return [];
  }
}

// ===== LÓGICA DE NEGOCIO =====

function calculateSummary(expenses: Expense[]): Summary {
  const totalAmount = expenses.reduce((sum, exp) => sum + Number(exp.amount), 0);
  const byCategory: Record<string, number> = {};
  
  expenses.forEach(exp => {
    const cat = exp.category || 'otros';
    byCategory[cat] = (byCategory[cat] || 0) + Number(exp.amount);
  });

  return {
    totalAmount: parseFloat(totalAmount.toFixed(2)),
    count: expenses.length,
    byCategory,
  };
}

function formatResponse(expenses: Expense[], summary: Summary, context: string): string {
  if (expenses.length === 0) return "No encontré gastos con esos criterios.";

  let resp = `${context}\n`;
  resp += `💰 **Total: S/${summary.totalAmount}** (${summary.count} movimientos)\n\n`;

  // Top categorías
  const sortedCats = Object.entries(summary.byCategory).sort(([,a], [,b]) => b - a);
  if (sortedCats.length > 0) {
    resp += `📂 *Desglose:*\n`;
    sortedCats.forEach(([cat, amount]) => {
      resp += `• ${cat}: S/${amount.toFixed(2)}\n`;
    });
    resp += `\n`;
  }

  // Lista detallada
  resp += `📝 *Últimos movimientos:*\n`;
  expenses.slice(0, 8).forEach(exp => { // Limitamos a 8 para no saturar WhatsApp
    resp += `• ${exp.date}: S/${exp.amount} - ${exp.description}\n`;
  });

  return resp;
}

// ===== HANDLER =====

export const handler = async (event: ActionGroupEvent) => {
  console.log('📥 Input:', JSON.stringify(event, null, 2));

  try {
    // 1. Identidad y Fechas
    const userId = event.sessionAttributes?.userPhone || event.sessionAttributes?.userId || '+51927316613';
    const anchorDate = getEffectiveDate(event);
    
    // 2. Parsear Parámetros
    const paramsMap = event.parameters.reduce((acc, p) => ({ ...acc, [p.name]: p.value }), {} as any);
    
    // Determinar fechas (Default: últimos 30 días si no se especifica)
    let startDate = paramsMap.startDate;
    let endDate = paramsMap.endDate || paramsMap.startDate; // Si hay start pero no end, es 1 día.
    
    if (!startDate) {
        // Fallback: Si el usuario dice "¿Qué compré en chifa?", no hay fecha. Buscamos en todo el mes.
        const d = new Date(anchorDate);
        d.setDate(1); // Primer día del mes
        startDate = formatDate(d);
        endDate = formatDate(anchorDate);
    }

    // 3. Decidir Estrategia de Búsqueda (ROUTER LÓGICO)
    const searchQuery = paramsMap.searchQuery || paramsMap.description; // A veces el LLM pone el texto en description
    const category = paramsMap.category;

    const searchParams: SearchParams = { userId, startDate, endDate, category, searchQuery };
    let expenses: Expense[] = [];

    if (searchQuery) {
        // A. Estrategia Semántica (El usuario busca texto: "recibo de luz", "chifa")
        console.log("twisted_rightwards_arrows Estrategia: HÍBRIDA (OpenSearch Prioritario)");
        expenses = await searchOpenSearch(searchParams);
        
        // Fallback: Si OpenSearch no trae nada (o falla), intentar DynamoDB Scan básico
        if (expenses.length === 0) {
            console.log("⚠️ Fallback a DynamoDB");
            expenses = await searchDynamoDB(searchParams);
        }
    } else {
        // B. Estrategia Estructurada (El usuario busca fechas/categorías: "gasto comida ayer")
        console.log("⚡ Estrategia: DYNAMODB (Rápida)");
        expenses = await searchDynamoDB(searchParams);
    }

    // 4. Generar Respuesta
    const summary = calculateSummary(expenses);
    const contextText = searchQuery 
        ? `🔍 Resultados para "${searchQuery}"`
        : `📅 Reporte del ${startDate} al ${endDate}`;

    const responseText = formatResponse(expenses, summary, contextText);

    return {
      messageVersion: '1.0',
      response: {
        actionGroup: event.actionGroup,
        function: event.function,
        functionResponse: {
          responseBody: {
            'TEXT': {
              body: JSON.stringify({
                result: responseText, // Envolvemos en JSON como definimos antes
                meta: summary // Metadata extra por si el agente quiere "pensar" sobre los datos
              }) 
            }
          }
        }
      }
    };

  } catch (error) {
    console.error('❌ Fatal Error:', error);
    return {
      messageVersion: '1.0',
      response: {
        actionGroup: event.actionGroup,
        function: event.function,
        functionResponse: {
          responseBody: {
            'TEXT': { body: JSON.stringify({ error: "Ocurrió un error consultando tus gastos." }) }
          }
        }
      }
    };
  }
};