import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import type { Context } from 'aws-lambda'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Evento, Resposta } from '../../src/adaptadores/http.ts'

process.env.TABELA = 't'
process.env.AWS_REGION = 'us-east-2'
process.env.POWERTOOLS_LOG_LEVEL = 'SILENT'
const { handler: criar } = await import('../../src/handlers/criar-pedido.ts')
const { handler: buscar } = await import('../../src/handlers/buscar-pedido.ts')
const { handler: listar } = await import('../../src/handlers/listar-pedidos.ts')

const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send')
beforeEach(() => {
  send.mockReset()
  send.mockImplementation(async () => ({}))
})

const evento = (parte: Partial<Evento>, sub = 'ana') =>
  ({ ...parte, requestContext: { requestId: 'req-1', authorizer: { jwt: { claims: { sub } } } } }) as unknown as Evento
const ctx = {} as Context
const corpo = (r: Resposta) => JSON.parse(r.body ?? '')
const post = (body: unknown, headers: Record<string, string> = { 'idempotency-key': 'k1' }) =>
  criar(evento({ headers, body: typeof body === 'string' ? body : JSON.stringify(body) }), ctx)

describe('POST /pedidos', () => {
  it('cria com o cliente do token e devolve 201 com Location', async () => {
    const r = await post({ itens: [{ produtoId: 'mouse', quantidade: 2 }] })
    expect(r.statusCode).toBe(201)
    expect(corpo(r)).toMatchObject({ clienteId: 'ana', totalCentavos: 17_980 })
    expect(r.headers?.location).toBe(`/pedidos/${corpo(r).id}`)
  })

  it('o id da requisição volta no cabeçalho e segue no evento gravado no outbox', async () => {
    const r = await post({ itens: [{ produtoId: 'mouse', quantidade: 1 }] })
    expect(r.headers?.['x-correlacao-id']).toBe('req-1')
    const { TransactItems } = send.mock.calls[0]?.[0].input as { TransactItems: { Put: { Item: object } }[] }
    expect(TransactItems[2]?.Put.Item).toMatchObject({ PK: 'OUTBOX', evento: { correlacaoId: 'req-1' } })
  })

  it.each([
    ['JSON quebrado', '{'],
    ['corpo vazio', ''],
    ['sem itens', {}],
    ['preço enviado pelo cliente', { itens: [{ produtoId: 'mouse', quantidade: 1, precoCentavos: 1 }] }],
    ['cliente enviado no corpo', { clienteId: 'bia', itens: [{ produtoId: 'mouse', quantidade: 1 }] }],
    ['quantidade em texto', { itens: [{ produtoId: 'mouse', quantidade: '1' }] }],
  ])('400: %s', async (_nome, body) => {
    expect((await post(body)).statusCode).toBe(400)
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['ausente', {}],
    ['vazia', { 'idempotency-key': '' }],
    ['com espaço', { 'idempotency-key': 'a b' }],
    ['longa demais', { 'idempotency-key': 'x'.repeat(256) }],
  ])('400: Idempotency-Key %s', async (_nome, headers) => {
    const r = await post({ itens: [{ produtoId: 'mouse', quantidade: 1 }] }, headers as Record<string, string>)
    expect([r.statusCode, corpo(r).erro]).toEqual([400, 'Entrada inválida: idempotency-key'])
    expect(send).not.toHaveBeenCalled()
  })

  it('422 quando a regra de negócio recusa', async () => {
    const r = await post({ itens: [{ produtoId: 'foguete', quantidade: 1 }] })
    expect([r.statusCode, corpo(r).erro]).toEqual([422, 'Produto inexistente: foguete'])
  })

  it('500 não vaza o erro interno', async () => {
    send.mockImplementation(async () => {
      throw new Error('segredo interno')
    })
    const r = await post({ itens: [{ produtoId: 'mouse', quantidade: 1 }] })
    expect([r.statusCode, r.body]).toEqual([500, '{"erro":"Erro interno"}'])
  })
})

describe('GET /pedidos/{id}', () => {
  const id = '3f0a4a52-7f0f-4a55-9a51-0d5a8e6f7b11'
  const get = (sub: string, pid = id) => buscar(evento({ pathParameters: { id: pid } }, sub), ctx)

  it('200 para o dono; alheio, inexistente e id malformado respondem o mesmo 404', async () => {
    send.mockImplementation(async () => ({ Item: { id, clienteId: 'ana', itens: [] } }))
    expect((await get('ana')).statusCode).toBe(200)
    const alheio = await get('bia')
    send.mockImplementation(async () => ({}))
    const inexistente = await get('ana')
    expect(alheio.statusCode).toBe(404)
    expect(alheio).toEqual(inexistente)
    expect(await get('ana', 'x'.repeat(3000))).toEqual(inexistente)
  })
})

describe('GET /pedidos', () => {
  const get = (q?: Record<string, string>) => listar(evento(q ? { queryStringParameters: q } : {}), ctx)

  it('usa limite 20 por padrão', async () => {
    const r = await get()
    expect([r.statusCode, r.body]).toEqual([200, '{"pedidos":[]}'])
    expect(send.mock.calls[0]?.[0].input).toMatchObject({ Limit: 20 })
  })

  it.each([{ limite: '0' }, { limite: '101' }, { limite: '-1' }, { limite: 'abc' }, { cursor: 'lixo' }])(
    '400 para %j',
    async (q) => {
      expect((await get(q)).statusCode).toBe(400)
      expect(send).not.toHaveBeenCalled()
    },
  )
})
