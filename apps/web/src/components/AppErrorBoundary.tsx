import { getLogger } from '@logtape/logtape'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'

const log = getLogger(['sozos', 'app', 'ui'])

interface AppErrorBoundaryState {
  cause: Error | null
}

/**
 * The last place a screen can fail: a render that throws leaves a page behind.
 *
 * Error boundaries are class components, with no hook form. This one does as
 * little as possible: it shows the message it caught and two ways
 * out. Recovering state here would mean running a second app inside the first,
 * and the state it recovered into would be untested.
 *
 * It sits outside the router, so it must not use it: the reload and the way back
 * are a browser call and an anchor. The anchor clears the failure before the
 * hash changes, because a boundary that keeps its `cause` keeps its fallback,
 * and nothing below it is mounted to react to the router.
 */
export class AppErrorBoundary extends Component<
  { children: ReactNode },
  AppErrorBoundaryState
> {
  override state: AppErrorBoundaryState = { cause: null }

  static getDerivedStateFromError(cause: Error): AppErrorBoundaryState {
    return { cause }
  }

  /**
   * A render that threw took the console with it: the panel is the last thing this
   * screen does, so the record has to be written before it is shown. The message
   * and the top of the component stack are what a report can carry; the cause's own
   * stack belongs to the console that is no longer there.
   */
  override componentDidCatch(cause: Error, info: ErrorInfo): void {
    log.error('a screen stopped rendering: {message}', {
      message: cause.message,
      component: info.componentStack?.trim().split('\n')[0]?.trim() ?? 'unknown'
    })
  }

  override render() {
    const { cause } = this.state
    if (!cause) return this.props.children
    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-dialog flex-col justify-center p-6">
        <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-card shadow-panel">
          <h1 className="m-0 font-heading text-subtitle leading-display font-normal tracking-title">
            Something broke on this screen.
          </h1>
          <p className="m-0 text-xs leading-body text-ink-medium">
            Whatever you were doing stopped with it. Reload to try this screen
            again, or go back to the start.
          </p>
          <Alert variant="note">
            <AlertDescription>{cause.message}</AlertDescription>
          </Alert>
          <div className="flex flex-wrap gap-2.75">
            <Button size="app" onClick={() => window.location.reload()}>
              Reload
            </Button>
            <a
              className={buttonVariants({ variant: 'plain', size: 'app' })}
              href="#/"
              onClick={(event) => {
                event.preventDefault()
                window.location.hash = '#/'
                this.setState({ cause: null })
              }}
            >
              Start again
            </a>
          </div>
        </section>
      </div>
    )
  }
}
