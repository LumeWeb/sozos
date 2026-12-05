# Agents

These notes are for an agent working in this repository. `README.md` explains what the
project does and how to run it, while this file explains what the project is made of, the
rules that hold a change together, and the one rule that cannot bend.

## Orientation

Sozos copies files from a cloud drive into Sia Storage from a browser page. The page
holds the person's drive token and writes to the account's indexer directly, so the
project has no server of its own and no place where a credential comes to rest.

A copy passes through five steps, and each step is a route: connect a source and a
destination, select files, review them with a decision per file, copy, and resume a saved
import after the tab closes. The picker lives in `apps/web`, the drive adapters live in
`libs/google-drive`, `libs/dropbox`, `libs/onedrive`, `libs/koofr`, and
`libs/nextcloud`, the destination lives in `libs/sia-storage` above `libs/sia-worker`,
the copy itself lives in `libs/transfer`, what the browser keeps lives in
`libs/persist`, and logging lives in `libs/diagnostics`.

Two properties of the code are easy to get wrong on a first pass, and both of them
explain a great deal of the surrounding shape.

`libs/contracts` holds the shared vocabulary, so a rule about paths, plans, resources, or
admission belongs there and no single package owns it. A path in this project identifies a
source object, which is why it is kept exactly as the provider spelled it, since adapters
rebuild their own requests from it and normalizing it changes what gets read.

State is derived where it is used, and an effect is reserved for what cannot be derived.
That is why the read path carries few `useEffect` calls and why a render reads a whole
answer at once.

Tests run in the environment the code runs in, which means library suites use Node and
answer with real `Response` objects so a bug in the HTTP client cannot hide behind a fake,
while the application suite renders in Chromium through `@vitest/browser`. Fixtures are synthetic and describe a
shape rather than anybody's data.

## Rules for a change

A defect gets a test that fails for the reason the code is wrong, and that test asserts
behaviour at a boundary which another package or a person can observe. A fixture that
mirrors the implementation only proves that the implementation matches itself.

A fix derives its answer instead of silencing the symptom. A suppression comment, a
widened type, or an effect that republishes derived state all hide a design problem, and
the two custom rules in `tools/oxlint-sozos` together with the stylesheet guard in
`tools/css-guard` exist because a rule that nobody can enforce is not a rule at all.

A test is never weakened to make a change pass. When a claim stops being true, the claim
changes in the same commit along with the reason for it, and when the claim still holds,
the code is what moves.

A pull request carries one concern, which is the fix, its test, and the prose that
describes it. A second idea waits for its own branch, and a stacked branch is acceptable
when the work genuinely depends on unfinished work below it, with its base retargeted once
the lower branch merges.

Prose describes the current state, so a comment explains what the code does now and why
it does it that way, which covers ordering constraints, invariants, races, platform
quirks, and the failure that a shape guards against. A comment does not narrate history, the bug
that led there, the edit in progress, or the reader.

Nothing secret belongs in a tracked file. `apps/web/.env.example` holds public OAuth
application ids that are inlined into served JavaScript, while client secrets, tokens, and
passphrases never appear in the repository at all.

A claim of verification is a claim that something ran. Saying that tests pass means the
suite ran and its output was read, and saying that the build works means it was built.
Long runs get a timeout, and `pnpm check-types --force` is used when a cached result could
hide an error.

A commit states the effect and keeps the reason in the body. A branch name says what the
branch does, and a branch that has been reviewed is not rewritten afterwards to look
cleaner.

## Data that arrives with a report

Nothing that identifies a real drive, a real person, or a real run is written into this
repository, and the rest of this section approaches that sentence from other directions
because the failure is always the same one, in which a value that was needed to understand
a problem ends up published somewhere that cannot be unpublished.

### What counts as arriving data

Data arrives with a report, which may be a screenshot, a log excerpt, a console dump, a
shared folder, a live session, or a chat message. It covers file and folder names, file
ids, account names, addresses, paths, sizes, timestamps, counts, drive structure, and any
provider message that quotes one of those.

A name is data, and an id is data. A size beside a name is data, a list of names is data,
and a timestamp is data when it belongs to a real run.

### Where it cannot go

Arriving data cannot appear in source code, comments, identifiers, test fixtures or
snapshots, stories, documentation, commit messages, branch names, pull request titles and
bodies and review comments, issue bodies and comments, release notes, deployed artifact
names, or anything pushed to a remote or posted to a hosted service.

That list records the places this has gone wrong, and the rule reaches past it.

### What goes in its place

The shape is kept and the value is invented.

The shape is whatever the code has to survive, which may be a name with a separator
inside it, a name made only of spaces, an accent stored decomposed, a long opaque id, a
length that arrives as text, or a folder that reports itself as its own parent. The value
itself is disposable.

Fidelity is required in class and never in content. A real entry that was large gets a
large substitute, an entry that was Japanese gets a Japanese substitute, and an entry that
was empty gets an empty one, so the substitute carries the same difficulty without
carrying the same value.

A substitute should look synthetic at a glance, so that nobody can mistake a fixture for
somebody's file.

### The fix has to fit the class

A reproduction that passes because a real name, id, or count was pasted into it proves
that one value works. A reproduction built on the shape proves that the class works, and
it is the only kind that can be written under this rule.

Matching logic follows the same line, so no branch may key on a specific name, id,
provider message, or account property that was observed once. A special case added for one
drive's data leaves a bug waiting for the next drive, and it is arriving data wearing a
costume.

### Objections, and answers

A file name can look like a small detail, and it is often the most personal thing in a
report.

A private repository feels like a safe place, and private is a setting rather than a
guarantee, because merge history is permanent, forks are copies, and a visibility change
publishes everything at once.

A test can seem to need the real value to reproduce a defect, and it needs the real shape,
since a name with a separator reproduces a separator as well as a photograph's name does.

A pull request can seem to need the evidence, and it needs the finding, because a pasted
log line shows nothing that a generalized sentence cannot show.

An account that is never named can feel anonymized, and a drive's contents identify the
drive, so removing one field leaves the rest of the picture intact.

A log line can feel technical, and records from this project carry names, folders, sizes,
and timings, which is data with a timestamp attached.

A reporter who shared something publicly may seem to have granted permission, and sharing
once to get a problem fixed is not permission to republish the same material elsewhere in
other words and permanently.

A comment can feel like an aside rather than a publication, and comments are published
source like any other.

A summary can feel like a safe distance from the original, and a summary that keeps the
distinguishing details is the same data with fewer words.

### The check before publishing

The diff, the commit message, and the text are read against one question, which asks
whether this could have come from any drive in the world. A detail that could only have
come from one drive is that drive's data, whatever it looks like.

No list of patterns belongs in this file. A list of shapes copied from the last incident
becomes the leak in the next one, because it grows one sample at a time, it misses the
value that nobody thought to add, and it teaches the habit that this section exists to
break, in which a search appears to clear a value. The words to search for are read from
the report in front of the task at the moment of the check, and they are not carried from
one task to the next.

A search for form remains useful as an aid, and an address, a URL with a real host, or a
long opaque string are all worth searching for. An empty result from that search is
necessary and remains insufficient.

### If something did get published

The leak is named at once in the place where it was published, along with what leaked.
The commit is rewritten when it has not been fetched, the fixture is replaced with a
synthetic one, and the body or comment is edited, and the value is treated as burned from
that moment. A quiet fix is not enough, and the correction does not repeat the value.

### The short version

A report arrives so that a defect can be understood, and it does not arrive so that its
contents can be reused. The contents are read, generalized, and stripped of their
specifics, and what gets written is what would be true of any drive.
