// Testes contra o DynamoDB Local: exercitam as condições e transações de verdade.
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb'

const endpoint = process.env.DYNAMODB_LOCAL ?? 'http://localhost:8000'
Object.assign(process.env, {
  // Só o endereço local e credencial falsa: estes testes não alcançam a AWS.
  AWS_ENDPOINT_URL_DYNAMODB: endpoint,
  AWS_REGION: 'us-east-2',
  AWS_ACCESS_KEY_ID: 'local',
  AWS_SECRET_ACCESS_KEY: 'local',
  POWERTOOLS_LOG_LEVEL: 'SILENT',
})

export const banco = DynamoDBDocumentClient.from(new DynamoDBClient())

/** Mesmas chaves de infra/modulos/tabela. */
export async function novaTabela(): Promise<string> {
  const TableName = `t-${crypto.randomUUID()}`
  const texto = (AttributeName: string) => ({ AttributeName, AttributeType: 'S' as const })
  await banco.send(
    new CreateTableCommand({
      TableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: ['PK', 'SK', 'GSI1PK', 'GSI1SK'].map(texto),
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'GSI1',
          Projection: { ProjectionType: 'ALL' },
          KeySchema: [
            { AttributeName: 'GSI1PK', KeyType: 'HASH' },
            { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
          ],
        },
      ],
    }),
  )
  return TableName
}

export async function itensDaTabela(TableName: string): Promise<Record<string, unknown>[]> {
  return (await banco.send(new ScanCommand({ TableName, ConsistentRead: true }))).Items ?? []
}
