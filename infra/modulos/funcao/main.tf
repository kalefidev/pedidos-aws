# Uma Lambda com papel IAM próprio e log com retenção definida.
variable "nome" {
  type = string
}

variable "pasta" {
  description = "Pasta com o pacote gerado por npm run build"
  type        = string
}

variable "ambiente" {
  type = map(string)
}

variable "politica" {
  description = "Política IAM (JSON) com o que esta função pode fazer"
  type        = string
}

variable "limite_arn" {
  description = "Limite de permissão criado no bootstrap"
  type        = string
}

data "archive_file" "pacote" {
  type             = "zip"
  source_file      = "${var.pasta}/index.mjs"
  output_path      = "${var.pasta}.zip"
  output_file_mode = "0644" # mesmo zip no Windows e no Linux
}

data "aws_iam_policy_document" "confianca" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

# O que toda função precisa para ser observada: o próprio log e o envio de traces.
data "aws_iam_policy_document" "logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.logs.arn}:*"]
  }
  statement {
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"]
    resources = ["*"] # o X-Ray não aceita recurso
  }
}

resource "aws_cloudwatch_log_group" "logs" {
  name              = "/aws/lambda/${var.nome}"
  retention_in_days = 7
}

resource "aws_iam_role" "papel" {
  name                 = var.nome
  assume_role_policy   = data.aws_iam_policy_document.confianca.json
  permissions_boundary = var.limite_arn
}

resource "aws_iam_role_policy" "logs" {
  name   = "logs"
  role   = aws_iam_role.papel.id
  policy = data.aws_iam_policy_document.logs.json
}

resource "aws_iam_role_policy" "acesso" {
  name   = "acesso"
  role   = aws_iam_role.papel.id
  policy = var.politica
}

resource "aws_lambda_function" "esta" {
  function_name    = var.nome
  role             = aws_iam_role.papel.arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.pacote.output_path
  source_code_hash = data.archive_file.pacote.output_base64sha256
  memory_size      = 512
  timeout          = 10

  # Amostragem fixa da Lambda: 1 trace por segundo e 5% do restante (100 mil por mês são gratuitos).
  tracing_config {
    mode = "Active"
  }

  environment {
    variables = merge(var.ambiente, { POWERTOOLS_SERVICE_NAME = var.nome })
  }

  # O log group precisa existir antes: senão a Lambda cria um sem retenção.
  depends_on = [aws_cloudwatch_log_group.logs, aws_iam_role_policy.logs, aws_iam_role_policy.acesso]
}

output "nome" {
  value = aws_lambda_function.esta.function_name
}

output "invoke_arn" {
  value = aws_lambda_function.esta.invoke_arn
}

output "arn" {
  value = aws_lambda_function.esta.arn
}
