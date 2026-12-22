data "aws_caller_identity" "atual" {}

# Sem valor padrão de propósito: quem publica em outra conta não pode herdar a confiança no repositório alheio.
variable "repositorio_oidc" {
  description = "Repositório como aparece no sub do token do GitHub: dono@ID/nome@ID"
  type        = string
}

locals {
  conta  = data.aws_caller_identity.atual.account_id
  regiao = "us-east-2"

  # O GitHub emite o `sub` com os IDs numéricos do dono e do repositório.
  # Recriar um repo com o mesmo nome não herda o acesso.
  sub_main = "repo:${var.repositorio_oidc}:ref:refs/heads/main"

  arn_papeis  = "arn:aws:iam::${local.conta}:role/pedidos-aws-demo-*"
  arn_tabelas = "arn:aws:dynamodb:${local.regiao}:${local.conta}:table/pedidos-aws-*"
  arn_logs = [
    "arn:aws:logs:${local.regiao}:${local.conta}:log-group:/aws/lambda/pedidos-aws-*",
    "arn:aws:logs:${local.regiao}:${local.conta}:log-group:/aws/apigateway/pedidos-aws-*",
  ]
  arn_topicos  = "arn:aws:sns:${local.regiao}:${local.conta}:pedidos-aws-*"
  arn_filas    = "arn:aws:sqs:${local.regiao}:${local.conta}:pedidos-aws-*"
  arn_gatilhos = "arn:aws:lambda:${local.regiao}:${local.conta}:event-source-mapping:*"
  arn_funcoes  = "arn:aws:lambda:${local.regiao}:${local.conta}:function:pedidos-aws-*"
  arn_apis     = "arn:aws:apigateway:${local.regiao}::/apis"
}

# Um provedor por conta: outros projetos devem ler este com `data`.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "confianca_deploy" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [local.sub_main]
    }
  }
}

resource "aws_iam_role" "deploy" {
  name                 = "pedidos-aws-deploy"
  description          = "Deploy do pedidos-aws pelo GitHub Actions, somente na main"
  assume_role_policy   = data.aws_iam_policy_document.confianca_deploy.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "deploy" {
  role       = aws_iam_role.deploy.name
  policy_arn = aws_iam_policy.deploy.arn
}

# Teto do que qualquer Lambda do projeto pode fazer. O deploy só cria papel com
# este limite anexado e não consegue alterá-lo: assim não escala privilégio.
data "aws_iam_policy_document" "limite_lambda" {
  statement {
    sid = "Pedidos"
    actions = [
      "dynamodb:PutItem", "dynamodb:GetItem", "dynamodb:Query",
      "dynamodb:UpdateItem", "dynamodb:DeleteItem",
    ]
    resources = [local.arn_tabelas]
  }
  statement {
    sid = "LerStream"
    actions = [
      "dynamodb:DescribeStream", "dynamodb:GetRecords",
      "dynamodb:GetShardIterator", "dynamodb:ListStreams",
    ]
    resources = ["${local.arn_tabelas}/stream/*"]
  }
  statement {
    sid       = "PublicarEvento"
    actions   = ["sns:Publish"]
    resources = [local.arn_topicos]
  }
  statement {
    sid = "Filas"
    actions = [
      "sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes",
      "sqs:SendMessage", # aviso na DLQ do publicador
    ]
    resources = [local.arn_filas]
  }
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${local.arn_logs[0]}:*"]
  }
  statement {
    sid       = "Traces"
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"]
    resources = ["*"] # o X-Ray não aceita recurso
  }
}

resource "aws_iam_policy" "limite_lambda" {
  name        = "pedidos-aws-limite-lambda"
  description = "Limite de permissao das Lambdas do pedidos-aws"
  policy      = data.aws_iam_policy_document.limite_lambda.json
}

data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "TravaDeCusto"
    actions   = ["freetier:GetAccountPlanState"]
    resources = ["*"]
  }

  statement {
    sid       = "EstadoListar"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.estado.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["pedidos-aws/demo.tfstate*"]
    }
  }
  statement {
    sid       = "EstadoLerGravar"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${aws_s3_bucket.estado.arn}/pedidos-aws/demo.tfstate"]
  }
  statement {
    sid       = "EstadoTrava"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.estado.arn}/pedidos-aws/demo.tfstate.tflock"]
  }

  statement {
    sid       = "PapeisCriarSoComLimite"
    actions   = ["iam:CreateRole", "iam:PutRolePolicy"]
    resources = [local.arn_papeis]
    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [aws_iam_policy.limite_lambda.arn]
    }
  }
  statement {
    sid = "PapeisManter"
    actions = [
      "iam:GetRole", "iam:DeleteRole", "iam:UpdateRole", "iam:UpdateAssumeRolePolicy",
      "iam:TagRole", "iam:UntagRole", "iam:GetRolePolicy", "iam:DeleteRolePolicy",
      "iam:ListRolePolicies", "iam:ListAttachedRolePolicies", "iam:ListInstanceProfilesForRole",
    ]
    resources = [local.arn_papeis]
  }
  statement {
    sid       = "PapeisEntregarSoParaLambda"
    actions   = ["iam:PassRole"]
    resources = [local.arn_papeis]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }

  statement {
    sid = "Lambdas"
    actions = [
      "lambda:CreateFunction", "lambda:DeleteFunction", "lambda:GetFunction",
      "lambda:GetFunctionConfiguration", "lambda:GetFunctionCodeSigningConfig",
      "lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration",
      "lambda:ListVersionsByFunction", "lambda:AddPermission", "lambda:RemovePermission",
      "lambda:GetPolicy", "lambda:ListTags", "lambda:TagResource", "lambda:UntagResource",
    ]
    resources = [local.arn_funcoes]
  }

  # Só administração da tabela. O deploy não lê nem grava pedido.
  statement {
    sid = "Tabelas"
    actions = [
      "dynamodb:CreateTable", "dynamodb:DeleteTable", "dynamodb:DescribeTable",
      "dynamodb:UpdateTable", "dynamodb:DescribeContinuousBackups", "dynamodb:DescribeTimeToLive",
      "dynamodb:UpdateTimeToLive",
      "dynamodb:ListTagsOfResource", "dynamodb:TagResource", "dynamodb:UntagResource",
    ]
    resources = [local.arn_tabelas]
  }

  statement {
    sid = "Logs"
    actions = [
      "logs:CreateLogGroup", "logs:DeleteLogGroup", "logs:PutRetentionPolicy",
      "logs:ListTagsForResource", "logs:TagResource", "logs:UntagResource",
    ]
    resources = flatten([for arn in local.arn_logs : [arn, "${arn}:*"]])
  }
  # Ações que a AWS só aceita com recurso "*" (log de acesso do API Gateway).
  statement {
    sid = "LogsEntrega"
    actions = [
      "logs:DescribeLogGroups", "logs:CreateLogDelivery", "logs:GetLogDelivery",
      "logs:UpdateLogDelivery", "logs:DeleteLogDelivery", "logs:ListLogDeliveries",
      "logs:PutResourcePolicy", "logs:DescribeResourcePolicies",
    ]
    resources = ["*"]
  }

  # Cognito e API Gateway geram IDs aleatórios: o alcance é limitado pela tag.
  statement {
    sid     = "CognitoCriar"
    actions = ["cognito-idp:CreateUserPool", "cognito-idp:TagResource"]
    # &{*} é um asterisco literal, recurso que só a criação usa. Com um curinga, o
    # deploy poderia pôr a tag do projeto em algo alheio e passar a controlá-lo.
    resources = ["arn:aws:cognito-idp:${local.regiao}:${local.conta}:userpool/&{*}"]
    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/projeto"
      values   = ["pedidos-aws"]
    }
  }
  statement {
    sid = "CognitoManter"
    actions = [
      "cognito-idp:DescribeUserPool", "cognito-idp:UpdateUserPool", "cognito-idp:DeleteUserPool",
      "cognito-idp:GetUserPoolMfaConfig", "cognito-idp:ListTagsForResource",
      "cognito-idp:CreateUserPoolClient", "cognito-idp:DescribeUserPoolClient",
      "cognito-idp:UpdateUserPoolClient", "cognito-idp:DeleteUserPoolClient",
      # Usuários temporários do teste de integração pós-deploy.
      "cognito-idp:AdminCreateUser", "cognito-idp:AdminSetUserPassword", "cognito-idp:AdminDeleteUser",
    ]
    resources = ["arn:aws:cognito-idp:${local.regiao}:${local.conta}:userpool/*"]
    condition {
      test     = "StringEquals"
      variable = "aws:ResourceTag/projeto"
      values   = ["pedidos-aws"]
    }
  }
  statement {
    sid     = "ApiCriar"
    actions = ["apigateway:POST"]
    resources = [
      local.arn_apis,
      "arn:aws:apigateway:${local.regiao}::/tags/arn%3Aaws%3Aapigateway%3A${local.regiao}%3A%3A%2Fv2%2Fapis%2F&{*}",
    ]
    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/projeto"
      values   = ["pedidos-aws"]
    }
  }
  statement {
    sid = "ApiManter"
    actions = [
      "apigateway:GET", "apigateway:POST", "apigateway:PATCH", "apigateway:PUT", "apigateway:DELETE",
      "apigateway:TagResource", # o stage nasce com tag
    ]
    resources = ["${local.arn_apis}/*"]
    condition {
      test     = "StringEquals"
      variable = "aws:ResourceTag/projeto"
      values   = ["pedidos-aws"]
    }
  }
}

resource "aws_iam_policy" "deploy" {
  name        = "pedidos-aws-deploy"
  description = "Permissao minima do deploy do pedidos-aws"
  policy      = data.aws_iam_policy_document.deploy.json
}

# Política à parte: uma só passaria do tamanho máximo do IAM (6.144 caracteres).
data "aws_iam_policy_document" "deploy_eventos" {
  # Só liga gatilho em Lambda do projeto. Criar não aceita recurso, então vale a condição.
  statement {
    sid       = "GatilhosCriar"
    actions   = ["lambda:CreateEventSourceMapping"]
    resources = ["*"]
    condition {
      test     = "ArnLike"
      variable = "lambda:FunctionArn"
      values   = [local.arn_funcoes]
    }
  }
  statement {
    sid = "GatilhosManter"
    actions = [
      "lambda:GetEventSourceMapping", "lambda:UpdateEventSourceMapping", "lambda:DeleteEventSourceMapping",
    ]
    resources = [local.arn_gatilhos]
    condition {
      test     = "ArnLike"
      variable = "lambda:FunctionArn"
      values   = [local.arn_funcoes]
    }
  }
  statement {
    sid       = "GatilhosLerTags"
    actions   = ["lambda:ListTags"]
    resources = [local.arn_gatilhos]
  }
  statement {
    sid       = "GatilhosTags"
    actions   = ["lambda:TagResource"]
    resources = [local.arn_gatilhos]
    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/projeto"
      values   = ["pedidos-aws"]
    }
  }

  statement {
    sid = "Alarmes"
    actions = [
      "cloudwatch:PutMetricAlarm", "cloudwatch:DeleteAlarms", "cloudwatch:DescribeAlarms",
      "cloudwatch:ListTagsForResource", "cloudwatch:TagResource", "cloudwatch:UntagResource",
    ]
    resources = ["arn:aws:cloudwatch:${local.regiao}:${local.conta}:alarm:pedidos-aws-*"]
  }
  statement {
    sid       = "Painel"
    actions   = ["cloudwatch:PutDashboard", "cloudwatch:GetDashboard", "cloudwatch:DeleteDashboards"]
    resources = ["arn:aws:cloudwatch::${local.conta}:dashboard/pedidos-aws-*"]
  }

  # Só administração: o deploy não publica, não lê e não apaga mensagem.
  statement {
    sid = "Topicos"
    actions = [
      "sns:CreateTopic", "sns:DeleteTopic", "sns:GetTopicAttributes", "sns:SetTopicAttributes",
      "sns:ListTagsForResource", "sns:TagResource", "sns:UntagResource",
      "sns:Subscribe", "sns:Unsubscribe", "sns:GetSubscriptionAttributes", "sns:SetSubscriptionAttributes",
    ]
    resources = [local.arn_topicos]
  }
  statement {
    sid = "Filas"
    actions = [
      "sqs:CreateQueue", "sqs:DeleteQueue", "sqs:GetQueueAttributes", "sqs:SetQueueAttributes",
      "sqs:GetQueueUrl", "sqs:ListQueueTags", "sqs:TagQueue", "sqs:UntagQueue",
    ]
    resources = [local.arn_filas]
  }
}

resource "aws_iam_policy" "deploy_eventos" {
  name        = "pedidos-aws-deploy-eventos"
  description = "Permissao minima do deploy para eventos do pedidos-aws"
  policy      = data.aws_iam_policy_document.deploy_eventos.json
}

resource "aws_iam_role_policy_attachment" "deploy_eventos" {
  role       = aws_iam_role.deploy.name
  policy_arn = aws_iam_policy.deploy_eventos.arn
}
