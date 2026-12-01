import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';
import { useUiStore } from '../stores/ui';

export function OperatorPage() {
  const [passcode, setPasscode] = useState('');
  const operatorUnlocked = useUiStore((state) => state.operatorUnlocked);
  const unlockOperator = useUiStore((state) => state.unlockOperator);
  const addToast = useUiStore((state) => state.addToast);
  const navigate = useNavigate();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passcode.trim()) return;
    unlockOperator();
    addToast('Operator console unlocked for this session.', 'success');
    navigate('/ops/incidents/north-ridge-042');
  }

  if (operatorUnlocked) {
    return <Navigate to="/ops/incidents/north-ridge-042" replace />;
  }

  return (
    <main className="gate-page">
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
      <section className="gate-card">
        <div className="gate-icon">
          <Icon name="lock" size={22} />
        </div>
        <p className="eyebrow">OPERATOR ACCESS</p>
        <h1>Enter your passcode</h1>
        <p className="gate-description">Operator tools are restricted to incident coordinators.</p>
        <form className="passcode-form" onSubmit={handleSubmit}>
          <label htmlFor="passcode">Operator passcode</label>
          <input
            id="passcode"
            autoComplete="current-password"
            inputMode="text"
            placeholder="Enter passcode"
            type="password"
            value={passcode}
            onChange={(event) => setPasscode(event.target.value)}
            required
          />
          <button className="button button-primary button-large" type="submit">
            Continue <Icon name="arrow" size={17} />
          </button>
        </form>
        <div className="gate-note">
          <Icon name="shield" size={16} />
          <span>Access is scoped to your active incident.</span>
        </div>
        <p className="prototype-note">
          UI shell preview · passcode validation will be connected to the operator service.
        </p>
      </section>
    </main>
  );
}
