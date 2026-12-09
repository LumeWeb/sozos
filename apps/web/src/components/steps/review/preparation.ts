/** Where the review's own read of the plan and the accounts has got to. */
export enum PreparationState {
  Checking = 'checking',
  Ready = 'ready',
  Failed = 'failed'
}

/** Asking, answered, or refused with the reason it was refused. */
export type Preparation =
  | { state: PreparationState.Checking }
  | { state: PreparationState.Ready }
  | { state: PreparationState.Failed; message: string }

/** Nothing has been read yet. */
export const CHECKING: Preparation = { state: PreparationState.Checking }

/** The read answered. */
export const READY: Preparation = { state: PreparationState.Ready }
