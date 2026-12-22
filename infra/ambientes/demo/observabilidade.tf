# Alarmes e painel. Gratuito no CloudWatch: 10 métricas em alarmes, 3 painéis de até 50 métricas e
# 10 métricas personalizadas. Aqui: 7 alarmes de resolução padrão, 1 painel e 3 métricas de negócio.

# Destino dos alarmes. Sem assinatura: quem quiser aviso por e-mail inscreve e confirma o próprio.
resource "aws_sns_topic" "alarmes" {
  name = "${local.prefixo}-alarmes"
}

locals {
  alarmes = merge(
    {
      for f in ["estoque-dlq", "notificacao-dlq", "publicar-eventos-dlq"] : f => {
        descricao   = "Há mensagem na DLQ. Ver docs/runbook.md."
        namespace   = "AWS/SQS", metrica = "ApproximateNumberOfMessagesVisible", dimensoes = { QueueName = "${local.prefixo}-${f}" }
        estatistica = "Maximum", periodo = 60, limite = 0
      }
    },
    {
      for f in ["estoque", "notificacao"] : "${f}-idade" => {
        descricao   = "Mensagem parada há mais de 2 minutos: o consumidor não está dando conta ou está falhando."
        namespace   = "AWS/SQS", metrica = "ApproximateAgeOfOldestMessage", dimensoes = { QueueName = "${local.prefixo}-${f}" }
        estatistica = "Maximum", periodo = 60, limite = 120
      }
    },
    {
      api-erros = {
        descricao   = "Mais de 5% das respostas da API com erro 5xx em 5 minutos."
        namespace   = "AWS/ApiGateway", metrica = "5xx", dimensoes = { ApiId = module.api.id }
        estatistica = "Average", periodo = 300, limite = 0.05
      }
      api-p95 = {
        descricao   = "95% das respostas da API deveriam sair em menos de 2 segundos."
        namespace   = "AWS/ApiGateway", metrica = "Latency", dimensoes = { ApiId = module.api.id }
        estatistica = "p95", periodo = 300, limite = 2000
      }
    },
  )

  nomes_funcoes = concat(
    [for f in module.funcao : f.nome],
    [module.publicador.nome],
    [for f in module.consumidor : f.nome],
  )
  filas = ["estoque", "notificacao", "estoque-dlq", "notificacao-dlq", "publicar-eventos-dlq"]

  # Métricas de negócio e a função que emite cada uma.
  negocio = [
    { metrica = "PedidosPublicados", funcao = module.publicador.nome, rotulo = "publicados" },
    { metrica = "PedidosConfirmados", funcao = module.consumidor["estoque"].nome, rotulo = "confirmados" },
    { metrica = "PedidosCancelados", funcao = module.consumidor["estoque"].nome, rotulo = "cancelados" },
  ]

  # Título => métricas do widget. Nomes curtos nas legendas.
  graficos = [
    {
      titulo   = "API: requisições e erros", estatistica = "Sum"
      metricas = [for m in ["Count", "4xx", "5xx"] : ["AWS/ApiGateway", m, "ApiId", module.api.id, { label = m }]]
    },
    {
      titulo   = "API: latência (ms)", estatistica = "p95"
      metricas = [for e in ["p50", "p95"] : ["AWS/ApiGateway", "Latency", "ApiId", module.api.id, { label = e, stat = e }]]
    },
    {
      titulo   = "Lambda: duração p95 (ms)", estatistica = "p95"
      metricas = [for n in local.nomes_funcoes : ["AWS/Lambda", "Duration", "FunctionName", n, { label = trimprefix(n, "${local.prefixo}-") }]]
    },
    {
      titulo = "Lambda: erros e throttles", estatistica = "Sum"
      metricas = [
        for par in setproduct(["Errors", "Throttles"], local.nomes_funcoes) :
        ["AWS/Lambda", par[0], "FunctionName", par[1], { label = "${par[0]} ${trimprefix(par[1], "${local.prefixo}-")}" }]
      ]
    },
    {
      titulo   = "Filas: mensagens visíveis", estatistica = "Maximum"
      metricas = [for f in local.filas : ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", "${local.prefixo}-${f}", { label = f }]]
    },
    {
      titulo   = "Filas: idade da mensagem mais antiga (s)", estatistica = "Maximum"
      metricas = [for f in ["estoque", "notificacao"] : ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", "${local.prefixo}-${f}", { label = f }]]
    },
    {
      titulo = "Pedidos: publicados, confirmados e cancelados", estatistica = "Sum"
      # Sem pedido não há dado, e o gráfico ligaria pontos distantes com uma reta: FILL põe zero.
      metricas = concat(
        [for i, m in local.negocio : [{ expression = "FILL(m${i}, 0)", label = m.rotulo, id = "e${i}" }]],
        [for i, m in local.negocio : ["PedidosAws", m.metrica, "service", m.funcao, { id = "m${i}", visible = false }]],
      )
    },
    {
      titulo   = "Lambda: execuções simultâneas na conta (limite 10)", estatistica = "Maximum"
      metricas = [["AWS/Lambda", "ConcurrentExecutions", { label = "conta" }]]
    },
  ]
}

resource "aws_cloudwatch_metric_alarm" "este" {
  for_each = local.alarmes

  alarm_name          = "${local.prefixo}-${each.key}"
  alarm_description   = each.value.descricao
  namespace           = each.value.namespace
  metric_name         = each.value.metrica
  dimensions          = each.value.dimensoes
  statistic           = startswith(each.value.estatistica, "p") ? null : each.value.estatistica
  extended_statistic  = startswith(each.value.estatistica, "p") ? each.value.estatistica : null
  period              = each.value.periodo
  evaluation_periods  = 1
  threshold           = each.value.limite
  comparison_operator = "GreaterThanThreshold"
  # Sem tráfego não há dado, e isso não é problema.
  treat_missing_data = "notBreaching"
  alarm_actions      = [aws_sns_topic.alarmes.arn]
  ok_actions         = [aws_sns_topic.alarmes.arn]
}

resource "aws_cloudwatch_dashboard" "este" {
  dashboard_name = local.prefixo
  dashboard_body = jsonencode({
    widgets = concat(
      [{
        type       = "alarm", x = 0, y = 0, width = 24, height = 3
        properties = { title = "Alarmes", alarms = [for a in aws_cloudwatch_metric_alarm.este : a.arn] }
      }],
      [for i, g in local.graficos : {
        type = "metric", x = (i % 2) * 12, y = 3 + floor(i / 2) * 6, width = 12, height = 6
        properties = {
          title  = g.titulo, metrics = g.metricas, stat = g.estatistica,
          period = 60, view = "timeSeries", region = "us-east-2"
        }
      }],
    )
  })
}
