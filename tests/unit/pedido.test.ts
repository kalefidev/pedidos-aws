import { describe, expect, it } from 'vitest'
import { criarPedido, ErroDePedido } from '../../src/dominio/pedido.ts'

const agora = new Date('2026-12-22T12:00:00.000Z')
const novo = (itens: { produtoId: string; quantidade: number }[]) =>
  criarPedido({ id: 'p1', clienteId: 'ana', itens, agora })

describe('criarPedido', () => {
  it('usa o preço do catálogo e soma em centavos', () => {
    const pedido = novo([
      { produtoId: 'teclado', quantidade: 2 },
      { produtoId: 'mouse', quantidade: 1 },
    ])
    expect(pedido).toEqual({
      id: 'p1',
      clienteId: 'ana',
      status: 'RECEBIDO',
      criadoEm: '2026-12-22T12:00:00.000Z',
      totalCentavos: 2 * 24_990 + 8_990,
      itens: [
        { produtoId: 'teclado', quantidade: 2, precoCentavos: 24_990 },
        { produtoId: 'mouse', quantidade: 1, precoCentavos: 8_990 },
      ],
    })
  })

  it('recusa pedido sem itens', () => {
    expect(() => novo([])).toThrow(ErroDePedido)
  })

  it('recusa produto fora do catálogo, inclusive nome herdado de Object', () => {
    expect(() => novo([{ produtoId: 'foguete', quantidade: 1 }])).toThrow('Produto inexistente: foguete')
    expect(() => novo([{ produtoId: 'toString', quantidade: 1 }])).toThrow(ErroDePedido)
  })

  it('recusa o mesmo produto em duas linhas', () => {
    const linha = { produtoId: 'mouse', quantidade: 1 }
    expect(() => novo([linha, linha])).toThrow('Produto repetido: mouse')
  })

  it.each([0, -1, 1.5, 101, Number.NaN])('recusa quantidade %s', (quantidade) => {
    expect(() => novo([{ produtoId: 'mouse', quantidade }])).toThrow(ErroDePedido)
  })
})
