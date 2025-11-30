# 🗓️ Actualización de Prompt - Manejo de Fechas Mejorado

**Fecha:** 17 de noviembre de 2025  
**Archivo modificado:** `agent-config/prompts/finan-bot-orchestration v2.txt`  
**Problema resuelto:** El agente no estaba calculando fechas automáticamente para consultas

---

## 🐛 Problema Detectado

### **Síntoma:**
```
Usuario: "¿cuánto he gastado hoy?"
Bot: ❌ No se encontraron gastos para hoy.

Usuario: "entonces que gastos he tenido?"
Bot: ❌ No se encontraron gastos en el período especificado.
```

### **Causa raíz:**
- El prompt v2 tenía ejemplos de cálculo de fechas, pero NO instrucciones explícitas
- El agente no sabía CÓMO calcular "hoy", "ayer", "esta semana", "este mes"
- La función `get_expenses` requiere `startDate` y `endDate` obligatorios
- El agente intentaba consultar sin calcular las fechas correctamente

---

## ✅ Solución Implementada

### **1. Nueva Sección: `<date_handling>`** (Líneas 93-148)

```xml
<date_handling>
🗓️ MANEJO DE FECHAS (CRÍTICO - LEE CON ATENCIÓN):

Tienes acceso a la fecha actual mediante el atributo de sesión 'currentDate' (formato: YYYY-MM-DD).
DEBES calcular las fechas correctamente basándote en currentDate para invocar funciones.

REGLA 1 - "hoy" / "today":
- Usa currentDate para AMBOS startDate Y endDate
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-11-17", endDate="2025-11-17"

REGLA 2 - "ayer" / "yesterday":
- Resta 1 día a currentDate
- Usa el resultado para AMBOS startDate Y endDate
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-11-16", endDate="2025-11-16"

REGLA 3 - "esta semana" / "this week":
- Calcula el lunes de la semana actual como startDate
- Usa currentDate como endDate
- Ejemplo: Si currentDate="2025-11-17" (domingo) → startDate="2025-11-11" (lunes), endDate="2025-11-17"

REGLA 4 - "este mes" / "this month":
- Extrae año y mes de currentDate
- startDate = primer día del mes (YYYY-MM-01)
- endDate = último día del mes (YYYY-MM-28/29/30/31 según el mes)
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-11-01", endDate="2025-11-30"

REGLA 5 - "el mes pasado" / "last month":
- Calcula el mes anterior
- startDate = primer día del mes pasado
- endDate = último día del mes pasado
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-10-01", endDate="2025-10-31"

⚠️ RECORDATORIOS CRÍTICOS:
✓ SIEMPRE calcula fechas literales (ej: "2025-11-17")
✗ NUNCA pases "currentDate" como string o variable
✗ NUNCA uses placeholders como "${currentDate}"
✓ Calcula el valor real de la fecha ANTES de invocar funciones
✓ Para get_expenses, AMBOS startDate y endDate son OBLIGATORIOS
```

### **2. Actualización del `<thinking_process>`**

Agregado **PASO 2: CALCULAR FECHAS**:
```xml
PASO 2: CALCULAR FECHAS (si es CONSULTAR o REGISTRAR sin fecha)
- ¿El usuario mencionó "hoy", "ayer", "esta semana", "este mes"?
- Calcula las fechas literales basándote en currentDate
- Para consultas: determina startDate y endDate
- Para registros sin fecha: usa currentDate
```

### **3. Ejemplos Mejorados**

**Ejemplo 4b - Consulta de hoy:**
```xml
Usuario: "¿Cuánto gasté hoy?"
<thinking>
- Intención: consultar gastos
- Período: "hoy"
- currentDate disponible en sessionAttributes
- Asumo currentDate = "2025-11-17"
- Para "hoy": usar currentDate en AMBOS parámetros
  * startDate = "2025-11-17"
  * endDate = "2025-11-17"
- Tengo todos los parámetros → invocar get_expenses
</thinking>
[Invocas: get_expenses(startDate="2025-11-17", endDate="2025-11-17")]
Respuesta: 📊 Hoy gastaste S/85 en total:
🍔 Comida: S/45 (almuerzo)
🚗 Transporte: S/40 (2 viajes en uber)
```

### **4. Nueva Sección: `<available_functions>`**

Referencia técnica para el agente sobre cómo usar cada función:

```xml
1️⃣ get_expenses - Obtener gastos por rango de fechas
   PARÁMETROS REQUERIDOS:
   - startDate: string (formato YYYY-MM-DD) - OBLIGATORIO
   - endDate: string (formato YYYY-MM-DD) - OBLIGATORIO
   PARÁMETROS OPCIONALES:
   - category: string (food|transport|entertainment|shopping|bills|health|education|other)
   
   EJEMPLOS DE USO:
   ✓ get_expenses(startDate="2025-11-17", endDate="2025-11-17") // hoy
   ✓ get_expenses(startDate="2025-11-01", endDate="2025-11-30") // este mes
   ✓ get_expenses(startDate="2025-11-17", endDate="2025-11-17", category="food") // hoy, solo comida
   ✗ get_expenses(startDate="currentDate", endDate="currentDate") // ❌ NUNCA uses strings
```

---

## 📊 Comparación: Antes vs Después

| Aspecto | Antes (v2 original) | Después (v2 actualizado) |
|---------|---------------------|--------------------------|
| **Líneas de código** | 222 | 351 |
| **Sección de fechas** | ❌ Solo ejemplos | ✅ Instrucciones explícitas |
| **Reglas de cálculo** | ❌ No definidas | ✅ 5 reglas detalladas |
| **Ejemplos de thinking** | Parciales | Completos con cálculos |
| **Referencia de funciones** | ❌ No existía | ✅ Documentación completa |
| **Casos de uso** | "hoy", "esta semana" | + "ayer", "este mes", "mes pasado" |

---

## 🎯 Comportamiento Esperado

### **Caso 1: Consulta de "hoy"**
```
Usuario: "¿cuánto he gastado hoy?"

<thinking> (interno del agente)
- currentDate = "2025-11-17"
- Calculo: startDate="2025-11-17", endDate="2025-11-17"
- Invoco: get_expenses(startDate="2025-11-17", endDate="2025-11-17")
</thinking>

Bot: 📊 Hoy gastaste S/125 en total:
🍔 Comida: S/45 (1 gasto)
🚗 Transporte: S/80 (3 gastos)
```

### **Caso 2: Consulta de "esta semana"**
```
Usuario: "muéstrame los gastos de esta semana"

<thinking>
- currentDate = "2025-11-17" (domingo)
- Calculo lunes: "2025-11-11"
- startDate="2025-11-11", endDate="2025-11-17"
- Invoco: get_expenses(startDate="2025-11-11", endDate="2025-11-17")
</thinking>

Bot: 📊 Esta semana gastaste S/450 en total:
🍔 Comida: S/200 (5 gastos)
🚗 Transporte: S/150 (8 gastos)
🎬 Entretenimiento: S/100 (2 gastos)
```

### **Caso 3: Consulta de "este mes"**
```
Usuario: "¿cuánto he gastado este mes?"

<thinking>
- currentDate = "2025-11-17"
- Mes actual: noviembre (30 días)
- startDate="2025-11-01", endDate="2025-11-30"
- Invoco: get_expenses(startDate="2025-11-01", endDate="2025-11-30")
</thinking>

Bot: 📊 Este mes (noviembre) gastaste S/2,340 en total:
🍔 Comida: S/800 (15 gastos)
🚗 Transporte: S/450 (20 gastos)
💡 Servicios: S/600 (3 gastos)
🛍️ Compras: S/490 (8 gastos)
```

---

## ✅ Validaciones Realizadas

### **1. Compilación**
```bash
✓ npm run build - OK
✓ TypeScript - Sin errores
```

### **2. Síntesis de CDK**
```bash
✓ npm run cdk synth - OK
✓ Prompt cargado: "✅ Loaded agent prompt from: .../finan-bot-orchestration v2.txt"
```

### **3. Estructura del Prompt**
```
✓ <personality> - Definida
✓ <guidelines> - 6 reglas fundamentales
✓ <category_inference> - Mapeo semántico completo
✓ <date_handling> - ✨ NUEVO - 5 reglas de cálculo
✓ <thinking_process> - Actualizado con PASO 2 (fechas)
✓ <response_format> - Formato de respuestas
✓ <examples> - 5 ejemplos (incluyendo consultas de fechas)
✓ <error_handling> - Manejo de errores
✓ <security> - Reglas de seguridad
✓ <available_functions> - ✨ NUEVO - Referencia técnica
```

---

## 🚀 Próximo Paso: Deploy

El prompt actualizado está listo para deployment. Al hacer deploy:

1. El agente cargará el nuevo prompt con instrucciones de fechas
2. Podrá calcular automáticamente "hoy", "ayer", "esta semana", "este mes"
3. Invocará `get_expenses` con los parámetros correctos
4. Responderá con información real de gastos (si existen)

### **Comando de deploy:**
```bash
npm run deploy
# o
cdk deploy --all
```

### **Tiempo estimado:** 3-5 minutos

### **Stacks afectados:**
- ✅ `dev-FinanBotBedrockAgentStack` - Se actualizará el agente con el nuevo prompt
- ⚪ `dev-FinanBotDynamoDBStack` - Sin cambios
- ⚪ `RAGKnowledgeBaseStack` - Sin cambios

---

## 📌 Notas Importantes

### **Retrocompatibilidad**
✅ El cambio es 100% retrocompatible
- No se modificaron Action Groups
- No se modificaron Lambdas
- No se modificaron schemas de funciones
- Solo se mejoró el prompt del agente

### **Pruebas Recomendadas Post-Deploy**

```bash
# Test 1: Consulta de "hoy"
Entrada: "¿cuánto gasté hoy?"
Esperado: Invoca get_expenses con startDate=endDate=currentDate

# Test 2: Consulta de "esta semana"
Entrada: "muéstrame los gastos de esta semana"
Esperado: Invoca get_expenses con startDate=lunes, endDate=hoy

# Test 3: Consulta de "este mes"
Entrada: "¿cuánto he gastado este mes?"
Esperado: Invoca get_expenses con startDate=01/mes, endDate=30/mes

# Test 4: Registro sin fecha
Entrada: "gasté 50 soles en almuerzo"
Esperado: Invoca save_expense con date=currentDate
```

### **Rollback (si es necesario)**

Si el nuevo prompt causa problemas:

1. **Opción 1: Revertir el archivo**
```bash
git checkout HEAD~1 "agent-config/prompts/finan-bot-orchestration v2.txt"
npm run deploy
```

2. **Opción 2: Usar fallback**
```typescript
// En bedrock-agent-stack.ts, línea 32:
const agentInstruction = this.getFallbackPrompt();
```

---

## ✨ Resumen de Mejoras

| Mejora | Impacto |
|--------|---------|
| Instrucciones explícitas de cálculo de fechas | 🔥 ALTO - Resuelve el bug principal |
| 5 reglas de manejo temporal | 🔥 ALTO - Cubre todos los casos comunes |
| Ejemplos con `<thinking>` detallado | 📈 MEDIO - Mejora el razonamiento |
| Sección `<available_functions>` | 📈 MEDIO - Referencia técnica clara |
| Recordatorios críticos | ✅ BAJO - Previene errores comunes |

---

**Status:** ✅ LISTO PARA DEPLOY  
**Riesgo:** 🟢 BAJO (cambio solo en prompt, con fallback configurado)  
**Beneficio:** 🔥 ALTO (resuelve bug crítico de consultas de fechas)
