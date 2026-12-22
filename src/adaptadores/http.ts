import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
  Context,
} from 'aws-lambda'
import { z } from 'zod'
import { ErroDeCursor, ErroDeIdempotencia } from '../aplicacao/pedidos.ts'
import { ErroDePedido } from '../dominio/pedido.ts'
import { logger } from './observabilidade.ts'

export type Evento = APIGatewayProxyEventV2WithJWTAuthorizer
export type Resposta = APIGatewayProxyStructuredResultV2

export function json(statusCode: number, corpo: unknown, headers: Record<string, string> = {}): Resposta {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
    body: JSON.stringify(corpo),
  }
}

/**
 * Entrega o cliente do token já validado pelo API Gateway e traduz os erros em status HTTP.
 * O id da requisição é o id de correlação: segue no evento até os consumidores e volta no cabeçalho.
 */
export function rota(tratar: (evento: Evento, clienteId: string, correlacaoId: string) => Promise<Resposta>) {
  return async (evento: Evento, contexto: Context): Promise<Resposta> => {
    logger.addContext(contexto)
    const correlacaoId = evento.requestContext.requestId
    const resposta = await responder(evento, correlacaoId)
    return { ...resposta, headers: { ...resposta.headers, 'x-correlacao-id': correlacaoId } }
  }

  async function responder(evento: Evento, correlacaoId: string): Promise<Resposta> {
    try {
      const clienteId = z.string().min(1).parse(evento.requestContext.authorizer.jwt.claims.sub)
      return await tratar(evento, clienteId, correlacaoId)
    } catch (erro) {
      if (erro instanceof ErroDePedido || erro instanceof ErroDeIdempotencia) {
        return json(422, { erro: erro.message })
      }
      if (erro instanceof ErroDeCursor || erro instanceof ErroDeEntrada) return json(400, { erro: erro.message })
      logger.error('falha não tratada', { correlacaoId, rota: evento.routeKey, erro })
      return json(500, { erro: 'Erro interno' })
    }
  }
}

export class ErroDeEntrada extends Error {}

export function validar<T>(formato: z.ZodType<T>, valor: unknown): T {
  const resultado = formato.safeParse(valor)
  if (resultado.success) return resultado.data
  const campos = resultado.error.issues.map((i) => i.path.join('.') || 'corpo')
  throw new ErroDeEntrada(`Entrada inválida: ${[...new Set(campos)].join(', ')}`)
}

export function lerCorpo(evento: Evento): unknown {
  const texto = evento.isBase64Encoded ? Buffer.from(evento.body ?? '', 'base64').toString() : evento.body
  try {
    return JSON.parse(texto ?? '')
  } catch {
    throw new ErroDeEntrada('O corpo precisa ser um JSON válido')
  }
}

export function variavel(nome: string): string {
  const valor = process.env[nome]
  if (!valor) throw new Error(`Variável de ambiente ausente: ${nome}`)
  return valor
}
