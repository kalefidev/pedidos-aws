import { z } from 'zod'
import { json, rota, validar, variavel } from '../adaptadores/http.ts'
import { repositorioDynamoDB } from '../adaptadores/repositorio-dynamodb.ts'
import { listarPedidos } from '../aplicacao/pedidos.ts'

const repo = repositorioDynamoDB(variavel('TABELA'))

const formato = z.object({
  limite: z.string().regex(/^\d{1,3}$/).default('20').transform(Number).pipe(z.number().min(1).max(100)),
  cursor: z.string().max(512).optional(),
})

export const handler = rota(async (evento, clienteId) =>
  json(200, await listarPedidos(repo, clienteId, validar(formato, evento.queryStringParameters ?? {}))),
)
