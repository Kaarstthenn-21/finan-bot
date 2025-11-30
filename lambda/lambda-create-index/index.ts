import { Client } from '@opensearch-project/opensearch';

const OPENSEARCH_ENDPOINT = process.env.OPENSEARCH_ENDPOINT!;
const OPENSEARCH_USERNAME = process.env.OPENSEARCH_USERNAME!;
const OPENSEARCH_PASSWORD = process.env.OPENSEARCH_PASSWORD!;
const CONVERSATION_INDEX = process.env.CONVERSATION_INDEX!;
const REGION = process.env.REGION || 'us-east-1';

const client = new Client({
  node: OPENSEARCH_ENDPOINT,
  auth: {
    username: OPENSEARCH_USERNAME,
    password: OPENSEARCH_PASSWORD,
  },
  ssl: {
    rejectUnauthorized: false,
  },
});

export const handler = async (event: any) => {
  console.log('🔄 [create-index] Starting...');
  console.log('📍 Endpoint:', OPENSEARCH_ENDPOINT);
  console.log('👤 Username:', OPENSEARCH_USERNAME);
  console.log('📋 Index:', CONVERSATION_INDEX);

  try {
    // ✅ Test de conexión y versión
    const clusterInfo = await client.info();
    console.log('✅ Connected to OpenSearch:', clusterInfo.body.version.number);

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

    // 2. ✅ Crear el índice con mapping compatible para OpenSearch 3.x
    const response = await client.indices.create({
      index: CONVERSATION_INDEX,
      body: {
        settings: {
          index: {
            number_of_shards: 1,
            number_of_replicas: 0,
            'knn': true, // ✅ Habilita KNN
            'knn.algo_param.ef_search': 100, // ✅ Parámetros de optimización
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
            userMessage: { 
              type: 'text',
              analyzer: 'standard'
            },
            botResponse: { 
              type: 'text',
              analyzer: 'standard'
            },
            // ✅ Vector embedding compatible con OpenSearch 3.x
            embedding: {
              type: 'knn_vector',
              dimension: 1024, // amazon.titan-embed-text-v2:0
              method: {
                name: 'hnsw', // ✅ HNSW sigue siendo válido
                space_type: 'l2',
                engine: 'lucene', // ✅ Cambiar de 'nmslib' a 'lucene'
                parameters: {
                  ef_construction: 128,
                  m: 24,
                },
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
    console.error('❌ Error details:', {
      message: error.message,
      statusCode: error.statusCode,
      type: error.body?.error?.type,
      reason: error.body?.error?.reason,
    });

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

    throw new Error(`Failed to create index: ${error.body?.error?.reason || error.message}`);
  }
};