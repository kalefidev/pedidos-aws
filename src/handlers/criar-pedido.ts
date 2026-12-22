import { z } from 'zod'
import { json, lerCorpo, rota, validar, variavel } from '../adaptadores/http.ts'
import { logger } from '../adaptadores/observabilidade.ts'
import { repositorioDynamoDB } from '../adaptadores/repositorio-dynamodb.ts'
import { registrarPedido } from '../aplicacao/pedidos.ts'

const repo = repositorioDynamoDB(variavel('TABELA'))

const formato = z.strictObject({
  itens: z.array(z.strictObject({ produtoId: z.string().max(64), quantidade: z.number() })).max(50),
})

const cabecalhos = z.object({ 'idempotency-key': z.string().regex(/^[\x21-\x7e]{1,255}$/) })

export const handler = rota(async (evento, clienteId, correlacaoId) => {
  const chave = validar(cabecalhos, evento.headers)['idempotency-key']
  const { itens } = validar(formato, lerCorpo(evento))
  const pedido = await registrarPedido(repo, clienteId, chave, itens, new Date(), correlacaoId)
  logger.info('pedido aceito', { correlacaoId, pedidoId: pedido.id })
  return json(201, pedido, { location: `/pedidos/${pedido.id}` })
})
