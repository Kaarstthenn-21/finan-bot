import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as opensearch from 'aws-cdk-lib/aws-opensearchservice';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { collectionName } from './constants';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as constants from './constants';

export class KnowledgeBaseStack extends cdk.Stack {

  public readonly conversationLambda: lambda.Function;
  public readonly openSearchEndpoint: string;
  public readonly conversationIndex: string;
  public readonly openSearchDomainArn: string;
  public readonly openSearchDomainName: string;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ===== OPENSEARCH DOMAIN (FREE TIER ELIGIBLE) =====
    const conversationDomain = new opensearch.Domain(this, 'ConversationDomain', {
      version: opensearch.EngineVersion.OPENSEARCH_2_11,
      domainName: collectionName,

      capacity: {
        dataNodeInstanceType: 't3.small.search',
        dataNodes: 1,
        masterNodes: 0,
        multiAzWithStandbyEnabled: false,
      },

      ebs: {
        volumeSize: 10,
        volumeType: ec2.EbsDeviceVolumeType.GP3,
      },

      removalPolicy: cdk.RemovalPolicy.DESTROY,
      enforceHttps: true,
      nodeToNodeEncryption: true,
      encryptionAtRest: {
        enabled: true,
      },

      zoneAwareness: {
        enabled: false,
      },

      logging: {
        slowSearchLogEnabled: false,
        appLogEnabled: false,
        slowIndexLogEnabled: false,
      },
    });

    this.openSearchEndpoint = conversationDomain.domainEndpoint;
    this.openSearchDomainArn = conversationDomain.domainArn;
    this.openSearchDomainName = conversationDomain.domainName;
    this.conversationIndex = constants.conversationIndex;

    // ===== LAMBDA ROLE (CON TODOS LOS PERMISOS) =====
    const conversationLambdaRole = new iam.Role(this, 'ConversationLambdaRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Role for Lambda to interact with OpenSearch',
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
    });

    // ✅ Permisos OpenSearch (TODOS)
    conversationLambdaRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'es:ESHttpGet',
          'es:ESHttpPut',
          'es:ESHttpPost',
          'es:ESHttpDelete',
          'es:ESHttpHead',
          'es:DescribeDomain',
          'es:DescribeDomains',
          'es:DescribeDomainConfig',
        ],
        resources: [
          conversationDomain.domainArn,
          `${conversationDomain.domainArn}/*`,
        ],
      })
    );

    // ✅ Permisos CloudWatch Logs
    conversationLambdaRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'logs:CreateLogGroup',
          'logs:CreateLogStream',
          'logs:PutLogEvents',
        ],
        resources: ['arn:aws:logs:*:*:*'],
      })
    );

    // ✅ Grant adicional de CDK
    conversationDomain.grantReadWrite(conversationLambdaRole);

    // ✅ Access Policy en el Domain
    conversationDomain.addAccessPolicies(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        principals: [conversationLambdaRole],
        actions: ['es:*'],
        resources: [`${conversationDomain.domainArn}/*`],
      })
    );

    // ===== LAMBDA: conversation-manager =====
    this.conversationLambda = new lambda.Function(this, 'ConversationLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/lambda-conversation-manager/dist'),
      role: conversationLambdaRole,
      timeout: cdk.Duration.minutes(1),
      memorySize: 256,
      environment: {
        OPENSEARCH_ENDPOINT: conversationDomain.domainEndpoint,
        CONVERSATION_INDEX: constants.conversationIndex,
        REGION: this.region
      },
      description: 'Manages conversation history in OpenSearch',
    });

    // ===== LAMBDA: create-index =====
    const createIndexLambda = new lambda.Function(this, 'CreateIndexLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/lambda-create-index/dist'),
      role: conversationLambdaRole,
      timeout: cdk.Duration.minutes(2),
      memorySize: 256,
      environment: {
        OPENSEARCH_ENDPOINT: conversationDomain.domainEndpoint,
        CONVERSATION_INDEX: constants.conversationIndex,
        REGION: this.region
      },
      description: 'Creates the conversation index in OpenSearch',
    });

    // ✅ Permitir que la Lambda sea invocada por el Custom Resource
    createIndexLambda.grantInvoke(new iam.ServicePrincipal('lambda.amazonaws.com'));

    // ✅ CUSTOM RESOURCE CON PERMISOS EXPLÍCITOS
    const createIndexCustomResource = new cr.AwsCustomResource(this, 'CreateIndexCustomResource', {
      onCreate: {
        service: 'lambda',
        action: 'invoke',
        parameters: {
          FunctionName: createIndexLambda.functionName,
          InvocationType: 'RequestResponse',
        },
        physicalResourceId: cr.PhysicalResourceId.of('CreateIndex'),
      },
      onUpdate: {
        service: 'lambda',
        action: 'invoke',
        parameters: {
          FunctionName: createIndexLambda.functionName,
          InvocationType: 'RequestResponse',
        },
        physicalResourceId: cr.PhysicalResourceId.of('CreateIndex'),
      },
      // ✅ PERMISOS EXPLÍCITOS (en lugar de fromSdkCalls)
      policy: cr.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['lambda:InvokeFunction'],
          resources: [createIndexLambda.functionArn],
        }),
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: [
            'logs:CreateLogGroup',
            'logs:CreateLogStream',
            'logs:PutLogEvents',
          ],
          resources: ['arn:aws:logs:*:*:*'],
        }),
      ]),
      // ✅ Timeout mayor para operaciones lentas
      timeout: cdk.Duration.minutes(5),
    });

    // ✅ Asegurar que el Custom Resource espere al Domain
    createIndexCustomResource.node.addDependency(conversationDomain);

    // ===== LAMBDA: cleanup =====
    const cleanupLambda = new lambda.Function(this, 'ConversationCleanupLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/lambda-conversation-cleanup/dist'),
      role: conversationLambdaRole,
      timeout: cdk.Duration.minutes(5),
      memorySize: 256,
      environment: {
        OPENSEARCH_ENDPOINT: conversationDomain.domainEndpoint,
        CONVERSATION_INDEX: constants.conversationIndex,
        REGION: this.region,
        RETENTION_DAYS: `${constants.retentionDays}`,
      },
      description: 'Cleans up old conversations from OpenSearch',
    });

    // ===== EVENTBRIDGE =====
    const cleanupRule = new events.Rule(this, 'DailyCleanupRule', {
      schedule: events.Schedule.cron({ hour: '23', minute: '59' }),
      description: 'Trigger cleanup Lambda daily at 23:59 UTC',
      enabled: true,
    });

    cleanupRule.addTarget(new targets.LambdaFunction(cleanupLambda, {
      retryAttempts: 2,
    }));

    // ✅ Permiso explícito para EventBridge
    cleanupLambda.addPermission('AllowEventBridgeInvoke', {
      principal: new iam.ServicePrincipal('events.amazonaws.com'),
      sourceArn: cleanupRule.ruleArn,
      action: 'lambda:InvokeFunction',
    });
    
    // Role para Knowledge Base
    const knowledgeBaseRole = new iam.Role(this, 'KnowledgeBaseRole', {
      assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com'),
      description: 'Role for Bedrock Knowledge Base to access OpenSearch',
    });

    // Permisos OpenSearch para Knowledge Base
    knowledgeBaseRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'es:ESHttpGet',
          'es:ESHttpPut',
          'es:ESHttpPost',
        ],
        resources: [
          conversationDomain.domainArn,
          `${conversationDomain.domainArn}/*`,
        ],
      })
    );

    // Permisos para embeddings
    knowledgeBaseRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
        ],
      })
    );



    // ===== DEPENDENCIES (ORDEN DE CREACIÓN) =====
    createIndexLambda.node.addDependency(conversationDomain);
    this.conversationLambda.node.addDependency(createIndexCustomResource);
    cleanupLambda.node.addDependency(createIndexCustomResource);

    // ===== OUTPUTS =====
    new cdk.CfnOutput(this, 'ConversationLambdaArn', {
      value: this.conversationLambda.functionArn,
      exportName: 'ConversationLambdaArn',
      description: 'ARN of the Conversation Manager Lambda',
    });

    new cdk.CfnOutput(this, 'ConversationLambdaName', {
      value: this.conversationLambda.functionName,
      exportName: 'ConversationLambdaName',
      description: 'Name of the Conversation Manager Lambda',
    });

    new cdk.CfnOutput(this, 'CreateIndexLambdaArn', {
      value: createIndexLambda.functionArn,
      exportName: 'CreateIndexLambdaArn',
      description: 'ARN of the Create Index Lambda',
    });

    new cdk.CfnOutput(this, 'OpenSearchEndpoint', {
      value: conversationDomain.domainEndpoint,
      exportName: 'OpenSearchEndpoint',
      description: 'OpenSearch Domain endpoint (without https://)',
    });

    new cdk.CfnOutput(this, 'OpenSearchDomainArn', {
      value: conversationDomain.domainArn,
      exportName: 'OpenSearchDomainArn',
      description: 'OpenSearch Domain ARN',
    });

    new cdk.CfnOutput(this, 'OpenSearchDomainName', {
      value: conversationDomain.domainName,
      exportName: 'OpenSearchDomainName',
      description: 'OpenSearch Domain Name',
    });

    new cdk.CfnOutput(this, 'ConversationIndex', {
      value: constants.conversationIndex,
      exportName: 'ConversationIndex',
      description: 'Name of the unified conversation index',
    });

    new cdk.CfnOutput(this, 'CleanupLambdaArn', {
      value: cleanupLambda.functionArn,
      exportName: 'CleanupLambdaArn',
      description: 'ARN of the Cleanup Lambda',
    });

    new cdk.CfnOutput(this, 'CleanupRuleArn', {
      value: cleanupRule.ruleArn,
      exportName: 'CleanupRuleArn',
      description: 'ARN of the EventBridge Cleanup Rule',
    });
  }
}

