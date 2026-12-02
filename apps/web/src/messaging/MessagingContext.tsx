import { createContext, useContext } from 'react';
import type { MessageSendInput } from './MessagingPanel';

export interface MessagingActions {
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  send: (input: MessageSendInput) => Promise<void>;
  read: (messageId: string) => void;
  ack: (messageId: string) => void;
  createGroup: (name: string, memberIds: string[]) => Promise<string | null>;
}

export const MessagingContext = createContext<MessagingActions | null>(null);

export function useMessagingActions(): MessagingActions | null {
  return useContext(MessagingContext);
}
