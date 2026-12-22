import { z } from 'zod'
import { criarPedido, type ItemSolicitado, type Pedido } from '../dominio/pedido.ts'

/** Onde a página parou. Não leva o cliente: ele vem sempre do token. */
export type Posicao = Pick<Pedido, 'criadoEm' | 'id'>

export interface RepositorioDePedidos {
  salvar(pedido: Pedido): Promise<void>
  porId(id: string): Promise<Pedido | undefined>
  /** Do mais novo ao mais antigo. */
  doCliente(
    clienteId: string,
    limite: number,
    depoisDe?: Posicao,
  ): Promise<{ pedidos: Pedido[]; proxima?: Posicao }>
}

export class ErroDeCursor extends Error {}

export async function registrarPedido(
  repo: RepositorioDePedidos,
  clienteId: string,
  itens: ItemSolicitado[],
  agora = new Date(),
): Promise<Pedido> {
  const pedido = criarPedido({ id: crypto.randomUUID(), clienteId, itens, agora })
  await repo.salvar(pedido)
  return pedido
}

/** Pedido alheio responde igual a inexistente, para não revelar que o id existe. */
export async function buscarPedido(
  repo: RepositorioDePedidos,
  clienteId: string,
  id: string,
): Promise<Pedido | undefined> {
  const pedido = await repo.porId(id)
  return pedido?.clienteId === clienteId ? pedido : undefined
}

export async function listarPedidos(
  repo: RepositorioDePedidos,
  clienteId: string,
  { limite, cursor }: { limite: number; cursor?: string | undefined },
): Promise<{ pedidos: Pedido[]; proximoCursor?: string }> {
  const depoisDe = cursor === undefined ? undefined : lerCursor(cursor)
  const { pedidos, proxima } = await repo.doCliente(clienteId, limite, depoisDe)
  return proxima ? { pedidos, proximoCursor: escreverCursor(proxima) } : { pedidos }
}

const formatoDaPosicao = z.object({ criadoEm: z.iso.datetime(), id: z.uuid() })

function escreverCursor({ criadoEm, id }: Posicao): string {
  return Buffer.from(JSON.stringify({ criadoEm, id })).toString('base64url')
}

function lerCursor(cursor: string): Posicao {
  try {
    return formatoDaPosicao.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()))
  } catch {
    throw new ErroDeCursor('Cursor inválido')
  }
}
