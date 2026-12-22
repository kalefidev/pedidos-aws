import { banco, itensDaTabela, novaTabela } from './apoio.ts'
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb'
import type { Context, SQSEvent } from 'aws-lambda'
import { describe, expect, it } from 'vitest'
import { repositorioDynamoDB } from '../../src/adaptadores/repositorio-dynamodb.ts'
import { type PedidoCriado, pedidoCriado } from '../../src/aplicacao/eventos.ts'
import { registrarPedido } from '../../src/aplicacao/pedidos.ts'
import { ESTOQUE_INICIAL } from '../../src/dominio/catalogo.ts'

const tabela = await novaTabela()
process.env.TABELA = tabela
const { handler: reservar } = await import('../../src/handlers/reservar-estoque.ts')
const { handler: notificar } = await import('../../src/handlers/registrar-notificacao.ts')

const repo = repositorioDynamoDB(tabela)
const estocar = (produtoId: string, disponivel: number) =>
  banco.send(new PutCommand({ TableName: tabela, Item: { PK: `ESTOQUE#${produtoId}`, SK: 'ESTOQUE', disponivel } }))
const saldo = async (produtoId: string) =>
  (await banco.send(new GetCommand({ TableName: tabela, Key: { PK: `ESTOQUE#${produtoId}`, SK: 'ESTOQUE' } }))).Item
    ?.disponivel
const status = async (evento: PedidoCriado) => (await repo.porId(evento.pedido.id))?.status

async function comprar(...itens: [produtoId: string, quantidade: number][]): Promise<PedidoCriado> {
  const solicitados = itens.map(([produtoId, quantidade]) => ({ produtoId, quantidade }))
  return pedidoCriado(await registrarPedido(repo, 'ana', crypto.randomUUID(), solicitados))
}
/** O lote que o SQS entregaria, com messageId m1, m2... */
const lote = (...corpos: unknown[]) =>
  ({
    Records: corpos.map((corpo, i) => ({
      messageId: `m${i + 1}`,
      eventSource: 'aws:sqs',
      body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    })),
  }) as unknown as SQSEvent
const ctx = {} as Context
const semFalha = { batchItemFailures: [] }

describe('reservarEstoque', () => {
  it('com saldo, baixa o estoque e confirma o pedido', async () => {
    await estocar('mouse', 5)
    const evento = await comprar(['mouse', 2])
    expect(await reservar(lote(evento), ctx)).toEqual(semFalha)
    expect([await status(evento), await saldo('mouse')]).toEqual(['CONFIRMADO', 3])
  })

  it('evento repetido não baixa estoque duas vezes, nem em sequência, nem no lote, nem ao mesmo tempo', async () => {
    await estocar('mouse', 5)
    const evento = await comprar(['mouse', 2])
    const respostas = await Promise.all([reservar(lote(evento, evento), ctx), reservar(lote(evento, evento), ctx)])
    respostas.push(await reservar(lote(evento), ctx))
    expect(respostas).toEqual([semFalha, semFalha, semFalha])
    expect([await status(evento), await saldo('mouse')]).toEqual(['CONFIRMADO', 3])
  })

  it('20 pedidos simultâneos para 5 unidades: 5 confirmados, 15 cancelados, saldo zero', async () => {
    await estocar('monitor', 5)
    const eventos = await Promise.all(Array.from({ length: 20 }, () => comprar(['monitor', 1])))
    const respostas = await Promise.all(eventos.map((e) => reservar(lote(e), ctx)))
    expect(respostas.every((r) => r.batchItemFailures.length === 0)).toBe(true)
    const finais = await Promise.all(eventos.map(status))
    expect(finais.filter((s) => s === 'CONFIRMADO')).toHaveLength(5)
    expect(finais.filter((s) => s === 'CANCELADO')).toHaveLength(15)
    expect(await saldo('monitor')).toBe(0)
  })

  it('faltou um item: cancela o pedido e não baixa nenhum', async () => {
    await Promise.all([estocar('teclado', 5), estocar('headset', 0)])
    const evento = await comprar(['teclado', 1], ['headset', 1])
    await reservar(lote(evento), ctx)
    expect([await status(evento), await saldo('teclado'), await saldo('headset')]).toEqual(['CANCELADO', 5, 0])
  })

  it('evento de pedido cancelado, repetido depois da reposição, continua cancelado', async () => {
    await estocar('headset', 0)
    const evento = await comprar(['headset', 1])
    await reservar(lote(evento), ctx)
    await estocar('headset', 9)
    await reservar(lote(evento), ctx)
    expect([await status(evento), await saldo('headset')]).toEqual(['CANCELADO', 9])
  })

  it('produto sem saldo gravado parte do estoque inicial', async () => {
    const evento = await comprar(['webcam', 1])
    await reservar(lote(evento), ctx)
    expect([await status(evento), await saldo('webcam')]).toEqual(['CONFIRMADO', ESTOQUE_INICIAL - 1])
  })

  it('mensagem inválida não trava o lote: só ela volta para a fila', async () => {
    await estocar('mouse', 5)
    const [antes, depois] = [await comprar(['mouse', 1]), await comprar(['mouse', 1])]
    const estranho = { ...antes, id: crypto.randomUUID(), tipo: 'Outro' }
    const negativo = { ...antes, id: crypto.randomUUID(), pedido: { ...antes.pedido, itens: [{ produtoId: 'mouse', quantidade: -5 }] } }
    expect(await reservar(lote(antes, 'isto não é JSON', estranho, negativo, depois), ctx)).toEqual({
      batchItemFailures: [{ itemIdentifier: 'm2' }, { itemIdentifier: 'm3' }, { itemIdentifier: 'm4' }],
    })
    expect([await status(antes), await status(depois), await saldo('mouse')]).toEqual(['CONFIRMADO', 'CONFIRMADO', 3])
  })

  it('evento de pedido que não existe volta para a fila e não baixa estoque', async () => {
    await estocar('mouse', 5)
    const evento = await comprar(['mouse', 1])
    const orfao = { ...evento, id: crypto.randomUUID(), pedido: { ...evento.pedido, id: crypto.randomUUID() } }
    expect(await reservar(lote(orfao), ctx)).toEqual({ batchItemFailures: [{ itemIdentifier: 'm1' }] })
    expect(await saldo('mouse')).toBe(5)
  })
})

describe('registrarNotificacao', () => {
  it('evento repetido registra uma notificação só; mensagem inválida não trava o lote', async () => {
    const [a, b] = [await comprar(['mouse', 1]), await comprar(['mouse', 1])]
    expect(await notificar(lote(a, '{}', a, b), ctx)).toEqual({ batchItemFailures: [{ itemIdentifier: 'm2' }] })
    expect(await notificar(lote(a), ctx)).toEqual(semFalha)
    const notificacoes = (await itensDaTabela(tabela)).filter((i) => String(i.SK).startsWith('NOTIFICACAO#'))
    expect(notificacoes.map((n) => n.PK).sort()).toEqual([a, b].map((e) => `PEDIDO#${e.pedido.id}`).sort())
  })
})
