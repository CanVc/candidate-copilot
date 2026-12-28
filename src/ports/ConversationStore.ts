import type { ConversationResult } from '../shared/conversation-result.ts';
import type { AdmissionLimits, AdmissionOutcome, AdmissionState, ClosingReason, SubmissionIdentity, SubmittedScope } from '../shared/conversation-admission.ts';
import type { PublicPublication } from './ResourceCatalog.ts';
import type { CreationAllowance, CreationWindow } from '../shared/conversation.ts';

export interface StoredConversation {
  conversationId: string;
  sessionTokenHash: string;
  createdAt: string;
  modifiedAt: string;
}

export interface ConversationStore {
  readAdmissionState(conversationId: string, sessionTokenHash: string, createdAfter: string, check?: () => void): Promise<AdmissionState | null>;
  finalize(command: AtomicFinalization, check?: () => void): Promise<ConversationResult>;
  admit(command: AtomicAdmission, check?: () => void): Promise<AdmissionOutcome>;
  // Atomically closes a never-admitted request so it can never be admitted later.
  // 'present' means the request was admitted first; nothing was closed.
  close(command: RequestClosure): Promise<{ kind: 'closed'; reason: ClosingReason } | { kind: 'present' }>;
  dailyCreationKey(window: CreationWindow): Promise<string>;
  create(conversation: StoredConversation, allowance: CreationAllowance): Promise<'created' | 'rate_limited'>;
  cleanupCreationLimits(): Promise<void>;
  // This identity-only lookup authenticates before any transcript/result lookup.
  findAuthenticated(conversationId: string, sessionTokenHash: string, createdAfter: string): Promise<{ conversationId: string } | null>;
}

export interface AtomicAdmission {
  conversationId: string;
  sessionTokenHash: string;
  requestId: string;
  identity: SubmissionIdentity;
  messageId: string;
  attemptId: string;
  recover: boolean;
  limits: AdmissionLimits;
  publication: PublicPublication;
  // For a new direct question only, built from this exact publication, which the
  // mutation rechecks. A saved question or a retry keeps its persisted scope.
  scope?: SubmittedScope;
  // Authenticated lineage from the service read, not a client-supplied snapshot.
  // For fresh retry only; the mutation must recheck and copy the persisted origin.
  retryOriginMessageId?: string;
}

export interface RequestClosure {
  conversationId: string;
  sessionTokenHash: string;
  requestId: string;
  reason: ClosingReason;
}

export interface AtomicFinalization {
  conversationId: string;
  sessionTokenHash: string;
  requestId: string;
  attemptId: string;
  result: ConversationResult;
  previousLanguage?: string;
  contextReset?: boolean;
}
