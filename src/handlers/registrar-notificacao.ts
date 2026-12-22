import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb'
import { consumidor } from '../adaptadores/fila.ts'
import { variavel } from '../adaptadores/http.ts'

const banco = DynamoDBDocumentClient.from(new DynamoDBClient())
const TableName = variavel('TABELA')

/** Demonstração: registra a notificação em vez de enviar. O id do evento na chave impede a repetição. */
export const handler = consumidor(({ id, tipo, pedido }) =>
  banco.send(
    new PutCommand({
      TableName,
      Item: { PK: `PEDIDO#${pedido.id}`, SK: `NOTIFICACAO#${id}`, tipo, clienteId: pedido.clienteId },
    }),
  ),
)
