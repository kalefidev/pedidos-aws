import { z } from 'zod'
import { PRECOS_CENTAVOS } from '../dominio/catalogo.ts'
import { type Pedido, QUANTIDADE_MAXIMA } from '../dominio/pedido.ts'

/** Contrato do evento. O consumidor confere de novo: a fila aceita qualquer texto. */
const formato = z.object({
  id: z.uuid(),
  tipo: z.literal('PedidoCriado'),
  // Opcional: mensagem publicada antes deste campo ainda pode estar numa fila ou DLQ.
  correlacaoId: z.string().max(128).optional(),
  pedido: z.object({
    id: z.uuid(),
    clienteId: z.string().min(1),
    itens: z
      .array(
        z.object({
          produtoId: z.string().refine((id) => PRECOS_CENTAVOS.has(id)),
          quantidade: z.int().min(1).max(QUANTIDADE_MAXIMA),
        }),
      )
      .min(1),
  }),
})

export type PedidoCriado = z.infer<typeof formato>

export function pedidoCriado({ id, clienteId, itens }: Pedido, correlacaoId?: string): PedidoCriado {
  return {
    id: crypto.randomUUID(),
    tipo: 'PedidoCriado',
    ...(correlacaoId && { correlacaoId }),
    pedido: { id, clienteId, itens: itens.map(({ produtoId, quantidade }) => ({ produtoId, quantidade })) },
  }
}

export const lerEvento = (texto: string): PedidoCriado => formato.parse(JSON.parse(texto))
