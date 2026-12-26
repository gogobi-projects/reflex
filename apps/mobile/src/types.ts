export type Draft = {
  question: string;
  answer: string;
  excerpt: string;
  location: string;
  generator: string;
  confidence: number;
  key: string;
  explanation?: string;
  image?: string;
  mask?: { x: number; y: number; width: number; height: number };
};
export type StudyCard = Draft & {
  id: string;
  subject: string;
  source: string;
  bookmarked: boolean;
  due: number;
  reviews: number;
  mistakes: number;
};
export type Batch = {
  version: 1;
  source: string;
  subject: string;
  cards: Draft[];
  complete?: boolean;
};
export type Preferences = {
  retention: number;
  newLimit: number;
  minutes: number;
  theme: "system" | "dark" | "light";
  examSubject: string;
  examDate: string;
  autoApprove: boolean;
};
export type Review = {
  id: string;
  cardId: string;
  at: number;
  good: boolean;
  ms: number;
  subject: string;
  source: string;
};
export type Snapshot = {
  cards: StudyCard[];
  queue: StudyCard[];
  pending: StudyCard[];
  archived: StudyCard[];
  reviews: Review[];
  prefs: Preferences;
  canUndo: boolean;
};
export type Action = "good" | "again" | "skip" | "undo";
