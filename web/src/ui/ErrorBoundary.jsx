// Keeps one broken view (or feature element) from taking the whole app down.
// The fallback offers a reset; the shell also reports the error as a toast.
import React from "../react.js";

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    if (typeof console !== "undefined") console.error("[disc] view crashed", error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="da-error-boundary" role="alert">
        <h3>This view crashed</h3>
        <p className="da-muted">{String(error?.message || error)}</p>
        <button type="button" className="da-btn da-btn-primary" onClick={() => this.setState({ error: null })}>
          <span>Try again</span>
        </button>
      </div>
    );
  }
}
