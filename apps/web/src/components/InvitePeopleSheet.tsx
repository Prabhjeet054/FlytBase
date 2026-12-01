import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createIncidentInvite,
  getIncidentInvites,
  revokeIncidentInvite,
  type CreatedIncidentInvite,
  type IncidentInvite,
} from '../api';
import { Icon } from './Icon';

const presets = ['Fire', 'Police', 'Paramedics', 'Utility', 'Site staff', 'Management'];

interface InvitePeopleSheetProps {
  incidentId: string;
  incidentTitle: string;
  sessionToken: string | null;
  onClose: () => void;
}

export default function InvitePeopleSheet({
  incidentId,
  incidentTitle,
  sessionToken,
  onClose,
}: InvitePeopleSheetProps) {
  const [label, setLabel] = useState('');
  const [createdInvite, setCreatedInvite] = useState<CreatedIncidentInvite | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrError, setQrError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const queryClient = useQueryClient();
  const invitesQuery = useQuery({
    queryKey: ['incident', incidentId, 'invites'],
    queryFn: () => getIncidentInvites(incidentId, sessionToken!),
    enabled: Boolean(sessionToken),
  });
  const createMutation = useMutation({
    mutationFn: () =>
      createIncidentInvite(incidentId, sessionToken!, label.trim() ? { label: label.trim() } : {}),
    onSuccess: async (invite) => {
      setCreatedInvite(invite);
      setActionMessage('');
      await queryClient.invalidateQueries({ queryKey: ['incident', incidentId, 'invites'] });
    },
  });
  const revokeMutation = useMutation({
    mutationFn: (inviteId: string) => revokeIncidentInvite(incidentId, inviteId, sessionToken!),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['incident', incidentId, 'invites'] });
    },
  });

  useEffect(() => {
    if (!createdInvite) return;
    let active = true;
    setQrDataUrl('');
    setQrError('');
    QRCode.toDataURL(createdInvite.url, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
    })
      .then((dataUrl) => {
        if (active) setQrDataUrl(dataUrl);
      })
      .catch((error: unknown) => {
        if (active) {
          setQrError(error instanceof Error ? error.message : 'QR code could not be generated.');
        }
      });
    return () => {
      active = false;
    };
  }, [createdInvite]);

  const shareText = createdInvite
    ? `${incidentTitle}\nTap to join — no app or account needed\n${createdInvite.url}`
    : '';
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  const smsUrl = `sms:?&body=${encodeURIComponent(shareText)}`;
  const emailUrl = `mailto:?subject=${encodeURIComponent(`Join ${incidentTitle}`)}&body=${encodeURIComponent(shareText)}`;

  async function copyLink() {
    if (!createdInvite) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(createdInvite.url);
      } else {
        const input = document.createElement('textarea');
        input.value = createdInvite.url;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.append(input);
        input.select();
        const copied = document.execCommand('copy');
        input.remove();
        if (!copied) throw new Error('Clipboard access is unavailable.');
      }
      setActionMessage('Invite link copied.');
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Could not copy the invite link.');
    }
  }

  async function shareLink() {
    if (!createdInvite) return;
    if (!navigator.share) {
      setActionMessage('Choose WhatsApp, SMS, or email to share this invite.');
      return;
    }
    try {
      await navigator.share({ title: incidentTitle, text: shareText, url: createdInvite.url });
      setActionMessage('Invite shared.');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setActionMessage(error instanceof Error ? error.message : 'Could not share the invite.');
    }
  }

  return (
    <div
      className="invite-sheet-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="invite-people-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-sheet-title"
      >
        <header className="invite-sheet-header">
          <div>
            <p className="eyebrow">INCIDENT ACCESS</p>
            <h2 id="invite-sheet-title">Invite people</h2>
            <p>{incidentTitle}</p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close invites"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>

        {!sessionToken ? (
          <p className="form-error" role="alert">
            This tab does not have the incident owner session. Reopen the incident from the operator
            console to manage invites.
          </p>
        ) : (
          <>
            <form
              className="invite-create-form"
              onSubmit={(event) => {
                event.preventDefault();
                createMutation.mutate();
              }}
            >
              <label htmlFor="invite-label">Invite label</label>
              <input
                id="invite-label"
                maxLength={80}
                placeholder="e.g. Fire department"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
              <div className="invite-presets" aria-label="Invite label presets">
                {presets.map((preset) => (
                  <button
                    type="button"
                    className={label === preset ? 'selected' : ''}
                    key={preset}
                    onClick={() => setLabel(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <p className="invite-default-role">
                New responders join as field participants. This invite stays active until the
                incident ends.
              </p>
              {createMutation.error && (
                <p className="form-error" role="alert">
                  {createMutation.error.message}
                </p>
              )}
              <button
                type="submit"
                className="button button-primary button-large"
                disabled={createMutation.isPending}
              >
                {createMutation.isPending ? 'Creating invite…' : 'Create invite link'}
                <Icon name="arrow" size={17} />
              </button>
            </form>

            {createdInvite && (
              <section className="invite-created-result" aria-label="New invite details">
                <div className="invite-qr-panel">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt={`QR code to join ${incidentTitle}`} />
                  ) : qrError ? (
                    <p className="form-error" role="alert">
                      {qrError}
                    </p>
                  ) : (
                    <span>Generating QR code…</span>
                  )}
                  <span>Scan to join</span>
                </div>
                <div className="invite-link-panel">
                  <label htmlFor="invite-url">Secure invite link</label>
                  <input id="invite-url" readOnly value={createdInvite.url} />
                  <div className="invite-link-actions">
                    <button className="button button-primary" type="button" onClick={copyLink}>
                      <Icon name="check" size={16} /> Copy link
                    </button>
                    <button className="button button-secondary" type="button" onClick={shareLink}>
                      <Icon name="share" size={16} /> Share
                    </button>
                  </div>
                  <div className="invite-fallback-links" aria-label="Share invite another way">
                    <a href={whatsappUrl} target="_blank" rel="noreferrer">
                      WhatsApp
                    </a>
                    <a href={smsUrl}>SMS</a>
                    <a href={emailUrl}>Email</a>
                  </div>
                  <div className="invite-radio-code">
                    <span>READ OVER RADIO</span>
                    <strong aria-label={`Join code ${createdInvite.code}`}>
                      {createdInvite.code}
                    </strong>
                    <small>Enter this code at {createdInvite.codeUrl}</small>
                  </div>
                  {actionMessage && (
                    <p className="invite-action-message" role="status">
                      {actionMessage}
                    </p>
                  )}
                </div>
              </section>
            )}

            <section className="invite-list" aria-labelledby="invite-list-title">
              <div className="invite-list-heading">
                <h3 id="invite-list-title">Issued invites</h3>
                <span>{invitesQuery.data?.invites.length ?? 0}</span>
              </div>
              {invitesQuery.isPending ? (
                <p>Loading invites…</p>
              ) : invitesQuery.error ? (
                <p className="form-error" role="alert">
                  {invitesQuery.error.message}
                </p>
              ) : invitesQuery.data?.invites.length ? (
                invitesQuery.data.invites.map((invite) => (
                  <InviteListItem
                    invite={invite}
                    key={invite.id}
                    isRevoking={revokeMutation.isPending && revokeMutation.variables === invite.id}
                    onRevoke={() => revokeMutation.mutate(invite.id)}
                  />
                ))
              ) : (
                <p>No invites have been created for this incident.</p>
              )}
              {revokeMutation.error && (
                <p className="form-error" role="alert">
                  {revokeMutation.error.message}
                </p>
              )}
            </section>
          </>
        )}
      </section>
    </div>
  );
}

function InviteListItem({
  invite,
  isRevoking,
  onRevoke,
}: {
  invite: IncidentInvite;
  isRevoking: boolean;
  onRevoke: () => void;
}) {
  return (
    <article className="invite-list-item">
      <div>
        <strong>{invite.label}</strong>
        <span>
          {invite.uses} {invite.uses === 1 ? 'use' : 'uses'}
          {invite.maxUses === null ? '' : ` / ${invite.maxUses}`}
          {' · '}
          {new Date(invite.createdAt).toLocaleString()}
        </span>
      </div>
      {invite.revokedAt !== null ? (
        <span className="invite-revoked-label">Revoked</span>
      ) : (
        <button
          type="button"
          className="invite-revoke-button"
          onClick={onRevoke}
          disabled={isRevoking}
        >
          {isRevoking ? 'Revoking…' : 'Revoke'}
        </button>
      )}
    </article>
  );
}
