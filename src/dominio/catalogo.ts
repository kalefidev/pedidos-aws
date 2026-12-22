// Catálogo fixo de demonstração. O preço vem daqui, nunca do cliente.
export const PRECOS_CENTAVOS: ReadonlyMap<string, number> = new Map([
  ['teclado', 24_990],
  ['mouse', 8_990],
  ['monitor', 119_900],
  ['headset', 32_900],
  ['webcam', 27_500],
])

/** Saldo de um produto que ainda não teve nenhuma baixa. */
export const ESTOQUE_INICIAL = 1_000
