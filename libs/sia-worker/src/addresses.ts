/**
 * The handles one job-owned worker allocates, and what a new connection answers.
 *
 * The ids are plain string aliases: an address means something only inside the
 * worker that created it, so a richer type would suggest a portability the value does
 * not have. They are declared here because two internal modules share them.
 */
export type ConnectionId = string
export type SessionId = string

export interface WorkerConnection {
  connectionId: ConnectionId
  approvalUrl: string
}
