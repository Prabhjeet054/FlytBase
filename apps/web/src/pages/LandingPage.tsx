import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

const signals = [
  { icon: 'radio' as const, label: 'One shared live picture' },
  { icon: 'shield' as const, label: 'Scoped to this incident' },
  { icon: 'activity' as const, label: 'Clear data freshness' },
];

export function LandingPage() {
  return (
    <main className="landing-page">
      <header className="landing-nav">
        <Link className="brand-lockup" to="/" aria-label="Live Incident Response home">
          <span className="brand-mark">
            <Icon name="radio" size={21} />
          </span>
          <span>
            FIELD<span className="brand-divider">/</span>LINK
          </span>
        </Link>
        <div className="nav-actions">
          <span className="nav-caption">LIVE INCIDENT RESPONSE</span>
          <ThemeToggle />
          <Link className="button button-outline nav-operator-link" to="/ops">
            Operator console <Icon name="arrow" size={16} />
          </Link>
        </div>
      </header>

      <section className="landing-hero">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="live-dot" /> FIELD TEAMS, CONNECTED
          </div>
          <h1>
            One incident.
            <br />
            <span>One live picture.</span>
          </h1>
          <p className="hero-lede">
            Bring drone operators and field teams onto the same map, messages, and updates. No app
            to install. No account to create.
          </p>
          <div className="hero-actions">
            <Link to="/ops" className="button button-primary button-large">
              Open operator console <Icon name="arrow" size={18} />
            </Link>
            <a className="text-link" href="#how-it-works">
              How it works <span aria-hidden="true">↓</span>
            </a>
          </div>
          <div className="no-install-note">
            <Icon name="check" size={16} />
            <span>Open a link in your browser and you’re in.</span>
          </div>
        </div>

        <div className="hero-visual" aria-label="Illustration of teams sharing a live incident map">
          <div className="visual-topline">
            <span>
              <span className="live-dot" /> LIVE INCIDENT
            </span>
            <span>NR-042 / NORTH RIDGE</span>
          </div>
          <div className="visual-map">
            <svg className="hero-contours" viewBox="0 0 640 440" role="presentation">
              <path d="M-20 100C92 65 96 190 204 168S330 68 420 130s101 91 250 35" />
              <path d="M-35 132C80 94 105 224 220 196S337 99 423 157s105 87 263 28" />
              <path d="M-40 170C81 130 113 260 231 229S340 139 431 186s107 83 263 21" />
              <path d="M-30 215C70 170 128 299 246 266S355 177 440 224s116 79 250 12" />
              <path d="M-20 260C70 220 139 341 258 306S365 215 453 265s126 71 244 2" />
              <path d="M65 20c25 95 93 86 82 164s-42 96 10 151 94 51 84 127" />
              <path d="M360-20c-18 83 59 99 41 173s-77 115-27 180 104 65 83 135" />
            </svg>
            <div className="visual-route">
              <span>SECTOR 03</span>
            </div>
            <span className="map-marker marker-drone">
              <Icon name="drone" size={16} />
            </span>
            <span className="map-marker marker-team">
              <Icon name="people" size={16} />
            </span>
            <span className="map-marker marker-pin">
              <Icon name="mapPin" size={16} />
            </span>
            <div className="visual-map-label label-drone">
              UAV 02 <span>LIVE</span>
            </div>
            <div className="visual-map-label label-team">TEAM ALPHA</div>
            <div className="visual-coordinates">
              34°08′12″ N<br />
              117°43′09″ W
            </div>
          </div>
          <div className="visual-footer">
            <span>
              <Icon name="people" size={15} /> 06 responders
            </span>
            <span>
              <Icon name="drone" size={15} /> 02 aircraft
            </span>
            <span className="visual-sync">
              <span className="live-dot" /> Synced
            </span>
          </div>
          <span className="visual-crosshair crosshair-one">+</span>
          <span className="visual-crosshair crosshair-two">+</span>
        </div>
      </section>

      <section id="how-it-works" className="landing-proof">
        <div className="proof-intro">
          <p className="eyebrow">BUILT FOR THE FIELD</p>
          <h2>
            Less setup.
            <br />
            More shared context.
          </h2>
        </div>
        <div className="proof-signals">
          {signals.map((signal, index) => (
            <article className="proof-signal" key={signal.label}>
              <span className="proof-number">0{index + 1}</span>
              <span className="proof-icon">
                <Icon name={signal.icon} size={19} />
              </span>
              <h3>{signal.label}</h3>
            </article>
          ))}
        </div>
      </section>
      <footer className="landing-footer">
        <span>
          FIELD/LINK <span className="footer-muted">· INCIDENT RESPONSE</span>
        </span>
        <span>Built for the moments that matter.</span>
      </footer>
    </main>
  );
}
