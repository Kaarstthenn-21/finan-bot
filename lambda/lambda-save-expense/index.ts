import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { Client } from '@opensearch-project/opensearch';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';


const region = process.env.REGION || 'us-east-1';
const tableName = process.env.EXPENSES_TABLE;
const dynamodb = new DynamoDBClient({ region });
const bedrockClient = new BedrockRuntimeClient({ region: process.env.REGION });

interface ActionGroupEvent {
  actionGroup: string;
  function: string;
  parameters: Array<{ name: string; value: string }>;
  sessionAttributes?: Record<string, string>; // <--- ESTO FALTABA
  sessionId?: string;
}
function parseParameters(parameters: Array<{ name: string; value: string }>): Record<string, string> {
  const params: Record<string, string> = {};
  parameters.forEach(param => {
    if (param && typeof param.name === 'string') {
      params[param.name] = param.value ?? '';
    }
  });
  return params;
}

const osClient = new Client({
  ...AwsSigv4Signer({
    region: process.env.REGION || 'us-east-1',
    service: 'es',
    getCredentials: () => {
      const credentialsProvider = defaultProvider();
      return credentialsProvider();
    },
  }),
  node: `https://${process.env.OPENSEARCH_ENDPOINT}`,
});

// Genera embeddings para búsqueda semántica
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
    console.error('Error generating embedding:', error);
    return [];
  }
}


function validateCategory(category: string): string {
  const validCategories = ['food', 'transport', 'entertainment', 'shopping', 'bills', 'health', 'education', 'other'];
  const normalized = category.toLowerCase().trim();
  if (validCategories.includes(normalized)) return normalized;

  return 'other';
}

function getEffectiveDate(event: ActionGroupEvent): string {
  // Prioridad: Fecha inyectada por el cliente Python
  if (event.sessionAttributes?.currentDate) {
    return event.sessionAttributes.currentDate;
  }
  // Fallback: Fecha del sistema en zona horaria Perú
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
}

function validateDate(dateStr: string | undefined, anchorDate: string): string {
  if (!dateStr || dateStr === '.' || dateStr.trim() === '') {
    return anchorDate; // Usa la fecha inyectada, no la del sistema UTC
  }

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(dateStr)) {
    return anchorDate;
  }

  return dateStr;
}

function resolveDate(paramDate: string | undefined, sessionDate: string | undefined): string {
  // 1. Si el Agente hizo su trabajo y mandó fecha YYYY-MM-DD, úsala.
  if (paramDate && /^\d{4}-\d{2}-\d{2}$/.test(paramDate)) {
    console.log(`📅 Usando fecha calculada por el Agente: ${paramDate}`);
    return paramDate;
  }

  // 2. Si el Agente falló (mandó vacío), usa la fecha de sesión (Python).
  if (sessionDate) {
    console.log(`⚠️ Agente no envió fecha. Usando fecha de sesión: ${sessionDate}`);
    return sessionDate;
  }

  // 3. Último recurso: Sistema (Lima)
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
}


export const handler = async (event: ActionGroupEvent) => {
  console.log("🔍 FULL EVENT DUMP:", JSON.stringify(event, null, 2));


  try {
    // 🔍 Validar que tableName existe
    if (!tableName) {
      throw new Error('EXPENSES_TABLE environment variable is not set');
    }
    const anchorDate = getEffectiveDate(event);

    const params = parseParameters(event.parameters);
    console.log("📝 Fecha de Agente:", params.date || 'no hay');
    const { amount, description, date } = params;
    const rawCategory = params.category;
    const englishCategory = validateCategory(rawCategory || 'other');
    const expenseDate = event.sessionAttributes?.currentDate || validateDate(date, anchorDate);

    const expenseId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const phoneNumber = '+51927316613';

    // Validaciones
    if (!amount || Number(amount) <= 0) {
      return {
        messageVersion: '1.0',
        response: {
          actionGroup: event.actionGroup,
          function: event.function,
          functionResponse: {
            responseBody: {
              'TEXT': {
                body: 'El monto debe ser mayor a 0',
              },
            },
          },
        },
      };
    }

    if (!description) {
      return {
        messageVersion: '1.0',
        response: {
          actionGroup: event.actionGroup,
          function: event.function,
          functionResponse: {
            responseBody: {
              'TEXT': {
                body: 'La descripcion es requerida',
              },
            },
          },
        },
      };
    }

    const item = {
      userId: phoneNumber,           // ✅ Partition Key (obligatoria en DynamoDB)
      expenseId: expenseId,          // ✅ Sort Key (obligatoria en DynamoDB)
      amount: Number(amount),
      category: englishCategory,
      description,
      date: expenseDate,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const command = new PutItemCommand({
      TableName: tableName,
      Item: marshall(item),
    });

    await dynamodb.send(command);

    const searchText = `${description} ${englishCategory} S/${amount}`;
    const embedding = await generateEmbedding(searchText);

    const conversationDoc = {
      sessionId: (event as any).sessionId || 'default-session',
      userId: phoneNumber,
      timestamp: new Date().toISOString(),
      action: 'save_expense',
      expense: {
        expenseId,
        amount,
        category: englishCategory,
        description,
        date: expenseDate,
      },
      metadata: {
        dayOfWeek: new Date().toLocaleDateString('es-PE', { weekday: 'long' }),
        hour: new Date().getHours(),
        month: new Date().getMonth() + 1,
      },
      userMessage: `Registrar gasto de S/${amount} en ${englishCategory}`,
      botResponse: `✅ Guardé tu gasto de S/${amount} en ${englishCategory} (${description}) para ${expenseDate}`,
      embedding, // Para búsqueda semántica futura
    };

    try {
      await osClient.index({
        index: process.env.CONVERSATION_INDEX!,
        body: conversationDoc,
      });
      console.log('✅ Conversation saved to OpenSearch');
    } catch (error) {
      console.error('❌ Error saving to OpenSearch:', error);
      // No falla la operación principal si OpenSearch falla
    }

    return {
      messageVersion: '1.0',
      response: {
        actionGroup: event.actionGroup,
        function: event.function,
        functionResponse: {
          responseBody: {
            'TEXT': {
              body: `✅ Guardé tu gasto de S/${amount} en ${englishCategory} (${description})`
            }
          }
        }
      }
    };
  } catch (error) {
    console.error('Error saving expense:', error);

    return {
      messageVersion: '1.0',
      response: {
        actionGroup: event.actionGroup,
        function: event.function,
        functionResponse: {
          responseBody: {
            'TEXT': {
              body: `Error al guardar: ${(error as Error).message}`,
            },
          },
        },
      },
    };
  }
};