/**
 * Mapping of Spanish terms/synonyms to expense categories
 * Used by Lambda functions to infer category from user queries in Spanish
 */

export const CATEGORY_SYNONYMS: Record<string, string[]> = {
  food: [
    'comida',
    'almuerzo',
    'desayuno',
    'cena',
    'restaurante',
    'café',
    'cafetería',
    'comedor',
    'menú',
    'pizza',
    'hamburguesa',
    'snack',
    'bebida',
    'bebidas',
    'cerveza',
    'vino',
    'licor',
    'bar',
    'delivery',
    'pedido',
    'groceries',
    'supermercado',
    'mercado',
    'bodega',
    'alimentos',
  ],
  transport: [
    'transporte',
    'taxi',
    'uber',
    'cabify',
    'beat',
    'gasolina',
    'combustible',
    'peaje',
    'estacionamiento',
    'parking',
    'bus',
    'micro',
    'combi',
    'metro',
    'tren',
    'avión',
    'vuelo',
    'pasaje',
    'boleto',
    'viaje',
    'movilidad',
    'carro',
    'auto',
    'vehículo',
  ],
  entertainment: [
    'entretenimiento',
    'cine',
    'película',
    'concierto',
    'teatro',
    'show',
    'espectáculo',
    'fiesta',
    'salida',
    'diversión',
    'juego',
    'videojuego',
    'streaming',
    'netflix',
    'spotify',
    'suscripción',
    'membresía',
    'gimnasio',
    'deporte',
    'hobby',
  ],
  shopping: [
    'compras',
    'tienda',
    'ropa',
    'zapatos',
    'zapatillas',
    'pantalón',
    'camisa',
    'vestido',
    'electrónica',
    'celular',
    'teléfono',
    'computadora',
    'laptop',
    'tablet',
    'regalo',
    'mueble',
    'decoración',
    'amazon',
    'online',
    'mall',
    'centro comercial',
  ],
  bills: [
    'servicios',
    'luz',
    'agua',
    'internet',
    'teléfono',
    'celular',
    'cable',
    'gas',
    'alquiler',
    'renta',
    'condominio',
    'mantenimiento',
    'seguro',
    'impuesto',
    'factura',
    'recibo',
  ],
  health: [
    'salud',
    'médico',
    'doctor',
    'consulta',
    'clínica',
    'hospital',
    'farmacia',
    'medicina',
    'medicamento',
    'pastilla',
    'tratamiento',
    'terapia',
    'dentista',
    'odontólogo',
    'examen',
    'análisis',
    'laboratorio',
  ],
  education: [
    'educación',
    'colegio',
    'escuela',
    'universidad',
    'curso',
    'clase',
    'matrícula',
    'pensión',
    'libro',
    'útiles',
    'material',
    'capacitación',
    'certificación',
    'academia',
    'instituto',
  ],
  other: [
    'otro',
    'otros',
    'varios',
    'misceláneo',
    'diverso',
  ],
};

/**
 * Find category from Spanish term
 * @param term - Spanish term from user query
 * @returns English category name or null if not found
 */
export function findCategoryFromSpanishTerm(term: string): string | null {
  const normalizedTerm = term.toLowerCase().trim();
  
  for (const [category, synonyms] of Object.entries(CATEGORY_SYNONYMS)) {
    if (synonyms.some(synonym => 
      normalizedTerm.includes(synonym) || synonym.includes(normalizedTerm)
    )) {
      return category;
    }
  }
  
  return null;
}

/**
 * Extract potential category terms from a query string
 * @param query - User query in Spanish
 * @returns Array of detected category terms
 */
export function extractCategoryTerms(query: string): string[] {
  const normalizedQuery = query.toLowerCase();
  const detectedTerms: string[] = [];
  
  for (const [category, synonyms] of Object.entries(CATEGORY_SYNONYMS)) {
    for (const synonym of synonyms) {
      if (normalizedQuery.includes(synonym)) {
        detectedTerms.push(category);
        break; // Only add category once
      }
    }
  }
  
  return detectedTerms;
}

/**
 * Get all synonyms for a given category
 * @param category - English category name
 * @returns Array of Spanish synonyms for the category
 */
export function getSynonymsForCategory(category: string): string[] {
  return CATEGORY_SYNONYMS[category] || [];
}
