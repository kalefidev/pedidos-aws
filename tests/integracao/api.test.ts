// Roda contra a API publicada, com dois clientes temporários do Cognito.
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
} from '@aws-sdk/client-cognito-identity-provider'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const variavel = (nome: string) => {
  const valor = process.env[nome]
  if (!valor) throw new Error(`Defina ${nome}`)
  return valor
}
const url = variavel('API_URL')
const UserPoolId = variavel('USER_POOL_ID')
const ClientId = variavel('CLIENT_ID')

const cognito = new CognitoIdentityProviderClient({ region: 'us-east-2' })
const usuarios: string[] = []

async function novoCliente() {
  const email = `teste-${crypto.randomUUID()}@example.com`
  const Password = `Aa1!${crypto.randomUUID()}`
  await cognito.send(new AdminCreateUserCommand({ UserPoolId, Username: email, MessageAction: 'SUPPRESS' }))
  usuarios.push(email)
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId, Username: email, Password, Permanent: true }))
  const { AuthenticationResult } = await cognito.send(
    new InitiateAuthCommand({
      ClientId,
      AuthFlow: 'USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: email, PASSWORD: Password },
    }),
  )
  if (!AuthenticationResult?.AccessToken || !AuthenticationResult.IdToken) throw new Error('Login falhou')
  return { acesso: AuthenticationResult.AccessToken, id: AuthenticationResult.IdToken }
}

const chamar = (caminho: string, token?: string, corpo?: unknown, chave: string = crypto.randomUUID()) =>
  fetch(url + caminho, {
    method: corpo === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': chave,
      ...(token && { authorization: `Bearer ${token}` }),
    },
    ...(corpo !== undefined && { body: JSON.stringify(corpo) }),
  })
const compra = { itens: [{ produtoId: 'mouse', quantidade: 2 }] }

let ana: Awaited<ReturnType<typeof novoCliente>>
let bia: typeof ana
beforeAll(async () => {
  ana = await novoCliente()
  bia = await novoCliente()
})
afterAll(async () => {
  await Promise.all(usuarios.map((Username) => cognito.send(new AdminDeleteUserCommand({ UserPoolId, Username }))))
})

describe('API publicada', () => {
  it('sem token ou com token adulterado → 401 em todas as rotas', async () => {
    const id = crypto.randomUUID()
    const respostas = await Promise.all([
      chamar('/pedidos', undefined, compra),
      chamar('/pedidos'),
      chamar(`/pedidos/${id}`),
      chamar('/pedidos', `${ana.acesso.slice(0, -6)}AAAAAA`),
    ])
    expect(respostas.map((r) => r.status)).toEqual([401, 401, 401, 401])
  })

  it('ID token no lugar do access token → 403', async () => {
    expect((await chamar('/pedidos', ana.id)).status).toBe(403)
  })

  it('cria e lê o próprio pedido; pedido alheio → 404', async () => {
    const criado = await chamar('/pedidos', ana.acesso, compra)
    expect(criado.status).toBe(201)
    const pedido = (await criado.json()) as { id: string; totalCentavos: number }
    expect(pedido.totalCentavos).toBe(17_980)

    const caminho = `/pedidos/${pedido.id}`
    const lido = await chamar(caminho, ana.acesso)
    expect([lido.status, await lido.json()]).toEqual([200, pedido])

    const alheio = await chamar(caminho, bia.acesso)
    const inexistente = await chamar(`/pedidos/${crypto.randomUUID()}`, bia.acesso)
    expect([alheio.status, inexistente.status]).toEqual([404, 404])
    expect(await alheio.text()).toBe(await inexistente.text())
  })

  it('mesma Idempotency-Key: repetição simultânea cria um pedido só; outro corpo → 422; sem chave → 400', async () => {
    const chave = crypto.randomUUID()
    const respostas = await Promise.all([1, 2, 3].map(() => chamar('/pedidos', ana.acesso, compra, chave)))
    expect(respostas.map((r) => r.status)).toEqual([201, 201, 201])
    const corpos = await Promise.all(respostas.map((r) => r.text()))
    expect(new Set(corpos).size).toBe(1)

    const outro = { itens: [{ produtoId: 'mouse', quantidade: 3 }] }
    expect((await chamar('/pedidos', ana.acesso, outro, chave)).status).toBe(422)
    expect((await chamar('/pedidos', ana.acesso, compra, '')).status).toBe(400)
  })

  it('lista só os pedidos do cliente, do mais novo ao mais antigo, com cursor', async () => {
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      const r = await chamar('/pedidos', bia.acesso, compra)
      ids.unshift(((await r.json()) as { id: string }).id)
    }
    const listar = async () => {
      const vistos: string[] = []
      let cursor: string | undefined
      do {
        const r = await chamar(`/pedidos?limite=2${cursor ? `&cursor=${cursor}` : ''}`, bia.acesso)
        const pagina = (await r.json()) as { pedidos: { id: string }[]; proximoCursor?: string }
        vistos.push(...pagina.pedidos.map((p) => p.id))
        cursor = pagina.proximoCursor
      } while (cursor)
      return vistos
    }
    // O índice é atualizado com pequeno atraso.
    await expect.poll(listar, { timeout: 10_000 }).toEqual(ids)
  })

  it('entrada inválida → 400; produto inexistente → 422', async () => {
    const respostas = await Promise.all([
      chamar('/pedidos', ana.acesso, { itens: 'x' }),
      chamar('/pedidos?cursor=lixo', ana.acesso),
      chamar('/pedidos', ana.acesso, { itens: [{ produtoId: 'foguete', quantidade: 1 }] }),
    ])
    expect(respostas.map((r) => r.status)).toEqual([400, 400, 422])
  })
})
