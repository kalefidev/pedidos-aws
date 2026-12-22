import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { consumidor } from '../adaptadores/fila.ts'
import { variavel } from '../adaptadores/http.ts'
import { reservarEstoque } from '../adaptadores/reserva-dynamodb.ts'

const banco = DynamoDBDocumentClient.from(new DynamoDBClient())
const tabela = variavel('TABELA')

export const handler = consumidor((evento) => reservarEstoque(banco, tabela, evento))
