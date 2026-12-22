import { type CancellationReason, TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import {
  type DynamoDBDocumentClient,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb'
import { setTimeout as esperar } from 'node:timers/promises'

export type Cliente = Pick<DynamoDBDocumentClient, 'send'>

const TENTATIVAS = 8

/**
 * Grava tudo ou nada. Devolve `undefined` se gravou, ou o motivo de cada item se alguma condição falhou.
 * Conflito com outra transação no mesmo item não é recusa: tenta de novo, com espera aleatória.
 */
export async function transacao(
  cliente: Cliente,
  itens: NonNullable<TransactWriteCommandInput['TransactItems']>,
): Promise<CancellationReason[] | undefined> {
  for (let tentativa = 1; ; tentativa++) {
    try {
      await cliente.send(new TransactWriteCommand({ TransactItems: itens }))
      return undefined
    } catch (erro) {
      if (!(erro instanceof TransactionCanceledException)) throw erro
      const motivos = erro.CancellationReasons ?? []
      const conflito = motivos.some((m) => m.Code === 'TransactionConflict')
      if (!conflito && motivos.some(recusado)) return motivos
      if (!conflito || tentativa === TENTATIVAS) throw erro
      await esperar(Math.random() * Math.min(400, 25 * 2 ** tentativa))
    }
  }
}

export const recusado = (motivo: CancellationReason | undefined) => motivo?.Code === 'ConditionalCheckFailed'

export const daquiA = (dias: number) => Math.floor(Date.now() / 1000) + dias * 86_400
