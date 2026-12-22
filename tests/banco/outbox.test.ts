import { itensDaTabela, novaTabela } from './apoio.ts'
import { SNSClient } from '@aws-sdk/client-sns'
import { marshall } from '@aws-sdk/util-dynamodb'
import type { Context, DynamoDBStreamEvent } from 'aws-lambda'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { repositorioDynamoDB } from '../../src/adaptadores/repositorio-dynamodb.ts'
import { registrarPedido } from '../../src/aplicacao/pedidos.ts'

const tabela = await novaTabela()
Object.assign(process.env, { TABELA: tabela, TOPICO: 'arn:aws:sns:us-east-2:000000000000:t' })
const { handler } = await import('../../src/handlers/publicar-eventos.ts')

const sns = vi.spyOn(SNSClient.prototype, 'send')
beforeEach(() => {
  sns.mockReset()
  sns.mockImplementation(async () => ({}))
})

const itens = [{ produtoId: 'mouse', quantidade: 2 }]
const criar = (chave: string = crypto.randomUUID()) =>
  registrarPedido(repositorioDynamoDB(tabela), 'ana', chave, itens)
const outbox = async (pedidoId: string) =>
  (await itensDaTabela(tabela)).filter(
    (i) => i.PK === 'OUTBOX' && (i.evento as { pedido: { id: string } }).pedido.id === pedidoId,
  )
/** O registro que o Stream entregaria para estes itens. */
const stream = (linhas: Record<string, unknown>[]) =>
  ({
    Records: linhas.map((linha, i) => ({
      eventName: 'INSERT',
      eventSource: 'aws:dynamodb',
      dynamodb: { SequenceNumber: `${i + 1}`, NewImage: marshall(linha) },
    })),
  }) as unknown as DynamoDBStreamEvent
const publicar = (linhas: Record<string, unknown>[]) => handler(stream(linhas), {} as Context)

describe('outbox', () => {
  it('grava um evento junto com o pedido; repetir a chave não grava outro', async () => {
    const pedido = await criar('k1')
    await criar('k1')
    const linhas = await outbox(pedido.id)
    expect(linhas).toHaveLength(1)
    expect(linhas[0]?.evento).toEqual({
      id: linhas[0]?.SK,
      tipo: 'PedidoCriado',
      pedido: { id: pedido.id, clienteId: 'ana', itens },
    })
  })

  it('se o pedido não é gravado, o evento também não é', async () => {
    const pedido = await criar()
    const { salvar } = repositorioDynamoDB(tabela)
    const evento = { id: crypto.randomUUID(), tipo: 'PedidoCriado' as const, pedido }
    await expect(salvar(pedido, 'outra-chave', evento)).rejects.toThrow('já existe')
    expect(await outbox(pedido.id)).toHaveLength(1)
  })

  it('publica no tópico e tira o evento do outbox', async () => {
    const pedido = await criar()
    const linhas = await outbox(pedido.id)
    expect(await publicar(linhas)).toEqual({ batchItemFailures: [] })
    expect(sns).toHaveBeenCalledTimes(1)
    const { TopicArn, Message } = sns.mock.calls[0]?.[0].input as { TopicArn: string; Message: string }
    expect(TopicArn).toBe(process.env.TOPICO)
    expect(JSON.parse(Message)).toEqual(linhas[0]?.evento)
    expect(await outbox(pedido.id)).toEqual([])
  })

  it('com o SNS fora do ar, o evento continua no outbox e o Stream é avisado para repetir', async () => {
    const [falha, passa] = [await criar(), await criar()]
    sns.mockImplementationOnce(async () => {
      throw new Error('SNS fora do ar')
    })
    const linhas = [...(await outbox(falha.id)), ...(await outbox(passa.id))]
    expect(await publicar(linhas)).toEqual({ batchItemFailures: [{ itemIdentifier: '1' }] })
    expect(await outbox(falha.id)).toHaveLength(1)
    expect(await outbox(passa.id)).toEqual([])
  })
})
