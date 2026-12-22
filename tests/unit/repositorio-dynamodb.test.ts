import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it, vi } from 'vitest'
import { repositorioDynamoDB } from '../../src/adaptadores/repositorio-dynamodb.ts'
import type { Pedido } from '../../src/dominio/pedido.ts'

const pedido: Pedido = {
  id: 'p1',
  clienteId: 'ana',
  status: 'RECEBIDO',
  criadoEm: '2026-12-22T12:00:00.000Z',
  itens: [{ produtoId: 'mouse', quantidade: 1, precoCentavos: 8_990 }],
  totalCentavos: 8_990,
}
const chaves = {
  PK: 'PEDIDO#p1',
  SK: 'PEDIDO',
  GSI1PK: 'CLIENTE#ana',
  GSI1SK: '2026-12-22T12:00:00.000Z#p1',
}

function montar(resposta: unknown) {
  const send = vi.fn().mockResolvedValue(resposta)
  const repo = repositorioDynamoDB('t', { send } as unknown as DynamoDBDocumentClient)
  return { repo, enviado: () => send.mock.calls[0]?.[0].input }
}

describe('repositorioDynamoDB', () => {
  it('lê por id sem devolver as chaves internas', async () => {
    const { repo, enviado } = montar({ Item: { ...chaves, ...pedido } })
    expect(await repo.porId('p1')).toEqual(pedido)
    expect(enviado()).toMatchObject({ Key: { PK: 'PEDIDO#p1', SK: 'PEDIDO' }, ConsistentRead: true })
  })

  it('devolve os campos sempre na mesma ordem: o DynamoDB não guarda a ordem dentro de itens', async () => {
    const itens = [{ precoCentavos: 8_990, quantidade: 1, produtoId: 'mouse' }]
    const { repo } = montar({ Item: { ...chaves, ...pedido, itens } })
    expect(JSON.stringify(await repo.porId('p1'))).toBe(JSON.stringify(pedido))
  })

  it('lista só a partição do cliente e remonta a chave inicial com o cliente do token', async () => {
    const { repo, enviado } = montar({ Items: [{ ...chaves, ...pedido }], LastEvaluatedKey: chaves })
    const pagina = await repo.doCliente('ana', 1, { criadoEm: pedido.criadoEm, id: 'p1' })
    expect(pagina).toEqual({ pedidos: [pedido], proxima: { criadoEm: pedido.criadoEm, id: 'p1' } })
    expect(enviado()).toMatchObject({
      IndexName: 'GSI1',
      ExpressionAttributeValues: { ':cliente': 'CLIENTE#ana' },
      ScanIndexForward: false,
      Limit: 1,
      ExclusiveStartKey: chaves,
    })
  })

  it('última página não traz próxima posição', async () => {
    const { repo } = montar({ Items: [{ ...chaves, ...pedido }] })
    expect(await repo.doCliente('ana', 10)).toEqual({ pedidos: [pedido] })
  })
})
