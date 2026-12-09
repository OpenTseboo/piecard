export type PhoneCallStatus = 'ringing' | 'answered' | 'missed' | 'declined' | 'failed' | 'ended';

export type PhoneCallDto = {
  id: string; direction: 'in' | 'out'; remote: string; status: PhoneCallStatus;
  startedAt: string; answeredAt: string | null; endedAt: string | null; contactId: string | null;
};
