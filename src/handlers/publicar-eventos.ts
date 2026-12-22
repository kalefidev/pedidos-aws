import { BatchProcessor, EventType, processPartialResponse } from '@aws-lambda-powertools/batch'
import { type AttributeValue } from '@aws-sdk/client-dynamodb'
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns'
import { DeleteCommand } from '@aws-sdk/lib-dynamodb'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import type { Context, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda'
import { variavel } from '../adaptadores/http.ts'
import { clienteDynamoDB, contar, logger, tracer } from '../adaptadores/observabilidade.ts'
import type { PedidoCriado } from '../aplicacao/eventos.ts'

const banco = clienteDynamoDB()
const sns = tracer.captureAWSv3Client(new SNSClient())
const processador = new BatchProcessor(EventType.DynamoDBStreams)
const TableName = variavel('TABELA')
const TopicArn = variavel('TOPICO')

/** Publica e só então apaga do outbox. Falhar no meio repete a publicação, nunca perde o evento. */
async function publicar(registro: DynamoDBRecord) {
  const { PK, SK, evento } = unmarshall(registro.dynamodb?.NewImage as Record<string, AttributeValue>)
  const { correlacaoId, pedido } = evento as PedidoCriado
  const campos = { correlacaoId, eventoId: SK, pedidoId: pedido.id }
  try {
    await sns.send(new PublishCommand({ TopicArn, Message: JSON.stringify(evento) }))
    await banco.send(new DeleteCommand({ TableName, Key: { PK, SK } }))
    contar('PedidosPublicados')
    logger.info('evento publicado', campos)
  } catch (erro) {
    logger.error('evento não publicado', { ...campos, erro })
    throw erro
  }
}

// O filtro do gatilho só entrega itens do outbox (infra/ambientes/demo/eventos.tf).
export const handler = (evento: DynamoDBStreamEvent, context: Context) => {
  logger.addContext(context)
  return processPartialResponse(evento, publicar, processador, { context, throwOnFullBatchFailure: false })
}
