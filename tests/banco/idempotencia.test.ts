import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { beforeEach, describe, expect, it } from 'vitest'
import { banco, itensDaTabela, novaTabela } from './apoio.ts'
import { repositorioDynamoDB } from '../../src/adaptadores/repositorio-dynamodb.ts'
import { registrarPedido } from '../../src/aplicacao/pedidos.ts'

const itens = [{ produtoId: 'mouse', quantidade: 1 }]
let tabela: string
beforeEach(async () => {
  tabela = await novaTabela()
})
const criar = (chave: string) => registrarPedido(repositorioDynamoDB(tabela), 'ana', chave, itens)
const pedidos = async () => (await itensDaTabela(tabela)).filter((i) => i.SK === 'PEDIDO')

describe('Idempotency-Key no DynamoDB', () => {
  it('10 envios simultâneos com a mesma chave criam um pedido e recebem a mesma resposta', async () => {
    const respostas = await Promise.all(Array.from({ length: 10 }, () => criar('k1')))
    expect(new Set(respostas.map((p) => JSON.stringify(p))).size).toBe(1)
    expect(await pedidos()).toHaveLength(1)
  })

  it('a repetição devolve a resposta original mesmo depois de o status mudar', async () => {
    const pedido = await criar('k1')
    await banco.send(
      new UpdateCommand({
        TableName: tabela,
        Key: { PK: `PEDIDO#${pedido.id}`, SK: 'PEDIDO' },
        UpdateExpression: 'SET #s = :s',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':s': 'CONFIRMADO' },
      }),
    )
    expect(await criar('k1')).toEqual(pedido)
  })

  it('chave vencida pode ser usada de novo, mesmo que o TTL ainda não a tenha apagado', async () => {
    const primeiro = await criar('k1')
    await banco.send(
      new UpdateCommand({
        TableName: tabela,
        Key: { PK: 'IDEMPOTENCIA#ana', SK: 'k1' },
        UpdateExpression: 'SET expiraEm = :ontem',
        ExpressionAttributeValues: { ':ontem': Math.floor(Date.now() / 1000) - 86_400 },
      }),
    )
    expect((await criar('k1')).id).not.toBe(primeiro.id)
    expect(await pedidos()).toHaveLength(2)
  })
})
