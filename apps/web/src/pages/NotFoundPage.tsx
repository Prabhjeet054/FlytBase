import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

export function NotFoundPage() {
  return (
    <main className="not-found-page">
      <header className="simple-header">
        <Link className="brand-lockup" to="/">
          <span className="brand-mark">
            <Icon name="radio" size={21} />
          </span>
          <span>
            FIELD<span className="brand-divider">/</span>LINK
          </span>
        </Link>
        <ThemeToggle />
      </header>
      <section className="not-found-content">
        <span className="not-found-code">404</span>
        <h1>This link has no signal.</h1>
        <p>The page may have moved, or the incident link may no longer be active.</p>
        <Link to="/" className="button button-primary">
          Back to home <Icon name="arrow" size={17} />
        </Link>
      </section>
    </main>
  );
}
