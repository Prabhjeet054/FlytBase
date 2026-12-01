export type EventRejectCode = 'not_found' | 'invalid_payload' | 'ended' | 'unknown_type';

export class EventRejected extends Error {
  readonly code: EventRejectCode;

  constructor(code: EventRejectCode, message: string) {
    super(message);
    this.name = 'EventRejected';
    this.code = code;
  }
}
