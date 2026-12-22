import type { PedidoCriado } from '../aplicacao/eventos.ts'
import { ESTOQUE_INICIAL } from '../dominio/catalogo.ts'
import type { StatusDoPedido } from '../dominio/pedido.ts'
import { type Cliente, daquiA, recusado, transacao } from './transacao.ts'

/**
 * Baixa o estoque de todos os itens e confirma o pedido, ou cancela sem baixar nenhum.
 * O marcador do evento vai na mesma transação do efeito: repetir o evento não muda nada.
 * Devolve o status gravado, ou `undefined` se o evento já tinha sido processado.
 */
export async function reservarEstoque(
  cliente: Cliente,
  TableName: string,
  { id, pedido }: PedidoCriado,
): Promise<StatusDoPedido | undefined> {
  const concluir = (status: StatusDoPedido) => [
    {
      Put: {
        TableName,
        // Vive mais que os 18 dias que a mensagem pode passar na fila e na DLQ.
        Item: { PK: `PROCESSADO#${id}`, SK: 'ESTOQUE', expiraEm: daquiA(30) },
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
    {
      Update: {
        TableName,
        Key: { PK: `PEDIDO#${pedido.id}`, SK: 'PEDIDO' },
        UpdateExpression: 'SET #status = :novo',
        ConditionExpression: '#status = :recebido',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':novo': status, ':recebido': 'RECEBIDO' satisfies StatusDoPedido },
      },
    },
  ]
  const baixas = pedido.itens.map(({ produtoId, quantidade }) => ({
    Update: {
      TableName,
      Key: { PK: `ESTOQUE#${produtoId}`, SK: 'ESTOQUE' },
      UpdateExpression: 'SET disponivel = if_not_exists(disponivel, :inicial) - :quantidade',
      ConditionExpression: 'attribute_not_exists(disponivel) OR disponivel >= :quantidade',
      ExpressionAttributeValues: { ':inicial': ESTOQUE_INICIAL, ':quantidade': quantidade },
    },
  }))

  let status: StatusDoPedido = 'CONFIRMADO'
  let motivos = await transacao(cliente, [...concluir(status), ...baixas])
  const semSaldo = motivos?.slice(2).some(recusado)
  if (semSaldo && !recusado(motivos?.[0])) {
    status = 'CANCELADO'
    motivos = await transacao(cliente, concluir(status))
  }
  if (!motivos) return status
  // Marcador já existe: evento repetido, sem efeito.
  if (recusado(motivos[0])) return
  throw new Error(`Pedido ${pedido.id} não existe ou já foi concluído por outro evento`)
}
