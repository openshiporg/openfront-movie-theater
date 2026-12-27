// Keystone 6.5.1: GraphQL operation nullability is not input validation.
// Controllers handle defaults and unchanged values (including existing passwords).
export function requiredForEdit(fieldMeta: unknown, mode: unknown): boolean {
  if (mode !== 'edit' || !fieldMeta || typeof fieldMeta !== 'object' || Array.isArray(fieldMeta)) return false
  // Select and timestamp expose the flag directly rather than under validation.
  const meta = fieldMeta as { validation?: unknown; isRequired?: unknown; options?: unknown; updatedAt?: unknown }
  if (Array.isArray(meta.options) || typeof meta.updatedAt === 'boolean') return meta.isRequired === true
  const validation = meta.validation
  return !!validation && typeof validation === 'object' && !Array.isArray(validation) &&
    (validation as { isRequired?: unknown }).isRequired === true
}
