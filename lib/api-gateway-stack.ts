import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import * as dotenv from 'dotenv';
dotenv.config();


export class ApiGatewayStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props?: cdk.StackProps) {
        super(scope, id, props);

        const bedrockAgentId = cdk.Fn.importValue(`${process.env.ENVIRONMENT || 'dev'}-BedrockAgentID`);
        const bedrockAgentAliasId = cdk.Fn.importValue(`${process.env.ENVIRONMENT || 'dev'}-BedrockAgentAliasID`);

        // S3 Bucket para archivos de WhatsApp (imágenes, audio, documentos)
        const mediaBucket = new s3.Bucket(this, 'TwilioMediaBucket', {
            bucketName: `finanbot-twilio-media-${this.account}-${this.region}`,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
            autoDeleteObjects: true,
            lifecycleRules: [{
                expiration: cdk.Duration.days(7), // Auto-delete después de 7 días
            }],
            cors: [{
                allowedOrigins: ['*'],
                allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT],
                allowedHeaders: ['*'],
            }],
        });
        const awsSdkLayer = new lambda.LayerVersion(this, 'AWSSDKLayer', {
            code: lambda.Code.fromAsset('lambda/common-layer/common-layer.zip'),
            compatibleRuntimes: [lambda.Runtime.PYTHON_3_13],
            description: 'A layer containing the AWS SDK library',
        });

                // Lambda para procesar imágenes con Textract
        const textractLambda = new lambda.Function(this, 'TextractLambda', {
            runtime: lambda.Runtime.PYTHON_3_13,
            handler: 'index.handler',
            code: lambda.Code.fromAsset('lambda/lambda-textract'),
            layers: [awsSdkLayer],
            timeout: cdk.Duration.seconds(30),
            environment: {
                REGION: this.region,
            },
        });

        textractLambda.addToRolePolicy(
            new iam.PolicyStatement({
                effect: iam.Effect.ALLOW,
                actions: ['textract:DetectDocumentText', 'textract:AnalyzeExpense'],
                resources: ['*'],
            })
        );

        mediaBucket.grantRead(textractLambda);

        // Lambda para procesar audio con Transcribe
        const transcribeLambda = new lambda.Function(this, 'TranscribeLambda', {
            runtime: lambda.Runtime.PYTHON_3_13,
            handler: 'index.handler',
            code: lambda.Code.fromAsset('lambda/lambda-transcribe'),
            layers: [awsSdkLayer],
            timeout: cdk.Duration.minutes(2),
            environment: {
                REGION: this.region,
            },
        });

        transcribeLambda.addToRolePolicy(
            new iam.PolicyStatement({
                effect: iam.Effect.ALLOW,
                actions: [
                    'transcribe:StartTranscriptionJob',
                    'transcribe:GetTranscriptionJob',
                    'transcribe:DeleteTranscriptionJob',
                ],
                resources: ['*'],
            })
        );

        mediaBucket.grantReadWrite(transcribeLambda);

        // Lambda Router (Twilio Webhook Handler)
        const lambdaRouter = new lambda.Function(this, 'TwilioWebhookHandler', {
            runtime: lambda.Runtime.PYTHON_3_13,
            handler: 'index.handler',
            code: lambda.Code.fromAsset('lambda/lambda-router'),
            layers: [awsSdkLayer],
            timeout: cdk.Duration.minutes(8),
            environment: {
                BEDROCK_AGENT_ID: bedrockAgentId,
                BEDROCK_AGENT_ALIAS_ID: bedrockAgentAliasId,
                TEXTRACT_LAMBDA_ARN: textractLambda.functionArn,
                TRANSCRIBE_LAMBDA_ARN: transcribeLambda.functionArn,
                MEDIA_BUCKET_NAME: mediaBucket.bucketName,
                TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID!,
                TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN!,
                TWILIO_PHONE_NUMBER: process.env.TWILIO_PHONE_NUMBER!,
                REGION: this.region,
            },
        });


        lambdaRouter.addToRolePolicy(
            new iam.PolicyStatement({
                effect: iam.Effect.ALLOW,
                actions: ['bedrock:InvokeAgent'],
                resources: [
                    `arn:aws:bedrock:${this.region}:${this.account}:agent/${bedrockAgentId}`,
                    `arn:aws:bedrock:${this.region}:${this.account}:agent-alias/${bedrockAgentId}/*`,
                ],
            })
        );

        lambdaRouter.addToRolePolicy(
            new iam.PolicyStatement({
                effect: iam.Effect.ALLOW,
                actions: ['lambda:InvokeFunction'],
                resources: [
                    textractLambda.functionArn,
                    transcribeLambda.functionArn,
                ],
            })
        );

        mediaBucket.grantReadWrite(lambdaRouter);

        // API Gateway (Twilio Webhook endpoint)
        const api = new apigateway.RestApi(this, 'TwilioWebhookApi', {
            restApiName: 'FinanBot Twilio Webhook',
            description: 'API to handle Twilio WhatsApp messages',
            defaultCorsPreflightOptions: {
                allowOrigins: apigateway.Cors.ALL_ORIGINS,
                allowCredentials: true,
                allowHeaders: ['Content-Type', 'X-Twilio-Signature'],
                allowMethods: ['POST', 'OPTIONS'],
            },
        });

        const webhookResource = api.root.addResource('webhook');
        webhookResource.addMethod('POST', new apigateway.LambdaIntegration(lambdaRouter));

        new cdk.CfnOutput(this, 'TwilioWebhookUrl', {
            value: `${api.url}webhook`,
            description: 'Twilio Webhook URL (configure in Twilio Console)',
            exportName: `${process.env.ENVIRONMENT || 'dev'}-TwilioWebhookUrl`,
        });

        new cdk.CfnOutput(this, 'MediaBucketName', {
            value: mediaBucket.bucketName,
            description: 'S3 Bucket for Twilio media files',
        });

        new cdk.CfnOutput(this, 'TextractLambdaArn', {
            value: textractLambda.functionArn,
            description: 'Textract Lambda ARN',
        });

        new cdk.CfnOutput(this, 'TranscribeLambdaArn', {
            value: transcribeLambda.functionArn,
            description: 'Transcribe Lambda ARN',
        });

    }
}
