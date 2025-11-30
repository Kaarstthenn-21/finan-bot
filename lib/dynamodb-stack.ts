import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';

export class DynamoDBStack extends cdk.Stack {

  public readonly expensesTable: dynamodb.Table;
  public readonly dateIndexName: string;
  public readonly categoryIndexName: string;
  public readonly categoryDateIndexName: string;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const environment = process.env.ENVIRONMENT || 'dev';

    // ===== EXPENSES TABLE =====
    this.expensesTable = new dynamodb.Table(this, 'ExpensesTable', {
      tableName: `${environment}-finan-bot-expenses`,
      partitionKey: {
        name: 'userId',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'expenseId',
        type: dynamodb.AttributeType.STRING,
      },
      // ===== BILLING =====
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
     
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      // ===== STREAMS (para futuros eventos/analytics) =====
      stream: dynamodb.StreamViewType.NEW_AND_OLD_IMAGES,
    });

    const dateIndexConfig = {
      indexName: 'DateIndex',
      partitionKey: {
        name: 'userId',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'date',
        type: dynamodb.AttributeType.STRING,
      },
      projectionType: dynamodb.ProjectionType.ALL,
    };

    const categoryIndexConfig = {
      indexName: 'CategoryIndex',
      partitionKey: {
        name: 'userId',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'category',
        type: dynamodb.AttributeType.STRING,
      },
      projectionType: dynamodb.ProjectionType.ALL,
    };

    const categoryDateIndexConfig = {
      indexName: 'CategoryDateIndex',
      partitionKey: {
        name: 'userId',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'categoryDate',
        type: dynamodb.AttributeType.STRING,
      },
      projectionType: dynamodb.ProjectionType.ALL,
    };

    this.dateIndexName = dateIndexConfig.indexName;
    this.categoryIndexName = categoryIndexConfig.indexName;
    this.categoryDateIndexName = categoryDateIndexConfig.indexName;

    this.expensesTable.addGlobalSecondaryIndex(dateIndexConfig);
    this.expensesTable.addGlobalSecondaryIndex(categoryIndexConfig);
    this.expensesTable.addGlobalSecondaryIndex(categoryDateIndexConfig);

    // ===== OUTPUTS =====
    new cdk.CfnOutput(this, 'ExpensesTableName', {
      value: this.expensesTable.tableName,
      exportName: `${environment}-ExpensesTableName`,
      description: 'Name of the Expenses DynamoDB table',
    });

    new cdk.CfnOutput(this, 'DateIndexName', {
      value: this.dateIndexName,
      exportName: `${environment}-DateIndexName`,
      description: 'Name of the DateIndex GSI',
    });

    new cdk.CfnOutput(this, 'CategoryIndexName', {
      value: this.categoryIndexName,
      exportName: `${environment}-CategoryIndexName`,
      description: 'Name of the CategoryIndex GSI',
    });

    new cdk.CfnOutput(this, 'CategoryDateIndexName', {
      value: this.categoryDateIndexName,
      exportName: `${environment}-CategoryDateIndexName`,
      description: 'Name of the CategoryDateIndex GSI',
    });
    new cdk.CfnOutput(this, 'ExpensesTableArn', {
      value: this.expensesTable.tableArn,
      exportName: `${environment}-ExpensesTableArn`,
      description: 'ARN of the Expenses DynamoDB table',
    });

    new cdk.CfnOutput(this, 'ExpensesTableStreamArn', {
      value: this.expensesTable.tableStreamArn!,
      exportName: `${environment}-ExpensesTableStreamArn`,
      description: 'ARN of the DynamoDB Stream (for future event processing)',
    });
  }
}