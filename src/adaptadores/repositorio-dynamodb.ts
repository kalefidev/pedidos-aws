import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import type { Posicao, RepositorioDePedidos } from '../aplicacao/pedidos.ts'
import type { Pedido } from '../dominio/pedido.ts'

const SK_PEDIDO = 'PEDIDO'

// Desenho das chaves: docs/adr/0001-tabela-unica.md
function chaves({ clienteId, criadoEm, id }: Pick<Pedido, 'clienteId' | 'criadoEm' | 'id'>) {
  return {
    PK: `PEDIDO#${id}`,
    SK: SK_PEDIDO,
    GSI1PK: `CLIENTE#${clienteId}`,
    GSI1SK: `${criadoEm}#${id}`,
  }
}

function paraPedido(item: Record<string, unknown>): Pedido {
  const { id, clienteId, status, criadoEm, itens, totalCentavos } = item as unknown as Pedido
  return { id, clienteId, status, criadoEm, itens, totalCentavos }
}

export function repositorioDynamoDB(
  tabela: string,
  cliente: Pick<DynamoDBDocumentClient, 'send'> = DynamoDBDocumentClient.from(new DynamoDBClient()),
): RepositorioDePedidos {
  return {
    async salvar(pedido) {
      await cliente.send(
        new PutCommand({
          TableName: tabela,
          Item: { ...chaves(pedido), ...pedido },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      )
    },

    async porId(id) {
      const { Item } = await cliente.send(
        new GetCommand({
          TableName: tabela,
          Key: { PK: `PEDIDO#${id}`, SK: SK_PEDIDO },
          // Quem acabou de criar precisa conseguir ler em seguida.
          ConsistentRead: true,
        }),
      )
      return Item && paraPedido(Item)
    },

    async doCliente(clienteId, limite, depoisDe) {
      const { Items = [], LastEvaluatedKey } = await cliente.send(
        new QueryCommand({
          TableName: tabela,
          IndexName: 'GSI1',
          KeyConditionExpression: 'GSI1PK = :cliente',
          ExpressionAttributeValues: { ':cliente': `CLIENTE#${clienteId}` },
          ScanIndexForward: false,
          Limit: limite,
          // As chaves são remontadas com o cliente do token, nunca com o que veio de fora.
          ExclusiveStartKey: depoisDe && chaves({ clienteId, ...depoisDe }),
        }),
      )
      const pedidos = Items.map(paraPedido)
      const ultimo = pedidos.at(-1)
      if (!LastEvaluatedKey || !ultimo) return { pedidos }
      const proxima: Posicao = { criadoEm: ultimo.criadoEm, id: ultimo.id }
      return { pedidos, proxima }
    },
  }
}
