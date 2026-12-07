/** InVested recognitions you've chosen, sent or skipped (suggestions themselves are computed, not stored). */
import type { ISODate } from '@/lib/dates';

export type RecognitionStatus = 'Drafted' | 'Sent' | 'Skipped';

/** InVested's behavior for a customer recognition; editable on the screen. */
export const DEFAULT_BEHAVIOR = 'Focus on Customers';

export interface RecognitionRecord {
  /** = Survey ID */
  id: string;
  fw: number;
  date: ISODate;
  storeNo: string;
  associate: string;
  score: number;
  behavior: string;
  /** the recognition as edited (the generated text until changed) */
  text: string;
  status: RecognitionStatus;
  sentOn?: ISODate;
  updatedAt: string;
  updatedBy: string;
  demo?: boolean;
}
