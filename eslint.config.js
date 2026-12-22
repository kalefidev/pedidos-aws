import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'infra/'] },
  tseslint.configs.strict,
  {
    // Regra de arquitetura: domínio e aplicação não conhecem a AWS.
    files: ['src/dominio/**', 'src/aplicacao/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['@aws-sdk/*', '@aws-lambda-powertools/*', '**/adaptadores/*', '**/handlers/*'] },
      ],
    },
  },
)
