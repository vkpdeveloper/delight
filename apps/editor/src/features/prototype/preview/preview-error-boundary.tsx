// If something in Preview fails to draw, Preview says so and offers a way
// out, instead of React taking the whole editor down to a blank window.

import { AlertTriangle } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

export interface PreviewErrorBoundaryProps {
  /** Back to editing. */
  onClose(): void;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class PreviewErrorBoundary extends Component<
  PreviewErrorBoundaryProps,
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // Kept in the console for whoever fixes it; people see the card.
    console.error("Preview stopped:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section
        aria-label="Preview"
        data-preview-error=""
        className="absolute inset-0 z-30 grid place-items-center bg-canvas p-6 text-foreground"
      >
        <div
          role="alert"
          className="flex w-full max-w-sm flex-col gap-3 rounded-2xl bg-popover p-5 shadow-dialog inset-ring inset-ring-border"
        >
          <div className="flex items-center gap-2">
            <Icon icon={AlertTriangle} className="text-destructive" />
            <h2 className="font-medium text-sm">Preview stopped</h2>
          </div>
          <p className="text-muted-foreground text-sm">
            Something in Preview failed to draw. Your design is safe; nothing
            was changed.
          </p>
          <p className="break-words rounded-md bg-field px-2 py-1.5 font-mono text-muted-foreground text-xs">
            {error.message}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </Button>
            <Button onClick={this.props.onClose}>Back to editing</Button>
          </div>
        </div>
      </section>
    );
  }
}
