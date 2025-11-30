import json
import boto3
import os
import urllib.parse
import urllib.request
from datetime import datetime, timezone
import hashlib
import hmac
import base64
from botocore.exceptions import ClientError
import traceback

# ===== CLIENTS =====
bedrock_agent_runtime = boto3.client('bedrock-agent-runtime', region_name=os.environ['REGION'])
lambda_client = boto3.client('lambda')
s3_client = boto3.client('s3')

# ===== ENVIRONMENT VARIABLES =====
AGENT_ID = os.environ['BEDROCK_AGENT_ID']
AGENT_ALIAS_ID = os.environ['BEDROCK_AGENT_ALIAS_ID']
TEXTRACT_LAMBDA = os.environ['TEXTRACT_LAMBDA_ARN']
TRANSCRIBE_LAMBDA = os.environ['TRANSCRIBE_LAMBDA_ARN']
MEDIA_BUCKET = os.environ['MEDIA_BUCKET_NAME']
TWILIO_ACCOUNT_SID = os.environ['TWILIO_ACCOUNT_SID']
TWILIO_AUTH_TOKEN = os.environ['TWILIO_AUTH_TOKEN']
TWILIO_PHONE_NUMBER = os.environ['TWILIO_PHONE_NUMBER']  # ✅ AGREGADO

# ===== CONSTANTS =====
MAX_MEDIA_SIZE_MB = 15
SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/jpg']
SUPPORTED_AUDIO_TYPES = ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/amr']
TWILIO_MESSAGE_LIMIT = 1600


class TwilioWebhookError(Exception):
    """Custom exception for Twilio webhook errors"""
    pass


def send_twilio_message(to_number, message_body):
    """
    Envía un mensaje de WhatsApp usando la API de Twilio (opcional para respuestas proactivas)
    Para webhooks normales, usa TwiML en el response
    """
    try:
        # Twilio Messaging API endpoint
        url = f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_ACCOUNT_SID}/Messages.json"
        
        # Autenticación básica
        auth_string = f"{TWILIO_ACCOUNT_SID}:{TWILIO_AUTH_TOKEN}"
        auth_base64 = base64.b64encode(auth_string.encode('utf-8')).decode('utf-8')
        
        # Datos del mensaje
        data = urllib.parse.urlencode({
            'From': TWILIO_PHONE_NUMBER,
            'To': to_number,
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
        print(f"❌ Error sending Twilio message: {str(e)}")
        return False


def validate_twilio_signature(event):
    """
    Valida que el request provenga genuinamente de Twilio
    """
    try:
        signature = event.get('headers', {}).get('X-Twilio-Signature', '')
        if not signature:
            print("⚠️ No Twilio signature found in headers")
            return False
        
        url = f"https://{event['headers']['Host']}{event['requestContext']['path']}"
        body = event.get('body', '')
        
        params = urllib.parse.parse_qs(body)
        params_sorted = sorted(params.items())
        data = ''.join([f'{k}{"".join(v)}' for k, v in params_sorted])
        
        expected_signature = base64.b64encode(
            hmac.new(
                TWILIO_AUTH_TOKEN.encode('utf-8'),
                (url + data).encode('utf-8'),
                hashlib.sha1
            ).digest()
        ).decode('utf-8')
        
        is_valid = hmac.compare_digest(signature, expected_signature)
        
        if not is_valid:
            print(f"❌ Invalid Twilio signature")
        
        return is_valid
        
    except Exception as e:
        print(f"❌ Error validating Twilio signature: {str(e)}")
        return False


def download_twilio_media(media_url, media_sid, content_type):
    """
    Descarga media de Twilio y la sube a S3
    """
    try:
        print(f"📥 Downloading media: {media_sid} ({content_type})")
        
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
            'image/jpeg': 'jpg',
            'image/png': 'png',
            'image/jpg': 'jpg',
            'audio/ogg': 'ogg',
            'audio/mpeg': 'mp3',
            'audio/mp4': 'mp4',
            'audio/amr': 'amr',
        }
        extension = extension_map.get(actual_content_type, 'bin')
        
        timestamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
        s3_key = f"twilio-media/{timestamp}-{media_sid}.{extension}"
        
        s3_client.put_object(
            Bucket=MEDIA_BUCKET,
            Key=s3_key,
            Body=media_data,
            ContentType=actual_content_type,
            Metadata={
                'source': 'twilio',
                'media_sid': media_sid,
                'size_mb': str(round(media_size_mb, 2))
            }
        )
        
        print(f"✅ Media uploaded to S3: s3://{MEDIA_BUCKET}/{s3_key}")
        
        return {
            'bucket': MEDIA_BUCKET,
            'key': s3_key,
            'type': actual_content_type,
            'extension': extension,
            'size_mb': media_size_mb
        }
        
    except Exception as e:
        print(f"❌ Error downloading media: {str(e)}")
        traceback.print_exc()
        return None


def invoke_processor_lambda(lambda_arn, payload):
    """Invoca Lambda de procesamiento"""
    try:
        function_name = lambda_arn.split(':')[-1]
        print(f"🔄 Invoking {function_name}...")
        
        response = lambda_client.invoke(
            FunctionName=lambda_arn,
            InvocationType='RequestResponse',
            Payload=json.dumps(payload)
        )
        
        payload_response = json.loads(response['Payload'].read())
        
        if 'FunctionError' in response:
            print(f"❌ Lambda error: {payload_response}")
            return None
        
        if payload_response.get('statusCode', 500) != 200:
            print(f"❌ Status {payload_response.get('statusCode')}")
            return None
        
        print(f"✅ {function_name} completed")
        return payload_response
    except Exception as e:
        print(f"❌ Error invoking Lambda: {str(e)}")
        traceback.print_exc()
        return None


def invoke_bedrock_agent(session_id, user_message, current_date):
    """Invoca Bedrock Agent"""
    print("🔍 Invoking Bedrock Agent with session_id:", user_message)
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
                    'currentDate': current_date
                }
            }
        )
        
        agent_response = ""
        for event_stream in response.get('completion', []):
            if 'chunk' in event_stream:
                chunk_data = event_stream['chunk']
                if 'bytes' in chunk_data:
                    agent_response += chunk_data['bytes'].decode('utf-8')
        
        if not agent_response:
            return "Lo siento, no pude procesar tu solicitud."
        
        print(f"✅ Agent responded: {agent_response[:100]}...")
        return agent_response
    except ClientError as e:
        error_code = e.response['Error']['Code']
        print(f"❌ Bedrock error [{error_code}]: {str(e)}")
        
        if error_code == 'ThrottlingException':
            return "⚠️ Muchas solicitudes. Espera unos segundos."
        elif error_code == 'ValidationException':
            return "❌ Error con tu mensaje. ¿Puedes reformularlo?"
        else:
            return "❌ Error procesando tu solicitud."
    except Exception as e:
        print(f"❌ Error invoking Bedrock: {str(e)}")
        traceback.print_exc()
        return "❌ Error inesperado."


def create_twiml_response(message):
    """Crea respuesta TwiML para Twilio"""
    if len(message) > TWILIO_MESSAGE_LIMIT:
        message = message[:TWILIO_MESSAGE_LIMIT - 50] + "\n\n...(truncado)"
    
    return f'''<?xml version="1.0" encoding="UTF-8"?>
<Response>
    <Message>{message}</Message>
</Response>'''


def handler(event, context):
    """Main handler"""
    try: 
        # ===== PARSEAR DATOS DE TWILIO =====
        body = urllib.parse.parse_qs(event.get('body', ''))
        
        from_number = body.get('From', [''])[0]
        message_body = body.get('Body', [''])[0]
        num_media = int(body.get('NumMedia', ['0'])[0])
        message_sid = body.get('MessageSid', ['unknown'])[0]
        
        if not from_number:
            raise TwilioWebhookError("Missing 'From' parameter")
        
        session_id = from_number.replace('whatsapp:', '').replace('+', '')
        current_date = datetime.now(timezone.utc).strftime('%Y-%m-%d')
       
        print(f"************************* 📅 Date: {current_date}")
        
        user_message = message_body if message_body else ""
        
        # ===== PROCESAR MEDIOS =====
        if num_media > 0:
            print(f"\n📎 Processing {num_media} media file(s)...")
            
            media_url = body.get('MediaUrl0', [''])[0]
            media_content_type = body.get('MediaContentType0', [''])[0]
            
            media_info = download_twilio_media(media_url, message_sid, media_content_type)
            
            if not media_info:
                return {
                    'statusCode': 200,
                    'headers': {'Content-Type': 'application/xml'},
                    'body': create_twiml_response(
                        "⚠️ No pude procesar el archivo. Envía JPG/PNG o audio MP3/OGG."
                    )
                }
            
            if media_info['type'] in SUPPORTED_IMAGE_TYPES:
                print("\n🖼️ Processing IMAGE...")
                textract_result = invoke_processor_lambda(
                    TEXTRACT_LAMBDA_ARN,
                    {'bucket': media_info['bucket'], 'key': media_info['key']}
                )
                
                if textract_result and textract_result.get('statusCode') == 200:
                    extracted_text = textract_result.get('extractedText', '')
                    user_message = f"{message_body}\n\n[IMAGEN - Texto extraído]:\n{extracted_text}"
                else:
                    user_message = f"{message_body}\n\n⚠️ No pude procesar la imagen."
            
            elif media_info['type'] in SUPPORTED_AUDIO_TYPES:
                print("\n🎤 Processing AUDIO...")
                transcribe_result = invoke_processor_lambda(
                    TRANSCRIBE_LAMBDA_ARN,
                    {'bucket': media_info['bucket'], 'key': media_info['key']}
                )
                
                if transcribe_result and transcribe_result.get('statusCode') == 200:
                    transcription = transcribe_result.get('transcription', '')
                    user_message = f"[AUDIO]: {transcription}"
                else:
                    user_message = "⚠️ No pude transcribir el audio."
        
        # ===== VALIDAR MENSAJE =====
        if not user_message.strip():
            return {
                'statusCode': 200,
                'headers': {'Content-Type': 'application/xml'},
                'body': create_twiml_response("👋 ¡Hola! Escribe o envía audio para registrar gastos.")
            }
        
        # ===== INVOCAR BEDROCK AGENT =====
        print("\n" + "=" * 80)
        agent_response = invoke_bedrock_agent(session_id, user_message, current_date)
        
        # ===== RESPONDER =====
        print("\n✅ SENDING RESPONSE")
        print(f"Response: {agent_response[:200]}...")
        print("=" * 80)
        
        return {
            'statusCode': 200,
            'headers': {'Content-Type': 'application/xml'},
            'body': create_twiml_response(agent_response)
        }
        
    except TwilioWebhookError as e:
        print(f"❌ Twilio error: {str(e)}")
        return {
            'statusCode': 400,
            'headers': {'Content-Type': 'application/xml'},
            'body': create_twiml_response(f"❌ Error: {str(e)}")
        }
    except Exception as e:
        print(f"❌ ERROR: {str(e)}")
        traceback.print_exc()
        
        return {
            'statusCode': 500,
            'headers': {'Content-Type': 'application/xml'},
            'body': create_twiml_response("❌ Error inesperado. Intenta de nuevo.")
        }