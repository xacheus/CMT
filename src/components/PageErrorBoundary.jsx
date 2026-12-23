import React from "react";
import { AlertCircle, RotateCcw } from "lucide-react";

/** Keep a page rendering failure from removing the shared navigation and footer. */
export default class PageErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Keep the failure visible to developers without exposing it as a blank page.
    console.error("CMT page rendering failed", error, info);
  }

  retry = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    return <div className="center" role="alert"><div className="card auth-state-card"><AlertCircle size={28} /><h2>This page could not be displayed</h2><p className="muted">An unexpected rendering error occurred. Your account and saved data have not been changed.</p>{this.state.error.message && <p className="muted"><small>{this.state.error.message}</small></p>}<div className="row auth-state-actions"><button className="btn primary" onClick={this.retry}><RotateCcw size={15} /> Try again</button><button className="btn ghost" onClick={() => window.location.reload()}>Reload page</button></div></div></div>;
  }
}
