import { z } from 'zod'
import { json, rota, variavel } from '../adaptadores/http.ts'
import { repositorioDynamoDB } from '../adaptadores/repositorio-dynamodb.ts'
import { buscarPedido } from '../aplicacao/pedidos.ts'

const repo = repositorioDynamoDB(variavel('TABELA'))

export const handler = rota(async (evento, clienteId) => {
  const id = z.uuid().safeParse(evento.pathParameters?.id)
  const pedido = id.success ? await buscarPedido(repo, clienteId, id.data) : undefined
  return pedido ? json(200, pedido) : json(404, { erro: 'Pedido não encontrado' })
})
