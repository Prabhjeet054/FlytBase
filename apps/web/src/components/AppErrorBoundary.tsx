import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './Icon';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Application render error', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="error-screen">
          <div className="error-card">
            <span className="brand-mark">
              <Icon name="radio" size={21} />
            </span>
            <p className="eyebrow">LIVE INCIDENT RESPONSE</p>
            <h1>This view hit a problem.</h1>
            <p>Your incident data is safe. Reload the page to try again.</p>
            <button
              type="button"
              className="button button-primary"
              onClick={() => window.location.reload()}
            >
              Reload view
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
