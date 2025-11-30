import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { Client } from '@opensearch-project/opensearch';

// ===== CONFIGURACIÓN =====
const REGION = process.env.REGION || 'us-east-1';
const TABLE_NAME = process.env.EXPENSES_TABLE;
const OPENSEARCH_ENDPOINT = process.env.OPENSEARCH_ENDPOINT;
const CONVERSATION_INDEX = process.env.CONVERSATION_INDEX || 'conversation-index';

// ===== CLIENTES =====
const dynamodb = new DynamoDBClient({ region: REGION });
const bedrockClient = new BedrockRuntimeClient({ region: REGION });

// Configuración Robusta del Cliente OpenSearch (EC2)
const osClient = new Client({
  // Aseguramos que tenga protocolo HTTPS
  node: OPENSEARCH_ENDPOINT?.startsWith('http') 
    ? OPENSEARCH_ENDPOINT 
    : `${OPENSEARCH_ENDPOINT}`,
  auth: {
    // Usamos las variables de entorno inyectadas por CDK
    username: process.env.OPENSEARCH_USERNAME || 'admin',
    password: process.env.OPENSEARCH_PASSWORD || 'admin' 
  },
  ssl: {
    // CRÍTICO para EC2 con certificados autofirmados
    rejectUnauthorized: false 
  },
});

// ===== TIPOS =====
interface ActionGroupEvent {
  actionGroup: string;
  function: string;
  parameters: Array<{ name: string; value: string }>;
  sessionAttributes?: Record<string, string>;
  sessionId?: string;
}

// ===== HELPERS =====

function parseParameters(parameters: Array<{ name: string; value: string }>): Record<string, string> {
  const params: Record<string, string> = {};
  parameters.forEach(param => {
    if (param && typeof param.name === 'string') {
      params[param.name] = param.value ?? '';
    }
  });
  return params;
}

function validateCategory(category: string): string {
  const validCategories = ['food', 'transport', 'entertainment', 'shopping', 'bills', 'health', 'education', 'other'];
  const normalized = (category || '').toLowerCase().trim();
  return validCategories.includes(normalized) ? normalized : 'other';
}

/**
 * Lógica de Resolución de Fecha (CORREGIDA)
 * Prioridad:
 * 1. Fecha explícita detectada por el Agente (ej. "ayer" -> "2023-10-20")
 * 2. Fecha de la sesión actual (contexto del Router)
 * 3. Fecha del sistema (Lima)
 */
function resolveExpenseDate(paramDate: string | undefined, sessionDate: string | undefined): string {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

  // 1. Si el agente extrajo una fecha válida, esa MANDA.
  if (paramDate && dateRegex.test(paramDate)) {
    console.log(`📅 Fecha explícita del usuario/agente: ${paramDate}`);
    return paramDate;
  }

  // 2. Si no, usamos la fecha de la sesión ("Hoy")
  if (sessionDate && dateRegex.test(sessionDate)) {
    console.log(`📅 Usando fecha de sesión (Contexto): ${sessionDate}`);
    return sessionDate;
  }

  // 3. Fallback final
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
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
    console.error('⚠️ Error generating embedding:', error);
    return []; // No rompemos el flujo, devolvemos array vacío
  }
}

// ===== HANDLER PRINCIPAL =====

export const handler = async (event: ActionGroupEvent) => {
  console.log("🔍 FULL EVENT:", JSON.stringify(event, null, 2));

  try {
    if (!TABLE_NAME) throw new Error('EXPENSES_TABLE variable no definida');

    // 1. Obtener parámetros
    const params = parseParameters(event.parameters);
    
    // 2. Identidad del Usuario (Prioridad: Session > Hardcode Local)
    // El Router envía el teléfono en 'userPhone'
    const userId = event.sessionAttributes?.userPhone || event.sessionAttributes?.userId || '+51927316613';
    
    // 3. Datos del Gasto
    const { amount, description } = params;
    
    // Corrección del BUG de fecha:
    const expenseDate = resolveExpenseDate(params.date, event.sessionAttributes?.currentDate);
    
    const englishCategory = validateCategory(params.category);
    const expenseId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    // 4. Validaciones de Negocio
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
      return formatErrorResponse(event, 'El monto debe ser un número mayor a 0');
    }
    if (!description) {
      return formatErrorResponse(event, 'La descripción es requerida');
    }

    // 5. Preparar Item DynamoDB
    const item = {
      userId: userId,                // PK
      expenseId: expenseId,          // SK
      amount: Number(amount),
      category: englishCategory,
      description: description,
      date: expenseDate,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      source: 'bedrock-agent'
    };

    // 6. Guardar en DynamoDB (Acción Crítica)
    await dynamodb.send(new PutItemCommand({
      TableName: TABLE_NAME,
      Item: marshall(item),
    }));
    console.log('✅ Guardado en DynamoDB');

    // 7. Indexar en OpenSearch (Acción Secundaria / "Best Effort")
    // Lo hacemos en un bloque separado para que si falla, NO falle la respuesta al usuario
    try {
        const searchText = `${description} ${englishCategory} S/${amount} ${expenseDate}`;
        const embedding = await generateEmbedding(searchText);

        const conversationDoc = {
            sessionId: event.sessionId || 'unknown-session',
            userId: userId,
            timestamp: new Date().toISOString(),
            action: 'save_expense',
            expense: {
                expenseId,
                amount: Number(amount),
                category: englishCategory,
                description,
                date: expenseDate,
            },
            botResponse: `Gasto registrado: S/${amount} en ${englishCategory}`,
            embedding, 
        };

        await osClient.index({
            index: CONVERSATION_INDEX,
            body: conversationDoc,
        });
        console.log(`✅ Indexado en OpenSearch EC2 (${OPENSEARCH_ENDPOINT})`);
    } catch (osError) {
        // Logueamos pero NO lanzamos error. El usuario ya guardó su dinero.
        console.error('⚠️ Advertencia: No se pudo guardar en OpenSearch (EC2):', osError);
    }

    // 8. Respuesta Exitosa al Agente
    return {
      messageVersion: '1.0',
      response: {
        actionGroup: event.actionGroup,
        function: event.function,
        functionResponse: {
          responseBody: {
            'TEXT': {
              // Devolvemos confirmación clara para que el Agente la lea
              body: JSON.stringify({
                status: 'success',
                message: `✅ Guardé tu gasto de S/${amount} en ${englishCategory} (${description}) con fecha ${expenseDate}`
              })
            }
          }
        }
      }
    };

  } catch (error) {
    console.error('❌ Error fatal en Lambda:', error);
    return formatErrorResponse(event, `Error técnico: ${(error as Error).message}`);
  }
};

// Helper para respuestas de error consistentes
function formatErrorResponse(event: ActionGroupEvent, message: string) {
    return {
        messageVersion: '1.0',
        response: {
            actionGroup: event.actionGroup,
            function: event.function,
            functionResponse: {
                responseBody: {
                    'TEXT': {
                        body: JSON.stringify({ status: 'error', message })
                    },
                },
            },
        },
    };
}