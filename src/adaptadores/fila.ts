import { BatchProcessor, EventType, processPartialResponse } from '@aws-lambda-powertools/batch'
import type { Context, SQSEvent, SQSRecord } from 'aws-lambda'
import { lerEvento, type PedidoCriado } from '../aplicacao/eventos.ts'
import { logger } from './observabilidade.ts'

/** Trata cada mensagem do lote e devolve à fila só as que falharam. O retorno de `tratar` vai para o log. */
export function consumidor(tratar: (evento: PedidoCriado) => Promise<string>) {
  const processador = new BatchProcessor(EventType.SQS)
  const tratarMensagem = async ({ messageId, body }: SQSRecord) => {
    let campos = {}
    try {
      const evento = lerEvento(body)
      campos = { correlacaoId: evento.correlacaoId, eventoId: evento.id, pedidoId: evento.pedido.id }
      const resultado = await tratar(evento)
      logger.info('mensagem processada', { messageId, ...campos, resultado })
    } catch (erro) {
      logger.error('mensagem não processada', { messageId, ...campos, erro })
      throw erro
    }
  }
  return (lote: SQSEvent, context: Context) => {
    logger.addContext(context)
    return processPartialResponse(lote, tratarMensagem, processador, {
      context,
      // Em sequência: mensagens do mesmo lote não disputam o saldo do mesmo produto.
      processInParallel: false,
      throwOnFullBatchFailure: false,
    })
  }
}
