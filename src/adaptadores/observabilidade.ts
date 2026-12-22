import { Logger } from '@aws-lambda-powertools/logger'
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics'
import { Tracer } from '@aws-lambda-powertools/tracer'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'

// O nome do serviço vem de POWERTOOLS_SERVICE_NAME (infra/modulos/funcao).
export const logger = new Logger()
export const tracer = new Tracer()
const metricas = new Metrics({ namespace: 'PedidosAws' })

/**
 * Métrica de negócio em EMF: vai pelo log, sem chamada à API.
 * Cada nome é uma métrica paga acima de 10 na conta: nunca usar id de pedido ou de cliente como dimensão.
 */
export const contar = (nome: 'PedidosPublicados' | 'PedidosConfirmados' | 'PedidosCancelados') =>
  metricas.singleMetric().addMetric(nome, MetricUnit.Count, 1)

/** DynamoDB com subsegmento no X-Ray. Fora da Lambda o Tracer não faz nada. */
export const clienteDynamoDB = () => DynamoDBDocumentClient.from(tracer.captureAWSv3Client(new DynamoDBClient()))
