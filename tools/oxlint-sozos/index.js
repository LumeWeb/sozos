/**
 * Two rules Tailwind's lint plugin and oxlint's own react rules cannot express.
 *
 * Everything else this repo's styling needs is already a rule: which classes exist
 * (`tailwindcss/no-unknown-classes`), which values come from the theme
 * (`no-arbitrary-value`, `prefer-theme-tokens`), and which controls are primitives
 * (`react/forbid-elements`). What is left is what a style is allowed to carry, and
 * which roles may be handed to an element that is not the control it claims.
 */

/** The object a style expression resolves to, cast or parenthesised. */
function objectOf(node) {
  if (!node) return null
  if (node.type === 'ObjectExpression') return node
  if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression')
    return objectOf(node.expression)
  if (node.type === 'TSNonNullExpression') return objectOf(node.expression)
  if (node.type === 'ParenthesizedExpression') return objectOf(node.expression)
  return null
}

const noInlineStyle = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A computed value travels as a named CSS variable, not as an inline style'
    }
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.name !== 'style') return
        const expression =
          node.value && node.value.type === 'JSXExpressionContainer'
            ? objectOf(node.value.expression)
            : null
        if (!expression) {
          context.report({
            node,
            message:
              'A style handed over as an expression cannot be read. Pass an object of named values, so the value stays a theme concern with a name.'
          })
          return
        }
        for (const property of expression.properties) {
          const key =
            property.type === 'Property' && property.key.type === 'Literal'
              ? property.key.value
              : null
          if (typeof key === 'string' && key.startsWith('--')) continue
          context.report({
            node: property,
            message:
              'Compute the value into a CSS custom property and style it with a utility: only `--name` keys belong in a style.'
          })
        }
      }
    }
  }
}

/** Roles that claim the element is a control, which a primitive has to own. */
const CONTROL_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'dialog',
  'tab'
])

const noControlRole = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A control is a primitive, not an element wearing a control role'
    }
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.name !== 'role') return
        const value = node.value
        if (!value || value.type !== 'Literal') return
        if (!CONTROL_ROLES.has(String(value.value))) return
        context.report({
          node,
          message: `role="${value.value}" makes a plain element behave as a control without its focus, keyboard or disabled state. Vendor the primitive instead.`
        })
      }
    }
  }
}

export default {
  meta: { name: 'sozos' },
  rules: {
    'no-inline-style': noInlineStyle,
    'no-control-role': noControlRole
  }
}
