# `@sozos/dropbox`

A Dropbox source: listing, metadata, download and export, behind the `CloudProvider`
contract in `@sozos/cloud`.

## Behaviour

**HOME, always.** Every call is rooted at the home namespace with
`Dropbox-API-Path-Root: {".tag":"home"}` and `root` as the local alias. Never
`root_namespace_id` or a team root: the person selected their own files, and a
namespace they cannot see is not theirs to read.

**Path evidence is checked, never trusted.** `path_display`, `path_lower` and `name`
must agree (base name included, case-folded the ordinary way) or the entry is refused.
A listing whose child path is not a direct child of the folder being listed is
refused as well. An id must be `id:`-prefixed and non-empty.

**An instance is pinned to the account it observed.** `#verifiedToken` and the HOME
evidence are captured on the first account read. Replacing the session with a
different token makes every later call fail, and work that was reviewed against
another account keeps its own label. `restoreSession` does not clear the pin;
reconnecting means a new provider.

**A login never keeps a long-lived grant.** `authenticate` exchanges the code with
PKCE and drops the refresh token it gets back, so a session it creates holds only an
access token and cannot be renewed: when that token expires the caller reconnects.
`refreshAuth` renews a session that was given one, which is a session the embedding
application restored. A refresh token at rest in a browser is a lasting credential in
a place that other code can read.

**Exports replace documents.** `is_downloadable === false` means the bytes come from
`/files/export` in the format `export_info.export_as` names. The export replaces
Dropbox's own suffix (`Notes.paper` → `Notes.md`). The length is unknown until the
export is measured, so a listing carries `0` and review measures it before promising
the destination anything.

**A stored file keeps its name.** If an exported document would land on a path this
folder already lists, the document is reported and skipped, so the file the person
sees in Dropbox keeps the name.

**Skips are reported, never printed.** `listFolder` sends a message through
`onUnsupported` for each entry it leaves out. Without a listener the entry is skipped
silently; the library does not write to a console.

`supportsRangeRequests` is false: the download endpoint does not answer a Range
request, so the review sample reads a prefix of limited length.
