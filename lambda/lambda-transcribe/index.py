import json
import boto3
import os
import time
import uuid
import urllib.request
from botocore.exceptions import ClientError
import traceback

# ===== CLIENTS =====
transcribe_client = boto3.client('transcribe', region_name=os.environ['REGION'])
s3_client = boto3.client('s3')

# ===== CONSTANTS =====
MAX_POLLING_ATTEMPTS = 30  # 60 * 2 segundos = 2 minutos max
POLLING_INTERVAL = 0.5  # segundos
SUPPORTED_FORMATS = ['mp3', 'mp4', 'wav', 'flac', 'ogg', 'amr', 'webm']


def start_transcription(bucket, key, job_name):
    """
    Inicia un trabajo de transcripción en AWS Transcribe
    """
    try:
        # Detectar formato de audio
        file_extension = key.split('.')[-1].lower()
        
        if file_extension not in SUPPORTED_FORMATS:
            raise ValueError(f"Formato de audio no soportado: {file_extension}")
        
        media_format_map = {
            'mp3': 'mp3', 'mp4': 'mp4', 'wav': 'wav',
            'flac': 'flac', 'ogg': 'ogg', 'amr': 'amr', 'webm': 'webm'
        }
        media_format = media_format_map.get(file_extension, 'mp3')
        
        job_uri = f"s3://{bucket}/{key}"
        
        print(f"🎙️ Starting transcription job: {job_name}")
        print(f"   URI: {job_uri}")
        print(f"   Format: {media_format}")
        
        transcribe_client.start_transcription_job(
            TranscriptionJobName=job_name,
            Media={'MediaFileUri': job_uri},
            MediaFormat=media_format,
            # ---------------------------------------------------------
            # ✅ CORRECCIÓN: Cambiamos 'es-PE' por 'es-US'
            # 'es-US' es el estándar para LatAm en AWS Transcribe Batch
            # ---------------------------------------------------------
            LanguageCode='es-US',  
            Settings={
                'ShowSpeakerLabels': False,
                'ChannelIdentification': False,
                'ShowAlternatives': False
            }
        )
        
        print(f"✅ Transcription job started successfully")
        
    except ClientError as e:
        error_code = e.response['Error']['Code']
        print(f"❌ Transcribe error [{error_code}]: {str(e)}")
        
        if error_code == 'ConflictException':
            print("⚠️ Job already exists, will try to get results")
            return
        elif error_code == 'BadRequestException':
            raise ValueError(f"Error de solicitud a Transcribe: {str(e)}")
        elif error_code == 'LimitExceededException':
            raise Exception("Límite de trabajos de transcripción alcanzado. Intenta en unos minutos.")
        else:
            raise Exception(f"Error iniciando transcripción: {error_code} - {str(e)}")
            
    except Exception as e:
        print(f"❌ Unexpected error starting transcription: {str(e)}")
        raise


def wait_for_transcription(job_name):
    """
    Espera a que el trabajo de transcripción termine (polling)
    """
    print(f"⏳ Waiting for transcription job: {job_name}")
    
    for attempt in range(MAX_POLLING_ATTEMPTS):
        try:
            response = transcribe_client.get_transcription_job(
                TranscriptionJobName=job_name
            )
            
            job = response['TranscriptionJob']
            status = job['TranscriptionJobStatus']
            
            print(f"   Attempt {attempt + 1}/{MAX_POLLING_ATTEMPTS}: Status = {status}")
            
            if status == 'COMPLETED':
                print(f"✅ Transcription completed!")
                transcript_uri = job['Transcript']['TranscriptFileUri']
                return transcript_uri
            
            elif status == 'FAILED':
                failure_reason = job.get('FailureReason', 'Unknown error')
                raise Exception(f"Transcripción falló: {failure_reason}")
            
            elif status == 'IN_PROGRESS':
                time.sleep(POLLING_INTERVAL)
            
            else:
                print(f"⚠️ Unexpected status: {status}")
                time.sleep(POLLING_INTERVAL)
                
        except ClientError as e:
            error_code = e.response['Error']['Code']
            if error_code == 'BadRequestException':
                raise Exception(f"Trabajo de transcripción no encontrado: {job_name}")
            raise
    
    # Timeout
    raise Exception(f"Transcripción excedió el tiempo máximo de espera ({MAX_POLLING_ATTEMPTS * POLLING_INTERVAL}s)")


def get_transcript_text(transcript_uri):
    """
    Descarga y parsea el JSON de transcripción
    """
    try:
        print(f"📥 Downloading transcript from: {transcript_uri}")
        
        with urllib.request.urlopen(transcript_uri, timeout=30) as response:
            transcript_json = json.loads(response.read().decode('utf-8'))
        
        # Extraer texto transcrito
        transcripts = transcript_json.get('results', {}).get('transcripts', [])
        
        if not transcripts:
            raise Exception("No se encontró texto transcrito en la respuesta")
        
        transcript_text = transcripts[0].get('transcript', '')
        
        if not transcript_text.strip():
            raise Exception("La transcripción está vacía")
        
        print(f"✅ Transcript extracted: {transcript_text[:100]}...")
        
        return transcript_text
        
    except urllib.error.URLError as e:
        print(f"❌ Network error downloading transcript: {str(e)}")
        raise Exception("Error descargando el resultado de la transcripción")
        
    except json.JSONDecodeError as e:
        print(f"❌ JSON decode error: {str(e)}")
        raise Exception("Error parseando el resultado de la transcripción")
        
    except Exception as e:
        print(f"❌ Error getting transcript: {str(e)}")
        raise


def cleanup_transcription_job(job_name):
    """
    Elimina el trabajo de transcripción para no acumular en la cuenta
    """
    try:
        transcribe_client.delete_transcription_job(
            TranscriptionJobName=job_name
        )
        print(f"🗑️ Transcription job deleted: {job_name}")
    except Exception as e:
        print(f"⚠️ Error deleting transcription job: {str(e)}")
        # No propagar el error, es solo limpieza


def handler(event, context):
    """
    Main handler para procesar audio con AWS Transcribe
    """
    job_name = None
    
    try:
        print("=" * 80)
        print("🎤 TRANSCRIBE PROCESSOR INVOKED")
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
            
            # Transcribe soporta hasta 2GB, pero limitamos a 10MB para WhatsApp
            if file_size_mb > 10:
                raise ValueError(f"Archivo muy grande: {file_size_mb:.2f}MB (máximo 10MB)")
                
        except ClientError as e:
            if e.response['Error']['Code'] == 'NoSuchKey':
                raise ValueError(f"Archivo no encontrado: s3://{bucket}/{key}")
            raise
        
        # ===== GENERAR JOB NAME ÚNICO =====
        job_name = f"finanbot-{uuid.uuid4()}"
        
        # ===== INICIAR TRANSCRIPCIÓN =====
        start_transcription(bucket, key, job_name)
        
        # ===== ESPERAR RESULTADO =====
        transcript_uri = wait_for_transcription(job_name)
        
        # ===== OBTENER TEXTO =====
        transcription_text = get_transcript_text(transcript_uri)
        
        # ===== LIMPIAR =====
        cleanup_transcription_job(job_name)
        
        print("\n✅ TRANSCRIPTION COMPLETE")
        print(f"Transcription: {transcription_text}")
        print("=" * 80)
        
        return {
            'statusCode': 200,
            'transcription': transcription_text
        }
        
    except ValueError as e:
        print(f"❌ Validation error: {str(e)}")
        
        # Cleanup si existe
        if job_name:
            cleanup_transcription_job(job_name)
        
        return {
            'statusCode': 400,
            'error': str(e),
            'transcription': ''
        }
        
    except Exception as e:
        print(f"❌ UNHANDLED ERROR: {str(e)}")
        traceback.print_exc()
        
        # Cleanup si existe
        if job_name:
            cleanup_transcription_job(job_name)
        
        return {
            'statusCode': 500,
            'error': str(e),
            'transcription': ''
        }