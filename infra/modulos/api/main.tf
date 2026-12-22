# HTTP API com login: o API Gateway valida o token do Cognito antes da Lambda.
variable "nome" {
  type = string
}

variable "rotas" {
  description = "Rota (\"GET /x\") => Lambda que atende"
  type        = map(object({ nome = string, invoke_arn = string }))
}

variable "proteger_exclusao" {
  type = bool
}

data "aws_region" "atual" {}

resource "aws_cognito_user_pool" "clientes" {
  name                = var.nome
  user_pool_tier      = "LITE"
  deletion_protection = var.proteger_exclusao ? "ACTIVE" : "INACTIVE"
  username_attributes = ["email"]

  # Sem autocadastro: a URL é pública e a conta é de demonstração.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 1
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "app" {
  name                          = "app"
  user_pool_id                  = aws_cognito_user_pool.clientes.id
  explicit_auth_flows           = ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true
  access_token_validity         = 60
  id_token_validity             = 60
  refresh_token_validity        = 1

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

resource "aws_apigatewayv2_api" "http" {
  name          = var.nome
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.http.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = "https://cognito-idp.${data.aws_region.atual.region}.amazonaws.com/${aws_cognito_user_pool.clientes.id}"
    audience = [aws_cognito_user_pool_client.app.id]
  }
}

resource "aws_apigatewayv2_integration" "lambda" {
  for_each = var.rotas

  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = each.value.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "rota" {
  for_each = var.rotas

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = each.key
  target             = "integrations/${aws_apigatewayv2_integration.lambda[each.key].id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
  # Só o access token traz este escopo; o ID token é recusado.
  authorization_scopes = ["aws.cognito.signin.user.admin"]
}

resource "aws_lambda_permission" "api" {
  for_each = var.rotas

  statement_id  = "api"
  action        = "lambda:InvokeFunction"
  function_name = each.value.nome
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/${replace(each.key, " ", "")}"
}

resource "aws_cloudwatch_log_group" "acesso" {
  name              = "/aws/apigateway/${var.nome}"
  retention_in_days = 7
}

resource "aws_apigatewayv2_stage" "padrao" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  # Teto de tráfego: protege o crédito da conta e o limite de 10 Lambdas simultâneas.
  default_route_settings {
    throttling_rate_limit  = 20
    throttling_burst_limit = 40
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.acesso.arn
    format = jsonencode({
      requestId = "$context.requestId"
      rota      = "$context.routeKey"
      status    = "$context.status"
      latencia  = "$context.responseLatency"
      erro      = "$context.error.message"
      erroJwt   = "$context.authorizer.error"
    })
  }
}

output "id" {
  value = aws_apigatewayv2_api.http.id
}

output "url" {
  value = aws_apigatewayv2_api.http.api_endpoint
}

output "user_pool_id" {
  value = aws_cognito_user_pool.clientes.id
}

output "client_id" {
  value = aws_cognito_user_pool_client.app.id
}
