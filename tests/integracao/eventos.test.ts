// Os três testes obrigatórios contra a AWS real. Mexe na tabela e nas filas: roda com credencial
// de administrador, à mão. O papel de deploy não tem essas permissões de propósito.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SendMessageBatchCommand,
  SQSClient,
} from '@aws-sdk/client-sqs'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type PedidoCriado, pedidoCriado } from '../../src/aplicacao/eventos.ts'
import { criarPedido, type Pedido } from '../../src/dominio/pedido.ts'
import { chamar, novoCliente } from './apoio.ts'

const TableName = 'pedidos-aws-demo'
const banco = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-2' }))
const sqs = new SQSClient({ region: 'us-east-2' })
const fila = async (nome: string) =>
  (await sqs.send(new GetQueueUrlCommand({ QueueName: `${TableName}-${nome}` }))).QueueUrl
const enviar = async (nome: string, corpos: string[]) => {
  const Entries = corpos.map((MessageBody, i) => ({ Id: `${i}`, MessageBody }))
  const { Failed } = await sqs.send(new SendMessageBatchCommand({ QueueUrl: await fila(nome), Entries }))
  expect(Failed ?? []).toEqual([])
}

const estoque = (produtoId: string) => ({ PK: `ESTOQUE#${produtoId}`, SK: 'ESTOQUE' })
const estocar = (produtoId: string, disponivel: number) =>
  banco.send(new PutCommand({ TableName, Item: { ...estoque(produtoId), disponivel } }))
const saldo = async (produtoId: string) =>
  (await banco.send(new GetCommand({ TableName, Key: estoque(produtoId), ConsistentRead: true }))).Item?.disponivel
const status = async (id: string) =>
  (await banco.send(new GetCommand({ TableName, Key: { PK: `PEDIDO#${id}`, SK: 'PEDIDO' }, ConsistentRead: true })))
    .Item?.status
const notificacoes = async (id: string) =>
  (
    await banco.send(
      new QueryCommand({
        TableName,
        KeyConditionExpression: 'PK = :p AND begins_with(SK, :n)',
        ExpressionAttributeValues: { ':p': `PEDIDO#${id}`, ':n': 'NOTIFICACAO#' },
        ConsistentRead: true,
      }),
    )
  ).Items ?? []
const espera = (timeout: number) => ({ timeout, interval: 2_000 })

let token: string
beforeAll(async () => {
  token = (await novoCliente()).acesso
})
// Sem o item, o produto volta ao estoque inicial.
afterAll(async () => {
  for (const p of ['webcam', 'headset']) await banco.send(new DeleteCommand({ TableName, Key: estoque(p) }))
})

/** Com 10 Lambdas na conta, parte das chamadas pode ser recusada: repete com a mesma chave. */
async function comprar(produtoId: string, quantidade: number): Promise<Pedido> {
  const chave = crypto.randomUUID()
  for (let tentativa = 1; ; tentativa++) {
    const r = await chamar('/pedidos', token, { itens: [{ produtoId, quantidade }] }, chave)
    if (r.status === 201) return (await r.json()) as Pedido
    if (tentativa === 8 || (r.status !== 429 && r.status < 500)) throw new Error(`POST respondeu ${r.status}`)
    await new Promise((ok) => setTimeout(ok, 500 * tentativa * Math.random()))
  }
}

describe.concurrent('eventos na AWS', () => {
  it('20 pedidos simultâneos para 5 unidades: 5 confirmados, 15 cancelados, saldo zero', async ({ expect }) => {
    await estocar('webcam', 5)
    const pedidos = await Promise.all(Array.from({ length: 20 }, () => comprar('webcam', 1)))
    const finais = async () => (await Promise.all(pedidos.map((p) => status(p.id)))).sort()
    await expect
      .poll(finais, espera(120_000))
      .toEqual([...Array(15).fill('CANCELADO'), ...Array(5).fill('CONFIRMADO')])
    expect(await saldo('webcam')).toBe(0)
  })

  it('evento repetido não baixa de novo; mensagem inválida não trava as outras, vai à DLQ e o resto é reprocessado', async ({
    expect,
  }) => {
    await estocar('headset', 10)
    const pedido = await comprar('headset', 2)
    await expect.poll(() => status(pedido.id), espera(60_000)).toBe('CONFIRMADO')
    await expect.poll(async () => (await notificacoes(pedido.id)).length, espera(60_000)).toBe(1)
    expect(await saldo('headset')).toBe(8)

    // O id do evento original está na chave da notificação.
    const id = String((await notificacoes(pedido.id))[0]?.SK).replace('NOTIFICACAO#', '')
    const repetido = JSON.stringify({ ...pedidoCriado(pedido), id } satisfies PedidoCriado)
    const novo = () =>
      criarPedido({
        id: crypto.randomUUID(),
        clienteId: 'teste-eventos',
        itens: [{ produtoId: 'headset', quantidade: 1 }],
        agora: new Date(),
      })
    const gravar = (p: Pedido) =>
      banco.send(new PutCommand({ TableName, Item: { PK: `PEDIDO#${p.id}`, SK: 'PEDIDO', ...p } }))
    const [valido, atrasado, invalida] = [novo(), novo(), `lixo ${crypto.randomUUID()}`]
    await gravar(valido)
    const eventoAtrasado = JSON.stringify(pedidoCriado(atrasado)) // o pedido dele ainda não existe
    await enviar('estoque', [repetido, repetido, invalida, eventoAtrasado, JSON.stringify(pedidoCriado(valido))])
    await enviar('notificacao', [repetido, repetido])

    // A válida passa enquanto as ruins ainda estão nas tentativas.
    await expect.poll(() => status(valido.id), espera(40_000)).toBe('CONFIRMADO')

    // As duas ruins chegam à DLQ depois de 3 tentativas. A inválida é descartada na triagem.
    const dlq = await fila('estoque-dlq')
    const naDlq = new Set<string>()
    const triar = async () => {
      const { Messages = [] } = await sqs.send(
        new ReceiveMessageCommand({ QueueUrl: dlq, MaxNumberOfMessages: 10, WaitTimeSeconds: 10 }),
      )
      for (const { Body = '', ReceiptHandle } of Messages) {
        naDlq.add(Body)
        await (Body === invalida
          ? sqs.send(new DeleteMessageCommand({ QueueUrl: dlq, ReceiptHandle }))
          : sqs.send(new ChangeMessageVisibilityCommand({ QueueUrl: dlq, ReceiptHandle, VisibilityTimeout: 0 })))
      }
      return naDlq
    }
    await expect.poll(triar, espera(260_000)).toEqual(new Set([invalida, eventoAtrasado]))
    // Os repetidos já foram consumidos sem efeito: 10 - 2 do pedido - 1 da mensagem válida.
    expect([await saldo('headset'), (await notificacoes(pedido.id)).length]).toEqual([7, 1])

    // Causa corrigida, o reprocessamento conclui o pedido atrasado.
    await gravar(atrasado)
    // O SQS atualiza a contagem com atraso, e reprocessar antes disso não devolve nada.
    const contagem = async () =>
      (await sqs.send(new GetQueueAttributesCommand({ QueueUrl: dlq, AttributeNames: ['ApproximateNumberOfMessages'] })))
        .Attributes?.ApproximateNumberOfMessages
    await expect.poll(contagem, espera(90_000)).toBe('1')
    execFileSync('bash', ['scripts/reprocessar.sh', 'estoque'], { stdio: 'inherit' })
    await expect.poll(() => status(atrasado.id), espera(60_000)).toBe('CONFIRMADO')
    expect(await saldo('headset')).toBe(6)
  })
})
