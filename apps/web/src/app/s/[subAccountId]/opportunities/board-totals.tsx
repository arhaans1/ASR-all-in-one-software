"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { formatMoney } from "@/components/ui";

type Totals = { count: number; total: number };
type Ctx = { totals: Totals | null; setTotals: (t: Totals) => void };

const BoardTotalsContext = createContext<Ctx | null>(null);

/** Shares the board's live deal count and value with the page header, so adding, moving or deleting a deal updates it at once. */
export function BoardTotalsProvider({ children }: { children: ReactNode }) {
  const [totals, setTotals] = useState<Totals | null>(null);
  return <BoardTotalsContext.Provider value={{ totals, setTotals }}>{children}</BoardTotalsContext.Provider>;
}

export function useSetBoardTotals() {
  return useContext(BoardTotalsContext)?.setTotals;
}

/** "N open deals · ₹X": the server's numbers until the board reports its own. */
export function BoardTotals({ status, count, total }: { status: string; count: number; total: number }) {
  const live = useContext(BoardTotalsContext)?.totals;
  const n = live?.count ?? count;
  return (
    <>
      {n} {status} {n === 1 ? "deal" : "deals"} · <span className="font-medium text-ink tabular-nums">{formatMoney(live?.total ?? total, "INR")}</span>
    </>
  );
}
