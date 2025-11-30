import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as lambda from 'aws-cdk-lib/aws-lambda';

export class FinanBotKnowledgeBaseStack extends cdk.Stack {
  public readonly knowledgeBaseId: string;
  public readonly knowledgeBaseArn: string;
  public readonly dataSourceId: string;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const env = process.env.ENVIRONMENT || 'dev';
    const collectionName = `${env}-finan-bot-kb`;

    // ===== S3 BUCKET PARA DOCUMENTACIÓN =====
    const knowledgeBucket = new s3.Bucket(this, 'FinanBotKnowledgeBucket', {
      bucketName: `${env}-finan-bot-knowledge-${this.account}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      versioned: false,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    });

    // ===== SUBIR DOCUMENTACIÓN AUTOMÁTICAMENTE =====
    new s3deploy.BucketDeployment(this, 'DeployKnowledgeDocs', {
      sources: [s3deploy.Source.asset('./knowledge-base')],
      destinationBucket: knowledgeBucket,
      destinationKeyPrefix: 'docs/',
    });

    // ===== CREAR OPENSEARCH SERVERLESS COLLECTION =====
    // Nota: OpenSearch Serverless se crea mejor via AWS CLI o Console
    // porque CDK L2 aún no tiene soporte completo. Usaremos Custom Resource.
    
    const createCollectionLambda = new lambda.Function(this, 'CreateOSSCollectionLambda', {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'index.handler',
      code: lambda.Code.fromInline(`
import boto3
import json
import cfnresponse

def handler(event, context):
    client = boto3.client('opensearchserverless')
    collection_name = event['ResourceProperties']['CollectionName']
    
    try:
        if event['RequestType'] == 'Create':
            # Create collection
            response = client.create_collection(
                name=collection_name,
                type='VECTORSEARCH',
                description='Vector store for Finan-Bot Knowledge Base'
            )
            collection_id = response['createCollectionDetail']['id']
            collection_arn = response['createCollectionDetail']['arn']
            
            # Wait for collection to be active
            waiter = client.get_waiter('collection_active')
            waiter.wait(id=collection_id)
            
            cfnresponse.send(event, context, cfnresponse.SUCCESS, {
                'CollectionId': collection_id,
                'CollectionArn': collection_arn
            })
        elif event['RequestType'] == 'Delete':
            # Delete collection
            try:
                client.delete_collection(id=event['PhysicalResourceId'])
            except:
                pass
            cfnresponse.send(event, context, cfnresponse.SUCCESS, {})
        else:
            cfnresponse.send(event, context, cfnresponse.SUCCESS, {})
    except Exception as e:
        print(f"Error: {str(e)}")
        cfnresponse.send(event, context, cfnresponse.FAILED, {'Error': str(e)})
`),
      timeout: cdk.Duration.minutes(10),
      initialPolicy: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: [
            'aoss:CreateCollection',
            'aoss:DeleteCollection',
            'aoss:BatchGetCollection',
            'aoss:UpdateCollection',
            'aoss:ListCollections',
          ],
          resources: ['*'],
        }),
      ],
    });

    const ossCollection = new cdk.CustomResource(this, 'OSSCollection', {
      serviceToken: createCollectionLambda.functionArn,
      properties: {
        CollectionName: collectionName,
      },
    });

    // ===== ROLE PARA KNOWLEDGE BASE =====
    const knowledgeBaseRole = new iam.Role(this, 'KnowledgeBaseRole', {
      assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com'),
      description: 'Role for Bedrock Knowledge Base to access S3 and embeddings',
    });

    // Permisos para leer del bucket
    knowledgeBucket.grantRead(knowledgeBaseRole);

    // Permisos para usar modelos de embeddings
    knowledgeBaseRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
        ],
      })
    );

    // Permisos para OpenSearch Serverless
    knowledgeBaseRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['aoss:APIAccessAll'],
        resources: [ossCollection.getAttString('CollectionArn')],
      })
    );

    // ===== KNOWLEDGE BASE =====
    const knowledgeBase = new bedrock.CfnKnowledgeBase(this, 'FinanBotKnowledgeBase', {
      name: `${env}-finan-bot-knowledge-base`,
      description: 'Knowledge base with date handling and category mapping guidelines for Finan-Bot agent',
      roleArn: knowledgeBaseRole.roleArn,
      knowledgeBaseConfiguration: {
        type: 'VECTOR',
        vectorKnowledgeBaseConfiguration: {
          embeddingModelArn: `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
        },
      },
      storageConfiguration: {
        type: 'OPENSEARCH_SERVERLESS',
        opensearchServerlessConfiguration: {
          collectionArn: ossCollection.getAttString('CollectionArn'),
          vectorIndexName: 'bedrock-knowledge-base-default-index',
          fieldMapping: {
            vectorField: 'bedrock-knowledge-base-default-vector',
            textField: 'AMAZON_BEDROCK_TEXT_CHUNK',
            metadataField: 'AMAZON_BEDROCK_METADATA',
          },
        },
      },
    });

    knowledgeBase.addDependency(ossCollection as any);

    // ===== DATA SOURCE (S3) =====
    const dataSource = new bedrock.CfnDataSource(this, 'FinanBotKBDataSource', {
      name: `${env}-finan-bot-docs`,
      description: 'S3 data source containing Finan-Bot documentation',
      knowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
      dataSourceConfiguration: {
        type: 'S3',
        s3Configuration: {
          bucketArn: knowledgeBucket.bucketArn,
          inclusionPrefixes: ['docs/'],
        },
      },
    });

    dataSource.addDependency(knowledgeBase);

    // ===== OUTPUTS =====
    this.knowledgeBaseId = knowledgeBase.attrKnowledgeBaseId;
    this.knowledgeBaseArn = knowledgeBase.attrKnowledgeBaseArn;
    this.dataSourceId = dataSource.attrDataSourceId;

    new cdk.CfnOutput(this, 'KnowledgeBaseId', {
      value: this.knowledgeBaseId,
      exportName: `${env}-FinanBotKnowledgeBaseId`,
      description: 'ID of the Finan-Bot Knowledge Base',
    });

    new cdk.CfnOutput(this, 'KnowledgeBaseArn', {
      value: this.knowledgeBaseArn,
      exportName: `${env}-FinanBotKnowledgeBaseArn`,
      description: 'ARN of the Finan-Bot Knowledge Base',
    });

    new cdk.CfnOutput(this, 'KnowledgeBucketName', {
      value: knowledgeBucket.bucketName,
      exportName: `${env}-FinanBotKnowledgeBucketName`,
      description: 'S3 bucket containing knowledge base documents',
    });

    new cdk.CfnOutput(this, 'DataSourceId', {
      value: this.dataSourceId,
      description: 'ID of the Knowledge Base Data Source',
    });

    new cdk.CfnOutput(this, 'SyncDataSourceCommand', {
      value: `aws bedrock-agent start-ingestion-job --knowledge-base-id ${this.knowledgeBaseId} --data-source-id ${this.dataSourceId} --region ${this.region}`,
      description: 'Command to sync/ingest the knowledge base documents',
    });
  }
}
