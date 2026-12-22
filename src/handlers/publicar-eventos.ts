import { BatchProcessor, EventType, processPartialResponse } from '@aws-lambda-powertools/batch'
import { Logger } from '@aws-lambda-powertools/logger'
import { type AttributeValue, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns'
import { DeleteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import type { Context, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda'
import { variavel } from '../adaptadores/http.ts'

const logger = new Logger()
const banco = DynamoDBDocumentClient.from(new DynamoDBClient())
const sns = new SNSClient()
const processador = new BatchProcessor(EventType.DynamoDBStreams)
const TableName = variavel('TABELA')
const TopicArn = variavel('TOPICO')

/** Publica e só então apaga do outbox. Falhar no meio repete a publicação, nunca perde o evento. */
async function publicar(registro: DynamoDBRecord) {
  const { PK, SK, evento } = unmarshall(registro.dynamodb?.NewImage as Record<string, AttributeValue>)
  try {
    await sns.send(new PublishCommand({ TopicArn, Message: JSON.stringify(evento) }))
    await banco.send(new DeleteCommand({ TableName, Key: { PK, SK } }))
  } catch (erro) {
    logger.error('evento não publicado', { eventoId: SK, erro })
    throw erro
  }
}

// O filtro do gatilho só entrega itens do outbox (infra/ambientes/demo/eventos.tf).
export const handler = (evento: DynamoDBStreamEvent, context: Context) =>
  processPartialResponse(evento, publicar, processador, { context, throwOnFullBatchFailure: false })
