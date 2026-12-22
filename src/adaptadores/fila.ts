import { BatchProcessor, EventType, processPartialResponse } from '@aws-lambda-powertools/batch'
import { Logger } from '@aws-lambda-powertools/logger'
import type { Context, SQSEvent, SQSRecord } from 'aws-lambda'
import { lerEvento, type PedidoCriado } from '../aplicacao/eventos.ts'

const logger = new Logger()

/** Trata cada mensagem do lote e devolve à fila só as que falharam. */
export function consumidor(tratar: (evento: PedidoCriado) => Promise<unknown>) {
  const processador = new BatchProcessor(EventType.SQS)
  const tratarMensagem = async ({ messageId, body }: SQSRecord) => {
    try {
      await tratar(lerEvento(body))
    } catch (erro) {
      logger.error('mensagem não processada', { messageId, erro })
      throw erro
    }
  }
  return (lote: SQSEvent, context: Context) =>
    processPartialResponse(lote, tratarMensagem, processador, {
      context,
      // Em sequência: mensagens do mesmo lote não disputam o saldo do mesmo produto.
      processInParallel: false,
      throwOnFullBatchFailure: false,
    })
}
