import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "Property[key.name='where'] SpreadElement[argument.name=/scope/i], Property[key.name='where'] SpreadElement[argument.property.name=/scope/i], VariableDeclarator[id.name=/where/i] SpreadElement[argument.name=/scope/i], VariableDeclarator[id.name=/where/i] SpreadElement[argument.property.name=/scope/i]",
          message:
            'Never spread scope objects into Prisma where clauses (key collision can silently widen access); compose via { AND: [scopeWhere, ...] }.',
        },
      ],
    },
  },
);
