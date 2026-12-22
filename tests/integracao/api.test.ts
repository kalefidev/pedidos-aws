// Roda contra a API publicada, com dois clientes temporários do Cognito.
import { beforeAll, describe, expect, it } from 'vitest'
import { chamar, novoCliente } from './apoio.ts'

const compra = { itens: [{ produtoId: 'mouse', quantidade: 2 }] }

let ana: Awaited<ReturnType<typeof novoCliente>>
let bia: typeof ana
beforeAll(async () => {
  ana = await novoCliente()
  bia = await novoCliente()
})

describe('API publicada', () => {
  it('sem token ou com token adulterado → 401 em todas as rotas', async () => {
    const id = crypto.randomUUID()
    const respostas = await Promise.all([
      chamar('/pedidos', undefined, compra),
      chamar('/pedidos'),
      chamar(`/pedidos/${id}`),
      chamar('/pedidos', `${ana.acesso.slice(0, -6)}AAAAAA`),
    ])
    expect(respostas.map((r) => r.status)).toEqual([401, 401, 401, 401])
  })

  it('ID token no lugar do access token → 403', async () => {
    expect((await chamar('/pedidos', ana.id)).status).toBe(403)
  })

  it('cria e lê o próprio pedido; pedido alheio → 404', async () => {
    const criado = await chamar('/pedidos', ana.acesso, compra)
    expect(criado.status).toBe(201)
    const pedido = (await criado.json()) as { id: string }
    expect(pedido).toMatchObject({ status: 'RECEBIDO', totalCentavos: 17_980 })

    const caminho = `/pedidos/${pedido.id}`
    const lido = await chamar(caminho, ana.acesso)
    // O status pode já ter mudado: a reserva de estoque é assíncrona.
    expect([lido.status, await lido.json()]).toEqual([200, { ...pedido, status: expect.any(String) }])

    const alheio = await chamar(caminho, bia.acesso)
    const inexistente = await chamar(`/pedidos/${crypto.randomUUID()}`, bia.acesso)
    expect([alheio.status, inexistente.status]).toEqual([404, 404])
    expect(await alheio.text()).toBe(await inexistente.text())
  })

  it('o pedido sai de RECEBIDO sozinho: outbox, SNS, SQS e reserva de estoque', async () => {
    const { id } = (await (await chamar('/pedidos', ana.acesso, compra)).json()) as { id: string }
    const status = async () =>
      ((await (await chamar(`/pedidos/${id}`, ana.acesso)).json()) as { status: string }).status
    await expect.poll(status, { timeout: 45_000, interval: 1_000 }).toMatch(/^(CONFIRMADO|CANCELADO)$/)
  }, 60_000)

  it('mesma Idempotency-Key: repetição simultânea cria um pedido só; outro corpo → 422; sem chave → 400', async () => {
    const chave = crypto.randomUUID()
    const respostas = await Promise.all([1, 2, 3].map(() => chamar('/pedidos', ana.acesso, compra, chave)))
    expect(respostas.map((r) => r.status)).toEqual([201, 201, 201])
    const corpos = await Promise.all(respostas.map((r) => r.text()))
    expect(new Set(corpos).size).toBe(1)

    const outro = { itens: [{ produtoId: 'mouse', quantidade: 3 }] }
    expect((await chamar('/pedidos', ana.acesso, outro, chave)).status).toBe(422)
    expect((await chamar('/pedidos', ana.acesso, compra, '')).status).toBe(400)
  })

  it('lista só os pedidos do cliente, do mais novo ao mais antigo, com cursor', async () => {
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      const r = await chamar('/pedidos', bia.acesso, compra)
      ids.unshift(((await r.json()) as { id: string }).id)
    }
    const listar = async () => {
      const vistos: string[] = []
      let cursor: string | undefined
      do {
        const r = await chamar(`/pedidos?limite=2${cursor ? `&cursor=${cursor}` : ''}`, bia.acesso)
        const pagina = (await r.json()) as { pedidos: { id: string }[]; proximoCursor?: string }
        vistos.push(...pagina.pedidos.map((p) => p.id))
        cursor = pagina.proximoCursor
      } while (cursor)
      return vistos
    }
    // O índice é atualizado com pequeno atraso.
    await expect.poll(listar, { timeout: 10_000 }).toEqual(ids)
  })

  it('entrada inválida → 400; produto inexistente → 422', async () => {
    const respostas = await Promise.all([
      chamar('/pedidos', ana.acesso, { itens: 'x' }),
      chamar('/pedidos?cursor=lixo', ana.acesso),
      chamar('/pedidos', ana.acesso, { itens: [{ produtoId: 'foguete', quantidade: 1 }] }),
    ])
    expect(respostas.map((r) => r.status)).toEqual([400, 400, 422])
  })
})
