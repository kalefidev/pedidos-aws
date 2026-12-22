variable "proteger_exclusao" {
  description = "Impede apagar a tabela e os usuários. Use false antes de um destroy."
  type        = bool
  default     = true
}

data "aws_caller_identity" "atual" {}

locals {
  prefixo    = "pedidos-aws-demo"
  limite_arn = "arn:aws:iam::${data.aws_caller_identity.atual.account_id}:policy/pedidos-aws-limite-lambda"

  # Cada função recebe só a ação que usa, só no recurso que usa.
  funcoes = {
    criar-pedido   = { rota = "POST /pedidos", acao = "dynamodb:PutItem", recurso = module.tabela.arn }
    buscar-pedido  = { rota = "GET /pedidos/{id}", acao = "dynamodb:GetItem", recurso = module.tabela.arn }
    listar-pedidos = { rota = "GET /pedidos", acao = "dynamodb:Query", recurso = "${module.tabela.arn}/index/GSI1" }
  }
}

module "tabela" {
  source            = "../../modulos/tabela"
  nome              = local.prefixo
  proteger_exclusao = var.proteger_exclusao
}

data "aws_iam_policy_document" "acesso" {
  for_each = local.funcoes

  statement {
    actions   = [each.value.acao]
    resources = [each.value.recurso]
  }
}

module "funcao" {
  source   = "../../modulos/funcao"
  for_each = local.funcoes

  nome       = "${local.prefixo}-${each.key}"
  pasta      = "${path.root}/../../../dist/${each.key}"
  ambiente   = { TABELA = module.tabela.nome }
  politica   = data.aws_iam_policy_document.acesso[each.key].json
  limite_arn = local.limite_arn
}

module "api" {
  source            = "../../modulos/api"
  nome              = local.prefixo
  proteger_exclusao = var.proteger_exclusao

  rotas = {
    for chave, f in local.funcoes : f.rota => {
      nome       = module.funcao[chave].nome
      invoke_arn = module.funcao[chave].invoke_arn
    }
  }
}

output "url" {
  value = module.api.url
}

output "user_pool_id" {
  value = module.api.user_pool_id
}

output "client_id" {
  value = module.api.client_id
}
