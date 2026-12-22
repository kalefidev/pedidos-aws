import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import type { Posicao, RepositorioDePedidos } from '../aplicacao/pedidos.ts'
import type { Pedido } from '../dominio/pedido.ts'
import { type Cliente, daquiA, transacao } from './transacao.ts'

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
  const { id, clienteId, status, criadoEm, totalCentavos, ...resto } = item as unknown as Pedido
  // O DynamoDB devolve os campos de um mapa em qualquer ordem; a resposta repetida tem que ser idêntica.
  const itens = resto.itens.map(({ produtoId, quantidade, precoCentavos }) => ({ produtoId, quantidade, precoCentavos }))
  return { id, clienteId, status, criadoEm, itens, totalCentavos }
}

export function repositorioDynamoDB(
  tabela: string,
  cliente: Cliente = DynamoDBDocumentClient.from(new DynamoDBClient()),
): RepositorioDePedidos {
  return {
    async salvar(pedido, chave, evento) {
      const motivos = await transacao(cliente, [
        {
          Put: {
            TableName: tabela,
            // Guarda a resposta original: o status do pedido muda depois.
            Item: { PK: `IDEMPOTENCIA#${pedido.clienteId}`, SK: chave, pedido, expiraEm: daquiA(1) },
            // O TTL apaga com atraso; chave vencida já conta como livre.
            ConditionExpression: 'attribute_not_exists(PK) OR expiraEm < :agora',
            ExpressionAttributeValues: { ':agora': daquiA(0) },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        {
          Put: {
            TableName: tabela,
            Item: { ...chaves(pedido), ...pedido },
            ConditionExpression: 'attribute_not_exists(PK)',
          },
        },
        // Outbox: o Stream entrega este item à Lambda que publica o evento.
        // ponytail: uma partição só, até ~1.000 gravações por segundo; dividir a chave se passar disso.
        { Put: { TableName: tabela, Item: { PK: 'OUTBOX', SK: evento.id, evento } } },
      ])
      if (!motivos) return undefined
      const existente = motivos[0]?.Item
      if (!existente) throw new Error(`Pedido ${pedido.id} já existe`)
      return paraPedido(unmarshall(existente).pedido)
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
