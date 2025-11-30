import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { Client } from '@opensearch-project/opensearch';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

// ===== CONFIGURACIÓN =====
const EXPENSES_TABLE = process.env.EXPENSES_TABLE!;
const DATE_INDEX = process.env.DATE_INDEX!;
// const CATEGORY_DATE_INDEX = process.env.CATEGORY_DATE_INDEX!; // No se usa en este scope
const OPENSEARCH_ENDPOINT = process.env.OPENSEARCH_ENDPOINT;
const CONVERSATION_INDEX = process.env.CONVERSATION_INDEX;
const REGION = process.env.REGION || 'us-east-1';
const TIMEZONE = 'America/Lima'; // Perú

// ===== CLIENTES =====
const ddbClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const bedrockClient = new BedrockRuntimeClient({ region: REGION });

// Cliente OpenSearch
let osClient: Client | null = null;
if (OPENSEARCH_ENDPOINT && CONVERSATION_INDEX) {
  osClient = new Client({
    ...AwsSigv4Signer({
      region: REGION,
      service: 'es',
      getCredentials: () => defaultProvider()(),
    }),
    node: `https://${OPENSEARCH_ENDPOINT}`,
  });
}

// ===== TIPOS =====
interface ActionGroupEvent {
  messageVersion: string;
  agent: { name: string; id: string; alias: string; version: string };
  inputText: string;
  sessionId: string;
  actionGroup: string;
  function: string;
  parameters: Array<{ name: string; type: string; value: string }>;
  sessionAttributes?: Record<string, string>; // ✅ Agregado para recibir fecha del cliente
  promptSessionAttributes?: Record<string, string>;
}

interface Expense {
  expenseId: string;
  userId: string;
  amount: number;
  category: string;
  description: string;
  date: string; // YYYY-MM-DD
  timestamp: string;
  vendor?: string;
  receiptUrl?: string;
}

interface SearchParams {
  userId: string;
  startDate: string;
  endDate: string;
  category?: string;
  searchQuery?: string;
  limit?: number;
}

interface Summary {
  totalAmount: number;
  count: number;
  byCategory: Record<string, number>;
  averageAmount: number;
  maxExpense?: Expense;
  minExpense?: Expense;
}

// ===== UTILIDADES DE FECHA =====

/**
 * Formatea una fecha como YYYY-MM-DD
 */
function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Determina la fecha de referencia ("HOY") para esta ejecución.
 * Prioridad:
 * 1. sessionAttributes.currentDate (inyectado desde el cliente)
 * 2. Fecha actual del sistema ajustada a Lima (fallback)
 */
function getEffectiveDate(event: ActionGroupEvent): Date {
  const injectedDate = event.sessionAttributes?.['currentDate'];

  if (injectedDate && /^\d{4}-\d{2}-\d{2}$/.test(injectedDate)) {
    console.log(`🕒 Usando fecha inyectada por sesión: ${injectedDate}`);
    // Agregamos T12:00 para evitar problemas de zona horaria al instanciar
    return new Date(`${injectedDate}T12:00:00-05:00`);
  }

  console.log('🕒 Usando fecha del sistema (Fallback Lima).');
  return new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
}

/**
 * Infiere y valida el rango de fechas usando la fecha ancla (anchorDate)
 */
function inferDateRange(
  startDate: string | undefined,
  endDate: string | undefined,
  anchorDate: Date
): { startDate: string; endDate: string } {

  // 1. Si tenemos ambas fechas explícitas
  if (startDate && endDate) {
    // Validar orden lógico
    if (new Date(startDate) > new Date(endDate)) {
      // Si están invertidas, las arreglamos silenciosamente
      return { startDate: endDate, endDate: startDate };
    }
    return { startDate, endDate };
  }

  // 2. Si solo hay fecha de inicio (asumimos consulta de 1 día)
  if (startDate && !endDate) {
    return { startDate, endDate: startDate };
  }

  // 3. Si solo hay fecha de fin (asumimos ventana de 30 días hacia atrás)
  if (!startDate && endDate) {
    const end = new Date(endDate);
    const start = new Date(end);
    start.setDate(start.getDate() - 30);
    return { startDate: formatDate(start), endDate };
  }

  // 4. CASO CRÍTICO: Sin parámetros. Asumimos "Mes actual hasta hoy"
  // Usamos anchorDate para saber qué es "hoy"
  const firstDayOfMonth = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1);

  return {
    startDate: formatDate(firstDayOfMonth),
    endDate: formatDate(anchorDate),
  };
}

// ===== UTILS OPENAI / BEDROCK =====

async function generateEmbedding(text: string, retries = 3): Promise<number[]> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await bedrockClient.send(
        new InvokeModelCommand({
          modelId: 'amazon.titan-embed-text-v2:0',
          body: JSON.stringify({ inputText: text }),
        })
      );
      const responseBody = JSON.parse(new TextDecoder().decode(response.body));
      return responseBody.embedding;
    } catch (error: any) {
      if (error.name === 'ThrottlingException' && attempt < retries) {
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
      } else {
        throw error;
      }
    }
  }
  throw new Error('Bedrock Embedding Failed');
}

// ===== MOTORES DE BÚSQUEDA =====

async function searchDynamoDB(params: SearchParams): Promise<Expense[]> {
  const { userId, startDate, endDate, category, limit = 100 } = params;
  console.log('🔍 DynamoDB Query:', { startDate, endDate, category });

  try {
    let command;

    if (category) {
      // Scan con filtro si hay categoría (menos eficiente pero necesario sin índice específico)
      command = new ScanCommand({
        TableName: EXPENSES_TABLE,
        FilterExpression: 'userId = :userId AND category = :category AND #date BETWEEN :startDate AND :endDate',
        ExpressionAttributeNames: { '#date': 'date' },
        ExpressionAttributeValues: {
          ':userId': userId,
          ':category': category,
          ':startDate': startDate,
          ':endDate': endDate,
        },
        Limit: limit,
      });
    } else {
      // Query usando Índice Global por Fecha (GSI)
      command = new QueryCommand({
        TableName: EXPENSES_TABLE,
        IndexName: DATE_INDEX,
        KeyConditionExpression: 'userId = :userId AND #date BETWEEN :startDate AND :endDate',
        ExpressionAttributeNames: { '#date': 'date' },
        ExpressionAttributeValues: {
          ':userId': userId,
          ':startDate': startDate,
          ':endDate': endDate,
        },
        Limit: limit,
        ScanIndexForward: false, // Orden descendente (más nuevos primero)
      });
    }

    const response = await ddbClient.send(command);
    return (response.Items || []) as Expense[];
  } catch (error) {
    console.error('❌ DynamoDB Error:', error);
    throw error;
  }
}

async function searchOpenSearch(params: SearchParams): Promise<Expense[]> {
  if (!osClient || !params.searchQuery) return [];

  try {
    const queryEmbedding = await generateEmbedding(params.searchQuery);
    const searchResponse = await osClient.search({
      index: CONVERSATION_INDEX,
      body: {
        size: params.limit || 50,
        query: {
          bool: {
            must: [{
              script_score: {
                query: { match_all: {} },
                script: {
                  source: "cosineSimilarity(params.query_vector, 'embedding') + 1.0",
                  params: { query_vector: queryEmbedding },
                },
              },
            }],
            filter: [
              { term: { userId: params.userId } },
              { range: { 'expense.date': { gte: params.startDate, lte: params.endDate } } },
            ],
          },
        },
      },
    });

    // Mapeo de IDs y recuperación de DynamoDB omitido por brevedad, 
    // usar lógica original si se requiere búsqueda híbrida real.
    // Para este ejemplo devolvemos array vacío para forzar fallback a DynamoDB 
    // si no tienes OS configurado al 100%
    return [];
  } catch (error) {
    console.error('❌ OpenSearch Error:', error);
    return [];
  }
}

// ===== LOGICA DE NEGOCIO =====

function calculateSummary(expenses: Expense[]): Summary {
  if (expenses.length === 0) return { totalAmount: 0, count: 0, byCategory: {}, averageAmount: 0 };

  const totalAmount = expenses.reduce((sum, exp) => sum + exp.amount, 0);
  const byCategory: Record<string, number> = {};
  expenses.forEach(exp => {
    byCategory[exp.category] = (byCategory[exp.category] || 0) + exp.amount;
  });

  return {
    totalAmount: parseFloat(totalAmount.toFixed(2)),
    count: expenses.length,
    byCategory,
    averageAmount: parseFloat((totalAmount / expenses.length).toFixed(2)),
  };
}

function formatResponse(
  expenses: Expense[],
  summary: Summary,
  params: { startDate: string; endDate: string; category?: string }
): string {

  // SI HAY GASTOS (Tu lógica normal):
  let resp = params.startDate === params.endDate
    ? `📊 **Gastos del ${params.startDate}**\n`
    : `📊 **Gastos del ${params.startDate} al ${params.endDate}**\n`;

  resp += `💰 Total: S/${summary.totalAmount} (${summary.count} gastos)\n`;

  if (Object.keys(summary.byCategory).length > 1) {
    resp += `\n**Por categoría:**\n`;
    Object.entries(summary.byCategory)
      .sort(([, a], [, b]) => b - a)
      .forEach(([cat, amount]) => resp += `• ${cat}: S/${amount}\n`);
  }

  resp += `\n**Detalle:**\n`;
  expenses.slice(0, 5).forEach(exp => {
    resp += `• S/${exp.amount} - ${exp.description} (${exp.date})\n`;
  });

  if (expenses.length > 5) resp += `... y ${expenses.length - 5} más.`;

  return resp;
}

// ===== HANDLER =====
export const handler = async (event: ActionGroupEvent) => {
  console.log('📥 Event:', JSON.stringify(event, null, 2));

  try {
    // 1. Obtener Fecha Base (Inyectada o Sistema)
    const anchorDate = getEffectiveDate(event);

    // 2. Parsear parámetros
    const params = event.parameters.reduce((acc, param) => {
      acc[param.name] = param.value;
      return acc;
    }, {} as any);

    // 3. Inferir fechas usando la fecha base
    // Si el agente manda "TODAY" o fechas relativas, aquí se resolverían.
    // Si manda fechas explicitas, se respetan.
    let { startDate, endDate } = inferDateRange(params.startDate, params.endDate, anchorDate);

    if (!startDate || !endDate) {
      const anchorDate = getEffectiveDate(event); // Tu función que lee sessionAttributes
      startDate = formatDate(anchorDate);
      endDate = formatDate(anchorDate);
    }
    const userId = '+51927316613'; // Idealmente sacar de sessionAttributes o identity

    const searchParams: SearchParams = {
      userId,
      startDate,
      endDate,
      category: params.category,
      searchQuery: params.searchQuery,
      limit: 20 // Limitamos a 20 para no saturar el contexto
    };

    console.log('🚀 Ejecutando búsqueda:', searchParams);

    // 4. Búsqueda (Prioridad DynamoDB para consistencia inmediata)
    // Si quieres usar OpenSearch, cambia la condición lógica
    let expenses = await searchDynamoDB(searchParams);

    if (expenses.length === 0) {
      // Coincide con el schema 404
      return {
        messageVersion: '1.0',
        response: {
          // ...
          functionResponse: {
            responseBody: {
              'TEXT': {
                body: JSON.stringify({
                  status: "empty",
                  message: "No se encontraron gastos en el rango seleccionado."
                })
              }
            }
          }
        }
      };
    }

    // 5. Calcular Resumen
    const summary = calculateSummary(expenses);
    console.log(`✅ Encontrados: ${expenses.length} gastos. Total: S/${summary.totalAmount}`);

    // 6. Formatear Respuesta
    const responseText = formatResponse(expenses, summary, {
      startDate,
      endDate,
      category: searchParams.category
    });

    return {
      messageVersion: '1.0',
      response: {
        actionGroup: event.actionGroup,
        function: event.function,
        functionResponse: {
          responseBody: {
            'TEXT': { body: JSON.stringify(responseText) }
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
            'TEXT': { body: `❌ Error técnico: ${(error as Error).message}` }
          }
        }
      }
    };
  }
};