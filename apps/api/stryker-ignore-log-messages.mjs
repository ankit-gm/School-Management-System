/**
 * Custom Stryker ignorer plugin (`log-and-messages`).
 * Ignores ONLY non-logic human-readable log strings, Swagger doc literals,
 * and human-facing `message`/`description` strings in thrown exceptions or error calls.
 * Security codes (`ERROR_CODES.*`), audit `action`/`resource`/`status`, SQL, and logic remain mutated.
 *
 * @type {Array<import('@stryker-mutator/api/plugin').ValuePlugin<'Ignore'>>}
 */
export const strykerPlugins = [
  {
    kind: 'Ignore',
    name: 'log-and-messages',
    value: {
      shouldIgnore(path) {
        if (!path.isStringLiteral() && !path.isTemplateLiteral()) {
          return undefined;
        }

        const parent = path.parentPath;
        if (!parent) {
          return undefined;
        }

        // 1. Logger / console string arguments
        const enclosingCall = path.findParent((p) => p.isCallExpression());
        if (enclosingCall?.isCallExpression()) {
          const callee = enclosingCall.node.callee;
          if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') {
            const method = callee.property.name;
            const target =
              callee.object.type === 'Identifier'
                ? callee.object.name
                : callee.object.type === 'MemberExpression' &&
                    callee.object.property.type === 'Identifier'
                  ? callee.object.property.name
                  : '';
            if (
              (target === 'logger' || target === 'console') &&
              ['log', 'warn', 'error', 'debug', 'verbose', 'info'].includes(method)
            ) {
              return 'Ignore log message string literal';
            }
          }
        }

        // 2. Swagger decorator metadata strings (@ApiOperation, @ApiTags, etc.)
        const enclosingDecorator = path.findParent((p) => p.isDecorator());
        if (enclosingDecorator?.isDecorator()) {
          const expr = enclosingDecorator.node.expression;
          const decoratorName =
            expr.type === 'CallExpression' && expr.callee.type === 'Identifier'
              ? expr.callee.name
              : '';
          if (decoratorName.startsWith('Api')) {
            return 'Ignore Swagger documentation string literal';
          }
        }

        // 3. Human-facing `message` / `description` property inside Exception objects
        if (
          parent.isObjectProperty() &&
          parent.node.value === path.node &&
          parent.node.key.type === 'Identifier' &&
          (parent.node.key.name === 'message' || parent.node.key.name === 'description')
        ) {
          const throwOrNew = path.findParent(
            (p) => p.isNewExpression() || p.isThrowStatement(),
          );
          if (throwOrNew) {
            return 'Ignore human-facing exception message property';
          }
        }

        // 4. Plain message argument to `new *Exception('...')` or `new Error('...')`
        if (parent.isNewExpression() && parent.node.arguments[0] === path.node) {
          const calleeName =
            parent.node.callee.type === 'Identifier' ? parent.node.callee.name : '';
          if (calleeName === 'Error' || calleeName.endsWith('Exception')) {
            return 'Ignore plain message passed to Error/Exception constructor';
          }
        }

        return undefined;
      },
    },
  },
];
