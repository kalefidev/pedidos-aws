// Clientes temporários do Cognito e chamadas à API publicada.
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
} from '@aws-sdk/client-cognito-identity-provider'
import { afterAll } from 'vitest'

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
afterAll(async () => {
  await Promise.all(usuarios.map((Username) => cognito.send(new AdminDeleteUserCommand({ UserPoolId, Username }))))
})

export async function novoCliente() {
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

export const chamar = (caminho: string, token?: string, corpo?: unknown, chave: string = crypto.randomUUID()) =>
  fetch(url + caminho, {
    method: corpo === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': chave,
      ...(token && { authorization: `Bearer ${token}` }),
    },
    ...(corpo !== undefined && { body: JSON.stringify(corpo) }),
  })
