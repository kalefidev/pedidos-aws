# Do outbox ao tópico: docs/adr/0002-eventos.md
resource "aws_sns_topic" "pedidos" {
  name = "${local.prefixo}-pedidos"
}

# Recebe o aviso de lote desistido. O evento em si continua no outbox.
resource "aws_sqs_queue" "publicador_dlq" {
  name                      = "${local.prefixo}-publicar-eventos-dlq"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600 # 14 dias
}

data "aws_iam_policy_document" "publicador" {
  statement {
    sid = "LerStream"
    actions = [
      "dynamodb:DescribeStream", "dynamodb:GetRecords",
      "dynamodb:GetShardIterator", "dynamodb:ListStreams",
    ]
    resources = [module.tabela.stream_arn]
  }
  statement {
    sid       = "Publicar"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.pedidos.arn]
  }
  statement {
    sid       = "AvisarDesistencia"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.publicador_dlq.arn]
  }
  statement {
    sid       = "TirarDoOutbox"
    actions   = ["dynamodb:DeleteItem"]
    resources = [module.tabela.arn]
    condition {
      test     = "ForAllValues:StringEquals"
      variable = "dynamodb:LeadingKeys"
      values   = ["OUTBOX"]
    }
  }
}

module "publicador" {
  source     = "../../modulos/funcao"
  nome       = "${local.prefixo}-publicar-eventos"
  pasta      = "${path.root}/../../../dist/publicar-eventos"
  ambiente   = { TABELA = module.tabela.nome, TOPICO = aws_sns_topic.pedidos.arn }
  politica   = data.aws_iam_policy_document.publicador.json
  limite_arn = local.limite_arn
}

resource "aws_lambda_event_source_mapping" "outbox" {
  event_source_arn               = module.tabela.stream_arn
  function_name                  = module.publicador.arn
  starting_position              = "TRIM_HORIZON"
  batch_size                     = 10
  function_response_types        = ["ReportBatchItemFailures"]
  bisect_batch_on_function_error = true
  maximum_retry_attempts         = 5
  parallelization_factor         = 1

  destination_config {
    on_failure {
      destination_arn = aws_sqs_queue.publicador_dlq.arn
    }
  }

  # Trava contra laço: gravação de pedido, estoque ou marcador não chama a Lambda, e
  # apagar do outbox também não. MODIFY só acontece no reenvio manual.
  filter_criteria {
    filter {
      pattern = jsonencode({
        eventName = ["INSERT", "MODIFY"]
        dynamodb  = { Keys = { PK = { S = ["OUTBOX"] } } }
      })
    }
  }
}

locals {
  # Fila => Lambda que a consome e o que ela pode gravar na tabela.
  consumidores = {
    estoque     = { funcao = "reservar-estoque", acoes = ["dynamodb:PutItem", "dynamodb:UpdateItem"] }
    notificacao = { funcao = "registrar-notificacao", acoes = ["dynamodb:PutItem"] }
  }
}

data "aws_iam_policy_document" "consumidor" {
  for_each = local.consumidores

  statement {
    sid       = "Gravar"
    actions   = each.value.acoes
    resources = [module.tabela.arn]
  }
  statement {
    sid       = "Consumir"
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
    resources = ["arn:aws:sqs:us-east-2:${data.aws_caller_identity.atual.account_id}:${local.prefixo}-${each.key}"]
  }
}

module "consumidor" {
  source   = "../../modulos/funcao"
  for_each = local.consumidores

  nome       = "${local.prefixo}-${each.value.funcao}"
  pasta      = "${path.root}/../../../dist/${each.value.funcao}"
  ambiente   = { TABELA = module.tabela.nome }
  politica   = data.aws_iam_policy_document.consumidor[each.key].json
  limite_arn = local.limite_arn
}

module "fila" {
  source   = "../../modulos/fila"
  for_each = local.consumidores

  nome       = "${local.prefixo}-${each.key}"
  topico_arn = aws_sns_topic.pedidos.arn
  funcao_arn = module.consumidor[each.key].arn
}
