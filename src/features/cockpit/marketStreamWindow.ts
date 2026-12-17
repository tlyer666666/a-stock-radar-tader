import { cnParts, isTradingDay } from "../notes/notesModel";

/** 与主进程 marketStreamLive 同口径：交易日 09:15–11:35、12:55–15:05（含集合竞价与收盘前后缓冲）。 */
export function inMarketStreamWindow(now = Date.now()): boolean {
  const { date, minutes } = cnParts(now);
  return isTradingDay(date) && ((minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 35) || (minutes >= 12 * 60 + 55 && minutes <= 15 * 60 + 5));
}
