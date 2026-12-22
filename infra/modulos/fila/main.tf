# Uma fila inscrita no tópico, a DLQ dela e a Lambda que a consome.
variable "nome" {
  type = string
}

variable "topico_arn" {
  type = string
}

variable "funcao_arn" {
  description = "Lambda que consome a fila"
  type        = string
}

resource "aws_sqs_queue" "dlq" {
  name                      = "${var.nome}-dlq"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600 # 14 dias, o máximo
}

resource "aws_sqs_queue" "esta" {
  name                       = var.nome
  sqs_managed_sse_enabled    = true
  visibility_timeout_seconds = 60     # 6 vezes o tempo limite da Lambda
  receive_wait_time_seconds  = 20     # long polling: menos chamadas com a fila vazia
  message_retention_seconds  = 345600 # 4 dias

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 3
  })
}

data "aws_iam_policy_document" "fila" {
  statement {
    sid       = "ReceberSoDoTopico"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.esta.arn]
    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [var.topico_arn]
    }
  }
}

resource "aws_sqs_queue_policy" "esta" {
  queue_url = aws_sqs_queue.esta.url
  policy    = data.aws_iam_policy_document.fila.json
}

resource "aws_sns_topic_subscription" "esta" {
  topic_arn            = var.topico_arn
  protocol             = "sqs"
  endpoint             = aws_sqs_queue.esta.arn
  raw_message_delivery = true
  depends_on           = [aws_sqs_queue_policy.esta]
}

resource "aws_lambda_event_source_mapping" "esta" {
  event_source_arn        = aws_sqs_queue.esta.arn
  function_name           = var.funcao_arn
  batch_size              = 10
  function_response_types = ["ReportBatchItemFailures"]

  # A conta só permite 10 Lambdas simultâneas. O limite aqui não reserva nem desperdiça.
  scaling_config {
    maximum_concurrency = 2
  }
}

output "arn" {
  value = aws_sqs_queue.esta.arn
}

