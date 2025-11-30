# Fix: Category Inference Issue

## Problem
The agent was incorrectly inferring categories from generic expense queries like "¿cuánto gasté hoy?" and returning "No se encontraron gastos" even when expenses existed for the requested date.

### Root Cause
The Lambda function (`lambda-get-expense`) was automatically detecting categories from the `inputText` parameter, even when the agent didn't explicitly pass a category parameter. This caused:
1. Generic queries like "hoy" or "today" to be matched against category synonyms
2. Filtering by an incorrect category (e.g., "bills" instead of returning all categories)
3. Missing valid expenses that existed in other categories

## Solution

### 1. Lambda Code Fix
**File**: `/lambda/lambda-get-expense/index.ts`

**Before**:
```typescript
// Also check the inputText for category hints if category is not explicitly provided
if (!category && event.inputText) {
  const inputText = event.inputText.toLowerCase();
  const detectedCategory = findCategoryFromSpanishTerm(inputText);
  if (detectedCategory) {
    category = detectedCategory;
    console.log(`Detected category "${detectedCategory}" from inputText: "${event.inputText}"`);
  }
}
```

**After**:
```typescript
// DO NOT auto-detect category from inputText - the agent should be responsible for this
// If the agent doesn't pass a category parameter, it means we should return ALL categories
```

### 2. Prompt Update
**File**: `/agent-config/prompts/finan-bot-orchestration v2.txt`

Added explicit instructions for the `get_expenses` function:
```
⚠️ REGLA CRÍTICA SOBRE CATEGORY:
- Si el usuario pregunta "¿cuánto gasté hoy/ayer/esta semana/este mes?" SIN mencionar una categoría específica → NO PASES category
- Solo pasa category si el usuario menciona explícitamente una categoría: "¿cuánto gasté en comida hoy?"
- Si no pasas category, la función devolverá TODAS las categorías (esto es lo correcto)

EJEMPLOS DE USO:
✓ get_expenses(startDate="2025-11-17", endDate="2025-11-17") // "¿cuánto gasté hoy?" → SIN category
✓ get_expenses(startDate="2025-11-01", endDate="2025-11-30") // "gastos de este mes" → SIN category
✓ get_expenses(startDate="2025-11-17", endDate="2025-11-17", category="food") // "¿cuánto gasté EN COMIDA hoy?" → CON category
✗ get_expenses(startDate="2025-11-17", endDate="2025-11-17", category="bills") // ❌ Si el usuario preguntó "¿cuánto gasté hoy?" sin mencionar categoría
```

## Testing

### Before Fix
- Query: "¿cuánto gasté hoy?"
- Lambda Log: `Detected category "bills" from inputText: "hola, podrías decirme cuanto gaste hoy?"`
- Result: "No se encontraron gastos" (because the expense was in category "other", not "bills")

### After Fix
- Query: "¿cuánto gasté hoy?"
- Lambda Log: No category auto-detection
- Result: ✅ "Hoy has gastado S/50. Desglose por categoría: - other: 1 gasto(s), S/50"

## Deployment
```bash
# Build and deploy
npm run build
cdk deploy dev-FinanBotBedrockAgentStack

# Or update Lambda directly (faster for testing)
cd lambda/lambda-get-expense
zip -r /tmp/lambda-get-expense.zip .
aws lambda update-function-code \
  --function-name dev-FinanBotBedrockAgentS-GetExpensesLambdaAF55D47-lfyrgcSQenF8 \
  --zip-file fileb:///tmp/lambda-get-expense.zip \
  --region us-east-1
```

## Files Modified
1. `/lambda/lambda-get-expense/index.ts` - Removed automatic category detection from inputText
2. `/agent-config/prompts/finan-bot-orchestration v2.txt` - Added explicit rules for category parameter usage

## Related Issues
- Agent was passing `${currentDate}` placeholder instead of actual dates → Fixed with placeholder replacement logic in Lambda
- Agent prompt needed clearer instructions on when to pass optional parameters
