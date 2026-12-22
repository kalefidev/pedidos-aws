import { PRECOS_CENTAVOS } from './catalogo.ts'

export const QUANTIDADE_MAXIMA = 100

export interface ItemSolicitado {
  produtoId: string
  quantidade: number
}

export type StatusDoPedido = 'RECEBIDO' | 'CONFIRMADO' | 'CANCELADO'

export interface Pedido {
  id: string
  clienteId: string
  status: StatusDoPedido
  /** ISO 8601 em UTC: ordena como texto. */
  criadoEm: string
  itens: (ItemSolicitado & { precoCentavos: number })[]
  totalCentavos: number
}

export class ErroDePedido extends Error {}

export function criarPedido(dados: {
  id: string
  clienteId: string
  itens: ItemSolicitado[]
  agora: Date
}): Pedido {
  if (dados.itens.length === 0) throw new ErroDePedido('Pedido sem itens')

  const vistos = new Set<string>()
  const itens = dados.itens.map(({ produtoId, quantidade }) => {
    const precoCentavos = PRECOS_CENTAVOS.get(produtoId)
    if (precoCentavos === undefined) throw new ErroDePedido(`Produto inexistente: ${produtoId}`)
    if (vistos.has(produtoId)) throw new ErroDePedido(`Produto repetido: ${produtoId}`)
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > QUANTIDADE_MAXIMA) {
      throw new ErroDePedido(`Quantidade de ${produtoId} deve ser um inteiro de 1 a ${QUANTIDADE_MAXIMA}`)
    }
    vistos.add(produtoId)
    return { produtoId, quantidade, precoCentavos }
  })

  return {
    id: dados.id,
    clienteId: dados.clienteId,
    status: 'RECEBIDO',
    criadoEm: dados.agora.toISOString(),
    itens,
    totalCentavos: itens.reduce((soma, i) => soma + i.quantidade * i.precoCentavos, 0),
  }
}
