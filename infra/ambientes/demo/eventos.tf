# Do outbox ao tópico: docs/adr/0002-eventos.md
resource "aws_sns_topic" "pedidos" {
  name = "${local.prefixo}-pedidos"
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
