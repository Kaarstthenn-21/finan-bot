import json
import boto3
import os
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
import hashlib
import hmac
import base64
from botocore.exceptions import ClientError
import traceback

# ==========================================
# CONFIGURACIÓN Y CLIENTES
# ==========================================
bedrock_agent_runtime = boto3.client('bedrock-agent-runtime', region_name=os.environ['REGION'])
lambda_client = boto3.client('lambda')
s3_client = boto3.client('s3')

# Variables de Entorno
AGENT_ID = os.environ['BEDROCK_AGENT_ID']
AGENT_ALIAS_ID = os.environ['BEDROCK_AGENT_ALIAS_ID']
TEXTRACT_LAMBDA = os.environ.get('TEXTRACT_LAMBDA_ARN')
TRANSCRIBE_LAMBDA = os.environ.get('TRANSCRIBE_LAMBDA_ARN')
MEDIA_BUCKET = os.environ['MEDIA_BUCKET_NAME']
TWILIO_ACCOUNT_SID = os.environ['TWILIO_ACCOUNT_SID']
TWILIO_AUTH_TOKEN = os.environ['TWILIO_AUTH_TOKEN']
TWILIO_PHONE_NUMBER = os.environ.get('TWILIO_PHONE_NUMBER', '')

# Constantes
MAX_MEDIA_SIZE_MB = 15
SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/jpg']
SUPPORTED_AUDIO_TYPES = ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/amr']
TWILIO_MESSAGE_LIMIT = 1600

class TwilioWebhookError(Exception):
    pass

# ==========================================
# FUNCIONES AUXILIARES
# ==========================================

def send_twilio_message(to_number, message_body):
    """
    Envía un mensaje usando la API de Twilio directamente.
    Esto es crucial para evitar Timeouts del Webhook.
    """
    try:
        url = f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_ACCOUNT_SID}/Messages.json"
        
        # Autenticación Basic Auth
        auth_string = f"{TWILIO_ACCOUNT_SID}:{TWILIO_AUTH_TOKEN}"
        auth_base64 = base64.b64encode(auth_string.encode('utf-8')).decode('utf-8')
        
        data = urllib.parse.urlencode({
            'From': TWILIO_PHONE_NUMBER, # Tu número de Sandbox/Twilio
            'To': to_number,             # El número del usuario (whatsapp:+51...)
            'Body': message_body[:TWILIO_MESSAGE_LIMIT]
        }).encode('utf-8')
        
        request = urllib.request.Request(url, data=data, method='POST')
        request.add_header('Authorization', f'Basic {auth_base64}')
        request.add_header('Content-Type', 'application/x-www-form-urlencoded')
        
        with urllib.request.urlopen(request, timeout=10) as response:
            result = json.loads(response.read().decode('utf-8'))
            print(f"✅ Message sent via API: SID={result.get('sid')}")
            return True
            
    except Exception as e:
        print(f"❌ Error sending Twilio message API: {str(e)}")
        return False

def download_twilio_media(media_url, media_sid, content_type):
    """Descarga el archivo desde Twilio y lo sube a S3"""
    try:
        print(f"📥 Downloading media from: {media_url} ({content_type})")
        
        if content_type not in SUPPORTED_IMAGE_TYPES + SUPPORTED_AUDIO_TYPES:
            print(f"⚠️ Unsupported media type: {content_type}")
            return None
        
        auth_string = f"{TWILIO_ACCOUNT_SID}:{TWILIO_AUTH_TOKEN}"
        auth_bytes = auth_string.encode('utf-8')
        auth_base64 = base64.b64encode(auth_bytes).decode('utf-8')
        
        request = urllib.request.Request(media_url)
        request.add_header('Authorization', f'Basic {auth_base64}')
        
        with urllib.request.urlopen(request, timeout=30) as response:
            media_data = response.read()
            actual_content_type = response.headers.get('Content-Type', content_type)
        
        media_size_mb = len(media_data) / (1024 * 1024)
        if media_size_mb > MAX_MEDIA_SIZE_MB:
            print(f"⚠️ Media too large: {media_size_mb:.2f}MB")
            return None
        
        extension_map = {
            'image/jpeg': 'jpg', 'image/png': 'png', 'image/jpg': 'jpg',
            'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'mp4', 'audio/amr': 'amr',
        }
        extension = extension_map.get(actual_content_type, 'bin')
        
        timestamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
        s3_key = f"twilio-media/{timestamp}-{media_sid}.{extension}"
        
        s3_client.put_object(
            Bucket=MEDIA_BUCKET,
            Key=s3_key,
            Body=media_data,
            ContentType=actual_content_type,
            Metadata={'source': 'twilio', 'media_sid': media_sid}
        )
        
        print(f"✅ Media uploaded to S3: s3://{MEDIA_BUCKET}/{s3_key}")
        
        return {
            'bucket': MEDIA_BUCKET,
            'key': s3_key,
            'type': actual_content_type
        }
    except Exception as e:
        print(f"❌ Error downloading media: {str(e)}")
        traceback.print_exc()
        return None

def invoke_processor_lambda(lambda_arn, payload):
    try:
        function_name = lambda_arn.split(':')[-1]
        print(f"🔄 Invoking {function_name}...")
        
        response = lambda_client.invoke(
            FunctionName=lambda_arn,
            InvocationType='RequestResponse',
            Payload=json.dumps(payload)
        )
        
        payload_response = json.loads(response['Payload'].read())
        if payload_response.get('statusCode', 500) != 200:
            print(f"❌ Lambda Status {payload_response.get('statusCode')}")
            return None
        
        print(f"✅ {function_name} completed")
        return payload_response
    except Exception as e:
        print(f"❌ Error invoking Lambda: {str(e)}")
        return None

def invoke_bedrock_agent(session_id, user_message, current_date, user_phone):
    print(f"🔍 Invoking Bedrock Agent for {user_phone}")
    try:
        augmented_input = f"""
        <system_time_context>
        {current_date}
        </system_time_context>
        {user_message}
        """
        
        response = bedrock_agent_runtime.invoke_agent(
            agentId=AGENT_ID,
            agentAliasId=AGENT_ALIAS_ID,
            sessionId=session_id,
            inputText=augmented_input,
            sessionState={
                'sessionAttributes': {
                    'currentDate': current_date,
                    'userPhone': user_phone # ✅ CRÍTICO: Identidad inyectada
                }
            }
        )
        
        agent_response = ""
        for event_stream in response.get('completion', []):
            if 'chunk' in event_stream:
                chunk_data = event_stream['chunk']
                if 'bytes' in chunk_data:
                    agent_response += chunk_data['bytes'].decode('utf-8')
        
        return agent_response if agent_response else "No pude procesar la respuesta."
    except Exception as e:
        print(f"❌ Error invoking Bedrock: {str(e)}")
        return "Tuve un problema conectando con mi cerebro digital."

def create_twiml_response(message):
    if len(message) > TWILIO_MESSAGE_LIMIT:
        message = message[:TWILIO_MESSAGE_LIMIT - 50] + "\n\n...(truncado)"
    return f'<?xml version="1.0" encoding="UTF-8"?><Response><Message>{message}</Message></Response>'

# ==========================================
# MAIN HANDLER
# ==========================================
def handler(event, context):
    try: 
        body = urllib.parse.parse_qs(event.get('body', ''))
        
        from_number = body.get('From', [''])[0]
        message_body = body.get('Body', [''])[0]
        num_media = int(body.get('NumMedia', ['0'])[0])
        message_sid = body.get('MessageSid', ['unknown'])[0]
        
        if not from_number:
            return {'statusCode': 400, 'body': 'Missing From'}
        
        user_phone = from_number.replace('whatsapp:', '')
        session_id = user_phone.replace('+', '') 

        # Fecha Perú
        peru_time = datetime.now(timezone.utc) - timedelta(hours=5)
        current_date = peru_time.strftime('%Y-%m-%d')
        
        print(f"📅 Date: {current_date}, User: {user_phone}")
        
        user_message = message_body if message_body else ""
        
        # Procesar Media
        if num_media > 0:
            print(f"📎 Processing {num_media} media...")
            media_url = body.get('MediaUrl0', [''])[0]
            media_content_type = body.get('MediaContentType0', [''])[0]
            media_info = download_twilio_media(media_url, message_sid, media_content_type) 
            
            if media_info:
                if media_info['type'] in SUPPORTED_IMAGE_TYPES and TEXTRACT_LAMBDA:
                    res = invoke_processor_lambda(TEXTRACT_LAMBDA, {'bucket': media_info['bucket'], 'key': media_info['key']})
                    if res and res.get('statusCode') == 200:
                        user_message = f"{message_body}\n\n[IMAGEN]:\n{res.get('extractedText', '')}"
                elif media_info['type'] in SUPPORTED_AUDIO_TYPES and TRANSCRIBE_LAMBDA:
                    res = invoke_processor_lambda(TRANSCRIBE_LAMBDA, {'bucket': media_info['bucket'], 'key': media_info['key']})
                    if res and res.get('statusCode') == 200:
                        user_message = f"[AUDIO]: {res.get('transcription', '')}"
        
        if not user_message.strip():
            return {
                'statusCode': 200, 
                'headers': {'Content-Type': 'application/xml'},
                'body': create_twiml_response("👋 ¡Hola! Envíame datos.")
            }
        
        # 4. Invocar Agente
        print("🧠 Invoking Agent...")
        agent_response = invoke_bedrock_agent(session_id, user_message, current_date, user_phone)
        
        # ==================================================================
        # ✅ LÓGICA ANTI-TIMEOUT (LA SOLUCIÓN)
        # ==================================================================
        print(f"🚀 Intentando enviar respuesta vía API para evitar Timeout...")
        
        # 1. Intentamos enviar por API Directa
        api_success = send_twilio_message(from_number, agent_response)
        
        if api_success:
            print("✅ Enviado por API. Retornando TwiML vacío para cerrar webhook.")
            # Si se envió por API, a Twilio (webhook) le decimos "No hagas nada más"
            return {
                'statusCode': 200,
                'headers': {'Content-Type': 'application/xml'},
                'body': '<Response></Response>' 
            }
        else:
            print("⚠️ Falló API. Retornando TwiML clásico (Riesgo de Timeout).")
            # Solo si falla la API, intentamos el método clásico
            return {
                'statusCode': 200,
                'headers': {'Content-Type': 'application/xml'},
                'body': create_twiml_response(agent_response)
            }
        
    except Exception as e:
        print(f"❌ ERROR: {str(e)}")
        traceback.print_exc()
        return {
            'statusCode': 500,
            'headers': {'Content-Type': 'application/xml'},
            'body': create_twiml_response("❌ Error interno.")
        }