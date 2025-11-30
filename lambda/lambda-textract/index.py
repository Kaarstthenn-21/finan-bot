import json
import boto3
import os
from botocore.exceptions import ClientError
import traceback

# ===== CLIENTS =====
textract_client = boto3.client('textract', region_name=os.environ['REGION'])
s3_client = boto3.client('s3')

# ===== CONSTANTS =====
MAX_FILE_SIZE_MB = 10


def analyze_receipt(bucket, key):
    """
    Analiza un ticket/factura usando Textract AnalyzeExpense
    """
    try:
        print(f"🔍 Analyzing receipt with Textract: s3://{bucket}/{key}")
        
        response = textract_client.analyze_expense(
            Document={
                'S3Object': {
                    'Bucket': bucket,
                    'Name': key
                }
            }
        )
        
        print(f"✅ Textract completed. Found {len(response.get('ExpenseDocuments', []))} expense documents")
        
        return response
        
    except ClientError as e:
        error_code = e.response['Error']['Code']
        print(f"❌ Textract error [{error_code}]: {str(e)}")
        
        if error_code == 'InvalidS3ObjectException':
            raise Exception("Archivo no válido o no encontrado en S3")
        elif error_code == 'InvalidParameterException':
            raise Exception("El archivo no es una imagen válida")
        elif error_code == 'UnsupportedDocumentException':
            raise Exception("Tipo de documento no soportado")
        else:
            raise Exception(f"Error de Textract: {error_code}")
            
    except Exception as e:
        print(f"❌ Unexpected error in analyze_receipt: {str(e)}")
        traceback.print_exc()
        raise


def extract_expense_data(textract_response):
    """
    Extrae información estructurada de la respuesta de Textract
    """
    extracted_data = {
        'vendor': None,
        'total': None,
        'subtotal': None,
        'tax': None,
        'date': None,
        'items': [],
        'raw_text': []
    }
    
    try:
        for expense_doc in textract_response.get('ExpenseDocuments', []):
            
            # ===== SUMMARY FIELDS (Total, Fecha, Vendor) =====
            for field in expense_doc.get('SummaryFields', []):
                field_type = field.get('Type', {}).get('Text', '').upper()
                field_value = field.get('ValueDetection', {}).get('Text', '')
                confidence = field.get('ValueDetection', {}).get('Confidence', 0)
                
                print(f"  - {field_type}: {field_value} (confidence: {confidence:.1f}%)")
                
                if confidence > 70:  # Solo valores con alta confianza
                    if 'TOTAL' in field_type and 'SUBTOTAL' not in field_type:
                        extracted_data['total'] = field_value
                    elif 'SUBTOTAL' in field_type:
                        extracted_data['subtotal'] = field_value
                    elif 'TAX' in field_type or 'IGV' in field_type:
                        extracted_data['tax'] = field_value
                    elif 'DATE' in field_type or 'FECHA' in field_type:
                        extracted_data['date'] = field_value
                    elif 'VENDOR' in field_type or 'NAME' in field_type or 'MERCHANT' in field_type:
                        extracted_data['vendor'] = field_value
            
            # ===== LINE ITEMS (Productos individuales) =====
            for line_item_group in expense_doc.get('LineItemGroups', []):
                for line_item in line_item_group.get('LineItems', []):
                    item = {}
                    for field in line_item.get('LineItemExpenseFields', []):
                        field_type = field.get('Type', {}).get('Text', '')
                        field_value = field.get('ValueDetection', {}).get('Text', '')
                        item[field_type] = field_value
                    
                    if item:  # Solo agregar si tiene datos
                        extracted_data['items'].append(item)
            
        print(f"📊 Extracted data: vendor={extracted_data['vendor']}, total={extracted_data['total']}, items={len(extracted_data['items'])}")
        
    except Exception as e:
        print(f"⚠️ Error extracting expense data: {str(e)}")
        # Continuar aunque falle la extracción
    
    return extracted_data


def fallback_text_extraction(bucket, key):
    """
    Plan B: Si AnalyzeExpense falla, usa DetectDocumentText
    """
    try:
        print("⚠️ Falling back to DetectDocumentText...")
        
        response = textract_client.detect_document_text(
            Document={
                'S3Object': {
                    'Bucket': bucket,
                    'Name': key
                }
            }
        )
        
        # Extraer todo el texto detectado
        text_lines = []
        for block in response.get('Blocks', []):
            if block['BlockType'] == 'LINE':
                text_lines.append(block['Text'])
        
        return '\n'.join(text_lines)
        
    except Exception as e:
        print(f"❌ Fallback also failed: {str(e)}")
        return "No se pudo extraer texto de la imagen"


def format_for_agent(extracted_data, raw_text=None):
    """
    Formatea la información extraída para que sea legible por el agente
    """
    if not any([extracted_data['vendor'], extracted_data['total'], extracted_data['items']]):
        # Si no hay datos estructurados, usar texto plano
        if raw_text:
            return f"[TEXTO EXTRAÍDO DE LA IMAGEN]:\n{raw_text}"
        else:
            return "No se pudo extraer información del ticket/factura."
    
    # Formatear datos estructurados
    formatted = "📄 INFORMACIÓN DEL TICKET/FACTURA:\n\n"
    
    if extracted_data['vendor']:
        formatted += f"🏪 Establecimiento: {extracted_data['vendor']}\n"
    
    if extracted_data['date']:
        formatted += f"📅 Fecha: {extracted_data['date']}\n"
    
    if extracted_data['subtotal']:
        formatted += f"💵 Subtotal: S/ {extracted_data['subtotal']}\n"
    
    if extracted_data['tax']:
        formatted += f"📊 IGV: S/ {extracted_data['tax']}\n"
    
    if extracted_data['total']:
        formatted += f"💰 TOTAL: S/ {extracted_data['total']}\n"
    else:
        formatted += f"💰 TOTAL: No identificado\n"
    
    # Items individuales
    if extracted_data['items']:
        formatted += f"\n📦 ITEMS ({len(extracted_data['items'])}):\n"
        for idx, item in enumerate(extracted_data['items'], 1):
            item_name = item.get('ITEM', item.get('EXPENSE_ROW', 'Sin nombre'))
            item_price = item.get('PRICE', item.get('AMOUNT', 'S/ ?'))
            item_qty = item.get('QUANTITY', '')
            
            if item_qty:
                formatted += f"  {idx}. {item_name} x{item_qty} - {item_price}\n"
            else:
                formatted += f"  {idx}. {item_name} - {item_price}\n"
    
    formatted += "\n💡 Por favor, confirma si quieres registrar este gasto."
    
    return formatted


def handler(event, context):
    """
    Main handler para procesar imágenes con Textract
    """
    try:
        print("=" * 80)
        print("🖼️ TEXTRACT PROCESSOR INVOKED")
        print("=" * 80)
        print(f"Event: {json.dumps(event)}")
        
        # ===== VALIDAR INPUT =====
        bucket = event.get('bucket')
        key = event.get('key')
        
        if not bucket or not key:
            raise ValueError("Missing 'bucket' or 'key' in event")
        
        # ===== VALIDAR ARCHIVO EN S3 =====
        try:
            head_object = s3_client.head_object(Bucket=bucket, Key=key)
            file_size_mb = head_object['ContentLength'] / (1024 * 1024)
            content_type = head_object.get('ContentType', 'unknown')
            
            print(f"📦 File info: size={file_size_mb:.2f}MB, type={content_type}")
            
            if file_size_mb > MAX_FILE_SIZE_MB:
                raise ValueError(f"Archivo muy grande: {file_size_mb:.2f}MB (máximo {MAX_FILE_SIZE_MB}MB)")
            
            if not content_type.startswith('image/'):
                raise ValueError(f"Tipo de archivo no soportado: {content_type}")
                
        except ClientError as e:
            if e.response['Error']['Code'] == 'NoSuchKey':
                raise ValueError(f"Archivo no encontrado: s3://{bucket}/{key}")
            raise
        
        # ===== PROCESAR CON TEXTRACT =====
        extracted_text = None
        extracted_data = None
        
        try:
            # Intentar primero con AnalyzeExpense (mejor para tickets/facturas)
            textract_response = analyze_receipt(bucket, key)
            extracted_data = extract_expense_data(textract_response)
            
        except Exception as e:
            print(f"⚠️ AnalyzeExpense failed: {str(e)}")
            # Fallback a DetectDocumentText
            extracted_text = fallback_text_extraction(bucket, key)
        
        # ===== FORMATEAR RESPUESTA =====
        formatted_output = format_for_agent(extracted_data or {}, extracted_text)
        
        print("\n✅ TEXTRACT PROCESSING COMPLETE")
        print(f"Output preview: {formatted_output[:200]}...")
        print("=" * 80)
        
        return {
            'statusCode': 200,
            'extractedText': formatted_output,
            'rawData': {
                'structured': extracted_data,
                'plainText': extracted_text
            }
        }
        
    except ValueError as e:
        print(f"❌ Validation error: {str(e)}")
        return {
            'statusCode': 400,
            'error': str(e),
            'extractedText': f"❌ Error: {str(e)}"
        }
        
    except Exception as e:
        print(f"❌ UNHANDLED ERROR: {str(e)}")
        traceback.print_exc()
        
        return {
            'statusCode': 500,
            'error': str(e),
            'extractedText': "❌ Error procesando la imagen. Por favor, intenta con otra imagen o escribe el gasto manualmente."
        }