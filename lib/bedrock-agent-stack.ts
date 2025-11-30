import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as fs from 'fs';
import * as path from 'path';

import { AGENT_CONFIG } from '../agent-config/constants';

interface BedrockAgentStackProps extends cdk.StackProps {
  expensesTable: dynamodb.Table;
  dateIndexName: string;
  categoryIndexName: string;
  categoryDateIndexName: string;
  conversationManagerLambda: lambda.IFunction;
  openSearchEndpoint: string;
  conversationIndex: string;
  openSearchDomainArn: string;
}

export class BedrockAgentStack extends cdk.Stack {
  public readonly agentId: string;
  public readonly agentAliasId: string;
  public readonly agentArn: string;
  public readonly actionGroupLambdas: lambda.Function[];

  constructor(scope: Construct, id: string, props: BedrockAgentStackProps) {
    super(scope, id, props);

    const agentInstruction = this.getFallbackPrompt();
    const actionGroupSchemas = this.loadActionGroupSchemas();
    const saveExpenseLambda = this.createLambda(
      'SaveExpenseLambda',
      AGENT_CONFIG.LAMBDAS.SAVE_EXPENSE,
      {
        EXPENSES_TABLE: props.expensesTable.tableName,
        REGION: this.region,
        OPEN_SEARCH_DOMAIN_ARN: props.openSearchDomainArn,
        CONVERSATION_INDEX: props.conversationIndex,
        OPENSEARCH_ENDPOINT: props.openSearchEndpoint
      }
    );

    const getExpensesLambda = this.createLambda(
      'GetExpensesLambda',
      AGENT_CONFIG.LAMBDAS.GET_EXPENSES,
      {
        EXPENSES_TABLE: props.expensesTable.tableName,
        EXPENSES_INDEX_NAME: props.dateIndexName,
        REGION: this.region,
        OPEN_SEARCH_DOMAIN_ARN: props.openSearchDomainArn,
        CONVERSATION_INDEX: props.conversationIndex,
        OPENSEARCH_ENDPOINT: props.openSearchEndpoint,
        DATE_INDEX: props.dateIndexName,
        CATEGORY_INDEX: props.categoryIndexName,
        CATEGORY_DATE_INDEX: props.categoryDateIndexName,
      }
    );

    // const updateExpenseLambda = this.createLambda(
    //   'UpdateExpenseLambda',
    //   AGENT_CONFIG.LAMBDAS.UPDATE_EXPENSE,
    //   {
    //     EXPENSES_TABLE: props.expensesTable.tableName,
    //     CONVERSATION_MANAGER_LAMBDA_ARN: props.conversationManagerLambda.functionArn,
    //     REGION: this.region,
    //   }
    // );

    // const deleteExpenseLambda = this.createLambda(
    //   'DeleteExpenseLambda',
    //   AGENT_CONFIG.LAMBDAS.DELETE_EXPENSE,
    //   {
    //     EXPENSES_TABLE: props.expensesTable.tableName,
    //     REGION: this.region,
    //   }
    // );

    this.actionGroupLambdas = [
      saveExpenseLambda,
      getExpensesLambda,
      // updateExpenseLambda,
      // deleteExpenseLambda,
    ];

    // ===== PERMISOS DYNAMODB =====
    props.expensesTable.grantReadWriteData(saveExpenseLambda);
    props.expensesTable.grantReadData(getExpensesLambda);
    // props.expensesTable.grantReadWriteData(updateExpenseLambda);
    // props.expensesTable.grantReadWriteData(deleteExpenseLambda);

    // ===== PERMISOS CONVERSATION MANAGER =====
    // Las lambdas que guardan/modifican datos también guardan en OpenSearch vía conversation-manager
    props.conversationManagerLambda.grantInvoke(saveExpenseLambda);
    // props.conversationManagerLambda.grantInvoke(updateExpenseLambda);

    // ===== AGENT ROLE =====
    const agentRole = new iam.Role(this, 'BedrockAgentRole', {
      assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com'),
      description: 'IAM Role for Finan-Bot Bedrock Agent',
      roleName: `${process.env.ENVIRONMENT || 'dev'}-${AGENT_CONFIG.NAME}-agent-role-${this.region}`,
    });

    // ✅ Bedrock Full Access (para foundation model)
    agentRole.addManagedPolicy(
      iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonBedrockFullAccess')
    );

    // ✅ Lambda invoke permissions (para Action Groups)
    agentRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['lambda:InvokeFunction'],
        resources: [
          saveExpenseLambda.functionArn,
          getExpensesLambda.functionArn,
          // updateExpenseLambda.functionArn,
          // deleteExpenseLambda.functionArn,
        ],
      })
    );

    // ===== BEDROCK AGENT =====
    const bedrockAgent = new bedrock.CfnAgent(this, 'FinanBotAgent', {
      agentName: `${process.env.ENVIRONMENT || 'dev'}-${AGENT_CONFIG.NAME}-agent`,
      description: 'AI-powered financial assistant for expense tracking in Peru with OCR receipt processing and conversational memory',
      agentResourceRoleArn: agentRole.roleArn,
      foundationModel: AGENT_CONFIG.FOUNDATION_MODEL,
      autoPrepare: true,
      instruction: agentInstruction,
      idleSessionTtlInSeconds: 1000,
      
      // memoryConfiguration: {
      //   enabledMemoryTypes: ['SESSION_SUMMARY'],
      //   storageDays: 1,
      //   sessionSummaryConfiguration: {
      //     maxRecentSessions: 1
      //   }
      // },

      // promptOverrideConfiguration: {
      //   promptConfigurations: [
      //     {
      //       promptType: 'ORCHESTRATION',
      //       inferenceConfiguration: {
      //         maximumLength: 2048,
      //         temperature: 0.1,
      //         topP: 1.0,
      //         stopSequences: ['</invoke>', '</answer>'],
      //       },
      //       promptState: 'ENABLED',
      //       promptCreationMode: 'DEFAULT',
      //       basePromptTemplate: 'Procesa la entrada del usuario de forma concisa.',
      //     },
      //     {
      //       promptType: 'ORCHESTRATION',
      //       inferenceConfiguration: {
      //         maximumLength: 1024,
      //         temperature: 0.2,
      //         topP: 0.9,
      //       },
      //       promptState: 'ENABLED',
      //       promptCreationMode: 'DEFAULT',
      //     },
      //   ],
      // },

      // ===== ACTION GROUPS =====
      actionGroups: [
        this.createActionGroup(
          actionGroupSchemas.saveExpense,
          saveExpenseLambda.functionArn
        ),
        this.createActionGroup(
          actionGroupSchemas.getExpenses,
          getExpensesLambda.functionArn
        ),
        // this.createActionGroup(
        //   actionGroupSchemas.updateExpense,
        //   updateExpenseLambda.functionArn
        // ),
        // this.createActionGroup(
        //   actionGroupSchemas.deleteExpense,
        //   deleteExpenseLambda.functionArn
        // ),
      ],
    });

    // ===== PERMISOS BEDROCK → LAMBDAS =====
    this.actionGroupLambdas.forEach((lambdaFn) => {
      lambdaFn.addPermission(`AllowBedrockInvocation-${lambdaFn.node.id}`, {
        principal: new iam.ServicePrincipal('bedrock.amazonaws.com'),
        action: 'lambda:InvokeFunction',
        sourceArn: `arn:aws:bedrock:${this.region}:${this.account}:agent/${bedrockAgent.ref}`,
      });
    });

    saveExpenseLambda.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'es:ESHttpGet',
          'es:ESHttpPut',
          'es:ESHttpPost',
        ],
        resources: [
          props.openSearchDomainArn,
          `${props.openSearchDomainArn}/*`,
        ],
      })
    );

    saveExpenseLambda.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
        ],
      })
    );

    // ===== AGENT ALIAS (para versionamiento) =====
    const agentAlias = new bedrock.CfnAgentAlias(this, 'FinanBotAgentAlias', {
      agentId: bedrockAgent.attrAgentId,
      agentAliasName: process.env.ENVIRONMENT || 'dev',
      description: `${process.env.ENVIRONMENT || 'dev'} environment alias for Finan-Bot Agent`
    });

    // ===== PROPIEDADES PÚBLICAS =====
    this.agentId = bedrockAgent.attrAgentId;
    this.agentAliasId = agentAlias.attrAgentAliasId;
    this.agentArn = bedrockAgent.attrAgentArn;

    // ===== OUTPUTS =====
    new cdk.CfnOutput(this, 'BedrockAgentID', {
      value: this.agentId,
      exportName: `${process.env.ENVIRONMENT || 'dev'}-BedrockAgentID`,
      description: 'The ID of the Bedrock Agent',
    });

    new cdk.CfnOutput(this, 'BedrockAgentArn', {
      value: this.agentArn,
      exportName: `${process.env.ENVIRONMENT || 'dev'}-BedrockAgentArn`,
      description: 'The ARN of the Bedrock Agent',
    });

    new cdk.CfnOutput(this, 'BedrockAgentAliasID', {
      value: this.agentAliasId,
      exportName: `${process.env.ENVIRONMENT || 'dev'}-BedrockAgentAliasID`,
      description: 'The Alias ID of the Bedrock Agent (use this to invoke the agent)',
    });

    new cdk.CfnOutput(this, 'BedrockAgentAliasArn', {
      value: `arn:aws:bedrock:${this.region}:${this.account}:agent-alias/${this.agentId}/${this.agentAliasId}`,
      exportName: `${process.env.ENVIRONMENT || 'dev'}-BedrockAgentAliasArn`,
      description: 'Full ARN of the Bedrock Agent Alias',
    });

    new cdk.CfnOutput(this, 'SaveExpenseLambdaArn', {
      value: saveExpenseLambda.functionArn,
      exportName: `${process.env.ENVIRONMENT || 'dev'}-SaveExpenseLambdaArn`,
      description: 'ARN of Save Expense Lambda (Action Group)',
    });

    new cdk.CfnOutput(this, 'GetExpensesLambdaArn', {
      value: getExpensesLambda.functionArn,
      exportName: `${process.env.ENVIRONMENT || 'dev'}-GetExpensesLambdaArn`,
      description: 'ARN of Get Expenses Lambda (Action Group)',
    });

    // new cdk.CfnOutput(this, 'UpdateExpenseLambdaArn', {
    //   value: updateExpenseLambda.functionArn,
    //   exportName: `${process.env.ENVIRONMENT || 'dev'}-UpdateExpenseLambdaArn`,
    //   description: 'ARN of Update Expense Lambda (Action Group)',
    // });

    // new cdk.CfnOutput(this, 'DeleteExpenseLambdaArn', {
    //   value: deleteExpenseLambda.functionArn,
    //   exportName: `${process.env.ENVIRONMENT || 'dev'}-DeleteExpenseLambdaArn`,
    //   description: 'ARN of Delete Expense Lambda (Action Group)',
    // });

    // ✅ Output útil para el Router Stack
    new cdk.CfnOutput(this, 'InvokeAgentCommand', {
      value: `aws bedrock-agent-runtime invoke-agent --agent-id ${this.agentId} --agent-alias-id ${this.agentAliasId} --session-id test-session --input-text "¿Cuánto gasté hoy?"`,
      description: 'AWS CLI command to test the agent',
    });
  }

  /**
   * Crea una Lambda Function con configuración estándar
   */
  private createLambda(
    id: string,
    folderName: string,
    environment: { [key: string]: string }
  ): lambda.Function {
    return new lambda.Function(this, id, {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(`lambda/${folderName}/dist`),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      environment,
      description: `${id} for Finan-Bot Bedrock Agent`
    });
  }


  private getFallbackPrompt(): string {
    const promptPath = path.join(__dirname, 'prompts', 'agent-instruction.txt');
    return fs.readFileSync(promptPath, 'utf-8');
  }

  private createActionGroup(
    schema: any,
    lambdaArn: string
  ): bedrock.CfnAgent.AgentActionGroupProperty {

    console.log(`Creating action group: ${schema?.actionGroupName} (schema exists: ${!!schema})`);

    if (!schema || !schema.actionGroupName) {
      throw new Error(`Invalid schema: ${JSON.stringify(schema)}`);
    }

    return {
      actionGroupName: schema.actionGroupName,
      description: schema.actionGroupDescription,
      actionGroupExecutor: {
        lambda: lambdaArn,
      },
      functionSchema: schema.functionSchema,
      actionGroupState: 'ENABLED',
    };
  }

  private loadActionGroupSchemas(): Record<string, any> {
    const schemasDir = path.join(__dirname, '../agent-config/action-groups');
    const schemaFiles = fs.readdirSync(schemasDir).filter((file) => file.endsWith('.json'));

    const schemas: Record<string, any> = {};
    schemaFiles.forEach((file) => {
      const schemaPath = path.join(schemasDir, file);
      const schemaContent = fs.readFileSync(schemaPath, 'utf-8');
      const rawSchema = JSON.parse(schemaContent);

      // Detecta si es OpenAPI y transforma
      if (rawSchema.openapi && rawSchema.paths) {
        const transformedSchema = this.transformOpenAPISchema(rawSchema);
        const schemaName = path.basename(file, '.json')
          .replace(/-([a-z])/g, (g) => g[1].toUpperCase()); // Convierte a camelCase
        schemas[schemaName] = transformedSchema;
        console.log(`✅ Loaded OpenAPI schema: ${schemaName}`);
      } else {
        // Si no es OpenAPI, asume formato nativo de Bedrock
        const schemaName = path.basename(file, '.json')
          .replace(/-([a-z])/g, (g) => g[1].toUpperCase());
        schemas[schemaName] = rawSchema;
        console.log(`✅ Loaded native schema: ${schemaName}`);
      }
    });

    return schemas;
  }

  /**
   * Transforma un schema OpenAPI al formato esperado por Bedrock Agent
   */
  private transformOpenAPISchema(openApiSchema: any): any {
    const [pathKey, pathObj] = Object.entries(openApiSchema.paths)[0];
    const [method, methodObj] = Object.entries(pathObj as any)[0];
    const opId = (methodObj as any).operationId || 'unknown';
    const reqSchema = (methodObj as any).requestBody?.content?.['application/json']?.schema;

    if (!reqSchema || !reqSchema.properties) {
      throw new Error(`OpenAPI schema missing properties: ${JSON.stringify(openApiSchema)}`);
    }

    return {
      actionGroupName: opId,
      actionGroupDescription: (methodObj as any).summary || openApiSchema.info?.description || '',
      functionSchema: {
        functions: [
          {
            name: opId,
            description: (methodObj as any).summary || '',
            parameters: Object.entries(reqSchema.properties).reduce((acc, [key, prop]: [string, any]) => {
              acc[key] = {
                type: prop.type || 'string',
                description: prop.description || 'Sin descripción',
                required: reqSchema.required?.includes(key) || false,
              };
              return acc;
            }, {} as Record<string, any>),
          }
        ]
      }
    };
  }
};

