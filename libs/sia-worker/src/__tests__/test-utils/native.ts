/** Validate with the production worker's SDK adapter. */
import { PhraseValidation } from '@lumeweb/sia-app-access'
import { createSiaAdapter } from '@lumeweb/sia-app-access/sia'

const adapter = createSiaAdapter()
export async function validateProductionPhrase(
  phrase: string
): Promise<boolean> {
  return (
    (await adapter.validateRecoveryPhrase(phrase)) === PhraseValidation.Valid
  )
}
