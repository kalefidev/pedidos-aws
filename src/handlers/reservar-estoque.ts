import { consumidor } from '../adaptadores/fila.ts'
import { variavel } from '../adaptadores/http.ts'
import { clienteDynamoDB, contar } from '../adaptadores/observabilidade.ts'
import { reservarEstoque } from '../adaptadores/reserva-dynamodb.ts'

const banco = clienteDynamoDB()
const tabela = variavel('TABELA')

export const handler = consumidor(async (evento) => {
  const status = await reservarEstoque(banco, tabela, evento)
  if (!status) return 'REPETIDO'
  contar(status === 'CONFIRMADO' ? 'PedidosConfirmados' : 'PedidosCancelados')
  return status
})
