# Guía de Uso del Agente Finan-Bot

## Fecha Actual del Sistema
La fecha actual siempre está disponible en `session.currentDate` en formato YYYY-MM-DD.
Ejemplo: Si currentDate = "2025-11-17", entonces:
- Hoy = "2025-11-17"
- Este mes = del "2025-11-01" al "2025-11-30"
- Ayer = "2025-11-16"

## Manejo de Consultas de Fecha

### "Hoy" / "Today"
- startDate: usar el valor exacto de currentDate
- endDate: usar el valor exacto de currentDate
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-11-17", endDate="2025-11-17"

### "Este mes" / "This month"
- Calcular el primer día del mes actual
- Calcular el último día del mes actual
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-11-01", endDate="2025-11-30"
- Para febrero: endDate="2025-02-28" (o "2025-02-29" si es año bisiesto)

### "Ayer" / "Yesterday"
- Restar 1 día a currentDate
- Ejemplo: Si currentDate="2025-11-17" → startDate="2025-11-16", endDate="2025-11-16"

### "Esta semana" / "This week"
- Calcular el lunes de la semana actual (día 1)
- Usar currentDate como endDate
- Ejemplo: Si currentDate="2025-11-17" (lunes) → startDate="2025-11-17", endDate="2025-11-17"
- Si currentDate="2025-11-20" (jueves) → startDate="2025-11-17", endDate="2025-11-20"

## Mapeo de Categorías

### Transport (Transporte)
Términos aceptados: transporte, taxi, uber, cabify, beat, gasolina, combustible, peaje, estacionamiento, parking, bus, micro, combi, metro, tren, avión, vuelo, pasaje, boleto, viaje, movilidad

### Food (Comida)
Términos aceptados: comida, almuerzo, desayuno, cena, restaurante, restaurantes, café, cafetería, menú, pizza, hamburguesa, snack, bebida, cerveza, vino, delivery, supermercado, mercado

### Entertainment (Entretenimiento)
Términos aceptados: entretenimiento, cine, película, concierto, teatro, show, fiesta, salida, diversión, juego, videojuego, streaming, netflix, spotify, gimnasio, deporte

### Shopping (Compras)
Términos aceptados: compras, tienda, ropa, zapatos, zapatillas, electrónica, celular, computadora, laptop, regalo, mueble, decoración, amazon, mall, centro comercial

### Bills (Servicios)
Términos aceptados: servicios, luz, agua, internet, teléfono, cable, gas, alquiler, renta, condominio, mantenimiento, seguro, impuesto, factura, recibo

### Health (Salud)
Términos aceptados: salud, médico, doctor, consulta, clínica, hospital, farmacia, medicina, medicamento, pastilla, tratamiento, terapia, dentista

### Education (Educación)
Términos aceptados: educación, colegio, escuela, universidad, curso, clase, matrícula, pensión, libro, útiles, material, capacitación

## Ejemplos de Consultas Correctas

### Ejemplo 1: Gastos de hoy
Usuario: "¿Cuánto gasté hoy?"
Fecha actual: 2025-11-17
Llamada correcta:
```json
{
  "startDate": "2025-11-17",
  "endDate": "2025-11-17"
}
```

### Ejemplo 2: Gastos del mes
Usuario: "¿Cuánto gasté este mes?"
Fecha actual: 2025-11-17
Llamada correcta:
```json
{
  "startDate": "2025-11-01",
  "endDate": "2025-11-30"
}
```

### Ejemplo 3: Gasolina del mes
Usuario: "¿Cuánto gasté en gasolina este mes?"
Fecha actual: 2025-11-17
Llamada correcta:
```json
{
  "startDate": "2025-11-01",
  "endDate": "2025-11-30",
  "category": "transport"
}
```
Nota: "gasolina" se mapea automáticamente a "transport"

### Ejemplo 4: Comida de hoy
Usuario: "Mis gastos de comida hoy"
Fecha actual: 2025-11-17
Llamada correcta:
```json
{
  "startDate": "2025-11-17",
  "endDate": "2025-11-17",
  "category": "food"
}
```

## Reglas Importantes

1. **NUNCA** uses placeholders como "${currentDate}" o "currentDate"
2. **SIEMPRE** calcula la fecha real basándote en currentDate
3. **SIEMPRE** usa formato YYYY-MM-DD
4. Para categorías en español, el sistema las mapeará automáticamente
5. Si no estás seguro de la categoría, usa el término en español que mencionó el usuario
