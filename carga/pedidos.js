// Carga curta na API publicada: 1/3 cria, 1/3 lê um pedido, 1/3 lista. Rodar por carga/rodar.sh.
import { check } from 'k6'
import http from 'k6/http'
import { Counter } from 'k6/metrics'

const URL = __ENV.API_URL
const PRODUTOS = ['teclado', 'mouse', 'monitor', 'headset', 'webcam']
const operacoes = ['criar', 'ler', 'listar']
const limitadas = new Counter('respostas_429')
const erros5xx = new Counter('respostas_5xx')

export const options = {
  scenarios: {
    carga: {
      executor: 'constant-arrival-rate',
      rate: 15, // abaixo do teto de 20 por segundo do API Gateway
      timeUnit: '1s',
      duration: __ENV.DURACAO || '60s',
      preAllocatedVUs: 10,
      maxVUs: 10, // a conta toda tem 10 Lambdas simultâneas
    },
  },
  summaryTrendStats: ['count', 'med', 'p(95)', 'p(99)', 'max'],
  // Limite que sempre passa: só faz o resumo mostrar cada operação separada.
  thresholds: Object.fromEntries(operacoes.map((op) => [`http_req_duration{op:${op}}`, ['max>=0']])),
}

const cabecalhos = () => ({ authorization: `Bearer ${__ENV.TOKEN}`, 'content-type': 'application/json' })

function criar(op) {
  const itens = [{ produtoId: PRODUTOS[Math.floor(Math.random() * PRODUTOS.length)], quantidade: 1 }]
  return http.post(`${URL}/pedidos`, JSON.stringify({ itens }), {
    headers: { ...cabecalhos(), 'idempotency-key': `carga-${Date.now()}-${Math.random()}` },
    tags: { op },
  })
}

export function setup() {
  const r = criar('preparo')
  if (r.status !== 201) throw new Error(`POST respondeu ${r.status}`)
  return { id: r.json('id') }
}

export default function ({ id }) {
  const op = operacoes[__ITER % 3]
  let r
  if (op === 'criar') r = criar(op)
  else {
    const caminho = op === 'ler' ? `/pedidos/${id}` : '/pedidos?limite=20'
    r = http.get(URL + caminho, { headers: cabecalhos(), tags: { op, name: op } })
  }
  if (r.status === 429) limitadas.add(1)
  if (r.status >= 500) erros5xx.add(1)
  check(r, { 'status esperado': () => r.status === (op === 'criar' ? 201 : 200) })
}
