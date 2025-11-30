export const AGENT_CONFIG = {
  NAME: 'finan-bot',
  VERSION: '1.0.0',
  // FOUNDATION_MODEL: 'anthropic.claude-3-5-sonnet-20240620-v1:0', // 1 req/min limit
  // FOUNDATION_MODEL: 'anthropic.claude-3-haiku-20240307-v1:0', // 10 req/min (NOT adjustable)
  FOUNDATION_MODEL: 'us.anthropic.claude-3-5-sonnet-20241022-v2:0', // 200 req/min (much better!)
  
  INFERENCE_CONFIG: {
    maxTokens: 1024,
    temperature: 0.2,
    topP: 0.9,
    stopSequences: ['</answer>', '</thinking>'],
    maximumLength: 512,
  },

  CATEGORIES: [
    'food',
    'transport',
    'entertainment',
    'shopping',
    'bills',
    'health',
    'education',
    'other',
  ] as const,

  VALIDATION: {
    AMOUNT_MIN: 0.01,
    AMOUNT_MAX: 10000,
    AMOUNT_CONFIRMATION_THRESHOLD: 5000,
    AMOUNT_DECIMALS: 2,
    DESCRIPTION_MAX_LENGTH: 200,
    VENDOR_MAX_LENGTH: 100,
    RUC_LENGTH: 11,
  },

  DATE: {
    FORMAT: 'YYYY-MM-DD',
    TIMEZONE: 'America/Lima',
  },

  LAMBDAS: {
    SAVE_EXPENSE: 'lambda-save-expense',
    GET_EXPENSES: 'lambda-get-expense',
    UPDATE_EXPENSE: 'lambda-update-expense',
    DELETE_EXPENSE: 'lambda-delete-expense',
  },
};

export type ExpenseCategory = typeof AGENT_CONFIG.CATEGORIES[number];