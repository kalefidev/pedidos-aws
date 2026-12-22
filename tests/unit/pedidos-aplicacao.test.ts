import { beforeEach, describe, expect, it } from 'vitest'
import { buscarPedido, ErroDeIdempotencia, listarPedidos, registrarPedido } from '../../src/aplicacao/pedidos.ts'
import type { Pedido } from '../../src/dominio/pedido.ts'
import type { Posicao, RepositorioDePedidos } from '../../src/aplicacao/pedidos.ts'

class RepositorioEmMemoria implements RepositorioDePedidos {
  pedidos: Pedido[] = []
  chaves = new Map<string, Pedido>()
  async salvar(pedido: Pedido, chave: string) {
    const unica = `${pedido.clienteId}#${chave}`
    const anterior = this.chaves.get(unica)
    if (anterior) return anterior
    this.chaves.set(unica, pedido)
    this.pedidos.push(pedido)
    return undefined
  }
  async porId(id: string) {
    return this.pedidos.find((p) => p.id === id)
  }
  async doCliente(clienteId: string, limite: number, depoisDe?: Posicao) {
    const chave = (p: Posicao) => `${p.criadoEm}#${p.id}`
    const restantes = this.pedidos
      .filter((p) => p.clienteId === clienteId && (!depoisDe || chave(p) < chave(depoisDe)))
      .sort((a, b) => (chave(a) < chave(b) ? 1 : -1))
    const pedidos = restantes.slice(0, limite)
    const ultimo = pedidos.at(-1)
    return restantes.length > limite && ultimo ? { pedidos, proxima: ultimo } : { pedidos }
  }
}

let repo: RepositorioEmMemoria
beforeEach(() => {
  repo = new RepositorioEmMemoria()
})
const itens = [{ produtoId: 'mouse', quantidade: 1 }]
const criar = (clienteId: string, agora?: Date) =>
  registrarPedido(repo, clienteId, crypto.randomUUID(), itens, agora)

describe('idempotência da criação', () => {
  it('mesma chave e mesmos itens devolvem o primeiro pedido, sem criar outro', async () => {
    const primeiro = await registrarPedido(repo, 'ana', 'k1', itens)
    expect(await registrarPedido(repo, 'ana', 'k1', itens)).toEqual(primeiro)
    expect(repo.pedidos).toHaveLength(1)
  })

  it.each([
    ['quantidade', [{ produtoId: 'mouse', quantidade: 2 }]],
    ['produto', [{ produtoId: 'teclado', quantidade: 1 }]],
    ['item a mais', [...itens, { produtoId: 'teclado', quantidade: 1 }]],
  ])('mesma chave com outro corpo é recusada: %s', async (_nome, outros) => {
    await registrarPedido(repo, 'ana', 'k1', itens)
    await expect(registrarPedido(repo, 'ana', 'k1', outros)).rejects.toThrow(ErroDeIdempotencia)
    expect(repo.pedidos).toHaveLength(1)
  })

  it('a chave vale por cliente', async () => {
    const daAna = await registrarPedido(repo, 'ana', 'k1', itens)
    const daBia = await registrarPedido(repo, 'bia', 'k1', itens)
    expect(daBia.id).not.toBe(daAna.id)
  })
})

describe('pedidos de um cliente', () => {
  it('o dono lê o próprio pedido; outro cliente recebe o mesmo que um id inexistente', async () => {
    const pedido = await criar('ana')
    expect(await buscarPedido(repo, 'ana', pedido.id)).toEqual(pedido)
    expect(await buscarPedido(repo, 'bia', pedido.id)).toBeUndefined()
    expect(await buscarPedido(repo, 'ana', crypto.randomUUID())).toBeUndefined()
  })

  it('percorre todas as páginas do mais novo ao mais antigo, sem repetir nem misturar clientes', async () => {
    for (let i = 0; i < 5; i++) {
      await criar('ana', new Date(Date.UTC(2026, 0, 1 + i)))
      await criar('bia', new Date(Date.UTC(2026, 0, 1 + i)))
    }
    const datas: string[] = []
    let cursor: string | undefined
    let paginas = 0
    do {
      const pagina = await listarPedidos(repo, 'ana', { limite: 2, cursor })
      expect(pagina.pedidos.every((p) => p.clienteId === 'ana')).toBe(true)
      datas.push(...pagina.pedidos.map((p) => p.criadoEm.slice(0, 10)))
      cursor = pagina.proximoCursor
      paginas++
    } while (cursor)
    expect(paginas).toBe(3)
    expect(datas).toEqual(['2026-01-05', '2026-01-04', '2026-01-03', '2026-01-02', '2026-01-01'])
  })

  it('cursor de um cliente não abre pedidos dele para outro', async () => {
    for (let i = 0; i < 3; i++) await criar('ana')
    const { proximoCursor } = await listarPedidos(repo, 'ana', { limite: 1 })
    expect(proximoCursor).toBeDefined()
    expect(await listarPedidos(repo, 'bia', { limite: 10, cursor: proximoCursor })).toEqual({ pedidos: [] })
  })

  it.each(['', 'lixo', btoa('{}'), btoa('{"criadoEm":"ontem","id":"x"}'), btoa('null')])(
    'recusa o cursor inválido %j',
    async (cursor) => {
      await expect(listarPedidos(repo, 'ana', { limite: 10, cursor })).rejects.toThrow('Cursor inválido')
    },
  )
})
