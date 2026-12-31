export interface FixtureScheduled {
  id: string;
  date_next: string;
  frequency: string;
  amount: number;
  payee: string;
  category: string | null;
  account?: string;
  memo?: string;
}

export const SCHEDULED: FixtureScheduled[] = [
  {
    id: "st-netflix",
    date_next: "2026-12-09",
    frequency: "monthly",
    amount: -15490,
    payee: "Netflix",
    category: "🎥 Netflix",
    account: "Apple Card",
    memo: "standard plan",
  },
  {
    id: "st-hbo",
    date_next: "2026-12-14",
    frequency: "monthly",
    amount: -16990,
    payee: "HBO Max",
    category: "HBO Max",
    account: "Apple Card",
  },
];
