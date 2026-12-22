// Salva como PNG os gráficos do painel em um intervalo.
// GetMetricWidgetImage fica fora da faixa gratuita: US$ 0,02 por 1.000 métricas (no plano Free, sai do crédito).
// Uso: node scripts/graficos.mjs <início ISO> <fim ISO> <pasta> <trecho do título>...
// Linhas verticais opcionais: MARCAS='quebra=2026-01-01T10:00:00Z,conserto=2026-01-01T10:05:00Z'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const [start, end, pasta, ...trechos] = process.argv.slice(2)
if (!trechos.length) throw new Error('Uso: node scripts/graficos.mjs <início> <fim> <pasta> <trecho do título>...')

const aws = (...argumentos) =>
  execFileSync('aws', ['cloudwatch', ...argumentos, '--region', 'us-east-2', '--output', 'text'], {
    encoding: 'utf8',
    // No Windows o AWS CLI escreve em cp1252 e estraga os acentos dos títulos.
    env: { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8' },
  })

const painel = JSON.parse(aws('get-dashboard', '--dashboard-name', 'pedidos-aws-demo', '--query', 'DashboardBody'))
const vertical = (process.env.MARCAS?.split(',') ?? []).filter(Boolean).map((m) => {
  const [label, value] = m.split('=')
  return { label, value }
})

mkdirSync(pasta, { recursive: true })
for (const { type, properties } of painel.widgets) {
  if (type !== 'metric' || !trechos.some((t) => properties.title.includes(t))) continue
  const widget = { ...properties, start, end, width: 1000, height: 400, timezone: '-0300', annotations: { vertical } }
  const png = aws('get-metric-widget-image', '--metric-widget', JSON.stringify(widget), '--query', 'MetricWidgetImage')
  const nome = properties.title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const arquivo = `${pasta}/${nome.replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.png`
  writeFileSync(arquivo, Buffer.from(png.trim(), 'base64'))
  // Expressões (FILL) são objetos na primeira posição e não são cobradas como métrica.
  console.log(arquivo, `(${properties.metrics.filter((m) => typeof m[0] === 'string').length} métricas)`)
}
