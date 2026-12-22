import { PutCommand } from '@aws-sdk/lib-dynamodb'
import { consumidor } from '../adaptadores/fila.ts'
import { variavel } from '../adaptadores/http.ts'
import { clienteDynamoDB } from '../adaptadores/observabilidade.ts'

const banco = clienteDynamoDB()
const TableName = variavel('TABELA')

/** Demonstração: registra a notificação em vez de enviar. O id do evento na chave impede a repetição. */
export const handler = consumidor(async ({ id, tipo, pedido }) => {
  await banco.send(
    new PutCommand({
      TableName,
      Item: { PK: `PEDIDO#${pedido.id}`, SK: `NOTIFICACAO#${id}`, tipo, clienteId: pedido.clienteId },
    }),
  )
  return 'NOTIFICADO'
})
