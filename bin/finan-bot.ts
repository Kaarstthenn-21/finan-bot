#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { KnowledgeBaseStack } from '../lib/knowledge-base-stack';
import { DynamoDBStack } from '../lib/dynamodb-stack';
import { BedrockAgentStack } from '../lib/bedrock-agent-stack';

import * as dotenv from 'dotenv';
import { ApiGatewayStack } from '../lib/api-gateway-stack';


dotenv.config();
const app = new cdk.App();

const knowledgeBaseStack = new KnowledgeBaseStack(app, `${process.env.ENVIRONMENT}-FinanBotKnowledgeBaseStack`, {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION
  },
});

const dynamoDBStack = new DynamoDBStack(app, `${process.env.ENVIRONMENT}-FinanBotDynamoDBStack`, {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION
  },

});

const bedrockAgentStack = new BedrockAgentStack(
  app,
  `${process.env.ENVIRONMENT}-FinanBotBedrockAgentStack`,
  {
    conversationManagerLambda: knowledgeBaseStack.conversationLambda,
    conversationIndex: knowledgeBaseStack.conversationIndex,
    expensesTable: dynamoDBStack.expensesTable,
    dateIndexName: dynamoDBStack.dateIndexName,
    categoryIndexName: dynamoDBStack.categoryIndexName,
    categoryDateIndexName: dynamoDBStack.categoryDateIndexName,
    openSearchDomainArn: knowledgeBaseStack.openSearchDomainArn,
    openSearchEndpoint: knowledgeBaseStack.openSearchEndpoint,
    env: {
      account: process.env.CDK_DEFAULT_ACCOUNT,
      region: process.env.CDK_DEFAULT_REGION
    }
  }
);

const apiGatewayStack = new ApiGatewayStack(app, `${process.env.ENVIRONMENT}-ApiGatewayStack`, {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION
  },
  description: 'API Gateway and Twilio Webhook Handler for FinanBot',
});

bedrockAgentStack.addDependency(knowledgeBaseStack);
bedrockAgentStack.addDependency(dynamoDBStack);
apiGatewayStack.addDependency(bedrockAgentStack);

app.synth();

cdk.Tags.of(app).add('Project', process.env.CHATBOT_NAME || 'FinanBot');
cdk.Tags.of(app).add('Owner', 'Kaarstthenn');
cdk.Tags.of(app).add('Environment', process.env.ENVIRONMENT || 'dev');