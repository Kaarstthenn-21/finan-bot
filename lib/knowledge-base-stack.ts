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



    this.openSearchEndpoint = process.env?.OPENSEARCH_ENDPOINT!;
    this.openSearchDomainArn = ''
    this.openSearchDomainName = ''
    this.conversationIndex = constants.conversationIndex;

    // ===== LAMBDA ROLE (CON TODOS LOS PERMISOS) =====
    const createIndexLambdaRole = new iam.Role(this, 'ConversationLambdaRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Role for Lambda to interact with OpenSearch',
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
    });

  
    // ✅ Permisos CloudWatch Logs
    createIndexLambdaRole.addToPolicy(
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

    // ===== LAMBDA: create-index =====
    const createIndexLambda = new lambda.Function(this, 'CreateIndexLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/lambda-create-index/dist'),
      role: createIndexLambdaRole,
      timeout: cdk.Duration.minutes(2),
      memorySize: 256,
      environment: {
        OPENSEARCH_ENDPOINT: this.openSearchEndpoint,
        CONVERSATION_INDEX: constants.conversationIndex,
        OPENSEARCH_USERNAME: process.env.OPENSEARCH_USERNAME!,
        OPENSEARCH_PASSWORD: process.env.OPENSEARCH_PASSWORD!,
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

    // ===== LAMBDA: cleanup =====
    const cleanupLambda = new lambda.Function(this, 'ConversationCleanupLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('lambda/lambda-conversation-cleanup/dist'),
      role: createIndexLambdaRole,
      timeout: cdk.Duration.minutes(5),
      memorySize: 256,
      environment: {
        OPENSEARCH_ENDPOINT: this.openSearchEndpoint,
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

  
    cleanupLambda.node.addDependency(createIndexCustomResource);

    new cdk.CfnOutput(this, 'CreateIndexLambdaArn', {
      value: createIndexLambda.functionArn,
      exportName: 'CreateIndexLambdaArn',
      description: 'ARN of the Create Index Lambda',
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

