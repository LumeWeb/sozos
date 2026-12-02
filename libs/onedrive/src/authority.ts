/** The authority every OneDrive sign-in and token request goes to. */
export const MS_AUTHORITY = 'https://login.microsoftonline.com/common'

/**
 * The one origin a sign-in may leave this site for.
 *
 * The relay page navigates a window to the identity provider and nowhere else,
 * so the address an authority is configured with is read back as its origin
 * rather than retyped beside it.
 */
export const MS_AUTHORITY_ORIGIN = new URL(MS_AUTHORITY).origin
