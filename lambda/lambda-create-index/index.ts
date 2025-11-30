import { Client } from '@opensearch-project/opensearch';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';

const OPENSEARCH_ENDPOINT = process.env.OPENSEARCH_ENDPOINT!;
const CONVERSATION_INDEX = process.env.CONVERSATION_INDEX!;
const REGION = process.env.REGION || 'us-east-1';

// ✅ CRÍTICO: Cliente con autenticación AWS SigV4
const client = new Client({
  ...AwsSigv4Signer({
    region: REGION,
    service: 'es', // ✅ IMPORTANTE: 'es' para OpenSearch Service
    getCredentials: () => {
      const credentialsProvider = defaultProvider();
      return credentialsProvider();
    },
  }),
  node: `https://${OPENSEARCH_ENDPOINT}`, // ✅ Con https://
});

export const handler = async (event: any) => {
  console.log('🔄 [create-index] Starting...');
  console.log('📍 Endpoint:', OPENSEARCH_ENDPOINT);
  console.log('📋 Index:', CONVERSATION_INDEX);
  console.log('🌍 Region:', REGION);

  try {
    // 1. Verificar si el índice ya existe
    const indexExists = await client.indices.exists({
      index: CONVERSATION_INDEX,
    });

    console.log('🔍 Index exists?', indexExists.body);

    if (indexExists.body) {
      console.log(`⚠️ Index "${CONVERSATION_INDEX}" already exists`);
      return {
        statusCode: 200,
        body: JSON.stringify({
          message: `Index "${CONVERSATION_INDEX}" already exists`,
        }),
      };
    }

    // 2. Crear el índice con mappings
    const response = await client.indices.create({
      index: CONVERSATION_INDEX,
      body: {
        settings: {
          index: {
            number_of_shards: 1,
            number_of_replicas: 0, // Free tier: sin réplicas
            'knn': true, // ✅ Habilita KNN para vectores
          },
        },
        mappings: {
          properties: {
            sessionId: { type: 'keyword' },
            userId: { type: 'keyword' },
            timestamp: { type: 'date' },
            action: { type: 'keyword' },
            expense: {
              properties: {
                expenseId: { type: 'keyword' },
                amount: { type: 'double' },
                category: { type: 'keyword' },
                description: { type: 'text' },
                date: { type: 'date' },
              },
            },
            metadata: {
              properties: {
                dayOfWeek: { type: 'keyword' },
                hour: { type: 'integer' },
                month: { type: 'integer' },
              },
            },
            userMessage: { type: 'text' },
            botResponse: { type: 'text' },
            embedding: {
              type: 'knn_vector',
              dimension: 1024, // amazon.titan-embed-text-v2:0
              method: {
                name: 'hnsw',
                space_type: 'l2',
                engine: 'nmslib',
              },
            },
          },
        },
      },
    });

    console.log('✅ [create-index] Index created successfully');
    console.log('📊 Response:', JSON.stringify(response.body, null, 2));

    return {
      statusCode: 200,
      body: JSON.stringify({
        message: `Index "${CONVERSATION_INDEX}" created successfully`,
        response: response.body,
      }),
    };

  } catch (error: any) {
    console.error('❌ [create-index] Error:', error);

    // Si el error es que ya existe, no es un error fatal
    if (error.body?.error?.type === 'resource_already_exists_exception') {
      console.log('⚠️ Index already exists (caught in exception)');
      return {
        statusCode: 200,
        body: JSON.stringify({
          message: `Index "${CONVERSATION_INDEX}" already exists`,
        }),
      };
    }

    // Re-lanza otros errores
    throw new Error(`Failed to create index: ${error.message}`);
  }
};